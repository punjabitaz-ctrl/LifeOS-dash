// v2.7.0 Release B: phone alerts on the page (src/ui/push-ui.js), in a minimal stand-in DOM and browser. It checks the settings card's
// states, that turning alerts on sends the server only a push address and then only times, that the lines stay on the device, that
// "Never the name" keeps names off the phone, that taps waiting from a locked phone are applied at the next unlock (a timer carries
// over), the lock-free Start screen, and that turning off or erasing removes everything here.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { L, PASS, memAdapter } from './_load.mjs';
import { fastKeys, realKeys } from './_archive.mjs';
import { fakeIDB } from './_fakeidb.mjs';

const view = (k) => new Proxy({}, { get: (_, p) => L[k][p] });
const S = view('store'), O = view('ops'), G = view('progress'), N = view('nudges'), P = view('priv');
const NOSTORE = { get: async () => { throw new Error('NO_STORAGE'); }, set: async () => { throw new Error('NO_STORAGE'); }, del: async () => { throw new Error('NO_STORAGE'); } };

class FakeNode {
  constructor(tag) { this.tagName = tag; this.children = []; this.attrs = {}; this.own = ''; this.value = ''; this.on = {}; this.classList = { add() {}, remove() {}, contains: () => false, toggle() {} }; this.style = {}; }
  appendChild(c) { this.children.push(c); return c; }
  append(...cs) { for (const c of cs) this.children.push(typeof c === 'string' ? new FakeText(c) : c); }
  replaceChildren(...cs) { this.children = []; this.append(...cs); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { this.on[t] = f; } removeEventListener() {} focus() {} remove() {}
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

// The browser around the page: the alert store, the push service, notifications and the network to the push Worker.
const B = { idb: fakeIDB(), perm: 'default', calls: [], sub: null, swListeners: {}, answer: null };
function browser() {
  B.idb = fakeIDB(); B.perm = 'default'; B.calls = []; B.sub = null; B.swListeners = {}; B.answer = null;
  globalThis.indexedDB = B.idb;
  globalThis.location = { protocol: 'https:', pathname: '/dist/lifeos', search: '', hash: '' };
  globalThis.history = { state: null, replaceState() { B.replaced = true; } };
  globalThis.Notification = { get permission() { return B.perm; }, requestPermission: async () => { B.perm = B.grant || 'granted'; return B.perm; } };
  globalThis.PushManager = function () {};
  const pm = { getSubscription: async () => B.sub, subscribe: async (o) => { B.subOpts = o; B.sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/xyz', unsubscribe: async () => { B.sub = null; B.unsubscribed = true; } }; return B.sub; } };
  const sw = { ready: Promise.resolve({ pushManager: pm }), getRegistration: async () => ({ pushManager: pm }), addEventListener: (t, f) => { B.swListeners[t] = f; } };
  Object.defineProperty(globalThis, 'navigator', { value: { serviceWorker: sw, onLine: true }, configurable: true, writable: true });
  globalThis.fetch = async (path, o) => {
    const body = o.body ? JSON.parse(o.body) : null;
    B.calls.push({ path, method: o.method, body, redirect: o.redirect, credentials: o.credentials });
    const r = B.answer && B.answer(path, body);
    if (r) return r;
    const ok = (j) => ({ ok: true, status: 200, type: 'basic', json: async () => j });
    if (path === '/push/key') return ok({ key: 'B' + 'A'.repeat(86) });
    if (path === '/push/subscribe') return ok({ id: '0123456789abcdef0123456789abcdef' });
    if (path === '/push/schedule') return ok({ count: body.times.length });
    if (path === '/push/test') return ok({ sent: true });
    if (path === '/push/device') return ok({ removed: true });
    return { ok: false, status: 404, type: 'basic', json: async () => ({ error: 'Not found.' }) };
  };
}
let UI = null;
function loadUI() {
  if (UI) return UI;
  browser();
  globalThis.document = doc; globalThis.Node = FakeNode;
  globalThis.window = { addEventListener() {}, location: globalThis.location, history: globalThis.history, matchMedia: () => ({ matches: false }), scrollTo() {}, top: null, self: null };
  globalThis.window.top = globalThis.window; globalThis.window.self = globalThis.window;
  const code = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const at = code.lastIndexOf('  boot();');
  const realSI = globalThis.setInterval;
  globalThis.setInterval = (f, ms) => { const id = realSI(f, ms); if (id && id.unref) id.unref(); return id; };
  try {
    vm.runInThisContext(readFileSync(new URL('../src/ui/nudges-ui.js', import.meta.url), 'utf8'));
    vm.runInThisContext(readFileSync(new URL('../src/ui/push-ui.js', import.meta.url), 'utf8'));
    vm.runInThisContext(code.slice(0, at) + '  globalThis.__lifeosUI = { ctx: nudgeCtx };\n})();');
  } finally { globalThis.setInterval = realSI; }
  UI = globalThis.__lifeosUI;
  return UI;
}
// A page loaded afresh (the module's own memory empty), as on the lock screen after a reload.
function loadUIFresh() { vm.runInThisContext(readFileSync(new URL('../src/ui/push-ui.js', import.meta.url), 'utf8')); }
// The app's context, with act, notices and render captured here.
function ctx() {
  const c = Object.assign({}, loadUI().ctx()), seen = { notices: [], renders: 0 };
  c.act = (fn) => Promise.resolve().then(fn).catch((e) => { seen.notices.push(['err', e.message]); });
  c.setNotice = (k, m) => { seen.notices.push([k, m]); };
  c.render = () => { seen.renders++; };
  c.seen = seen;
  return c;
}
const test = (name, fn) => nodeTest(name, async (t) => { loadUI(); browser(); fastKeys(); O._reset(); try { return await fn(t); } finally { try { L.pushUI.onLock(); } catch (e) { /* none */ } O._reset(); try { P.close(); } catch (e) { /* closed */ } try { S.lock(); } catch (e) { /* locked */ } S._setAdapter(NOSTORE); realKeys(); } });
async function vault(state) { S._setAdapter(memAdapter()); S.lock(); await S.init(PASS); if (state) await S.replaceState(state); }
const TODAY = N.nowLocal().date;
const ago = (n) => { const p = TODAY.split('-').map(Number); return new Date(Date.UTC(p[0], p[1] - 1, p[2] - n)).toISOString().slice(0, 10); };
const text = (n) => (n ? n.textContent : '');
const byId = (n, id) => n.find((x) => x.id === id);
const click = (n, id) => { const b = byId(n, id); assert.ok(b, 'button ' + id); return b.on.click(); };
// Long enough for the async turn-on to finish when the whole suite runs in parallel (30 ms was too short under load).
const settle = () => new Promise((r) => setTimeout(r, 200));
const kv = () => B.idb.kv();
function world(o) {
  const s = S.validateState(S.defaultState());
  N.startOnce(s, ago(20));
  const a = G.add(s, { name: 'Channel tool', kind: 'app', stage: 'building' }, ago(20));
  const b = G.add(s, { name: 'Lead tool', kind: 'app', stage: 'spec' }, ago(20));
  // Every day at 06:30 and 21:00, so the next week always has alert times whatever the hour now.
  const w = {}; for (const d of N.DAYS) w[d] = ['06:30', '21:00'];
  N.setSettings(s, Object.assign({ windows: w }, o && o.settings));
  return { s: S.validateState(s), a, b };
}

test('the card: unsupported here, ready to turn on, blocked, and on with the next alert, a test and an off button', async () => {
  await vault(world().s);
  const c = ctx();
  globalThis.location.protocol = 'http:';
  assert.ok(byId(L.pushUI.card(c), 'push-unsupported'));
  globalThis.location.protocol = 'https:';
  await L.pushUI.afterUnlock(c);
  let card = L.pushUI.card(c);
  assert.ok(byId(card, 'push-on-btn') && !byId(card, 'push-on'));
  assert.match(text(card), /The server gets only the times/);
  assert.match(text(card), /outside the encrypted vault/);
  B.perm = 'denied'; await L.pushUI.afterUnlock(c);
  assert.ok(byId(L.pushUI.card(c), 'push-blocked'));
  B.perm = 'default'; await L.pushUI.afterUnlock(c);
  await click(L.pushUI.card(c), 'push-on-btn'); await settle();
  card = L.pushUI.card(c);
  assert.ok(byId(card, 'push-on') && byId(card, 'push-test') && byId(card, 'push-off'));
  assert.match(text(byId(card, 'push-on')), /On for this device\s+Next alert: /);
  assert.ok(!/—|–/.test(text(card)));
});

test('turning on: asks the browser, sends only the push address, then only the times; the lines stay on this device', async () => {
  await vault(world().s);
  const c = ctx();
  await L.pushUI.afterUnlock(c);
  assert.equal(B.calls.length, 0, 'nothing is sent before alerts are on');
  await click(L.pushUI.card(c), 'push-on-btn'); await settle();
  assert.deepEqual(B.calls.map((x) => x.method + ' ' + x.path), ['GET /push/key', 'POST /push/subscribe', 'POST /push/schedule']);
  for (const x of B.calls) { assert.equal(x.redirect, 'manual'); assert.equal(x.credentials, 'same-origin'); }
  assert.equal(B.subOpts.userVisibleOnly, true); assert.equal(B.subOpts.applicationServerKey.length, 65);
  assert.deepEqual(B.calls[1].body, { endpoint: 'https://fcm.googleapis.com/fcm/send/xyz' });
  const sched = B.calls[2].body, box = kv().get('outbox');
  assert.deepEqual(Object.keys(sched).sort(), ['id', 'times']);
  assert.ok(box.length >= 3 && box.length <= 21, 'a week of alerts, at most 20');
  assert.deepEqual(sched.times, [...new Set(box.map((e) => e.at))]);
  assert.ok(sched.times.every((t) => Number.isInteger(t) && t > Date.now() && t <= Date.now() + 8 * 864e5));
  assert.ok(!/Channel tool|Lead tool/.test(JSON.stringify(B.calls)), 'no name reaches the server');
  for (const e of box) assert.match(e.id, /^[a-z0-9]{4,24}$/);
  assert.deepEqual(kv().get('device'), { id: '0123456789abcdef0123456789abcdef' });
  assert.equal(N.settingsOf(c.mainState()).phone.on, true);
  assert.match(c.seen.notices.at(-1)[1], /Phone alerts are on for this device\. \d+ alerts are set for the next week\./);
});

test('"Never the name" keeps every name off the phone, and private items never become alerts', async () => {
  const w = world({ settings: { phone: { text: 'generic', step: true } } });
  await (async () => { const s0 = w.s; N.setPlan(s0, 'progress:' + w.a.id, { firstStep: 'Fix the Channel tool login' }, { today: TODAY }); })();
  await vault(w.s);
  const c = ctx();
  await L.pushUI.afterUnlock(c);
  await click(L.pushUI.card(c), 'push-on-btn'); await settle();
  const box = kv().get('outbox');
  assert.ok(box.length > 0);
  for (const e of box) { assert.equal(e.title, 'Dashboard'); assert.ok(!/Channel tool|Lead tool/.test(e.body + e.step), e.body); assert.equal(e.step, '', 'and no first step, even with the step shown elsewhere'); }
  assert.ok(box.every((e) => e.ref === 'progress:' + w.a.id || e.ref === 'progress:' + w.b.id || (e.ref === 'due:day' && e.due === true)));
  await P.setUp(PASS + '-private');
  await P.moveIn('progress', w.a.id);
  await L.pushUI.refresh(c);
  assert.ok(kv().get('outbox').every((e) => e.ref !== 'progress:' + w.a.id), 'a private item never reaches the phone');
});

test('a planned time at the same minute as a window sends that time once, so the server never refuses the week', async () => {
  const w = world();
  const d = new Date(Date.now() + 864e5), day = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  N.setPlan(w.s, 'progress:' + w.a.id, { firstStep: 'Open it', cue: 'After coffee', planAt: day + 'T21:00' }, { today: TODAY });
  G.add(w.s, { name: 'Third tool', kind: 'app', stage: 'building' }, ago(20));
  await vault(S.validateState(w.s));
  const c = ctx();
  await L.pushUI.afterUnlock(c);
  await click(L.pushUI.card(c), 'push-on-btn'); await settle();
  const sched = B.calls.find((x) => x.path === '/push/schedule').body;
  assert.equal(new Set(sched.times).size, sched.times.length);
  assert.ok(kv().get('outbox').length > sched.times.length, 'two lines share the planned minute');
});

test('alerts off in the nudge settings: nothing is scheduled; the server forgetting this device turns it off here', async () => {
  await vault(world().s);
  const c = ctx();
  await L.pushUI.afterUnlock(c);
  await click(L.pushUI.card(c), 'push-on-btn'); await settle();
  await c.commit(function (x) { N.setSettings(x, { phone: { on: false } }); }, 'test');
  assert.equal(await L.pushUI.refresh(c), 0);
  assert.deepEqual(B.calls.at(-1).body.times, []); assert.deepEqual(kv().get('outbox'), []);
  B.answer = (p) => (p === '/push/schedule' ? { ok: false, status: 404, type: 'basic', json: async () => ({ error: 'This device is not set up for phone alerts. Turn them on again.' }) } : null);
  await L.pushUI.refresh(c); await settle();
  assert.equal(kv().get('device'), undefined);
  assert.ok(byId(L.pushUI.card(c), 'push-on-btn'));
});

test('an expired site sign-in shows a plain message, never a broken page', async () => {
  await vault(world().s);
  const c = ctx();
  await L.pushUI.afterUnlock(c);
  B.answer = () => ({ ok: false, status: 0, type: 'opaqueredirect', json: async () => ({}) });
  await click(L.pushUI.card(c), 'push-on-btn'); await settle();
  assert.deepEqual(c.seen.notices.at(-1), ['err', 'Your sign-in to the site has expired. Reload Dashboard, then try again.']);
  assert.equal(kv().get('device'), undefined);
  B.answer = null; B.grant = 'denied';
  await click(L.pushUI.card(c), 'push-on-btn'); await settle();
  assert.match(c.seen.notices.at(-1)[1], /notifications are not allowed for this site/);
  B.grant = null;
});

test('taps from a locked phone are applied at the next unlock: shown, Tomorrow, a logged session, and a running timer carries over', async () => {
  const w = world();
  await vault(w.s);
  const c = ctx(), ra = 'progress:' + w.a.id, rb = 'progress:' + w.b.id, t0 = Date.now() - 4 * 60e3;
  await L.pushUI.afterUnlock(c);
  kv().set('inbox', [{ type: 'shown', ref: rb, at: Date.now() - 3600e3, level: 4 }, { type: 'session', ref: rb, at: Date.now() - 600e3, min: 12 },
    { type: 'snooze', ref: rb, at: Date.now() - 300e3 }, { type: 'start', ref: ra, at: t0, level: 4 }, { type: 'snooze', ref: 'progress:nope', at: Date.now() }]);
  kv().set('timer', { id: 'abcd1', ref: ra, at: t0, min: 10 });
  await L.pushUI.afterUnlock(c);
  const ns = N.stateOf(c.mainState());
  assert.equal(kv().get('inbox'), undefined); assert.equal(kv().get('timer'), undefined);
  const t = N.timerOf(c.mainState());
  assert.ok(t && t.ref === ra && t.at === t0 && t.min === 10, 'the lock-free timer goes on in Dashboard');
  assert.ok(ns.sessions.some((x) => x.ref === rb && x.min === 12));
  assert.ok(ns.items[rb].snooze > TODAY, 'Tomorrow on the alert snoozes it');
  assert.ok(ns.log.some((x) => x.ref === rb && x.out === 'sent' && x.ch === 'phone'));
  assert.equal(ns.log.filter((x) => x.ref === ra && x.out === 'started').length, 1, 'one start, not two');
});

test('the lock-free Start screen: shows only what the alert showed, runs a timer, and leaves the minutes for the next unlock', async () => {
  const w = world();
  await vault(w.s);
  const c = ctx(), ra = 'progress:' + w.a.id;
  S.lock();
  assert.deepEqual(L.pushUI.fromHash('#nudge=abcd1&go=1'), { id: 'abcd1', go: true });
  assert.deepEqual(L.pushUI.fromHash('#nudge=abcd1'), { id: 'abcd1', go: false });
  for (const bad of ['#nudge=AB', '#nudge=<x>', '#nudge=abcd1&go=2', '#other', '', null]) assert.equal(L.pushUI.fromHash(bad), null, String(bad));
  kv().set('outbox', [{ id: 'abcd1', at: Date.now() - 60e3, ref: ra, level: 3, title: 'Dashboard', body: 'Your app has waited 20 days.', step: 'Open the repo', min: 15 }]);
  let left = 0;
  const leave = () => { left++; };
  let scr = L.pushUI.startScreen(c, { id: 'abcd1', go: false }, leave);
  assert.match(text(scr), /Opening your next step/);
  await settle();
  scr = L.pushUI.startScreen(c, { id: 'abcd1', go: false }, leave);
  assert.match(text(scr), /Dashboard is still locked\. This screen shows only what the alert showed\./);
  assert.match(text(scr), /Your app has waited 20 days\.First step: Open the repo/);
  assert.ok(!/Channel tool/.test(text(scr)));
  await click(scr, 'ns-start'); await settle();
  scr = L.pushUI.startScreen(c, { id: 'abcd1', go: false }, leave);
  assert.match(text(byId(scr, 'ns-left')), /^1[45]:\d\d left$/);
  assert.equal(kv().get('timer').min, 15);
  kv().set('timer', Object.assign(kv().get('timer'), { at: Date.now() - 7 * 60e3 }));
  L.pushUI.startScreen(c, { id: 'zzzz9', go: false }, leave); await settle();
  scr = L.pushUI.startScreen(c, { id: 'abcd1', go: false }, leave); await settle();
  scr = L.pushUI.startScreen(c, { id: 'abcd1', go: false }, leave);
  await click(scr, 'ns-done'); await settle();
  assert.match(c.seen.notices.at(-1)[1], /^7 minutes saved on this device\. Dashboard adds them when you next unlock\.$/);
  const inbox = kv().get('inbox');
  assert.deepEqual(inbox.map((e) => e.type), ['start', 'session']); assert.equal(inbox[1].min, 7);
  assert.equal(kv().get('timer'), undefined);
  scr = L.pushUI.startScreen(c, { id: 'abcd1', go: false }, leave);
  await click(scr, 'ns-snooze'); await settle();
  assert.equal(kv().get('inbox').at(-1).type, 'snooze'); assert.equal(left, 1, 'Tomorrow returns to the lock screen');
  assert.equal(S.isUnlocked(), false, 'nothing here unlocked the vault');
  const gone = L.pushUI.startScreen(c, { id: 'qqqq1', go: true }, leave); await settle();
  assert.ok(byId(L.pushUI.startScreen(c, { id: 'qqqq1', go: true }, leave), 'ns-gone'), gone && 'an alert no longer here');
});

test('Start on the alert starts the timer by itself; the test alert opens nothing', async () => {
  const w = world();
  await vault(w.s);
  const c = ctx(), ra = 'progress:' + w.a.id;
  S.lock();
  kv().set('outbox', [{ id: 'abcd2', at: Date.now(), ref: ra, level: 2, title: 'Dashboard', body: 'A small next step.', step: '', min: 10 }, { id: 'test01', test: true, at: Date.now(), ref: '', level: 0, title: 'Dashboard', body: 'Phone alerts work on this device.', step: '', min: 0 }]);
  L.pushUI.startScreen(c, { id: 'abcd2', go: true }, () => {}); await settle();
  assert.equal(kv().get('timer').ref, ra);
  assert.deepEqual(kv().get('inbox').map((e) => e.type), ['start']);
  L.pushUI.startScreen(c, { id: 'test01', go: true }, () => {}); await settle();
  assert.ok(byId(L.pushUI.startScreen(c, { id: 'test01', go: true }, () => {}), 'ns-gone'));
});

test('turning off forgets this device on the server and here; Erase removes the alert store', async () => {
  await vault(world().s);
  const c = ctx();
  await L.pushUI.afterUnlock(c);
  await click(L.pushUI.card(c), 'push-on-btn'); await settle();
  await click(L.pushUI.card(c), 'push-off'); await settle();
  assert.deepEqual(B.calls.at(-1), { path: '/push/device', method: 'DELETE', body: { id: '0123456789abcdef0123456789abcdef' }, redirect: 'manual', credentials: 'same-origin' });
  assert.equal(B.unsubscribed, true); assert.equal(kv().get('device'), undefined); assert.equal(kv().get('outbox'), undefined);
  assert.ok(byId(L.pushUI.card(c), 'push-on-btn'));
  await click(L.pushUI.card(c), 'push-on-btn'); await settle();
  await L.pushUI.onErase(); await settle();
  assert.equal(B.idb.dbs.has('lifeos-nudge'), false);
  assert.equal(B.calls.at(-1).method, 'DELETE');
});

test('Start over on the lock screen, where alerts were never loaded, still has the server forget this phone', async () => {
  await vault(world().s);
  const c = ctx();
  await L.pushUI.afterUnlock(c);
  await click(L.pushUI.card(c), 'push-on-btn'); await settle();
  S.lock(); L.pushUI.onLock();
  loadUIFresh();
  B.calls = [];
  await globalThis.LifeOS.pushUI.onErase(); await settle();
  assert.deepEqual(B.calls.map((x) => x.method + ' ' + x.path), ['DELETE /push/device']);
  assert.equal(B.unsubscribed, true); assert.equal(B.idb.dbs.has('lifeos-nudge'), false);
});

test('an alert tapped while Dashboard is open reaches the page only with a well-formed id', async () => {
  const got = [];
  L.pushUI.listen((o) => got.push(o));
  const m = B.swListeners.message;
  m({ data: { type: 'lifeos-nudge', id: 'abcd1', go: true } });
  m({ data: { type: 'lifeos-nudge', id: 'abcd1', go: 'yes' } });
  m({ data: { type: 'lifeos-nudge', id: '' } }); m({ data: { type: 'other', id: 'abcd1' } }); m({ data: null }); m({});
  assert.deepEqual(got, [{ id: 'abcd1', go: true }, { id: 'abcd1', go: false }]);
});

test('after a saved change the week of alerts is worked out again, a few seconds later, once', async () => {
  await vault(world().s);
  const c = ctx();
  await L.pushUI.afterUnlock(c);
  await click(L.pushUI.card(c), 'push-on-btn'); await settle();
  const realST = globalThis.setTimeout, timers = [];
  globalThis.setTimeout = (f, ms) => { if (ms === 3000) { timers.push(f); return { unref() {} }; } return realST(f, ms); };
  try {
    L.pushUI.afterRender(c);
    assert.equal(timers.length, 0, 'nothing changed');
    await c.commit(function (x) { G.add(x, { name: 'New site', kind: 'website', stage: 'idea' }, TODAY); }, 'test');
    L.pushUI.afterRender(c); L.pushUI.afterRender(c);
    assert.equal(timers.length, 1);
  } finally { globalThis.setTimeout = realST; }
  const n = B.calls.length;
  timers[0](); await settle();
  assert.equal(B.calls.length, n + 1); assert.equal(B.calls.at(-1).path, '/push/schedule');
});
