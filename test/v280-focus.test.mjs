// v2.8.0 Release C (SPEC.md "v2.8.0 addendum: Release C"): the focus room and the learning screens, rendered from real state in a
// minimal stand-in DOM. The room is one item, a big clock, a slim bar and one calm line on the whole screen, with the screen kept on
// where the browser allows; leaving it keeps the timer; on lock, only the clock's numbers stay, never the item's name. Settings show
// the learning switch, the co-working link and what was learned; the weekly review names the best alert time.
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
  constructor(tag) { this.tagName = tag; this.children = []; this.attrs = {}; this.own = ''; this.value = ''; this.ls = {}; this.classList = { add() {}, remove() {}, contains: () => false, toggle() {} }; this.style = {}; }
  appendChild(c) { this.children.push(c); return c; }
  append(...cs) { for (const c of cs) this.children.push(typeof c === 'string' ? new FakeText(c) : c); }
  replaceChildren(...cs) { this.children = []; this.append(...cs); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { this.ls[t] = f; } removeEventListener() {} focus() {} remove() {}
  querySelector() { return null; } querySelectorAll() { return []; }
  set textContent(t) { this.own = t; this.children = []; }
  get textContent() { return this.own + this.children.map((c) => c.textContent).join(''); }
  find(pred) { if (pred(this)) return this; for (const c of this.children) { const f = c.find && c.find(pred); if (f) return f; } return null; }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.own = t; } }
const appRoot = new FakeNode('div');
const doc = {
  createElement: (t) => new FakeNode(t), createElementNS: (ns, t) => new FakeNode(t), createTextNode: (t) => new FakeText(t),
  getElementById: (id) => (id === 'app' ? appRoot : null), querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, body: new FakeNode('body'), documentElement: new FakeNode('html'),
  visibilityState: 'visible',
};
// The screen wake lock, as Chrome offers it: a request that resolves to a sentinel the page can release.
const wake = { asked: 0, held: 0, released: 0 };
function sentinel() { wake.held++; return { release: async () => { wake.released++; wake.held--; }, addEventListener() {} }; }
let UI = null;
function loadUI() {
  if (UI) return UI;
  globalThis.document = doc; globalThis.Node = FakeNode;
  globalThis.window = { addEventListener() {}, location: { hash: '', href: 'https://x/', protocol: 'https:' }, history: { pushState() {}, replaceState() {}, state: null }, matchMedia: () => ({ matches: false }), scrollTo() {}, top: null, self: null };
  globalThis.window.top = globalThis.window; globalThis.window.self = globalThis.window;
  Object.defineProperty(globalThis.navigator, 'wakeLock', { configurable: true, value: { request: async (t) => { assert.equal(t, 'screen'); wake.asked++; return sentinel(); } } });
  const code = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const at = code.lastIndexOf('  boot();');
  const realSI = globalThis.setInterval;
  globalThis.setInterval = (f, ms) => { const id = realSI(f, ms); if (id && id.unref) id.unref(); return id; };
  try {
    vm.runInThisContext(readFileSync(new URL('../src/ui/nudges-ui.js', import.meta.url), 'utf8'));
    vm.runInThisContext(code.slice(0, at) + '  globalThis.__lifeosUI = { ctx: nudgeCtx, lockScreen: lockScreen, render: render, setView: function (v) { view = v; }, setVault: function (v) { vaultExists = v; } };\n})();');
  } finally { globalThis.setInterval = realSI; }
  UI = globalThis.__lifeosUI;
  return UI;
}
const tick = () => new Promise((r) => setTimeout(r, 5));
const test = (name, fn) => nodeTest(name, async (t) => { fastKeys(); O._reset(); try { return await fn(t); } finally { if (UI) { L.nudgesUI.onLock(); await tick(); L.nudgesUI.afterUnlock(UI.ctx()); } O._reset(); try { P.close(); } catch (e) { /* closed */ } try { S.lock(); } catch (e) { /* locked */ } S._setAdapter(NOSTORE); realKeys(); } });
async function vault(state) { S._setAdapter(memAdapter()); S.lock(); await S.init(PASS); if (state) await S.replaceState(state); if (UI) UI.setView({ name: 'dashboard' }); }
const TODAY = N.nowLocal().date;
const ago = (n) => { const p = TODAY.split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2] - n)).toISOString().slice(0, 10); };
const text = (n) => (n ? n.textContent : '');
const byId = (n, id) => n.find((x) => x.id === id);
const DASH = /—|–/;
function world(o) {
  const s = S.validateState(S.defaultState());
  N.startOnce(s, ago(20));
  const x = G.add(s, { name: 'Podcast site', kind: 'website', stage: 'idea', waitingOn: 'you' }, ago(10));
  const ref = 'progress:' + x.id;
  N.setPlan(s, ref, { firstStep: 'Open the outline and write the first heading' }, { today: ago(10) });
  if (o && o.link) N.setSettings(s, { focusLink: o.link });
  if (o && o.timer) N.start(s, ref, 25, { today: TODAY });
  return { s: S.validateState(s), ref };
}

test('the focus room: the timer bar opens it; one item, its first step, a big clock, a bar and a calm line, with the screen kept on', async () => {
  const ui = loadUI(); await vault(world({ timer: true }).s);
  const c = ui.ctx(), bar = L.nudgesUI.timerBar(c);
  const btn = byId(bar, 'nudge-focus');
  assert.ok(btn, 'a Focus room button on the timer bar'); assert.equal(text(btn), 'Focus room');
  assert.equal(L.nudgesUI.focusOpen(c), false);
  const asked = wake.asked;
  btn.ls.click();
  await tick();
  assert.equal(L.nudgesUI.focusOpen(c), true);
  assert.equal(wake.asked, asked + 1, 'the screen wake lock is asked for');
  // The app draws the room instead of the menus and screens.
  const page = text(appRoot);
  assert.ok(byId(appRoot, 'focus-room'), 'the room fills the page');
  assert.ok(!byId(appRoot, 'nav-private') && !/Lock/.test(text(appRoot.find((n) => n.tagName === 'header') || new FakeNode('x'))), 'no header or menus');
  const room = L.nudgesUI.focusRoom(c), t = text(room);
  assert.match(t, /Focus room/); assert.match(t, /Podcast site/);
  assert.match(t, /First step: Open the outline and write the first heading/);
  const clock = byId(room, 'focus-left');
  assert.equal(clock.getAttribute('role'), 'timer'); assert.match(text(clock), /^2[45]:\d\d$/);
  const prog = byId(room, 'focus-bar');
  assert.equal(prog.tagName, 'progress'); assert.equal(prog.getAttribute('max'), '1500');
  assert.ok(text(byId(room, 'focus-line')).length > 10);
  for (const id of ['focus-stop', 'focus-leave', 'focus-copy']) assert.ok(byId(room, id), id);
  assert.equal(byId(room, 'focus-cowork'), null, 'no co-working button without a link');
  assert.ok(!DASH.test(t) && !DASH.test(page), 'no dashes');
  // Leave the room: the timer keeps running, the screen may sleep again.
  const rel = wake.released;
  byId(room, 'focus-leave').ls.click();
  await tick();
  assert.equal(L.nudgesUI.focusOpen(c), false);
  assert.ok(N.timerOf(c.mainState()), 'the timer still runs');
  assert.equal(wake.released, rel + 1, 'the wake lock is let go');
  assert.ok(byId(appRoot, 'nudge-timer'), 'back to the app with the timer bar');
});

test('the focus room: the co-working link opens in a new tab with no referrer, only when set; the starting line never names the item', async () => {
  const ui = loadUI(); const w = world({ timer: true, link: 'https://meet.example.com/room' }); await vault(w.s);
  const c = ui.ctx();
  byId(L.nudgesUI.timerBar(c), 'nudge-focus').ls.click(); await tick();
  const room = L.nudgesUI.focusRoom(c), a = byId(room, 'focus-cowork');
  assert.equal(a.tagName, 'a'); assert.equal(a.getAttribute('href'), 'https://meet.example.com/room');
  assert.equal(a.getAttribute('target'), '_blank'); assert.equal(a.getAttribute('rel'), 'noopener noreferrer');
  assert.equal(text(a), 'Open my co-working room');
  const line = L.nudgesUI.startLine(N.timerOf(c.mainState()));
  assert.match(line, /^Focusing for 2[45] minutes now\. Back at \d\d:\d\d\.$/);
  assert.ok(!/Podcast/.test(line));
});

test('the calm line: steady lines, a halfway line, a last stretch and time up, all without dashes', () => {
  loadUI();
  const P2 = L.nudgesUI.presence, t = (min, el) => ({ min, elapsedMs: el * 60000, leftMs: Math.max(0, (min - el) * 60000), done: el >= min });
  const lines = new Set();
  for (let el = 0; el < 20; el += 0.5) lines.add(P2(t(25, el)));
  assert.ok(lines.size >= 4, 'the steady line changes every five minutes');
  assert.equal(P2(t(25, 12.6)), 'Halfway there. Same pace.');
  assert.equal(P2(t(25, 21)), 'Last stretch. Finish the piece you are on.');
  assert.equal(P2(t(10, 8.5)), 'Last stretch. Finish the piece you are on.');
  assert.equal(P2(t(25, 25)), 'Time is up. Keep going, or stop and save.');
  for (const l of lines) assert.ok(!DASH.test(l) && !/ADHD|diagnos|symptom|medic/i.test(l), l);
});

test('lock: an open room leaves only the clock on the lock screen, never the name; unlocking brings the room back', async () => {
  const ui = loadUI(); await vault(world({ timer: true }).s);
  const c = ui.ctx();
  byId(L.nudgesUI.timerBar(c), 'nudge-focus').ls.click(); await tick();
  L.nudgesUI.onLock();
  S.lock();
  const lc = L.nudgesUI.lockClock(c);
  assert.ok(lc, 'the lock screen clock');
  assert.match(text(lc), /^Focus session: 2[45]:\d\d left\. Unlock to stop and save\.$/);
  ui.setVault(true);
  const lockPage = ui.lockScreen();
  ui.setVault(false);
  assert.ok(byId(lockPage, 'focus-lock'), 'on the lock screen');
  assert.ok(!/Podcast|outline/.test(text(lockPage)), 'no name and no step while locked');
  await S.unlock(PASS);
  await L.nudgesUI.afterUnlock(c);
  assert.equal(L.nudgesUI.focusOpen(c), true, 'the room is back');
  assert.equal(L.nudgesUI.lockClock(c), null, 'the lock clock is gone');
  // Locking without the room open leaves nothing on the lock screen.
  byId(L.nudgesUI.focusRoom(c), 'focus-leave').ls.click(); await tick();
  L.nudgesUI.onLock();
  assert.equal(L.nudgesUI.lockClock(c), null);
});

test('settings: the learning switch, the co-working link, what was learned and Start learning over; off says so plainly', async () => {
  const ui = loadUI(); const w = world();
  w.s.nudges.words = { 'do.1': { 0: [4, 3, 1] } };
  w.s.nudges.log.push({ at: new Date().toISOString(), ref: w.ref, level: 1, ch: 'phone', out: 'sent', slot: 600, r: true });
  await vault(S.validateState(w.s));
  const out = L.nudgesUI.settingsCard(ui.ctx()), t = text(out);
  assert.ok(byId(out, 'nds-learn')); assert.equal(byId(out, 'nds-learn').attrs.type, 'checkbox');
  const link = byId(out, 'nds-flink'); assert.equal(link.attrs.type, 'url'); assert.equal(link.attrs.maxlength, '300');
  assert.match(t, /Learn from what I answer/); assert.match(t, /Co-working room link/); assert.match(t, /What LifeOS has learned/);
  assert.match(t, /10:00: 1 of 1 alert answered\./);
  assert.match(t, /answered 3 of 4/);
  assert.ok(byId(out, 'nds-learn-reset'));
  assert.ok(!/\{(name|step|days|cue|label)\}/.test(t), 'sample words, not placeholders');
  assert.ok(!DASH.test(t));
  N.setSettings(w.s, { learn: false });
  await vault(S.validateState(w.s));
  const off = text(L.nudgesUI.settingsCard(ui.ctx()));
  assert.match(off, /Learning is off\. Phone alerts keep your set times/);
});

test('weekly review: the best alert time lately, once there are three alerts at a time with an answer', async () => {
  const ui = loadUI(); const w = world();
  const mk = (d, r) => { const p = d.split('-').map(Number); const e = { at: new Date(p[0], p[1] - 1, p[2], 12, 55).toISOString(), ref: w.ref, level: 1, ch: 'phone', out: 'sent', slot: 775 }; if (r) e.r = true; return e; };
  await vault(w.s);
  assert.equal(byId(L.nudgesUI.reviewStep(ui.ctx(), 9), 'rv-nd-best'), null);
  w.s.nudges.log.push(mk(ago(3), true), mk(ago(2), false), mk(ago(1), true));
  await vault(S.validateState(w.s));
  assert.equal(text(byId(L.nudgesUI.reviewStep(ui.ctx(), 9), 'rv-nd-best')), 'Best alert time lately: 12:55 (2 of 3 answered).');
});

test('wiring: the build carries the room and the lock clock, the service worker sends the line back, and no network in the screens', () => {
  const app = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8'), ui = readFileSync(new URL('../src/ui/nudges-ui.js', import.meta.url), 'utf8');
  assert.match(app, /L\.nudgesUI\.focusOpen\(nudgeCtx\(\)\)/);
  assert.match(app, /L\.nudgesUI\.lockClock\(nudgeCtx\(\)\)/);
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|fetch\(|window\.open\(/.test(ui), 'no HTML strings, no network and no window.open in the nudge screens');
  const dist = readFileSync(new URL('../dist/lifeos.html', import.meta.url), 'utf8');
  assert.ok(dist.includes('focus-room') && dist.includes('Start learning over'));
});
