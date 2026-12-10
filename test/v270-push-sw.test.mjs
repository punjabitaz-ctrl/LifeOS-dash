// v2.7.0 Release B: the service worker's part in phone alerts. A push carries no text, so the worker shows the line LifeOS saved on the
// phone for the alert that is due, or a general line; it never catches up with a burst; Start and a tap on the alert open the lock-free
// Start screen (or tell an open LifeOS window); Tomorrow only notes the tap for the next unlock.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { swFor } from '../build.mjs';
import { fakeIDB } from './_fakeidb.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const plain = (x) => JSON.parse(JSON.stringify(x)); // objects made inside the worker's own context
function loadSW(o = {}) {
  const handlers = {}, shown = [], opened = [], posted = [], idb = o.idb || fakeIDB();
  const self = {
    location: { href: 'https://live.test/dist/sw.js', origin: 'https://live.test' },
    registration: { active: null, showNotification: async (t, opts) => { shown.push({ t, opts }); } },
    addEventListener: (t, f) => { handlers[t] = f; }, skipWaiting() {},
    clients: { claim: async () => {}, matchAll: async () => o.windows || [], openWindow: async (u) => { opened.push(u); } },
  };
  const ctx = vm.createContext({ self, caches: {}, indexedDB: idb, URL, Response, Uint8Array, String, JSON, Promise, Date, fetch: async () => { throw new Error('offline'); } });
  vm.runInContext(swFor(ROOT), ctx);
  const fire = async (type, ev) => { let p = Promise.resolve(); ev.waitUntil = (x) => { p = x; }; handlers[type](ev); await p; return ev; };
  return { handlers, shown, opened, posted, idb, fire };
}
// The store as push-ui.js leaves it: the next alert lines, written while LifeOS was unlocked.
async function seed(w, box, extra) {
  await w.fire('push', {}); // opens (and creates) the store with no alert due
  const kv = w.idb.kv();
  kv.set('outbox', box); kv.delete('shown'); kv.delete('inbox');
  for (const [k, v] of Object.entries(extra || {})) kv.set(k, v);
  w.shown.length = 0;
}
const entry = (id, at, o) => Object.assign({ id, at, ref: 'progress:p1', level: 2, title: 'Dashboard', body: 'A small next step on your app is waiting.', step: '', min: 10 }, o);

test('push: shows the line saved for the alert that is due, with Start and Tomorrow, and notes that it was shown', async () => {
  const w = loadSW(), now = Date.now();
  await seed(w, [entry('aaaa1', now - 60e3), entry('bbbb2', now + 3 * 3600e3, { body: 'Later one' })]);
  await w.fire('push', {});
  assert.equal(w.shown.length, 1);
  const n = w.shown[0];
  assert.equal(n.t, 'Dashboard'); assert.equal(n.opts.body, 'A small next step on your app is waiting.');
  assert.equal(n.opts.tag, 'lifeos-nudge');
  assert.deepEqual(plain(n.opts.actions.map((a) => a.action)), ['start', 'snooze']);
  assert.equal(n.opts.actions[0].title, 'Start 10 min'); assert.equal(n.opts.actions[1].title, 'Tomorrow');
  assert.deepEqual(plain(n.opts.data), { id: 'aaaa1', ref: 'progress:p1' });
  assert.equal(n.opts.icon, 'https://live.test/dist/icons/icon-192.png');
  const kv = w.idb.kv();
  assert.deepEqual(kv.get('shown'), ['aaaa1']);
  assert.deepEqual(kv.get('inbox').map((e) => [e.type, e.ref, e.level]), [['shown', 'progress:p1', 2]]);
  await w.fire('push', {});
  assert.equal(w.shown[1].opts.body, 'A next step is waiting in Dashboard.', 'the same alert is not shown twice; a stray push gets the general line');
  assert.equal(w.shown[1].opts.actions.length, 0);
});

test('push: a phone that was off shows only the latest due alert, never a burst, and one line with the first step when it is allowed', async () => {
  const w = loadSW(), now = Date.now();
  await seed(w, [entry('old01', now - 5 * 3600e3), entry('mid01', now - 2 * 3600e3), entry('new01', now - 30e3, { title: 'Podcast site', body: 'Day 4 on Podcast site.', step: 'Write the first heading' }), entry('gone1', now - 7 * 3600e3)]);
  await w.fire('push', {});
  assert.equal(w.shown.length, 1);
  assert.equal(w.shown[0].t, 'Podcast site');
  assert.equal(w.shown[0].opts.body, 'Day 4 on Podcast site.\nFirst step: Write the first heading');
  assert.deepEqual(w.idb.kv().get('shown').sort(), ['mid01', 'new01', 'old01'], 'the older due ones are marked shown too');
});

test('push: the test alert has no buttons and no project; a store that cannot open still shows the general line', async () => {
  const w = loadSW(), now = Date.now();
  await seed(w, [{ id: 'test1a', test: true, at: now, ref: '', level: 0, title: 'Dashboard', body: 'Phone alerts work on this device.', step: '', min: 0 }]);
  await w.fire('push', {});
  assert.equal(w.shown[0].opts.body, 'Phone alerts work on this device.');
  assert.equal(w.shown[0].opts.actions.length, 0); assert.deepEqual(plain(w.shown[0].opts.data), { id: 'test1a', ref: '' });
  assert.equal(w.idb.kv().get('inbox'), undefined, 'a test alert is not a nudge');
  const broken = loadSW({ idb: { open() { const r = {}; setTimeout(() => r.onerror && r.onerror(), 0); return r; } } });
  await broken.fire('push', {});
  assert.equal(broken.shown[0].opts.body, 'A next step is waiting in Dashboard.');
});

test('a tap: Start opens the lock-free Start screen with the timer, a tap on the body opens it without, Tomorrow only notes the tap', async () => {
  const w = loadSW();
  await seed(w, []);
  const note = (action, data) => ({ action, notification: { data, close() { this.closed = true; } } });
  const a = await w.fire('notificationclick', note('start', { id: 'aaaa1', ref: 'progress:p1' }));
  assert.equal(a.notification.closed, true);
  assert.deepEqual(w.opened, ['https://live.test/dist/lifeos#nudge=aaaa1&go=1']);
  await w.fire('notificationclick', note('', { id: 'aaaa1', ref: 'progress:p1' }));
  assert.equal(w.opened[1], 'https://live.test/dist/lifeos#nudge=aaaa1');
  await w.fire('notificationclick', note('', { id: '<script>', ref: '' }));
  assert.equal(w.opened[2], 'https://live.test/dist/lifeos', 'a strange id is dropped');
  await w.fire('notificationclick', note('snooze', { id: 'aaaa1', ref: 'progress:p1' }));
  assert.equal(w.opened.length, 3, 'Tomorrow opens nothing');
  assert.deepEqual(w.idb.kv().get('inbox').map((e) => [e.type, e.ref]), [['snooze', 'progress:p1']]);
});

test('a tap with Dashboard already open tells that window and focuses it, and never another site', async () => {
  const msgs = [], focused = [];
  const win = (url) => ({ url, postMessage: (m) => msgs.push([url, m]), focus: async () => { focused.push(url); } });
  const w = loadSW({ windows: [win('https://evil.test/x'), win('https://live.test/dist/lifeos')] });
  await w.fire('notificationclick', { action: 'start', notification: { data: { id: 'aaaa1', ref: 'progress:p1' }, close() {} } });
  assert.deepEqual(plain(msgs), [['https://live.test/dist/lifeos', { type: 'lifeos-nudge', id: 'aaaa1', go: true }]]);
  assert.deepEqual(focused, ['https://live.test/dist/lifeos']); assert.deepEqual(w.opened, []);
});
