// v2.10.0: Follow-through (client briefs, if-then plans, witness sessions, wins, letters to future you). Core rules, the schema 28
// migration and downgrade guard, merge sync, the opt-in alerts area, search, the Overview layout lift, and the screens rendered in a
// minimal stand-in DOM.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { L, PASS, memAdapter } from './_load.mjs';
import { fastKeys, realKeys } from './_archive.mjs';

const view = (k) => new Proxy({}, { get: (_, p) => L[k][p] });
const S = view('store'), O = view('ops'), F = view('follow'), P = view('priv'), M = view('merge'), R = view('reminders'), Y = view('layout'), N = view('nav');
const clone = (x) => JSON.parse(JSON.stringify(x));
const fresh = () => S.validateState(S.defaultState());
const D0 = '2026-12-10';
const test = nodeTest;

test('schema 28: a new vault has an empty Follow-through block with the default settings', () => {
  const s = fresh();
  assert.equal(s.schema, 28);
  assert.deepEqual(s.follow, { briefs: [], plans: [], sessions: [], wins: [], letters: [], settings: { name: 'Taz', coLink: '', showPin: true, minutes: 25 } });
});

test('an older vault (schema 27) opens with empty Follow-through data and nothing else changes', () => {
  const s = clone(fresh()); s.schema = 27; delete s.follow;
  const v = S.validateState(s);
  assert.equal(v.schema, 28);
  assert.deepEqual(v.follow, F.defaultState());
  // a schema 27 file that somehow carries a follow block ignores it (it cannot be trusted to the newer rules)
  const t = clone(fresh()); t.schema = 27; t.follow = { briefs: 'junk' };
  assert.deepEqual(S.validateState(t).follow, F.defaultState());
});

test('a newer schema (29) is refused, so this version never drops newer data', () => {
  const s = clone(fresh()); s.schema = 29;
  assert.throws(() => S.validateState(s), /unsupported schema/);
});

test('client brief: add, edit, deliver with a win, park, bring back; the top brief is the soonest dated one', () => {
  const s = fresh();
  const a = F.addBrief(s, { title: 'Ship the AYiN case study', firstStep: 'Open the draft', due: '2026-12-20' });
  const b = F.addBrief(s, { title: 'Draft the robotics GTM post', due: '2026-12-12', why: 'Thought leadership', doneLooks: 'Posted' });
  F.addBrief(s, { title: 'Update the pitch deck' });
  assert.equal(F.top(s).id, b.id);
  assert.deepEqual(F.openBriefs(s).map((x) => x.title), ['Draft the robotics GTM post', 'Ship the AYiN case study', 'Update the pitch deck']);
  F.editBrief(s, a.id, { title: 'Ship the case study', firstStep: '', due: '' });
  assert.equal(a.title, 'Ship the case study'); assert.equal(a.firstStep, undefined); assert.equal(a.due, undefined);
  F.setBriefStatus(s, b.id, 'done', D0, { win: true });
  assert.equal(b.status, 'done'); assert.equal(b.doneOn, D0);
  assert.deepEqual(s.follow.wins.map((w) => [w.text, w.kind, w.date]), [['Delivered: Draft the robotics GTM post', 'brief', D0]]);
  F.setBriefStatus(s, a.id, 'parked', D0);
  assert.equal(F.top(s).title, 'Update the pitch deck');
  F.setBriefStatus(s, a.id, 'open', D0);
  assert.equal(a.doneOn, undefined);
  assert.throws(() => F.addBrief(s, { title: '  ' }), /Name the deliverable/);
  assert.throws(() => F.addBrief(s, { title: 'x', due: '2026-02-30' }), /valid due date/);
  assert.throws(() => F.addBrief(s, { title: 'Card 4111 1111 1111 1111' }), /ID number or a card number/);
  const v = S.validateState(clone(s));
  assert.equal(v.follow.briefs.length, 3);
});

test('coaching line: third person with the owner\u2019s name, the same all day; a passed date gets a forgiving reset line and no count', () => {
  const s = fresh();
  const b = F.addBrief(s, { title: 'Ship the deck', firstStep: 'Open the file', due: '2026-12-20' });
  const l1 = F.coachLine(s, b, D0);
  assert.equal(F.coachLine(s, b, D0), l1, 'stable within a day');
  assert.ok(F.COACH.some((x) => x.replace(/\{\w+\}/g, '').split(' ').length > 3));
  const lines = new Set(); for (let i = 1; i <= 19; i++) lines.add(F.coachLine(s, b, '2026-12-' + String(i).padStart(2, '0')));
  assert.ok(lines.size >= 4, 'varies across days');
  assert.ok([...lines].every((x) => !/\{|\}/.test(x)));
  F.setSettings(s, { name: 'T' });
  assert.ok([...Array(19).keys()].some((i) => /\bT\b/.test(F.coachLine(s, b, '2026-12-' + String(i + 1).padStart(2, '0')))), 'uses the client name');
  const late = F.coachLine(s, b, '2026-12-25');
  assert.ok(F.FRESH.map((x) => x.split('{')[0]).some((p) => late.startsWith(p)), late);
  assert.ok(!/\d+ days?/.test(late), 'no count of missed days');
  assert.equal(F.dueState(b, '2026-12-25'), 'fresh'); assert.equal(F.dueState(b, '2026-12-20'), 'today'); assert.equal(F.dueState(b, '2026-12-18'), 'soon'); assert.equal(F.dueState(b, D0), '');
  F.redate(s, b.id, '2026-12-30');
  assert.equal(b.due, '2026-12-30');
});

test('wording: no banned word, no dash and no tally of misses in any fixed line', () => {
  const lines = [].concat(F.COACH, F.FRESH, F.WITNESS, Object.values(F.LETTER_PROMPTS));
  for (const l of lines) {
    for (const w of F.BANNED) assert.ok(!new RegExp('\\b' + w + '\\b', 'i').test(l), w + ' in: ' + l);
    assert.ok(!/[\u2013\u2014]| - /.test(l), 'dash in: ' + l);
    assert.ok(!/\bmissed\b|\bbehind\b/i.test(l), 'miss tally in: ' + l);
  }
  const ui = readFileSync(new URL('../src/ui/follow-ui.js', import.meta.url), 'utf8');
  // every line of the screen's code, comments left out: no banned word anywhere and no long dash
  const code = ui.split('\n').map((l) => l.replace(/^\s*\/\/.*$/, '')).join('\n');
  for (const w of F.BANNED) assert.ok(!new RegExp('\\b' + w + '\\b', 'i').test(code), w + ' in the screen code');
  assert.ok(!/[\u2013\u2014]/.test(code), 'long dash in the screen code');
  // the add forms here never offer "New items are private": Follow-through lives in the main vault only
  const app = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const ADD_RE = new RegExp(app.match(/var ADD_RE = \/(.+)\/;/)[1]);
  const labels = [...ui.matchAll(/type: 'submit'[^}]*text: '([^']+)'/g)].map((m) => m[1]);
  assert.ok(labels.length >= 7, labels.join());
  for (const t of labels) assert.ok(!ADD_RE.test(t), t + ' would get the private chip');
  for (const w of ['health', 'adhd', 'anxiety', 'diagnos', 'medic', 'therap']) assert.ok(!new RegExp(w, 'i').test(ui), 'neutral wording: ' + w);
});

test('if-then plans: plan and obstacle lines, Did it counts and logs a win, pause, and links to briefs', () => {
  const s = fresh();
  const b = F.addBrief(s, { title: 'Deck' });
  const p = F.addPlan(s, { when: 'I sit down with my first coffee', then: 'I will open the deck', briefId: b.id, obstacle: 'I pick up my phone', ifObstacle: 'I will put it in the other room' });
  assert.equal(F.planLine(p), 'When I sit down with my first coffee, then I will open the deck.');
  assert.equal(F.obstacleLine(p), 'If I pick up my phone, then I will put it in the other room.');
  assert.equal(F.plansFor(s, b.id).length, 1);
  F.usedPlan(s, p.id, D0, { win: true }); F.usedPlan(s, p.id, D0);
  assert.equal(p.uses, 2); assert.equal(p.lastUsed, D0); assert.equal(s.follow.wins.length, 1);
  F.setPlanOn(s, p.id, false);
  assert.equal(F.plansFor(s, b.id).length, 0);
  assert.throws(() => F.addPlan(s, { when: '', then: 'x' }), /When part/);
  assert.throws(() => F.addPlan(s, { when: 'x', then: 'y', ifObstacle: 'z' }), /Name the obstacle/);
  assert.throws(() => F.addPlan(s, { when: 'x', then: 'y', briefId: 'nope' }), /no longer here/);
  // removing the brief unlinks the plan and keeps it
  F.remove(s, 'briefs', b.id);
  assert.equal(s.follow.plans[0].briefId, undefined);
  // a stored plan pointing at a missing brief is kept, the link dropped
  const t = clone(s); t.follow.plans[0].briefId = 'gone';
  assert.equal(S.validateState(t).follow.plans[0].briefId, undefined);
});

test('witness sessions: plan, the check-in line to copy, done (finished or showed up) both count, log in one step', () => {
  const s = fresh();
  const x = F.planSession(s, { task: 'Write slide one', how: 'call', withWhom: 'A friend', at: '13:50', minutes: 25 }, D0);
  assert.equal(x.state, 'planned'); assert.equal(x.date, D0);
  assert.equal(F.witnessLine(s, x), 'I am working on write slide one for 25 minutes. I will check in at 14:15.');
  const y = F.planSession(s, { task: 'AYiN proposal', minutes: 45 }, D0);
  assert.equal(F.witnessLine(s, y), 'I am working on AYiN proposal for 45 minutes. I will check in when the 45 minutes are up.');
  F.doneSession(s, x.id, false, D0, { win: true });
  assert.equal(x.state, 'done'); assert.equal(x.finished, false);
  assert.equal(s.follow.wins[0].text, 'Showed up for: write slide one');
  F.logSession(s, { task: 'Inbox zero' }, true, D0, { win: true });
  const sum = F.summary(s, D0);
  assert.equal(sum.sessionsWeek, 2); assert.equal(sum.minutesWeek, 50); assert.equal(sum.planned, 1);
  assert.throws(() => F.planSession(s, { task: 'x', minutes: 3 }, D0), /5 to 240/);
  assert.throws(() => F.planSession(s, { task: 'x', at: '25:00' }, D0), /start time/);
  assert.throws(() => F.planSession(s, { task: '' }, D0), /one task/);
  const v = S.validateState(clone(s));
  assert.equal(v.follow.sessions.length, 3);
});

test('wins: days in a row count back from today or yesterday, best run, and misses are never counted', () => {
  const s = fresh();
  for (const d of ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-07', '2026-12-08', '2026-12-09']) F.addWin(s, { text: 'w ' + d, date: d });
  assert.equal(F.streak(s, D0), 3, 'today has none yet: the run up to yesterday stands');
  F.addWin(s, { text: 'today', date: D0 });
  assert.equal(F.streak(s, D0), 4);
  assert.equal(F.streak(s, '2026-12-12'), 0);
  assert.equal(F.bestStreak(s), 4);
  const sum = F.summary(s, D0);
  assert.equal(sum.winsWeek, 4); assert.equal(sum.winsToday, 1);
  assert.ok(!Object.keys(sum).some((k) => /miss|gap|lost/i.test(k)));
  assert.throws(() => F.addWin(s, { text: '' }), /Small ones count/);
  const w = s.follow.wins[0]; F.editWin(s, w.id, { text: 'Sent it' }); assert.equal(w.text, 'Sent it');
});

test('letters: years, prompt, one pinned promise at a time, read-again date', () => {
  const s = fresh();
  const a = F.addLetter(s, { years: 5, text: 'Dear Taz,\n\nKeep going.', pin: 'I finish what I start.', pinned: true }, D0);
  assert.equal(a.text, 'Dear Taz,\n\nKeep going.', 'line breaks kept');
  assert.equal(F.pinned(s).id, a.id);
  const b = F.addLetter(s, { years: 1, text: 'One year.', pin: 'Ship weekly.', rereadOn: '2026-12-15' }, D0);
  F.pinLetter(s, b.id, true);
  assert.equal(F.pinned(s).id, b.id); assert.equal(a.pinned, false);
  assert.deepEqual(F.rereadDue(s, D0), []); assert.equal(F.rereadDue(s, '2026-12-15').length, 1);
  assert.throws(() => F.addLetter(s, { years: 3, text: 'x' }, D0), /1, 5, 10 or 20/);
  assert.throws(() => F.pinLetter(s, F.addLetter(s, { years: 1, text: 'no pin' }, D0).id, true), /one-line promise/);
  F.editLetter(s, b.id, { years: 1, text: 'One year.', pin: '' });
  assert.equal(b.pinned, false); assert.equal(F.pinned(s), null);
  assert.ok(F.LETTER_PROMPTS[20]);
  // Mark as read clears the reread date, so the letter stops opening by itself
  const c2 = F.addLetter(s, { years: 1, text: 'x', rereadOn: '2026-12-01' }, D0);
  assert.equal(F.rereadDue(s, D0).length, 1);
  F.readLetter(s, c2.id);
  assert.equal(c2.rereadOn, undefined); assert.deepEqual(F.rereadDue(s, D0), []);
});

test('a full wins log never blocks Delivered, Did it or a finished session; only the automatic win is left out', () => {
  const s = fresh(), at = '2026-12-10T10:00:00.000Z';
  s.follow.wins = Array.from({ length: F.WINS_CAP }, (_, i) => ({ id: 'w' + i, date: D0, text: 'w', kind: 'win', createdAt: at, updatedAt: at }));
  const b = F.addBrief(s, { title: 'Deck' }), p = F.addPlan(s, { when: 'a', then: 'b' }), x = F.planSession(s, { task: 't' }, D0);
  F.setBriefStatus(s, b.id, 'done', D0, { win: true }); F.usedPlan(s, p.id, D0, { win: true }); F.doneSession(s, x.id, true, D0, { win: true });
  assert.equal(b.status, 'done'); assert.equal(p.uses, 1); assert.equal(x.state, 'done');
  assert.equal(s.follow.wins.length, F.WINS_CAP);
  assert.throws(() => F.addWin(s, { text: 'one more' }), /limit of 5000 wins/);
});

test('settings: name, https-only co-working link, session length and the pinned line toggle', () => {
  const s = fresh();
  F.setSettings(s, { name: 'Taz', coLink: 'https://example.com/room', minutes: 45, showPin: false });
  assert.deepEqual(F.settingsOf(s), { name: 'Taz', coLink: 'https://example.com/room', showPin: false, minutes: 45 });
  assert.throws(() => F.setSettings(s, { coLink: 'http://example.com' }), /https/);
  assert.throws(() => F.setSettings(s, { coLink: 'javascript:alert(1)' }), /https/);
  assert.throws(() => F.setSettings(s, { coLink: 'https://user:pw@example.com' }), /https/);
  // a link that grows past the limit once written out in full gets the form's own message
  assert.throws(() => F.setSettings(s, { coLink: 'https://example.com/' + '\u00e9'.repeat(140) }), /too long/);
  F.setSettings(s, { name: '' }); assert.equal(F.settingsOf(s).name, 'Taz');
  const t = clone(s); t.follow.settings.coLink = 'ftp://x';
  assert.throws(() => S.validateState(t), /Invalid data: co-working link/);
});

test('stored data is checked: bad shapes, values and caps are refused; repeated ids keep the first', () => {
  const bads = [
    { briefs: 'x' }, { briefs: [{ id: 'a', title: '' }] }, { briefs: [{ id: 'a', title: 't', status: 'lost' }] }, { briefs: [{ id: 'a b', title: 't' }] },
    { plans: [{ id: 'p', when: 'w' }] }, { sessions: [{ id: 's', task: 't', date: 'x' }] }, { sessions: [{ id: 's', task: 't', date: D0, how: 'boat' }] },
    { wins: [{ id: 'w', date: D0, text: 't', kind: 'loss' }] }, { letters: [{ id: 'l', years: 2, written: D0, text: 't' }] }, { settings: { minutes: 1 } },
    { briefs: Array.from({ length: F.BRIEFS_CAP + 1 }, (_, i) => ({ id: 'b' + i, title: 't' })) },
  ];
  for (const b of bads) { const s = clone(fresh()); s.follow = Object.assign(F.defaultState(), b); assert.throws(() => S.validateState(s), /Invalid data/, JSON.stringify(b).slice(0, 80)); }
  const s = clone(fresh()); const at = '2026-12-10T10:00:00.000Z'; s.follow.wins = [{ id: 'w', date: D0, text: 'one', createdAt: at, updatedAt: at }, { id: 'w', date: D0, text: 'two', createdAt: at, updatedAt: at }];
  assert.deepEqual(S.validateState(s).follow.wins.map((w) => w.text), ['one']);
});

test('downgrade guard: an older copy never silently replaces Follow-through data or changed settings', () => {
  const older = Object.assign(clone(S.defaultState()), { sourceSchema: 27 });
  assert.deepEqual(S.droppedData(fresh(), older), []);
  const s = fresh(); F.addWin(s, { text: 'w', date: D0 });
  assert.deepEqual(S.droppedData(s, older), ['client briefs, plans, sessions, wins and letters']);
  const t = fresh(); F.setSettings(t, { minutes: 45 });
  assert.deepEqual(S.droppedData(t, older), ['follow-through settings']);
  assert.deepEqual(S.droppedData(s, Object.assign(clone(S.defaultState()), { sourceSchema: 28 })), []);
});

test('merge sync: briefs and wins added on two devices are both kept; the newer edit of a brief wins', () => {
  const base = fresh(); const b = F.addBrief(base, { title: 'Deck' }); b.updatedAt = '2026-12-01T10:00:00.000Z';
  const local = clone(base), remote = clone(base);
  F.addWin(local, { text: 'phone win', date: D0 }); F.addWin(remote, { text: 'pc win', date: D0 });
  local.follow.briefs[0].title = 'Deck v2'; local.follow.briefs[0].updatedAt = '2026-12-02T10:00:00.000Z';
  remote.follow.briefs[0].title = 'Deck v3'; remote.follow.briefs[0].updatedAt = '2026-12-03T10:00:00.000Z';
  const out = M.mergeState(base, local, remote, { prefer: 'local' });
  const st = out.state || out;
  assert.deepEqual(st.follow.wins.map((w) => w.text).sort(), ['pc win', 'phone win']);
  assert.equal(st.follow.briefs[0].title, 'Deck v3');
  assert.equal(S.validateState(st).follow.wins.length, 2);
  assert.equal(M.label('follow'), 'follow-through');
});

test('alerts: the Client briefs area is off by default and lists dated open briefs once turned on', () => {
  const s = fresh();
  F.addBrief(s, { title: 'Deck', due: '2026-12-11' }); F.addBrief(s, { title: 'No date' });
  assert.equal(R.defaultSettings().areas.follow.on, false);
  assert.equal(R.list(s, D0).filter((x) => x.area === 'follow').length, 0);
  const st = R.defaultSettings(); st.areas.follow.on = true;
  s.nudges.settings.due = st;
  const v = S.validateState(clone(s));
  const xs = R.list(v, D0).filter((x) => x.area === 'follow');
  assert.equal(xs.length, 1); assert.equal(xs[0].name, 'Deck'); assert.deepEqual(xs[0].screen, { name: 'follow' });
  // older saved alert settings (no follow area) read it as off
  const t = clone(v); delete t.nudges.settings.due.areas.follow;
  assert.equal(S.validateState(t).nudges.settings.due.areas.follow.on, false);
});

test('navigation and layout: Follow-through sits in Work after Progress; older Overview layouts get Client mode after Quick capture', () => {
  assert.deepEqual(N.group('work').items.map((x) => x.key).slice(-2), ['progress', 'follow']);
  assert.deepEqual(N.viewOf('follow'), { name: 'follow' });
  // the Client mode card is never treated as empty, so it keeps its title, its promise and its win box on a phone
  assert.equal(Y.isEmpty(fresh(), 'follow'), false);
  assert.equal(N.keyOf({ name: 'follow' }), 'follow');
  assert.equal(Y.defaultList()[1].id, 'follow');
  const saved = [{ id: 'capture', size: 'wide', hidden: false }, { id: 'kpis', size: 'wide', hidden: false }];
  const lifted = Y.cleanLayouts({ narrow: saved, wide: saved }, 27);
  assert.deepEqual(lifted.wide.map((x) => x.id), ['capture', 'follow', 'kpis']);
  assert.deepEqual(Y.cleanLayouts({ narrow: saved, wide: saved }, 28).wide.map((x) => x.id), ['capture', 'kpis'], 'a schema 28 layout is left as saved');
  const hid = [{ id: 'follow', size: 'wide', hidden: true }, { id: 'capture', size: 'wide', hidden: false }];
  assert.deepEqual(Y.cleanLayouts({ narrow: [], wide: hid }, 27).wide, hid, 'a module already in the list is never moved');
  const v = Y.cleanLayouts({ narrow: [], wide: [{ id: 'kpis', size: 'wide', hidden: false }] }, 24);
  assert.deepEqual(v.wide.map((x) => x.id), ['capture', 'follow', 'kpis']);
});

// ---- the screens, in a stand-in DOM ----
class FakeNode {
  constructor(tag) { this.tagName = tag; this.children = []; this.attrs = {}; this.own = ''; this.value = ''; this.classList = { add() {}, remove() {}, contains: () => false, toggle() {} }; this.style = {}; }
  appendChild(c) { this.children.push(c); return c; }
  append(...cs) { for (const c of cs) this.children.push(typeof c === 'string' ? new FakeText(c) : c); }
  replaceChildren(...cs) { this.children = []; this.append(...cs); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener() {} removeEventListener() {} focus() {} remove() {}
  querySelector() { return null; } querySelectorAll() { return []; }
  set textContent(t) { this.own = t; this.children = []; }
  get textContent() { return this.own + this.children.map((c) => c.textContent).join(''); }
  find(pred) { if (pred(this)) return this; for (const c of this.children) { const f = c.find && c.find(pred); if (f) return f; } return null; }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.own = t; } }
const doc = {
  createElement: (t) => new FakeNode(t), createElementNS: (ns, t) => new FakeNode(t), createTextNode: (t) => new FakeText(t),
  getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, body: new FakeNode('body'), documentElement: new FakeNode('html'),
};
let UI = null;
function loadUI() {
  if (UI) return UI;
  globalThis.document = doc; globalThis.Node = FakeNode;
  globalThis.window = { addEventListener() {}, location: { hash: '', href: 'https://x/', protocol: 'https:' }, history: { pushState() {}, replaceState() {}, state: null }, matchMedia: () => ({ matches: false }), scrollTo() {}, top: null, self: null };
  globalThis.window.top = globalThis.window; globalThis.window.self = globalThis.window;
  const code = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const at = code.lastIndexOf('  boot();');
  const realSI = globalThis.setInterval;
  globalThis.setInterval = (f, ms) => { const id = realSI(f, ms); if (id && id.unref) id.unref(); return id; };
  try {
    vm.runInThisContext(code.slice(0, at) + '  globalThis.__lifeosFollow = { ctx: followCtx, setView: function (v) { view = v; } };\n})();');
    vm.runInThisContext(readFileSync(new URL('../src/ui/follow-ui.js', import.meta.url), 'utf8'));
  } finally { globalThis.setInterval = realSI; }
  UI = globalThis.__lifeosFollow;
  return UI;
}
const NOSTORE = { get: async () => { throw new Error('NO_STORAGE'); }, set: async () => { throw new Error('NO_STORAGE'); }, del: async () => { throw new Error('NO_STORAGE'); } };
const rtest = (name, fn) => nodeTest(name, async (t) => { fastKeys(); O._reset(); try { return await fn(t); } finally { O._reset(); try { P.close(); } catch (e) { /* closed */ } try { S.lock(); } catch (e) { /* locked */ } S._setAdapter(NOSTORE); realKeys(); } });
async function vault(state) { S._setAdapter(memAdapter()); S.lock(); await S.init(PASS); if (state) await S.replaceState(state); }
const d = new Date(), TODAY = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const text = (n) => n.textContent;
const byId = (n, id) => n.find((x) => x.id === id);

rtest('Overview card: Client: Taz with the next brief, its coaching line and first step, the pinned promise and a quick win box', async () => {
  const ui = loadUI();
  const s = fresh();
  F.addBrief(s, { title: 'Ship the deck', firstStep: 'Open the file' });
  F.addLetter(s, { years: 5, text: 'Dear Taz.', pin: 'I finish what I start.', pinned: true }, TODAY);
  F.addWin(s, { text: 'w', date: TODAY });
  await vault(S.validateState(s));
  const out = L.followUI.overviewCard(ui.ctx(), S.getState()), t = text(out);
  assert.equal(out.id, 'ov-follow');
  assert.match(t, /Client: Taz/); assert.match(t, /Ship the deck/); assert.match(t, /First step: Open the file/); assert.match(t, /I finish what I start\./); assert.match(t, /1 day with a win/);
  assert.ok(byId(out, 'ov-fl-start') && byId(out, 'ov-fl-done') && byId(out, 'ov-fw-add'));
  assert.ok(byId(out, 'ov-fl-brief').children.some((c) => c.attrs && /fl-coach/.test(c.attrs.class || '')));
  // with no briefs: the invitation to write one
  await vault(null);
  const e = text(L.followUI.overviewCard(ui.ctx(), S.getState()));
  assert.match(e, /Make Taz one: write your own work as a brief/);
});

rtest('Follow-through screen: every tab renders from real state, with its own add form', async () => {
  const ui = loadUI();
  const s = fresh();
  const b = F.addBrief(s, { title: 'Ship the deck', firstStep: 'Open the file', due: '2026-01-01' });
  F.addPlan(s, { when: 'I sit down', then: 'I will open the deck', briefId: b.id, obstacle: 'I check mail', ifObstacle: 'I will close the tab' });
  F.planSession(s, { task: 'Write slide one', how: 'online', withWhom: 'Room', at: '10:00' }, TODAY);
  F.logSession(s, { task: 'Inbox' }, true, TODAY, { win: true });
  F.addLetter(s, { years: 10, text: 'Dear future Taz.', pin: 'Keep shipping.' }, TODAY);
  F.setSettings(s, { coLink: 'https://example.com/room' });
  await vault(S.validateState(s));
  ui.setView({ name: 'follow' });
  const c = ui.ctx();
  const want = { briefs: [/Ship the deck/, /Ready for a fresh date/, /When I sit down, then I will open the deck\./, /Write a client brief/], plans: [/If I check mail, then I will close the tab\./, /Add an if-then plan/],
    sessions: [/Write slide one/, /Copy check-in line/, /Open my co-working room/, /1 session, 25 minutes/, /Recent sessions/], wins: [/1 day in a row with a win/, /Finished: inbox/, /Save win/], letters: [/To Taz in 10 years/, /Keep shipping\./, /Pin on Overview/] };
  for (const k of Object.keys(want)) {
    L.followUI.tab(k);
    const out = L.followUI.screen(c), t = text(out);
    assert.equal(out.id, 'follow');
    assert.match(t, /Follow-through/); assert.match(t, /Follow-through settings/);
    for (const re of want[k]) assert.match(t, re, k + ': ' + re);
    assert.equal(byId(out, 'fl-tab-' + k).getAttribute('aria-pressed'), 'true');
  }
  L.followUI.onLock();
  assert.equal(L.followUI.tab(), 'briefs');
});

rtest('search: each kind of record names the tab that holds it, so a hit opens that tab; letters stay out of search', async () => {
  loadUI();
  const s = fresh(), b = F.addBrief(s, { title: 'Zebra brief' });
  F.addPlan(s, { when: 'zebra time', then: 'go' }); F.planSession(s, { task: 'zebra session' }, TODAY); F.addWin(s, { text: 'zebra win' }); F.addLetter(s, { years: 1, text: 'zebra letter' }, TODAY);
  await vault(S.validateState(s));
  L.search.invalidate();
  const g = L.search.query('zebra').groups.find((x) => x.area === 'follow');
  assert.deepEqual(g.items.map((x) => x.coll).sort(), ['briefs', 'plans', 'sessions', 'wins']);
  assert.equal(g.items.find((x) => x.coll === 'briefs').id, b.id);
  for (const k of ['plans', 'sessions', 'wins', 'briefs']) { L.followUI.tab(k); assert.equal(L.followUI.tab(), k); }
});
