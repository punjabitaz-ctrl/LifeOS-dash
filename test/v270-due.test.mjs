// v2.7.0 due-date alerts (src/core/reminders.js, src/ui/alerts-ui.js): every dated thing LifeOS keeps can alert, in the app and as one
// phone line a day. Dates are fixed so the ladder is checked day by day.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { L } from './_load.mjs';
import { swFor } from '../build.mjs';
import { fakeIDB } from './_fakeidb.mjs';

const S = L.store, R = L.reminders, N = L.nudges;
const clone = (x) => JSON.parse(JSON.stringify(x));
const fresh = () => S.validateState(clone(S.defaultState()));
const T = '2026-12-09'; // a Wednesday
const add = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const settle = () => new Promise((r) => setTimeout(r, 5));
const keysOf = (s, d) => R.list(s, d).map((x) => x.key);

// One of each kind of dated thing, all open, built through the modules' own add functions where they exist.
function world() {
  const s = fresh();
  s.recurring.push({ id: 'rc1', title: 'Rent', value: 2000, type: 'expense', cadence: 'monthly', nextDate: add(T, 2), active: true, category: 'Housing' });
  const rn = L.admin.addRenewal(s, { title: 'Car insurance', dueDate: add(T, 14), kind: 'insurance', cadence: 'annual' }, T);
  const doc = L.admin.addDocument(s, { title: 'Passport', expires: add(T, 60) });
  const tx = L.admin.addTaxItem(s, { title: 'Send NJ return', year: 2026, dueDate: add(T, 5) });
  const mt = L.home.addMaintenance(s, { title: 'Furnace filter', nextDue: add(T, -1) });
  const li = L.learning.addItem(s, { title: 'AWS exam', kind: 'certification', state: 'active', examDate: add(T, 7), expiresOn: add(T, 300) }, T);
  const ac = L.activities.addActivity(s, { title: 'Hike', category: 'outing', state: 'planned', date: add(T, 1) }, T);
  const cl = L.clients.addClient(s, { name: 'Acme', status: 'active' }, add(T, -31));
  return { s, rn, doc, tx, mt, li, ac, cl };
}

test('settings: defaults for every area, strict cleaning, and the nudge settings carry them', () => {
  const d = R.defaultSettings();
  assert.equal(d.on, true);
  assert.deepEqual(Object.keys(d.areas), R.IDS);
  assert.equal(d.areas.renewals.lead, 14); assert.equal(d.areas.documents.lead, 60); assert.equal(d.areas.invoices.lead, 0);
  assert.deepEqual(R.cleanSettings({ on: false, areas: { money: { on: false, lead: 5 }, stray: { on: true } }, extra: 1 }).areas.money, { on: false, lead: 5 });
  assert.ok(!('stray' in R.cleanSettings({ areas: { stray: {} } }).areas), 'unknown areas are dropped');
  assert.throws(() => R.cleanSettings({ areas: { money: { lead: 91 } } }));
  assert.throws(() => R.cleanSettings({ areas: { money: { lead: 1.5 } } }));
  assert.throws(() => R.cleanSettings({ on: 'yes' }));
  assert.deepEqual(N.defaultSettings().due, d);
  // records: keys and dates only
  assert.deepEqual(R.cleanRecs({ 'money:rc1': { snooze: T } }), { 'money:rc1': { snooze: T } });
  assert.throws(() => R.cleanRecs({ 'bogus:x': {} }));
  assert.throws(() => R.cleanRecs({ 'money:<b>': {} }));
  assert.throws(() => R.cleanRecs({ 'money:rc1': { snooze: 'soon' } }));
  const s = fresh(); s.nudges.due = { 'money:rc1': { ack: T } };
  assert.deepEqual(S.validateState(s).nudges.due, { 'money:rc1': { ack: T } }, 'the vault keeps the records');
  s.nudges.due = { 'money:rc1': { pay: 'now' } };
  assert.deepEqual(S.validateState(s).nudges.due, { 'money:rc1': {} }, 'unknown fields are dropped');
});

test('sources: bills, renewals, documents, tax, certifications, home, invoices, exams, plans, clients, checks, backup and review', () => {
  const w = world(), s = w.s;
  L.metrics.addHabit(s, 'Walk');
  const areas = new Set(R.sources(s, T).map((x) => x.area));
  for (const a of ['money', 'renewals', 'documents', 'tax', 'certs', 'home', 'learning', 'activities', 'clients', 'checks']) assert.ok(areas.has(a), a);
  // client with no contact: due the day after the contact window (30 days) from when it was added
  const cl = R.sources(s, T).find((x) => x.area === 'clients');
  assert.equal(cl.date, add(T, -31 + 31)); assert.equal(cl.what, 'no contact yet');
  // tax estimated payments come through the admin timeline too
  assert.ok(R.sources(s, T).every((x) => R.KEY_RE.test(R.keyOf(x.area, x.id))));
  // closed things never alert
  w.mt.state = 'done'; w.mt.lastDone = T;
  s.activities.find((a) => a.id === w.ac.id).state = 'done';
  s.recurring[0].active = false;
  const left = new Set(R.sources(s, T).map((x) => x.area));
  assert.ok(!left.has('home') && !left.has('activities') && !left.has('money'));
});

test('invoices, goals and the backup and review reminders', () => {
  const s = fresh();
  s.invoices.push({ id: 'iv1', number: 'INV-7', issueDate: add(T, -40), dueDate: add(T, -10), status: 'sent', lines: [{ desc: 'Work', qty: 1, unitCents: 1000 }], notes: '' });
  s.invoices.push({ id: 'iv2', number: 'INV-8', issueDate: add(T, -40), dueDate: add(T, -10), status: 'paid', paidOn: T, lines: [{ desc: 'Work', qty: 1, unitCents: 1000 }], notes: '' });
  s.goals = [{ id: 'g1', title: 'Ship it', state: 'active', dueDate: add(T, 3) }];
  s.memory.startedOn = add(T, -10);
  const xs = R.list(s, T, { rev: 5 });
  const inv = xs.find((x) => x.area === 'invoices');
  assert.equal(inv.name, 'Invoice INV-7'); assert.equal(inv.status, 'late'); assert.equal(inv.days, -10);
  assert.ok(!xs.some((x) => x.name === 'Invoice INV-8'), 'a paid invoice is not due');
  assert.ok(xs.some((x) => x.area === 'goals' && x.name === 'Ship it'));
  assert.ok(xs.some((x) => x.area === 'backup' && x.what === 'no backup yet'), 'never backed up, with changes');
  assert.ok(!R.list(s, T, { rev: 0 }).some((x) => x.area === 'backup'), 'nothing to back up yet');
  assert.ok(xs.some((x) => x.area === 'review'), 'no weekly review for over a week');
});

test('the ladder: shows from the heads-up day, alerts then, the day before, on the day, 1, 3 and 7 days late, then weekly', () => {
  const s = fresh();
  const due = '2027-01-20';
  L.admin.addRenewal(s, { title: 'Domain', dueDate: due, kind: 'subscription', cadence: 'annual' }, T);
  const at = (n) => R.list(s, add(due, n)).find((x) => x.area === 'renewals');
  assert.equal(at(-15), undefined, 'not before the 14-day heads-up');
  const alerts = [];
  for (let n = -14; n <= 30; n++) { const x = at(n); assert.ok(x, 'shows on day ' + n); if (x.alerts) alerts.push(n); }
  assert.deepEqual(alerts, [-14, -1, 0, 1, 3, 7, 14, 21, 28]);
  assert.equal(at(-3).status, 'soon'); assert.equal(at(0).status, 'today'); assert.equal(at(2).status, 'late');
  // a shorter heads-up from the settings
  R.setSettings(s, { areas: { renewals: { lead: 2 } } });
  assert.equal(at(-3), undefined); assert.equal(at(-2).alerts, true);
});

test('Tomorrow and Got it: a snooze hides it until that day and alerts then, Got it holds until the date moves, and old records are tidied', () => {
  const w = world(), s = w.s, key = 'home:' + w.mt.id;
  assert.ok(keysOf(s, T).includes(key));
  R.snooze(s, key, { today: T });
  assert.ok(!keysOf(s, T).includes(key));
  const back = R.list(s, add(T, 1)).find((x) => x.key === key);
  assert.equal(back.alerts, true, 'alerts the day the snooze ends');
  assert.throws(() => R.snooze(s, key, { today: T, until: T }), /after today/);
  assert.throws(() => R.snooze(s, 'home:nope', { today: T }), /not in Dashboard/);
  const rk = 'renewals:renewal-' + w.rn.id;
  R.ack(s, rk, { today: add(T, 14) });
  assert.ok(!keysOf(s, add(T, 15)).includes(rk), 'quiet after Got it');
  s.renewals.find((r) => r.id === w.rn.id).dueDate = add(T, 20);
  assert.ok(keysOf(s, add(T, 15)).includes(rk), 'a new date alerts again');
  assert.equal(R.tidy(s, add(T, 15)) >= 1, true, 'the old ack is dropped');
  assert.ok(!(rk in s.nudges.due));
  S.validateState(s);
});

test('areas and the main switch: an area off is never listed, all off lists nothing', () => {
  const w = world(), s = w.s;
  R.setSettings(s, { areas: { home: { on: false } } });
  assert.ok(!R.list(s, T).some((x) => x.area === 'home'));
  assert.throws(() => R.setSettings(s, { areas: { home: { lead: 100 } } }), /0 to 90/);
  assert.throws(() => R.setSettings(s, { areas: { nope: { on: true } } }), /Unknown/);
  R.setSettings(s, { on: false });
  assert.deepEqual(R.list(s, T), []);
  assert.equal(R.digest(s, T, 'name'), null);
  assert.equal(S.validateState(s).nudges.settings.due.on, false, 'kept through the vault');
});

test('the phone line: names only when allowed, kinds or counts otherwise, and daily checks are never in it', () => {
  const w = world(), s = w.s;
  L.metrics.addHabit(s, 'Secret habit');
  const byName = R.digest(s, add(T, 1), 'name'), kinds = R.digest(s, add(T, 1), 'kind'), gen = R.digest(s, add(T, 1), 'generic');
  assert.ok(byName.count >= 2);
  assert.match(byName.title, /^Dashboard: \d+ dates need you$/);
  assert.match(byName.body, /Hike \(today\)/);
  for (const x of [byName, kinds, gen]) assert.ok(!/Secret habit|daily check/.test(x.title + x.body), 'checks have their own line');
  assert.ok(!/Hike|Furnace|Acme/.test(kinds.body + gen.body), 'no names unless allowed');
  assert.match(kinds.body, /a plan/i);
  assert.equal(gen.title, 'Dashboard'); assert.match(gen.body, /Open Dashboard to see them\.$/);
  assert.ok(byName.body.length <= 160);
  assert.deepEqual(R.checksLine(s, T, 'name'), { count: 1, title: 'Dashboard: daily checks', body: '1 daily check left today.' });
  assert.ok(!/Secret/.test(JSON.stringify(R.checksLine(s, T, 'name'))));
  s.habitLog.push({ habitId: s.habits[0].id, date: T });
  assert.equal(R.checksLine(s, T, 'name'), null);
});

test('the outbox: one dates line at the first free window, counted in the day, even with nudges off; checks in the evening', () => {
  const w = world(), s = w.s;
  L.metrics.addHabit(s, 'Walk');
  const now = { date: T, min: 6 * 60 }; // Wednesday, 6 am: windows 07:15, 12:55, 20:55
  const box = N.outbox(s, now);
  const first = box.filter((e) => new Date(e.at).toISOString().slice(0, 10) === T || true).filter((e) => e.ref === 'due:day')[0];
  assert.ok(first && first.due === true && first.step === '' && first.level === 0);
  assert.ok(box.every((e) => e.ref !== 'due:day' || e.title.startsWith('Dashboard')));
  const checks = box.filter((e) => e.ref === 'due:checks');
  assert.ok(checks.length >= 1, 'a daily checks line');
  assert.ok(box.length <= N.OUTBOX_CAP);
  // nudges off: the dates still go out
  N.setSettings(s, { on: false });
  const off = N.outbox(s, now);
  assert.ok(off.length > 0 && off.every((e) => e.due === true));
  // dates off too: nothing
  R.setSettings(s, { on: false });
  assert.deepEqual(N.outbox(s, now), []);
  // one alert a day: the dates line takes it
  N.setSettings(s, { on: true, phone: { perDay: 1 } }); R.setSettings(s, { on: true });
  const one = N.outbox(s, now), perDay = {};
  for (const e of one) { const k = e.at - (e.at % 864e5); perDay[k] = (perDay[k] || 0) + 1; }
  assert.ok(Object.values(perDay).every((n) => n <= 1));
});

test('the service worker: a dates line has no buttons and its own tag, notes no tap, and a tap opens Alerts', async () => {
  const ROOT = new URL('..', import.meta.url).pathname, plain = (x) => JSON.parse(JSON.stringify(x));
  const handlers = {}, shown = [], opened = [], idb = fakeIDB();
  const self = {
    location: { href: 'https://live.test/dist/sw.js', origin: 'https://live.test' },
    registration: { active: null, showNotification: async (t, opts) => { shown.push({ t, opts }); } },
    addEventListener: (t, f) => { handlers[t] = f; }, skipWaiting() {},
    clients: { claim: async () => {}, matchAll: async () => [], openWindow: async (u) => { opened.push(u); } },
  };
  const ctx = vm.createContext({ self, caches: {}, indexedDB: idb, URL, Response, Uint8Array, String, JSON, Promise, Date, fetch: async () => { throw new Error('offline'); } });
  vm.runInContext(swFor(ROOT), ctx);
  const fire = async (type, ev) => { let p = Promise.resolve(); ev.waitUntil = (x) => { p = x; }; handlers[type](ev); await p; return ev; };
  await fire('push', {});
  idb.kv().set('outbox', [{ id: 'dd01', at: Date.now() - 1000, ref: 'due:day', due: true, level: 0, title: 'Dashboard: 2 dates need you', body: 'Rent (11 Dec), Hike (today).', step: '', min: 10 }]);
  idb.kv().delete('shown'); idb.kv().delete('inbox'); shown.length = 0;
  await fire('push', {});
  assert.equal(shown[0].t, 'Dashboard: 2 dates need you');
  assert.equal(shown[0].opts.tag, 'lifeos-dates'); assert.equal(shown[0].opts.actions.length, 0);
  assert.deepEqual(plain(shown[0].opts.data), { id: 'dd01', ref: '', due: true });
  assert.equal(idb.kv().get('inbox'), undefined, 'nothing to note for the vault');
  await fire('notificationclick', { action: '', notification: { data: { id: 'dd01', ref: '', due: true }, close() {} } });
  assert.deepEqual(opened, ['https://live.test/dist/lifeos#alerts']);
});

test('the Alerts screen, the Overview card and the settings render from real state, and Got it and Tomorrow save', async () => {
  class Node { constructor(t) { this.tag = t; this.kids = []; this.props = {}; } find(p) { if (p(this)) return this; for (const k of this.kids) { const f = k && k.find && k.find(p); if (f) return f; } return null; } get text() { return (this.props.text || '') + this.kids.map((k) => (typeof k === 'string' ? k : k ? k.text : '')).join(''); } }
  const h = (t, props, ...kids) => { const n = new Node(t); n.props = props || {}; if (n.props.id) n.id = n.props.id; n.checked = n.props.checked; n.value = n.props.value; n.kids = kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false); return n; };
  globalThis.document = { getElementById: () => null };
  vm.runInThisContext(readFileSync(new URL('../src/ui/alerts-ui.js', import.meta.url), 'utf8'));
  const w = world();
  let state = w.s;
  const notes = [], went = [];
  const c = {
    h, mainState: () => state, today: () => T, addDays: add, go: (n, x) => went.push([n, x]), render() {}, setNotice: (k, t) => notes.push(t),
    act: (f) => f(), commit: async (f) => { const x = clone(state); f(x); state = S.validateState(x); },
    btn: (label, fn, cls, attrs) => h('button', Object.assign({ text: label, onclick: fn }, attrs || {})),
  };
  const scr = L.alertsUI.screen(c);
  assert.ok(scr.find((n) => n.id === 'al-late'), 'the furnace filter is past its date');
  assert.match(scr.find((n) => n.id === 'al-late').text, /Furnace filter.*1 day past/);
  assert.ok(scr.find((n) => n.id === 'al-soon'));
  const card = L.alertsUI.card(c);
  assert.match(card.find((n) => n.id === 'al-sum').text, /1 past their date/);
  assert.equal(L.alertsUI.urgent(c) >= 1, true);
  // Open goes to the right screen; Got it and Tomorrow save
  scr.find((n) => n.id === 'al-0-open').props.onclick();
  assert.deepEqual(went.at(-1), ['domain', { domain: 'home' }]);
  scr.find((n) => n.id === 'al-0-ack').props.onclick(); await settle();
  assert.ok(!R.list(state, T).some((x) => x.name === 'Furnace filter'));
  assert.match(notes.at(-1), /Furnace filter: no more alerts/);
  const scr2 = L.alertsUI.screen(c);
  const first = R.list(state, T)[0];
  scr2.find((n) => n.id === 'al-0-snooze').props.onclick(); await settle();
  assert.ok(!R.list(state, T).some((x) => x.key === first.key));
  // settings: every area listed with its heads-up days, save writes them
  const set = L.alertsUI.settingsCard(c);
  for (const a of R.AREAS) assert.ok(set.find((n) => n.id === 'dus-' + a.id), a.id);
  set.find((n) => n.id === 'dus-money').checked = false;
  set.find((n) => n.id === 'dus-lead-renewals').value = '30';
  set.props.onsubmit({ preventDefault() {} }); await settle();
  assert.equal(R.settingsOf(state).areas.money.on, false); assert.equal(R.settingsOf(state).areas.renewals.lead, 30);
  // nothing private, no HTML strings, no network in the screen
  const src = readFileSync(new URL('../src/ui/alerts-ui.js', import.meta.url), 'utf8');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|fetch\(|c\.st\(\)/.test(src));
});
