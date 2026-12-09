// v2.7.0: the nudge screens render from real state in a minimal stand-in DOM (no browser here). It catches a missing helper or a wrong
// field name and checks what the owner reads: one nudge at a time with its buttons, the timer bar, the plan fields and the Finish line
// on a project, the trophy shelf, the nudge settings and the weekly review step. Clicks and layout are the browser smoke's.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { L, PASS, memAdapter } from './_load.mjs';
import { fastKeys, realKeys } from './_archive.mjs';

const view = (k) => new Proxy({}, { get: (_, p) => L[k][p] });
const S = view('store'), O = view('ops'), G = view('progress'), N = view('nudges'), P = view('priv');
const NOSTORE = { get: async () => { throw new Error('NO_STORAGE'); }, set: async () => { throw new Error('NO_STORAGE'); }, del: async () => { throw new Error('NO_STORAGE'); } };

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
    vm.runInThisContext(readFileSync(new URL('../src/ui/nudges-ui.js', import.meta.url), 'utf8'));
    vm.runInThisContext(code.slice(0, at) + '  globalThis.__lifeosUI = { ctx: nudgeCtx, progressScreen: progressScreen, setView: function (v) { view = v; } };\n})();');
  } finally { globalThis.setInterval = realSI; }
  UI = globalThis.__lifeosUI;
  return UI;
}
const test = (name, fn) => nodeTest(name, async (t) => { fastKeys(); O._reset(); try { return await fn(t); } finally { O._reset(); try { P.close(); } catch (e) { /* closed */ } try { S.lock(); } catch (e) { /* locked */ } S._setAdapter(NOSTORE); realKeys(); } });
async function vault(state) { S._setAdapter(memAdapter()); S.lock(); await S.init(PASS); if (state) await S.replaceState(state); }
const TODAY = N.nowLocal().date;
const ago = (n) => { const p = TODAY.split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2] - n)).toISOString().slice(0, 10); };
const text = (n) => (n ? n.textContent : '');
const all = (n, pred, out = []) => { if (pred(n)) out.push(n); for (const c of n.children || []) all(c, pred, out); return out; };
const byId = (n, id) => n.find((x) => x.id === id);
const DASH = /—|–/;
// Two projects twenty days old (a decision each), one three days old (level 1), one at Your test with its Finish line, and one closed out.
function world(o) {
  const s = S.validateState(S.defaultState());
  N.startOnce(s, ago(20));
  const old = G.add(s, { name: 'Channel tool', kind: 'app', stage: 'building' }, ago(20));
  G.add(s, { name: 'Lead tool', kind: 'app', stage: 'spec' }, ago(20));
  const fresh = G.add(s, { name: 'Podcast site', kind: 'website', stage: 'idea', waitingOn: 'you' }, ago(3));
  N.setPlan(s, 'progress:' + fresh.id, { firstStep: 'Open the outline and write the first heading', cue: 'After lunch' }, { today: ago(3) });
  const t = G.add(s, { name: 'Memento', kind: 'app', stage: 'test' }, TODAY);
  const done = G.add(s, { name: 'Advisor site', kind: 'website', stage: 'fixes' }, ago(5));
  N.closeOut(s, done.id, { close: 'Live on the domain.', later: 'A blog section' }, { today: ago(1) });
  if (o && o.game === false) N.setSettings(s, { game: false });
  return { s: S.validateState(s), old, t };
}

test('the Overview card: one nudge at a time, the hardest first, with Start, minutes, Make it smaller, Pick a date, Park it and the next count', async () => {
  const ui = loadUI(); await vault(world().s);
  const c = ui.ctx(), card = L.nudgesUI.card(c), t = text(card);
  assert.ok(card, 'a card shows'); assert.equal(card.id, 'nudge-card');
  assert.equal(card.getAttribute('data-level'), '4', 'the most pressing first');
  assert.match(t, /Decision for today/);
  for (const id of ['nd-start', 'nd-min', 'nd-shrink', 'nd-date', 'nd-park', 'nd-snooze', 'nd-drop', 'nd-open', 'nd-next']) assert.ok(byId(card, id), id);
  assert.match(text(byId(card, 'nd-next')), /Next nudge \(2 more\)/);
  assert.equal(all(byId(card, 'nd-min'), (n) => n.tagName === 'option').length, N.MINUTES.length);
  assert.match(t, /points/); assert.ok(byId(card, 'nd-points'));
  assert.ok(!DASH.test(t), 'no dashes');
  assert.ok(!/Memento|Advisor site/.test(t), 'a project at Your test today and a closed-out one are not nudged');
});

test('the card is hidden while a timer runs, and the timer bar shows the name, the time left, Stop and save, and Cancel', async () => {
  const ui = loadUI(); const w = world();
  N.start(w.s, 'progress:' + w.old.id, 25, { today: TODAY });
  await vault(w.s);
  const c = ui.ctx();
  assert.equal(L.nudgesUI.card(c), null);
  const bar = L.nudgesUI.timerBar(c), t = text(bar);
  assert.equal(bar.id, 'nudge-timer');
  assert.match(t, /Working on: Channel tool/); assert.match(t, /2[45]:\d\d left/);
  assert.ok(byId(bar, 'nudge-stop') && byId(bar, 'nudge-cancel'));
  assert.equal(byId(bar, 'nudge-left').getAttribute('role'), 'timer');
});

test('no points or streak when the game is off; no card and no bar when nothing is due', async () => {
  const ui = loadUI(); await vault(world({ game: false }).s);
  const card = L.nudgesUI.card(ui.ctx());
  assert.ok(card); assert.equal(byId(card, 'nd-points'), null); assert.equal(byId(card, 'nd-streak'), null);
  await vault(null);
  assert.equal(L.nudgesUI.card(ui.ctx()), null); assert.equal(L.nudgesUI.timerBar(ui.ctx()), null);
});

test('the Progress screen: plan fields on the add form, the first step and plan on a card, the Finish line at Your test, and the trophy shelf', async () => {
  const ui = loadUI(), w = world(); await vault(w.s);
  ui.setView({ name: 'progress' });
  const out = ui.progressScreen(S.getState()), t = text(out);
  for (const id of ['pga-plan', 'pga-first', 'pga-cue', 'pga-at', 'pga-nick']) assert.ok(byId(out, id), id);
  assert.equal(byId(out, 'pga-at').getAttribute('type'), 'datetime-local');
  assert.match(t, /First step: Open the outline and write the first heading/); assert.match(t, /Plan: After lunch/);
  assert.match(t, /Finish line: 0 of \d+ done/);
  const fin = all(out, (n) => n.tagName === 'input' && n.getAttribute('data-check') !== null);
  assert.equal(fin.length, N.checksOf(w.t).length, 'the default steps for Your test');
  assert.match(t, /Edit steps/); assert.match(t, /Close out/);
  assert.match(t, /Start 10 minutes/);
  assert.ok(!/Advisor site/.test(t.replace(/Trophy shelf[\s\S]*/, '')), 'the closed-out project is archived');
  const shelf = byId(out, 'pg-trophies'); assert.ok(shelf);
  assert.match(text(shelf), /Trophy shelf \(1\)/); assert.match(text(shelf), /Advisor site closed /); assert.match(text(shelf), /Live on the domain\./); assert.match(text(shelf), /Later: A blog section/);
  assert.ok(!DASH.test(t));
});

test('nudge settings: on, points, badge, quiet hours, three windows a day, and how much the phone shows', async () => {
  const ui = loadUI(); await vault(world().s);
  const out = L.nudgesUI.settingsCard(ui.ctx()), t = text(out);
  assert.equal(out.id, 'nudge-settings');
  for (const id of ['nds-on', 'nds-game', 'nds-badge', 'nds-qfrom', 'nds-qto', 'nds-w-mon', 'nds-w-sun', 'nds-per', 'nds-text', 'nds-step', 'nds-save']) assert.ok(byId(out, id), id);
  assert.equal(byId(out, 'nds-qfrom').value, '23:00'); assert.equal(byId(out, 'nds-qto').value, '06:00');
  assert.equal(byId(out, 'nds-w-mon').value, '07:15, 12:55, 20:55'); assert.equal(byId(out, 'nds-w-fri').value, '12:55');
  assert.match(t, /gets firmer every two days/);
  assert.ok(!DASH.test(t));
});

test('the weekly review step lists today\'s decisions with their buttons and the parked items with Bring back now', async () => {
  const ui = loadUI(); const w = world();
  const lead = w.s.progress.find((x) => x.name === 'Lead tool');
  N.park(w.s, 'progress:' + lead.id, null, { today: TODAY });
  await vault(w.s);
  const out = L.nudgesUI.reviewStep(ui.ctx(), 9), t = text(out);
  assert.match(t, /9\. Decisions and parked items/);
  assert.match(t, /This week: 0 work sessions, 0 minutes\./);
  assert.match(t, /Channel tool/); assert.ok(byId(out, 'rvd0-start'));
  assert.ok(byId(out, 'rv-nd-parked')); assert.match(text(byId(out, 'rv-nd-parked')), /Lead tool until /); assert.ok(byId(out, 'rv-unpark-0'));
});

test('wiring: the build carries the screens, the Overview shows the card first, the review numbers follow, and the calendar offers alarms', () => {
  const app = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  assert.match(readFileSync(new URL('../build.mjs', import.meta.url), 'utf8'), /optional\('src\/ui\/nudges-ui\.js'\)/);
  assert.match(app, /L\.nudgesUI \? L\.nudgesUI\.card\(nudgeCtx\(\)\) : null,\n\s+L\.alertsUI \? L\.alertsUI\.card\(nudgeCtx\(\)\) : null,\n\s+reviewDueCard\(mainState\(\), t\),/);
  assert.match(app, /L\.nudgesUI\.reviewStep\(nudgeCtx\(\), 9\)/);
  assert.match(app, /id: 'cal-nudges'/);
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|fetch\(/.test(readFileSync(new URL('../src/ui/nudges-ui.js', import.meta.url), 'utf8')), 'no HTML strings and no network in the nudge screens');
});
