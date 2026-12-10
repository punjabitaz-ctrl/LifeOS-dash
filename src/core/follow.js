(function () {
  'use strict';
  // v2.10.0 (SPEC.md "v2.10.0 addendum: Follow-through"): five tools for following through on your own work the way you follow through
  // for a client. Owner request (10 Dec 2026): "start with client mode and build each of the others as well".
  //   - Client briefs ("Client: Taz"): your own work written as a client brief, with a deliverable, why it matters, a due date, a
  //     two-minute first step and what done looks like, plus a line of third-person coaching ("Taz, what would you tell a partner?").
  //   - If-then plans: "When X, then I will Y", with an optional obstacle and the plan for it. "Did it" counts the times it worked.
  //   - Witness sessions: one task, done with someone (in person, on a call, online) or on your own, with a line to copy that tells them
  //     what you will do and when you will check in. Nothing is ever sent from here.
  //   - The wins log: small wins by day, with the number of days in a row that have one. Misses are never counted or shown.
  //   - Letters to future you: one to read in 1, 5, 10 or 20 years, with an optional one-line promise pinned on the Overview.
  // Everything lives in state.follow (main state, synced item by item like any other list). Records carry string ids and an updatedAt,
  // so a Drive merge keeps both sides' records and takes the newer edit of a field.
  // Wording rules (as for nudges): firm and kind, no banned word, no tally of misses, no dashes.
  const L = (globalThis.LifeOS = globalThis.LifeOS || {});
  const V = () => L.validate;

  // ---- limits and fixed lists ----
  const BRIEFS_CAP = 500, PLANS_CAP = 300, SESSIONS_CAP = 2000, WINS_CAP = 5000, LETTERS_CAP = 50;
  const TITLE_MAX = 120, WHY_MAX = 300, STEP_MAX = 120, DONE_MAX = 160, WHEN_MAX = 120, THEN_MAX = 160, TASK_MAX = 120, WHO_MAX = 80;
  const WIN_MAX = 200, LETTER_MAX = 4000, PIN_MAX = 140, NAME_MAX = 40, LINK_MAX = 300;
  const STATUSES = Object.freeze(['open', 'done', 'parked']);
  const HOWS = Object.freeze(['person', 'call', 'online', 'solo']);
  const HOW_LABEL = Object.freeze({ person: 'In person', call: 'On a call', online: 'Online co-working', solo: 'On my own, with a check-in' });
  const SESSION_STATES = Object.freeze(['planned', 'done']);
  const WIN_KINDS = Object.freeze(['win', 'brief', 'plan', 'session']);
  const YEARS = Object.freeze([1, 5, 10, 20]);
  const MINUTES = Object.freeze([10, 15, 25, 45, 60, 90]), DEFAULT_MIN = 25, MIN_MAX = 240;
  const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  const BANNED = Object.freeze(['again', 'always', 'failed', 'lazy']);
  const SECRET_MESSAGE = 'That looks like an ID number or a card number. Do not enter ID numbers, account numbers or passwords here.';

  // ---- wording ----
  // Third-person self-talk and the client frame: you would reply to a partner today, so the client named {name} gets the same service.
  // Placeholders: {name}, {title}, {step}. A line whose placeholder has no value is skipped.
  const COACH = Object.freeze([
    '{name}, what would you tell a partner stuck on this? Say it to yourself, then do the first step.',
    'If a partner sent you {title}, you would reply today. {name} gets the same service.',
    '{name} is a client now. The first deliverable is {step}.',
    'You show up for clients every week. Put {name} on the list for today.',
    'What would you promise a client on {title}? Promise {name} the same, in writing.',
    'Ask it in the third person: what does {name} need next on {title}? Then do the two-minute version.',
    'Treat {name} like your best account. One step on {title} keeps the relationship warm.',
    '{name} trusts you with {title}. Start with {step}.',
  ]);
  // A brief whose date has passed: kind, forward looking, no count of days missed.
  const FRESH = Object.freeze([
    'The date on {title} has passed. That happens. Pick a fresh date and a two-minute first step.',
    'Dates move for everyone. Give {title} a new date, then start with {step}.',
    'Forgive the old date on {title}. A fresh date and one small step is all it needs.',
    'Clients reset timelines all the time. Reset {title} and start small.',
  ]);
  const WITNESS = Object.freeze([
    'Tell someone the one task and when you will check in. Saying it out loud is half the work.',
    'Pick your witness: a friend, a co-working room, or a quick message to someone you trust.',
    'One task, a set time, and someone who knows. That is the whole session.',
  ]);
  const LETTER_PROMPTS = Object.freeze({
    1: 'A year from now: what did you finish, what did you start, and what did you stop waiting for?',
    5: 'Five years from now: where do you live, what do you lead, and who did you help along the way?',
    10: 'Ten years from now: what are you known for, and what are you proud you did for yourself?',
    20: 'Twenty years from now: what would you thank today’s you for starting?',
  });

  // ---- small pure helpers ----
  const fail = (m) => { throw new Error(m); };
  const given = (v) => v !== undefined && v !== null && v !== '';
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(Date.parse(s + 'T00:00:00Z')).toISOString().slice(0, 10) === s;
  const ms = (s) => Date.parse(s + 'T00:00:00Z');
  const addDays = (s, n) => new Date(ms(s) + n * 864e5).toISOString().slice(0, 10);
  const daysBetween = (a, b) => Math.round((ms(a) - ms(b)) / 864e5);
  const dow = (s) => (new Date(ms(s)).getUTCDay() + 6) % 7; // 0 = Monday
  const weekStart = (s) => addDays(s, -dow(s));
  const pad2 = (n) => String(n).padStart(2, '0');
  function localToday() { const t = new Date(); return t.getFullYear() + '-' + pad2(t.getMonth() + 1) + '-' + pad2(t.getDate()); }
  const day = (today) => (isDate(today) ? today : localToday());
  const stamp = () => new Date().toISOString();
  function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  const strip = (s) => (V() && V().strip ? V().strip(s) : String(s));
  const CTRL = /[\u0000-\u001f\u007f]+/g;
  const LINE_CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g;
  const trimEnd = (s) => String(s || '').replace(/[\s.!?;:,]+$/, '');
  // Lower-cases the first letter so a phrase reads inside a sentence, but keeps "I", "I'm" and names or acronyms ("AYiN", "Q4") as typed.
  const lcFirst = (s) => (!s || /^I\b/.test(s) || /^[A-Z][A-Z0-9]/.test(s) ? s : s.charAt(0).toLowerCase() + s.slice(1));

  // ---- stored records (store.validateState calls clean; messages read "Invalid data: ...") ----
  const TXT = (v, max, name) => V().str(strip(v === undefined || v === null ? '' : String(v)).replace(CTRL, ' ').replace(/\s+/g, ' ').trim(), max, name, true);
  const NOTE = (v, max, name) => V().str(strip(v === undefined || v === null ? '' : String(v)).replace(LINE_CTRL, ' ').trim(), max, name, true);
  function idOf(v, name) { if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(v)) V().fail(name); return v; }
  function stamps(x, o) { o.createdAt = V().ts(x.createdAt === undefined ? '' : x.createdAt, 'created time'); o.updatedAt = V().ts(x.updatedAt === undefined ? '' : x.updatedAt, 'updated time'); return o; }
  function cleanLink(v) {
    const s = TXT(v, LINK_MAX, 'co-working link');
    if (!s) return '';
    let u;
    try { u = new URL(s); } catch (e) { V().fail('co-working link'); }
    if (u.protocol !== 'https:' || u.username || u.password) V().fail('co-working link');
    return u.href;
  }
  const defaultSettings = () => ({ name: 'Taz', coLink: '', showPin: true, minutes: DEFAULT_MIN });
  const defaultState = () => ({ briefs: [], plans: [], sessions: [], wins: [], letters: [], settings: defaultSettings() });
  function cleanSettings(x) {
    const d = defaultSettings();
    if (x === undefined) return d;
    if (!V().isObj(x)) V().fail('follow-through settings');
    const name = x.name === undefined ? d.name : TXT(x.name, NAME_MAX, 'name for client mode');
    return {
      name: name || d.name,
      coLink: x.coLink === undefined ? '' : cleanLink(x.coLink),
      showPin: x.showPin === undefined ? true : V().bool(x.showPin, 'show pinned line', true),
      minutes: x.minutes === undefined ? d.minutes : V().num(x.minutes, 5, MIN_MAX, 'session minutes', true),
    };
  }
  function cleanBrief(x) {
    if (!V().isObj(x)) V().fail('client brief');
    const o = { id: idOf(x.id, 'client brief id'), title: TXT(x.title, TITLE_MAX, 'client brief deliverable') };
    if (!o.title) V().fail('client brief deliverable is empty');
    if (given(x.why)) o.why = TXT(x.why, WHY_MAX, 'client brief why');
    if (given(x.firstStep)) o.firstStep = TXT(x.firstStep, STEP_MAX, 'client brief first step');
    if (given(x.doneLooks)) o.doneLooks = TXT(x.doneLooks, DONE_MAX, 'client brief done');
    if (given(x.due)) o.due = V().date(x.due, 'client brief due date');
    o.status = V().oneOf(x.status === undefined ? 'open' : x.status, STATUSES, 'client brief status');
    if (o.status === 'done' && given(x.doneOn)) o.doneOn = V().date(x.doneOn, 'client brief done date');
    return stamps(x, o);
  }
  function cleanPlan(x) {
    if (!V().isObj(x)) V().fail('if-then plan');
    const o = { id: idOf(x.id, 'if-then plan id'), when: TXT(x.when, WHEN_MAX, 'if-then plan when'), then: TXT(x.then, THEN_MAX, 'if-then plan then') };
    if (!o.when || !o.then) V().fail('if-then plan is empty');
    if (given(x.briefId)) o.briefId = idOf(x.briefId, 'if-then plan brief');
    if (given(x.obstacle)) o.obstacle = TXT(x.obstacle, WHEN_MAX, 'if-then plan obstacle');
    if (given(x.ifObstacle)) o.ifObstacle = TXT(x.ifObstacle, THEN_MAX, 'if-then plan obstacle plan');
    o.on = x.on === undefined ? true : V().bool(x.on, 'if-then plan on', true);
    o.uses = x.uses === undefined ? 0 : V().num(x.uses, 0, 1e6, 'if-then plan uses', true);
    if (given(x.lastUsed)) o.lastUsed = V().date(x.lastUsed, 'if-then plan last used');
    return stamps(x, o);
  }
  function cleanSession(x) {
    if (!V().isObj(x)) V().fail('witness session');
    const o = { id: idOf(x.id, 'witness session id'), task: TXT(x.task, TASK_MAX, 'witness session task') };
    if (!o.task) V().fail('witness session task is empty');
    if (given(x.withWhom)) o.withWhom = TXT(x.withWhom, WHO_MAX, 'witness session with');
    o.how = V().oneOf(x.how === undefined ? 'solo' : x.how, HOWS, 'witness session how');
    o.date = V().date(x.date, 'witness session date');
    if (given(x.at)) { if (typeof x.at !== 'string' || !HM_RE.test(x.at)) V().fail('witness session time'); o.at = x.at; }
    o.minutes = V().num(x.minutes === undefined ? DEFAULT_MIN : x.minutes, 5, MIN_MAX, 'witness session minutes', true);
    o.state = V().oneOf(x.state === undefined ? 'planned' : x.state, SESSION_STATES, 'witness session state');
    if (o.state === 'done') o.finished = V().bool(x.finished === undefined ? false : x.finished, 'witness session finished', false);
    if (given(x.briefId)) o.briefId = idOf(x.briefId, 'witness session brief');
    return stamps(x, o);
  }
  function cleanWin(x) {
    if (!V().isObj(x)) V().fail('win');
    const o = { id: idOf(x.id, 'win id'), date: V().date(x.date, 'win date'), text: TXT(x.text, WIN_MAX, 'win') };
    if (!o.text) V().fail('win is empty');
    o.kind = V().oneOf(x.kind === undefined ? 'win' : x.kind, WIN_KINDS, 'win kind');
    return stamps(x, o);
  }
  function cleanLetter(x) {
    if (!V().isObj(x)) V().fail('letter');
    const o = { id: idOf(x.id, 'letter id'), years: V().oneOf(x.years, YEARS, 'letter years'), written: V().date(x.written, 'letter date'), text: NOTE(x.text, LETTER_MAX, 'letter') };
    if (!o.text) V().fail('letter is empty');
    if (given(x.pin)) o.pin = TXT(x.pin, PIN_MAX, 'pinned line');
    o.pinned = x.pinned === undefined ? false : V().bool(x.pinned, 'letter pinned', false);
    if (!o.pin) o.pinned = false;
    if (given(x.rereadOn)) o.rereadOn = V().date(x.rereadOn, 'letter read again date');
    return stamps(x, o);
  }
  // Repeated ids keep the first record (a crafted file could repeat one; the merge never makes repeats).
  function uniq(list) { const seen = new Set(); return list.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true))); }
  function clean(x) {
    if (x === undefined || x === null) return defaultState();
    if (!V().isObj(x)) V().fail('follow-through');
    const list = (v, cap, name, f) => (v === undefined ? [] : uniq(V().arr(v, cap, name).map(f)));
    const out = {
      briefs: list(x.briefs, BRIEFS_CAP, 'client briefs', cleanBrief),
      plans: list(x.plans, PLANS_CAP, 'if-then plans', cleanPlan),
      sessions: list(x.sessions, SESSIONS_CAP, 'witness sessions', cleanSession),
      wins: list(x.wins, WINS_CAP, 'wins', cleanWin),
      letters: list(x.letters, LETTERS_CAP, 'letters', cleanLetter),
      settings: cleanSettings(x.settings),
    };
    // A link to a brief that no longer exists is dropped; the plan or session is kept.
    const ids = new Set(out.briefs.map((b) => b.id));
    for (const r of out.plans.concat(out.sessions)) if (r.briefId !== undefined && !ids.has(r.briefId)) delete r.briefId;
    return out;
  }
  const hasData = (f) => isObj(f) && ['briefs', 'plans', 'sessions', 'wins', 'letters'].some((k) => Array.isArray(f[k]) && f[k].length > 0);
  const settingsChanged = (f) => isObj(f) && isObj(f.settings) && JSON.stringify(cleanSettingsLoose(f.settings)) !== JSON.stringify(defaultSettings());
  function cleanSettingsLoose(s) { try { return cleanSettings(s); } catch (e) { return s; } }

  // ---- reading ----
  const stateOf = (state) => (state && isObj(state.follow) ? state.follow : defaultState());
  const settingsOf = (state) => Object.assign(defaultSettings(), stateOf(state).settings || {});
  const listOf = (state, k) => { const f = stateOf(state); return Array.isArray(f[k]) ? f[k] : []; };
  const byNew = (a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || String(b.id).localeCompare(String(a.id));
  // Open briefs, the dated ones first (soonest date first), then the newest.
  function openBriefs(state) {
    return listOf(state, 'briefs').filter((b) => b.status === 'open').sort((a, b) => {
      if (a.due && b.due) return a.due.localeCompare(b.due) || byNew(a, b);
      if (a.due) return -1;
      if (b.due) return 1;
      return String(b.createdAt).localeCompare(String(a.createdAt)) || String(a.id).localeCompare(String(b.id));
    });
  }
  const top = (state) => openBriefs(state)[0] || null;
  const briefById = (state, id) => listOf(state, 'briefs').find((b) => b.id === id) || null;
  const plansFor = (state, briefId) => listOf(state, 'plans').filter((p) => p.on && p.briefId === briefId);
  // 'fresh' when the date has passed (the kind reset prompt), 'today', 'soon' (within 3 days), or ''.
  function dueState(b, today) {
    if (!b || b.status !== 'open' || !b.due) return '';
    const d = daysBetween(b.due, day(today));
    return d < 0 ? 'fresh' : d === 0 ? 'today' : d <= 3 ? 'soon' : '';
  }
  function fill(line, vals) {
    let ok = true;
    const out = line.replace(/\{(\w+)\}/g, (m, k) => { const v = vals[k]; if (!v) { ok = false; return ''; } return v; });
    return ok ? out : null;
  }
  function pick(lines, vals, seed, date) {
    const ok = lines.map((l) => fill(l, vals)).filter(Boolean);
    if (!ok.length) return '';
    return ok[hash(seed + '|' + date) % ok.length];
  }
  // The coaching line for a brief on a day: the same line all day, a different one most days.
  function coachLine(state, b, today) {
    if (!b) return '';
    const name = settingsOf(state).name, t = day(today);
    const vals = { name, title: b.title, step: b.firstStep ? lcFirst(trimEnd(b.firstStep)) : '' };
    return pick(dueState(b, t) === 'fresh' ? FRESH : COACH, vals, b.id, t);
  }
  const witnessTip = (seed, today) => WITNESS[hash(String(seed || '') + '|' + day(today)) % WITNESS.length];
  // The line to copy for a witness: what you will do and when you will check in. Offered to copy, never sent.
  function witnessLine(state, s) {
    if (!s) return '';
    const mins = s.minutes || DEFAULT_MIN;
    let when = '';
    if (s.at && HM_RE.test(s.at)) {
      const start = Number(s.at.slice(0, 2)) * 60 + Number(s.at.slice(3, 5)), end = (start + mins) % 1440;
      when = ' I will check in at ' + pad2(Math.floor(end / 60)) + ':' + pad2(end % 60) + '.';
    } else when = ' I will check in when the ' + mins + ' minutes are up.';
    return 'I am working on ' + lcFirst(trimEnd(s.task)) + ' for ' + mins + ' minutes.' + when;
  }
  // Days in a row with at least one win, counted back from today (or from yesterday when today has none yet, so the run is not lost
  // before the day is over). Never counts the days without one.
  function streak(state, today) {
    const t = day(today), days = new Set(listOf(state, 'wins').map((w) => w.date));
    let d = days.has(t) ? t : addDays(t, -1), n = 0;
    while (days.has(d) && n < 3660) { n++; d = addDays(d, -1); }
    return n;
  }
  function bestStreak(state) {
    const ds = [...new Set(listOf(state, 'wins').map((w) => w.date))].sort();
    let best = 0, run = 0, prev = '';
    for (const d of ds) { run = prev && daysBetween(d, prev) === 1 ? run + 1 : 1; best = Math.max(best, run); prev = d; }
    return best;
  }
  const winsOn = (state, d) => listOf(state, 'wins').filter((w) => w.date === d).sort(byNew);
  function recentWins(state, n) { return listOf(state, 'wins').slice().sort((a, b) => b.date.localeCompare(a.date) || byNew(a, b)).slice(0, n || 20); }
  function summary(state, today) {
    const t = day(today), wk = weekStart(t), f = stateOf(state);
    const briefs = f.briefs || [], sessions = f.sessions || [], wins = f.wins || [];
    const doneSess = sessions.filter((s) => s.state === 'done' && s.date >= wk && s.date <= t);
    return {
      open: briefs.filter((b) => b.status === 'open').length,
      delivered: briefs.filter((b) => b.status === 'done').length,
      deliveredWeek: briefs.filter((b) => b.status === 'done' && b.doneOn && b.doneOn >= wk && b.doneOn <= t).length,
      winsToday: wins.filter((w) => w.date === t).length,
      winsWeek: wins.filter((w) => w.date >= wk && w.date <= t).length,
      streak: streak(state, t),
      best: bestStreak(state),
      sessionsWeek: doneSess.length,
      minutesWeek: doneSess.reduce((a, s) => a + (s.minutes || 0), 0),
      plansOn: (f.plans || []).filter((p) => p.on).length,
      planned: sessions.filter((s) => s.state === 'planned' && s.date >= t).length,
      letters: (f.letters || []).length,
    };
  }
  const plannedSessions = (state, today) => listOf(state, 'sessions').filter((s) => s.state === 'planned').sort((a, b) => a.date.localeCompare(b.date) || String(a.at || '').localeCompare(String(b.at || '')) || byNew(a, b));
  const doneSessions = (state, n) => listOf(state, 'sessions').filter((s) => s.state === 'done').sort((a, b) => b.date.localeCompare(a.date) || byNew(a, b)).slice(0, n || 20);
  // The pinned line from a letter (the newest pinned one), or null.
  function pinned(state) {
    const xs = listOf(state, 'letters').filter((l) => l.pinned && l.pin).sort(byNew);
    return xs[0] || null;
  }
  // Letters whose read-again date has come (today or earlier), newest date first.
  const rereadDue = (state, today) => listOf(state, 'letters').filter((l) => l.rereadOn && l.rereadOn <= day(today)).sort((a, b) => b.rereadOn.localeCompare(a.rereadOn));

  // ---- writing (each takes the state inside a commit; text the owner types is checked here) ----
  function text(v, max, name, keepLines) {
    const s0 = strip(String(v == null ? '' : v));
    const s = keepLines ? s0.replace(LINE_CTRL, ' ').trim() : s0.replace(CTRL, ' ').replace(/\s+/g, ' ').trim();
    if (s.length > max) fail('The ' + name + ' can be up to ' + max + ' characters.');
    if (L.admin && L.admin.looksSecret(s)) fail(SECRET_MESSAGE);
    return s;
  }
  function own(state) {
    if (!isObj(state.follow)) state.follow = defaultState();
    const f = state.follow;
    for (const k of ['briefs', 'plans', 'sessions', 'wins', 'letters']) if (!Array.isArray(f[k])) f[k] = [];
    if (!isObj(f.settings)) f.settings = defaultSettings();
    return f;
  }
  const newId = () => V().newId();
  function need(f, k, id, what) { const r = f[k].find((x) => x.id === id); if (!r) fail('That ' + what + ' is no longer here.'); return r; }
  function room(f, k, cap, what) { if (f[k].length >= cap) fail('You have reached the limit of ' + cap + ' ' + what + '. Remove some old ones first.'); }
  function optDate(v, name) { if (!given(v)) return ''; if (!isDate(v)) fail('Pick a valid ' + name + '.'); return v; }
  function setOpt(r, k, v) { if (v) r[k] = v; else delete r[k]; }
  function linkBrief(f, v) { if (!given(v)) return ''; if (!f.briefs.some((b) => b.id === v)) fail('That client brief is no longer here.'); return v; }

  // Client briefs
  function briefInput(input) {
    const i = input || {};
    const title = text(i.title, TITLE_MAX, 'deliverable');
    if (!title) fail('Name the deliverable.');
    return { title, why: text(i.why, WHY_MAX, 'why'), firstStep: text(i.firstStep, STEP_MAX, 'first step'), doneLooks: text(i.doneLooks, DONE_MAX, 'what done looks like'), due: optDate(i.due, 'due date') };
  }
  function addBrief(state, input) {
    const f = own(state), v = briefInput(input);
    room(f, 'briefs', BRIEFS_CAP, 'client briefs');
    const t = stamp(), b = { id: newId(), title: v.title, status: 'open', createdAt: t, updatedAt: t };
    for (const k of ['why', 'firstStep', 'doneLooks', 'due']) setOpt(b, k, v[k]);
    f.briefs.push(b);
    return b;
  }
  function editBrief(state, id, input) {
    const f = own(state), b = need(f, 'briefs', id, 'client brief'), v = briefInput(input);
    b.title = v.title;
    for (const k of ['why', 'firstStep', 'doneLooks', 'due']) setOpt(b, k, v[k]);
    b.updatedAt = stamp();
    return b;
  }
  // status 'done' marks it delivered (and, with opts.win, logs a win); 'parked' sets it aside; 'open' brings it back.
  function setBriefStatus(state, id, status, today, opts) {
    const f = own(state), b = need(f, 'briefs', id, 'client brief');
    if (!STATUSES.includes(status)) fail('Unknown status.');
    b.status = status;
    if (status === 'done') b.doneOn = day(today); else delete b.doneOn;
    b.updatedAt = stamp();
    if (status === 'done' && opts && opts.win) autoWin(state, { date: day(today), text: 'Delivered: ' + b.title, kind: 'brief' });
    return b;
  }
  // A fresh date (the kind reset): the old date is replaced, nothing records that it moved.
  function redate(state, id, due) {
    const f = own(state), b = need(f, 'briefs', id, 'client brief'), d = optDate(due, 'new date');
    setOpt(b, 'due', d);
    b.updatedAt = stamp();
    return b;
  }

  // If-then plans
  function planInput(f, input) {
    const i = input || {};
    const when = text(i.when, WHEN_MAX, 'when part'), then = text(i.then, THEN_MAX, 'then part');
    if (!when) fail('Fill in the When part, for example: when I sit down with my first coffee.');
    if (!then) fail('Fill in the Then part, for example: I will open the deck and write one slide title.');
    const obstacle = text(i.obstacle, WHEN_MAX, 'obstacle'), ifObstacle = text(i.ifObstacle, THEN_MAX, 'plan for the obstacle');
    if (ifObstacle && !obstacle) fail('Name the obstacle that plan is for.');
    return { when, then, obstacle, ifObstacle, briefId: linkBrief(f, i.briefId) };
  }
  function addPlan(state, input) {
    const f = own(state), v = planInput(f, input);
    room(f, 'plans', PLANS_CAP, 'if-then plans');
    const t = stamp(), p = { id: newId(), when: v.when, then: v.then, on: true, uses: 0, createdAt: t, updatedAt: t };
    for (const k of ['obstacle', 'ifObstacle', 'briefId']) setOpt(p, k, v[k]);
    f.plans.push(p);
    return p;
  }
  function editPlan(state, id, input) {
    const f = own(state), p = need(f, 'plans', id, 'if-then plan'), v = planInput(f, input);
    p.when = v.when; p.then = v.then;
    for (const k of ['obstacle', 'ifObstacle', 'briefId']) setOpt(p, k, v[k]);
    p.updatedAt = stamp();
    return p;
  }
  function setPlanOn(state, id, on) { const p = need(own(state), 'plans', id, 'if-then plan'); p.on = !!on; p.updatedAt = stamp(); return p; }
  // "Did it": counts the plan's successes only (opts.win logs a win too).
  function usedPlan(state, id, today, opts) {
    const p = need(own(state), 'plans', id, 'if-then plan');
    p.uses = (p.uses || 0) + 1; p.lastUsed = day(today); p.updatedAt = stamp();
    if (opts && opts.win) autoWin(state, { date: day(today), text: 'Followed my plan: ' + lcFirst(trimEnd(p.then)), kind: 'plan' });
    return p;
  }
  const planLine = (p) => (p ? 'When ' + lcFirst(trimEnd(p.when)) + ', then ' + lcFirst(trimEnd(p.then)) + '.' : '');
  const obstacleLine = (p) => (p && p.obstacle && p.ifObstacle ? 'If ' + lcFirst(trimEnd(p.obstacle)) + ', then ' + lcFirst(trimEnd(p.ifObstacle)) + '.' : '');

  // Witness sessions
  function sessionInput(f, input, today) {
    const i = input || {};
    const task = text(i.task, TASK_MAX, 'task');
    if (!task) fail('Name the one task for the session.');
    const how = HOWS.includes(i.how) ? i.how : 'solo';
    const date = given(i.date) ? optDate(i.date, 'date') : day(today);
    let at = '';
    if (given(i.at)) { if (typeof i.at !== 'string' || !HM_RE.test(i.at)) fail('Pick a valid start time.'); at = i.at; }
    const m = Number(i.minutes === undefined || i.minutes === '' ? settingsOfF(f).minutes : i.minutes);
    if (!Number.isInteger(m) || m < 5 || m > MIN_MAX) fail('A session runs 5 to ' + MIN_MAX + ' minutes.');
    return { task, withWhom: text(i.withWhom, WHO_MAX, 'witness name'), how, date, at, minutes: m, briefId: linkBrief(f, i.briefId) };
  }
  const settingsOfF = (f) => Object.assign(defaultSettings(), f.settings || {});
  function planSession(state, input, today) {
    const f = own(state), v = sessionInput(f, input, today);
    room(f, 'sessions', SESSIONS_CAP, 'sessions');
    const t = stamp(), s = { id: newId(), task: v.task, how: v.how, date: v.date, minutes: v.minutes, state: 'planned', createdAt: t, updatedAt: t };
    for (const k of ['withWhom', 'at', 'briefId']) setOpt(s, k, v[k]);
    f.sessions.push(s);
    return s;
  }
  // Marks a session done. finished says whether the one task got finished; either way the session counts (showing up is the win).
  function doneSession(state, id, finished, today, opts) {
    const s = need(own(state), 'sessions', id, 'session');
    s.state = 'done'; s.finished = !!finished; s.updatedAt = stamp();
    if (!isDate(s.date) || s.date > day(today)) s.date = day(today);
    if (opts && opts.win) autoWin(state, { date: day(today), text: (finished ? 'Finished: ' : 'Showed up for: ') + lcFirst(trimEnd(s.task)), kind: 'session' });
    return s;
  }
  // A session done just now, in one step (no plan first).
  function logSession(state, input, finished, today, opts) {
    const s = planSession(state, input, today);
    return doneSession(state, s.id, finished, today, opts);
  }

  // Wins
  function addWin(state, input) {
    const f = own(state), i = input || {};
    const t0 = text(i.text, WIN_MAX, 'win');
    if (!t0) fail('Write the win in a few words. Small ones count.');
    room(f, 'wins', WINS_CAP, 'wins');
    const t = stamp(), w = { id: newId(), date: given(i.date) ? optDate(i.date, 'date') : localToday(), text: t0, kind: WIN_KINDS.includes(i.kind) ? i.kind : 'win', createdAt: t, updatedAt: t };
    f.wins.push(w);
    return w;
  }
  // The win that Delivered, Did it and a finished session add by themselves: when the log is full it is left out,
  // so the action itself still goes through.
  function autoWin(state, input) { return own(state).wins.length >= WINS_CAP ? null : addWin(state, input); }
  function editWin(state, id, input) {
    const f = own(state), w = need(f, 'wins', id, 'win'), i = input || {};
    const t0 = text(i.text, WIN_MAX, 'win');
    if (!t0) fail('Write the win in a few words. Small ones count.');
    w.text = t0;
    if (given(i.date)) w.date = optDate(i.date, 'date');
    w.updatedAt = stamp();
    return w;
  }

  // Letters
  function letterInput(input) {
    const i = input || {};
    const years = Number(i.years);
    if (!YEARS.includes(years)) fail('Pick 1, 5, 10 or 20 years.');
    const body = text(i.text, LETTER_MAX, 'letter', true);
    if (!body) fail('Write the letter first. A few lines is plenty.');
    return { years, text: body, pin: text(i.pin, PIN_MAX, 'pinned line'), rereadOn: optDate(i.rereadOn, 'reread date') };
  }
  function addLetter(state, input, today) {
    const f = own(state), v = letterInput(input), i = input || {};
    room(f, 'letters', LETTERS_CAP, 'letters');
    const t = stamp(), l = { id: newId(), years: v.years, written: day(today), text: v.text, pinned: false, createdAt: t, updatedAt: t };
    setOpt(l, 'pin', v.pin); setOpt(l, 'rereadOn', v.rereadOn);
    f.letters.push(l);
    if (i.pinned && l.pin) pinLetter(state, l.id, true);
    return l;
  }
  function editLetter(state, id, input) {
    const f = own(state), l = need(f, 'letters', id, 'letter'), v = letterInput(input);
    l.years = v.years; l.text = v.text;
    setOpt(l, 'pin', v.pin); setOpt(l, 'rereadOn', v.rereadOn);
    if (!l.pin) l.pinned = false;
    l.updatedAt = stamp();
    return l;
  }
  // Marks a letter read: its reread date is cleared, so it stops opening by itself.
  function readLetter(state, id) {
    const l = need(own(state), 'letters', id, 'letter');
    if (l.rereadOn) { delete l.rereadOn; l.updatedAt = stamp(); }
    return l;
  }
  // Pins one letter's line on the Overview (the others are unpinned), or unpins it.
  function pinLetter(state, id, on) {
    const f = own(state), l = need(f, 'letters', id, 'letter');
    if (on && !l.pin) fail('Add a one-line promise to pin first.');
    const t = stamp();
    if (on) for (const x of f.letters) if (x.id !== id && x.pinned) { x.pinned = false; x.updatedAt = t; }
    l.pinned = !!on; l.updatedAt = t;
    return l;
  }

  // Any record, by list
  const LISTS = Object.freeze({ briefs: 'client brief', plans: 'if-then plan', sessions: 'session', wins: 'win', letters: 'letter' });
  function remove(state, list, id) {
    if (!Object.prototype.hasOwnProperty.call(LISTS, list)) fail('Unknown list.');
    const f = own(state);
    need(f, list, id, LISTS[list]);
    f[list] = f[list].filter((x) => x.id !== id);
    if (list === 'briefs') { const t = stamp(); for (const r of f.plans.concat(f.sessions)) if (r.briefId === id) { delete r.briefId; r.updatedAt = t; } }
  }
  function setSettings(state, input) {
    const f = own(state), i = input || {}, cur = settingsOfF(f), next = Object.assign({}, cur);
    if (i.name !== undefined) { const n = text(i.name, NAME_MAX, 'name'); next.name = n || defaultSettings().name; }
    if (i.coLink !== undefined) {
      const s = text(i.coLink, LINK_MAX, 'co-working link');
      if (s) { let u; try { u = new URL(s); } catch (e) { fail('Enter a full web address that starts with https://'); } if (u.protocol !== 'https:' || u.username || u.password) fail('Enter a full web address that starts with https://'); if (u.href.length > LINK_MAX) fail('That link is too long. Use one under ' + LINK_MAX + ' characters.'); next.coLink = u.href; } else next.coLink = '';
    }
    if (i.showPin !== undefined) next.showPin = !!i.showPin;
    if (i.minutes !== undefined) { const m = Number(i.minutes); if (!Number.isInteger(m) || m < 5 || m > MIN_MAX) fail('A session runs 5 to ' + MIN_MAX + ' minutes.'); next.minutes = m; }
    f.settings = next;
    return next;
  }

  // ---- for due-date alerts (reminders.js), off unless the owner turns the area on ----
  const dated = (state) => openBriefs(state).filter((b) => b.due).map((b) => ({ id: b.id, title: b.title, date: b.due }));
  // ---- for search (search.js): titles only ----
  function searchable(state) {
    const out = [];
    for (const b of listOf(state, 'briefs')) out.push({ kind: 'brief', id: b.id, title: b.title, text: [b.why, b.firstStep, b.doneLooks].filter(Boolean).join(' ') });
    for (const p of listOf(state, 'plans')) out.push({ kind: 'plan', id: p.id, title: planLine(p), text: obstacleLine(p) });
    for (const w of listOf(state, 'wins')) out.push({ kind: 'win', id: w.id, title: w.text, text: w.date });
    return out;
  }

  L.follow = {
    BRIEFS_CAP, PLANS_CAP, SESSIONS_CAP, WINS_CAP, LETTERS_CAP, TITLE_MAX, WHY_MAX, STEP_MAX, DONE_MAX, WHEN_MAX, THEN_MAX, TASK_MAX, WHO_MAX, WIN_MAX, LETTER_MAX, PIN_MAX, NAME_MAX, LINK_MAX,
    STATUSES, HOWS, HOW_LABEL, SESSION_STATES, WIN_KINDS, YEARS, MINUTES, DEFAULT_MIN, BANNED, COACH, FRESH, WITNESS, LETTER_PROMPTS, LISTS,
    defaultState, defaultSettings, clean, cleanSettings, hasData, settingsChanged, stateOf, settingsOf,
    openBriefs, top, briefById, plansFor, dueState, coachLine, witnessTip, witnessLine, planLine, obstacleLine, streak, bestStreak, winsOn, recentWins, summary,
    plannedSessions, doneSessions, pinned, rereadDue, weekStart,
    addBrief, editBrief, setBriefStatus, redate, addPlan, editPlan, setPlanOn, usedPlan, planSession, doneSession, logSession, addWin, editWin,
    addLetter, editLetter, pinLetter, readLetter, remove, setSettings, dated, searchable,
  };
})();
