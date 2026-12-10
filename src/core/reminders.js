(function () {
  'use strict';
  // v2.7.0 (SPEC.md "v2.7.0 addendum: due-date alerts"): alerts for everything with a date that LifeOS keeps, on top of the nudges in
  // nudges.js. Owner request (8 Dec 2026): "LifeOS has alerts for all the things it manages", delivered as phone pushes even while the
  // app is closed ("Push when closed").
  // Sources, all read from the main state only (a private-vault record is never a source): recurring money, renewals, documents that
  // expire, tax dates (checklist, estimated payments, 1099-NEC, filing by country), certifications that expire, home and vehicle
  // maintenance, invoices past due, learning exams and dates, planned activities, goal due dates, client check-ins, daily checks, the
  // backup reminder and the weekly review.
  // Each item has a date. It shows in the app from its heads-up day (the date less the area's lead days) and alerts on the heads-up
  // day, the day before, the day itself, and after it on days 1, 3 and 7, then once a week until it is dealt with in its own screen.
  // On the phone, everything that alerts on a day is folded into one alert at the first free window of that day, so dates never crowd
  // out the nudges and the phone never gets a burst.
  // state.nudges.due holds the owner's per-item snoozes and "got it" marks (keys, dates only); state.nudges.settings.due the settings.
  const L = (globalThis.LifeOS = globalThis.LifeOS || {});
  const V = () => L.validate;
  const N = () => L.nudges;

  // ---- areas ----
  // lead: days of heads-up before the date (owner can change 0 to 90). kind: the general word the phone may show. screen: where Open goes.
  const AREAS = Object.freeze([
    { id: 'money', label: 'Bills and recurring money', kind: 'a bill', lead: 3, screen: { name: 'domain', domain: 'money' } },
    { id: 'renewals', label: 'Renewals, insurance and subscriptions', kind: 'a renewal', lead: 14, screen: { name: 'domain', domain: 'admin' } },
    { id: 'documents', label: 'Documents that expire', kind: 'a document', lead: 60, screen: { name: 'domain', domain: 'admin' } },
    { id: 'tax', label: 'Tax dates', kind: 'a tax date', lead: 14, screen: { name: 'domain', domain: 'admin' } },
    { id: 'certs', label: 'Certifications that expire', kind: 'a certification', lead: 60, screen: { name: 'domain', domain: 'learning' } },
    { id: 'home', label: 'Home and vehicle maintenance', kind: 'a home task', lead: 3, screen: { name: 'domain', domain: 'home' } },
    { id: 'invoices', label: 'Invoices past due', kind: 'an invoice', lead: 0, screen: { name: 'business' } },
    { id: 'learning', label: 'Exams and learning dates', kind: 'a learning date', lead: 7, screen: { name: 'domain', domain: 'learning' } },
    { id: 'activities', label: 'Planned activities', kind: 'a plan', lead: 1, screen: { name: 'domain', domain: 'activities' } },
    { id: 'goals', label: 'Goal due dates', kind: 'a goal', lead: 7, screen: { name: 'domain', domain: 'goals' } },
    { id: 'clients', label: 'Client check-ins', kind: 'a client check-in', lead: 0, screen: { name: 'clients' } },
    // v2.10.0: client briefs in Follow-through. Off until the owner turns it on (alerts only where the owner asks for them).
    { id: 'follow', label: 'Client briefs (Follow-through)', kind: 'a client brief', lead: 1, off: true, screen: { name: 'follow' } },
    { id: 'checks', label: 'Daily checks left today', kind: 'your daily checks', lead: 0, screen: { name: 'domain', domain: 'health' } },
    { id: 'backup', label: 'Backup reminder', kind: 'a backup', lead: 0, screen: { name: 'settings' } },
    { id: 'review', label: 'Weekly review', kind: 'your weekly review', lead: 0, screen: { name: 'review' } },
  ]);
  const AREA = Object.freeze(Object.fromEntries(AREAS.map((a) => [a.id, a])));
  const IDS = Object.freeze(AREAS.map((a) => a.id));
  const EVENING = 17 * 60, LEAD_MAX = 90, ITEMS_CAP = 1000, LATE_DAYS = Object.freeze([1, 3, 7]), PHONE_NAMES = 3;
  const KEY_RE = /^[a-z]{2,12}:[A-Za-z0-9_:|.-]{1,120}$/;

  // ---- dates (local calendar days, as everywhere in LifeOS) ----
  const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(Date.parse(s + 'T00:00:00Z')).toISOString().slice(0, 10) === s;
  const ms = (s) => Date.parse(s + 'T00:00:00Z');
  const addDays = (s, n) => new Date(ms(s) + n * 864e5).toISOString().slice(0, 10);
  const daysBetween = (a, b) => Math.round((ms(a) - ms(b)) / 864e5);
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const listOf = (state, k) => (state && Array.isArray(state[k]) ? state[k] : []);
  const safe = (f, fallback) => { try { return f(); } catch (e) { return fallback; } };

  // ---- settings and records ----
  function defaultSettings() {
    const areas = {};
    for (const a of AREAS) areas[a.id] = { on: !a.off, lead: a.lead };
    return { on: true, areas };
  }
  function cleanSettings(x) {
    const d = defaultSettings();
    if (x === undefined) return d;
    if (!V().isObj(x)) V().fail('due-date alert settings');
    const a = x.areas === undefined ? {} : x.areas;
    if (!V().isObj(a)) V().fail('due-date alert areas');
    const areas = {};
    for (const id of IDS) {
      const y = a[id];
      if (y === undefined) { areas[id] = d.areas[id]; continue; }
      if (!V().isObj(y)) V().fail('due-date alert area');
      areas[id] = { on: V().bool(y.on, 'due-date alert area on', true), lead: y.lead === undefined ? AREA[id].lead : V().num(y.lead, 0, LEAD_MAX, 'heads-up days', true) };
    }
    return { on: V().bool(x.on, 'due-date alerts on', true), areas };
  }
  // { key: { snooze: date, ack: date } }: ack is the item's date at the time of "Got it", so a moved date alerts again.
  function cleanRecs(x) {
    if (x === undefined) return {};
    if (!V().isObj(x)) V().fail('due-date alert records');
    const keys = Object.keys(x);
    if (keys.length > ITEMS_CAP) V().fail('due-date alert records has too many items');
    const out = {};
    for (const k of keys) {
      if (!KEY_RE.test(k) || !IDS.includes(k.slice(0, k.indexOf(':')))) V().fail('due-date alert record');
      const r = x[k];
      if (!V().isObj(r)) V().fail('due-date alert record');
      const o = {};
      for (const f of ['snooze', 'ack']) if (r[f] !== undefined && r[f] !== null && r[f] !== '') o[f] = V().date(r[f], 'due-date alert record date');
      out[k] = o;
    }
    return out;
  }
  const settingsOf = (state) => {
    const s = state && isObj(state.nudges) && isObj(state.nudges.settings) ? state.nudges.settings.due : undefined;
    return isObj(s) && isObj(s.areas) ? s : defaultSettings();
  };
  const recsOf = (state) => (state && isObj(state.nudges) && isObj(state.nudges.due) ? state.nudges.due : {});
  const areaOn = (st, id) => st.on !== false && !(st.areas[id] && st.areas[id].on === false);
  const leadOf = (st, id) => (st.areas[id] && Number.isInteger(st.areas[id].lead) ? st.areas[id].lead : AREA[id].lead);
  const keyOf = (area, id) => area + ':' + String(id).replace(/[^A-Za-z0-9_:|.-]/g, '_').slice(0, 120);

  // ---- the sources: every open dated thing, as { area, id, name, date, what } ----
  function sources(state, date, opts) {
    const out = [], o = opts || {};
    const add = (area, id, name, d, what) => { if (isDate(d) && name) out.push({ area, id: String(id), name: String(name).slice(0, 120), date: d, what: what || '' }); };
    for (const r of listOf(state, 'recurring')) if (r.active && r.nextDate) add('money', r.id, r.title, r.nextDate, r.type === 'income' ? 'income to confirm' : 'payment');
    if (L.admin) for (const x of safe(() => L.admin.dated(state), [])) {
      if (x.closed !== null) continue;
      const area = x.src === 'renewal' ? 'renewals' : x.src === 'document' ? 'documents' : x.src === 'learning' ? 'certs' : x.src === 'tax' || x.src === 'taxpay' ? 'tax' : x.src === 'legacy' ? 'renewals' : '';
      if (area) add(area, x.src + '-' + x.id, x.title, x.date, x.kind);
    }
    for (const p of listOf(state, 'countryTaxYears')) if (p.filingDue) add('tax', 'country-' + p.country + '-' + p.year, p.country + ' tax filing for ' + p.year, p.filingDue, 'filing');
    for (const m of listOf(state, 'maintenance')) if (m.state === 'open' && m.nextDue) add('home', m.id, m.title, m.nextDue, m.vehicleId ? 'vehicle' : 'home');
    for (const i of listOf(state, 'invoices')) if (i.status === 'sent' && isDate(i.dueDate)) add('invoices', i.id, 'Invoice ' + i.number, i.dueDate, 'payment due');
    if (L.learning) {
      for (const x of safe(() => L.learning.upcomingExams(state, date), [])) add('learning', 'exam-' + x.id, x.title, x.date, 'exam');
      for (const i of listOf(state, 'learningItems')) {
        if (i.state !== 'active' && i.state !== 'planned') continue;
        if (i.targetDate) add('learning', 'target-' + i.id, i.title, i.targetDate, 'target date');
        if (i.nextDate) add('learning', 'next-' + i.id, i.title, i.nextDate, i.nextAction ? 'next: ' + i.nextAction : 'next step');
      }
    }
    for (const a of listOf(state, 'activities')) if (a.state === 'planned') add('activities', a.id, a.title, a.date, a.date < date ? 'still marked planned' : 'planned');
    if (L.goals) for (const g of listOf(state, 'goals')) if (g.state === 'active' && isDate(g.dueDate)) add('goals', g.id, g.title, g.dueDate, 'due');
    if (L.clients) for (const c of listOf(state, 'clients')) {
      if (c.status !== 'active') continue;
      const st = safe(() => L.clients.clientStats(state, c, date), null), ref = st && st.lastContact ? st.lastContact : c.createdOn;
      const n = L.clients.contactDaysOf(state);
      if (isDate(ref)) add('clients', c.id, c.name, addDays(ref, n + 1), st && st.lastContact ? 'no contact since ' + ref : 'no contact yet');
    }
    if (L.follow) for (const b of safe(() => L.follow.dated(state), [])) add('follow', b.id, b.title, b.date, 'brief due');
    const hs = listOf(state, 'habits');
    if (hs.length) {
      const done = new Set(listOf(state, 'habitLog').filter((x) => x.date === date).map((x) => x.habitId)), left = hs.filter((x) => !done.has(x.id)).length;
      if (left) add('checks', 'day', left + (left === 1 ? ' daily check' : ' daily checks') + ' left today', date, 'today');
    }
    if (L.ops && state.ops && state.settings) {
      const rev = o.rev !== undefined ? o.rev : safe(() => L.store.getMeta().rev, undefined);
      const r = safe(() => L.ops.reminder(state, date, rev), null);
      if (r && r.due) add('backup', 'backup', 'Back up Dashboard', date, r.why === 'never' ? 'no backup yet' : r.why === 'saves' ? 'many changes since' : r.days + ' days since');
    }
    if (L.memory && state.memory) {
      const r = safe(() => L.memory.reviewDue(state, date), null);
      if (r && r.due) add('review', 'week', 'Weekly review', date, r.never ? 'none finished yet' : r.days + ' days since');
    }
    return out;
  }

  // ---- what is due on a day ----
  // { key, area, label, kind, name, date, what, lead, days (date - day: negative when late), status: 'soon' | 'today' | 'late', alerts (true on
  // an alert day), screen } for every item shown in the app on `day`, most urgent first. Snoozed and acknowledged items are left out.
  function list(state, day, opts) {
    const st = settingsOf(state), recs = recsOf(state), out = [];
    if (st.on === false || !isDate(day)) return out;
    for (const s of sources(state, day, opts)) {
      if (!areaOn(st, s.area)) continue;
      const key = keyOf(s.area, s.id), r = recs[key] || {}, lead = leadOf(st, s.area), days = daysBetween(s.date, day);
      if (days > lead) continue;
      if (r.snooze && day < r.snooze) continue;
      if (r.ack && r.ack === s.date) continue;
      const status = days > 0 ? 'soon' : days === 0 ? 'today' : 'late';
      const late = -days;
      const alerts = days === lead || days === 1 || days === 0 || (late > 0 && (LATE_DAYS.includes(late) || late % 7 === 0)) || (!!r.snooze && day === r.snooze);
      out.push({ key, area: s.area, label: AREA[s.area].label, kind: AREA[s.area].kind, name: s.name, date: s.date, what: s.what, lead, days, status, alerts, screen: AREA[s.area].screen });
    }
    const rank = { late: 0, today: 1, soon: 2 };
    return out.sort((a, b) => rank[a.status] - rank[b.status] || a.days - b.days || IDS.indexOf(a.area) - IDS.indexOf(b.area) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  }
  const counts = (state, day, opts) => { const l = list(state, day, opts); return { total: l.length, late: l.filter((x) => x.status === 'late').length, today: l.filter((x) => x.status === 'today').length, soon: l.filter((x) => x.status === 'soon').length }; };

  // ---- the phone line for a day: one alert for everything that alerts that day ----
  // cap follows the nudge setting for what the phone shows: 'generic' (counts only), 'kind' (kinds of thing), 'name' (up to three names).
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  function joinList(xs) { return xs.length <= 1 ? xs.join('') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1]; }
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const shortDate = (d) => Number(d.slice(8, 10)) + ' ' + MON[Number(d.slice(5, 7)) - 1];
  // Daily checks are left out: a morning line about checks not yet done is noise, so they get their own evening line (checksLine).
  function digest(state, day, cap, opts) {
    const xs = list(state, day, opts).filter((x) => x.alerts && x.area !== 'checks');
    if (!xs.length) return null;
    const late = xs.filter((x) => x.status === 'late').length, today = xs.filter((x) => x.status === 'today').length, soon = xs.length - late - today;
    const parts = [];
    if (late) parts.push(plural(late, 'past its date', 'past their dates'));
    if (today) parts.push(plural(today, 'due today', 'due today'));
    if (soon) parts.push(plural(soon, 'coming up', 'coming up'));
    const title = cap === 'generic' ? 'Dashboard' : xs.length === 1 ? 'Dashboard: 1 date needs you' : 'Dashboard: ' + xs.length + ' dates need you';
    let body;
    if (cap === 'generic') body = joinList(parts) + '. Open Dashboard to see them.';
    else if (cap === 'kind') {
      const kinds = [...new Set(xs.map((x) => x.kind))];
      body = joinList(kinds.slice(0, 4)).replace(/^./, (c) => c.toUpperCase()) + (kinds.length > 4 ? ' and more' : '') + ': ' + joinList(parts) + '.';
    } else {
      const names = xs.slice(0, PHONE_NAMES).map((x) => x.name + (x.status === 'late' ? ' (past due)' : x.status === 'today' ? ' (today)' : ' (' + shortDate(x.date) + ')'));
      body = names.join(', ') + (xs.length > PHONE_NAMES ? ', and ' + (xs.length - PHONE_NAMES) + ' more' : '') + '.';
    }
    return { count: xs.length, keys: xs.map((x) => x.key), title, body: body.slice(0, 160) };
  }

  // The evening line for daily checks not yet done that day: { count, title, body } or null. Never the names of the checks.
  function checksLine(state, day, cap) {
    const x = list(state, day).find((i) => i.area === 'checks');
    if (!x) return null;
    const n = Number(/^\d+/.exec(x.name) || 0) || 1;
    return { count: n, title: cap === 'generic' ? 'Dashboard' : 'Dashboard: daily checks', body: cap === 'generic' ? 'Something is left for today. Open Dashboard to see it.' : x.name + '.' };
  }

  // ---- writes by the owner (inside a commit) ----
  function own(state) {
    if (!isObj(state.nudges)) state.nudges = N().defaultState();
    if (!isObj(state.nudges.due)) state.nudges.due = {};
    return state.nudges.due;
  }
  function need(state, key, day) {
    if (typeof key !== 'string' || !KEY_RE.test(key)) throw new Error('That alert is not in Dashboard any more.');
    const x = list(state, day).find((i) => i.key === key) || sources(state, day).map((s) => Object.assign({ key: keyOf(s.area, s.id) }, s)).find((i) => i.key === key);
    if (!x) throw new Error('That alert is not in Dashboard any more.');
    return x;
  }
  // Snooze until a later day (default tomorrow).
  function snooze(state, key, opts) {
    const o = opts || {}, day = isDate(o.today) ? o.today : N().nowLocal().date, until = o.until === undefined ? addDays(day, 1) : o.until;
    need(state, key, day);
    if (!isDate(until) || until <= day) throw new Error('Pick a day after today.');
    if (daysBetween(until, day) > 365) throw new Error('Snooze for a year at most.');
    const recs = own(state);
    recs[key] = Object.assign({}, recs[key], { snooze: until });
    tidy(state, day);
    return recs[key];
  }
  // "Got it": quiet until the item's date changes (a renewal confirmed for next year, a bill confirmed, a task done in its own screen).
  function ack(state, key, opts) {
    const o = opts || {}, day = isDate(o.today) ? o.today : N().nowLocal().date, x = need(state, key, day), recs = own(state);
    recs[key] = { ack: x.date };
    tidy(state, day);
    return recs[key];
  }
  function setSettings(state, input) {
    const i = isObj(input) ? input : {}, cur = JSON.parse(JSON.stringify(settingsOf(state)));
    if (i.on !== undefined) cur.on = !!i.on;
    if (isObj(i.areas)) for (const id of Object.keys(i.areas)) {
      if (!AREA[id]) throw new Error('Unknown alert area.');
      const y = i.areas[id];
      if (!isObj(y)) continue;
      if (y.on !== undefined) cur.areas[id].on = !!y.on;
      if (y.lead !== undefined) {
        const v = Number(y.lead);
        if (!Number.isInteger(v) || v < 0 || v > LEAD_MAX) throw new Error('Heads-up days: 0 to ' + LEAD_MAX + '.');
        cur.areas[id].lead = v;
      }
    }
    if (!isObj(state.nudges)) state.nudges = N().defaultState();
    state.nudges.settings = Object.assign({}, state.nudges.settings || N().defaultSettings(), { due: cleanSettings(cur) });
    return state.nudges.settings.due;
  }
  // Drop records whose item is gone, whose snooze has passed with no ack, or whose ack is for an older date.
  function tidy(state, day) {
    const recs = recsOf(state), keys = Object.keys(recs);
    if (!keys.length) return 0;
    const d = isDate(day) ? day : N().nowLocal().date, live = new Map(sources(state, d).map((s) => [keyOf(s.area, s.id), s.date]));
    let n = 0;
    for (const k of keys) {
      const r = recs[k], date = live.get(k);
      const keep = date !== undefined && ((r.ack && r.ack === date) || (r.snooze && r.snooze > d));
      if (!keep) { delete recs[k]; n++; }
    }
    return n;
  }

  L.reminders = { AREAS, AREA, IDS, LEAD_MAX, LATE_DAYS, KEY_RE, defaultSettings, cleanSettings, cleanRecs, settingsOf, sources, list, counts, digest, checksLine, EVENING, snooze, ack, setSettings, tidy, keyOf };
})();
