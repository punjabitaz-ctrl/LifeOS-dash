// v2.8.0 Release C (SPEC.md "v2.8.0 addendum: Release C"): nudges learn from what the owner answers. Lines passed over three times rest
// for three weeks while five stay in turn; phone alert times whose last four alerts went unanswered rest for a week and the best times
// go first; with learning off, or nothing learned yet, everything is exactly as in 2.7.0. Counts only, schema 27, merge sync takes the
// larger count per line, and the service worker sends the line and the planned time back with each shown alert.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { L } from './_load.mjs';
import { fastKeys, realKeys, clone } from './_archive.mjs';
import { swFor } from '../build.mjs';
import { fakeIDB } from './_fakeidb.mjs';

const view = (k) => new Proxy({}, { get: (_, p) => L[k][p] });
const S = view('store'), O = view('ops'), G = view('progress'), P = view('priv'), N = view('nudges');
const NOSTORE = { get: async () => { throw new Error('NO_STORAGE'); }, set: async () => { throw new Error('NO_STORAGE'); }, del: async () => { throw new Error('NO_STORAGE'); } };
const test = (name, fn) => nodeTest(name, async (t) => { fastKeys(); O._reset(); try { return await fn(t); } finally { O._reset(); try { P.close(); } catch (e) { /* closed */ } try { S.lock(); } catch (e) { /* locked */ } S._setAdapter(NOSTORE); realKeys(); } });

const D0 = '2026-12-07'; // a Monday
const add = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const at = (d, hm) => ({ date: d, min: Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5)) });
const dn = (d) => Math.round(Date.parse(d + 'T00:00:00Z') / 864e5);
const localIso = (d, hm) => { const p = d.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2], Number(hm.slice(0, 2)), Number(hm.slice(3, 5))).toISOString(); };
const localMs = (d, hm) => Date.parse(localIso(d, hm));
const fresh = () => S.validateState(clone(S.defaultState()));
function one(o) {
  const s = fresh();
  s.nudges.startedOn = D0;
  const x = G.add(s, Object.assign({ name: 'Channel tool', kind: 'app', stage: 'building', waitingOn: 'you' }, o || {}), D0);
  return { s, x, ref: 'progress:' + x.id };
}
const VALS = { name: 'Channel tool', step: 'write the first heading', days: 4, cue: 'after lunch' };
const DASH = /—|–/;

// ---------------------------------------------------------------- settings
test('settings: learning is on and the co-working link empty by default; the link must be https with no user name, password or spaces', () => {
  const s = fresh();
  assert.equal(N.settingsOf(s).learn, true); assert.equal(N.settingsOf(s).focusLink, '');
  N.setSettings(s, { learn: false, focusLink: ' https://meet.example.com/room-1 ' });
  assert.equal(s.nudges.settings.learn, false);
  assert.equal(s.nudges.settings.focusLink, 'https://meet.example.com/room-1');
  S.validateState(s);
  for (const bad of ['http://meet.example.com/x', 'javascript:alert(1)', 'https://user:pw@example.com/', 'https://example.com/a b', 'https://' + 'a'.repeat(300) + '.com', 'meet.example.com', 'data:text/html,hi']) {
    assert.throws(() => N.setSettings(s, { focusLink: bad }), /co-working room link/, bad);
  }
  N.setSettings(s, { focusLink: '' });
  assert.equal(s.nudges.settings.focusLink, '');
  for (const bad of ['http://x.com/', 1, 'https://a:b@x.com/']) {
    const t = fresh(); t.nudges.settings = Object.assign(N.defaultSettings(), { focusLink: bad });
    assert.throws(() => S.validateState(t), /co-working room link/);
  }
  const u = fresh(); u.nudges.settings = Object.assign(N.defaultSettings(), { learn: 'yes' });
  assert.throws(() => S.validateState(u));
});

// ---------------------------------------------------------------- wording
test('wording: each card carries the line it shows; with nothing learned, or learning off, the line is the same as in 2.7.0', () => {
  const { s } = one();
  for (let k = 0; k < 12; k++) {
    const d = add(D0, k), cs = N.candidates(s, at(d, '12:00'));
    for (const c of cs) {
      assert.match(c.w, /^[a-z.0-9]+:\d+$/);
      const [key, i] = c.w.split(':');
      assert.equal(key, N.keyOf(c));
      assert.ok(N.linesOf(key)[Number(i)], 'the line exists');
      assert.equal(N.lineFor(Object.assign({}, c), d, {}), c.line, 'no stats: same line');
      assert.equal(N.lineFor(Object.assign({}, c), d, { [key]: { [i]: [2, 1, dn(d)] } }), c.line, 'nothing resting: same line');
    }
  }
  // Every list's fixed rotation is kept: the same seed walks the lines over consecutive days.
  const seen = new Set();
  for (let k = 0; k < 7; k++) seen.add(N.pick('do.1', VALS, 'progress:p1|start|1', add(D0, k), null).i);
  assert.equal(seen.size, 7, 'a week shows seven different lines');
});

test('wording: a line passed over three times rests for three weeks, five lines always stay in turn, and an answered line never rests', () => {
  const key = 'do.1', n = N.linesOf(key).length, today = add(D0, 10);
  assert.ok(n >= 7);
  const stats = { [key]: { 1: [3, 0, dn(today) - 1], 2: [4, 0, dn(today) - 2], 3: [5, 0, dn(today) - 3], 4: [9, 2, dn(today)] } };
  // 1, 2 and 3 rest; n - 3 stay; enough come back (the least shown first) to keep five in turn.
  const keep = Math.max(0, 5 - (n - 3)), back = [1, 2, 3].slice(0, keep);
  const idx = new Set();
  for (let k = 0; k < 40; k++) idx.add(N.pick(key, VALS, 'progress:x' + k, today, stats).i);
  for (const r of [1, 2, 3]) if (!back.includes(r)) assert.ok(!idx.has(r), 'line ' + r + ' rests');
  assert.ok(idx.has(4), 'an answered line stays in turn');
  assert.ok(idx.size >= Math.min(5, n) - 1, 'the rotation still spreads over the lines in turn');
  // After 21 days from its last showing, a line comes back.
  const later = add(today, 21), idx2 = new Set();
  for (let k = 0; k < 60; k++) idx2.add(N.pick(key, VALS, 'progress:x' + k, later, stats).i);
  assert.ok(idx2.has(1) && idx2.has(2), 'rested lines come back after three weeks');
  // A list where every line rests still keeps five in turn.
  const all = { [key]: {} };
  for (let i = 0; i < n; i++) all[key][i] = [3, 0, dn(today)];
  const idx3 = new Set();
  for (let k = 0; k < 80; k++) idx3.add(N.pick(key, VALS, 'progress:y' + k, today, all).i);
  assert.equal(idx3.size, 5, 'five lines stay in turn');
  assert.deepEqual([...idx3].sort((a, b) => a - b), [0, 1, 2, 3, 4], 'the least shown come back first, then the lowest');
});

test('wording: with learning off, a resting line still shows and no action is counted', () => {
  const { s, ref } = one();
  const d = add(D0, 3), c0 = N.candidates(s, at(d, '12:00'))[0];
  const [key, i] = c0.w.split(':');
  s.nudges.words = { [key]: { [i]: [3, 0, dn(d) - 1] } };
  const c1 = N.candidates(s, at(d, '12:00'))[0];
  assert.notEqual(c1.w, c0.w, 'learning on: the passed-over line rests');
  N.setSettings(s, { learn: false });
  const c2 = N.candidates(s, at(d, '12:00'))[0];
  assert.equal(c2.w, c0.w, 'learning off: the fixed rotation');
  N.start(s, ref, 10, { today: d, level: c2.level, ch: 'app', w: c2.w });
  assert.deepEqual(s.nudges.words, { [key]: { [i]: [3, 0, dn(d) - 1] } }, 'nothing counted');
  assert.equal(s.nudges.log.at(-1).w, c2.w, 'the log still says which line was on the card');
  assert.equal(N.needsSeen(s, at(d, '12:00')), false);
});

// ---------------------------------------------------------------- app counts
test('counts: an action on a card counts its line as shown and answered; the top card counts as shown once a day at unlock', () => {
  const { s, ref } = one();
  const d = add(D0, 2), now = at(d, '09:00'), c = N.candidates(s, now)[0];
  const [key, i] = c.w.split(':');
  assert.equal(N.needsSeen(s, now), true);
  assert.equal(N.seen(s, now), true);
  assert.deepEqual(s.nudges.words[key][i], [1, 0, dn(d)]);
  assert.equal(N.needsSeen(s, now), false, 'once a day');
  assert.equal(N.seen(s, now), false);
  N.setDate(s, ref, add(d, 2), { today: d, level: c.level, ch: 'app', w: c.w });
  assert.deepEqual(s.nudges.words[key][i], [1, 1, dn(d)], 'answered; shown was already counted today');
  const e = s.nudges.log.at(-1);
  assert.equal(e.out, 'dated'); assert.equal(e.w, c.w); assert.equal(e.ch, 'app');
  // A snooze is not an answer; a bad line name is ignored.
  N.snooze(s, ref, { today: d, level: c.level, ch: 'app', w: 'do.9:99' });
  assert.equal(s.nudges.log.at(-1).w, undefined);
  assert.deepEqual(s.nudges.words[key][i], [1, 1, dn(d)]);
  // Next day: shown again.
  const d2 = add(d, 3), c2 = N.candidates(s, at(d2, '09:00'))[0];
  N.seen(s, at(d2, '09:00'));
  const [k2, i2] = c2.w.split(':');
  assert.ok(s.nudges.words[k2][i2][0] >= 1);
  assert.equal(s.nudges.words[k2][i2][2], dn(d2));
  S.validateState(s);
});

test('counts: big counts halve so recent answers weigh more, and answered never passes shown', () => {
  const { s, ref } = one();
  s.nudges.words = { 'do.1': { 0: [30, 12, dn(D0)] } };
  const c = Object.assign({}, N.candidates(s, at(D0, '09:00'))[0], { w: 'do.1:0' });
  N.start(s, ref, 10, { today: add(D0, 1), level: c.level, ch: 'app', w: 'do.1:0' });
  assert.deepEqual(s.nudges.words['do.1'][0], [16, 7, dn(add(D0, 1))], '31 shown and 13 answered halve to 16 and 6, then this answer');
  const t = fresh(); t.nudges.words = { 'do.1': { 0: [2, 5, 1] } };
  assert.deepEqual(S.validateState(t).nudges.words['do.1'][0], [2, 2, 1], 'answered is capped at shown');
});

// ---------------------------------------------------------------- phone counts
test('phone: a shown alert brings its line and time; an action within three hours answers it and credits the line, a later one does not', () => {
  const { s, ref } = one();
  const t0 = localMs(add(D0, 3), '10:00');
  N.ingest(s, [{ type: 'shown', ref, at: t0, level: 1, w: 'pg:2', slot: 600 }], { today: add(D0, 3) });
  const sent = s.nudges.log.at(-1);
  assert.equal(sent.out, 'sent'); assert.equal(sent.ch, 'phone'); assert.equal(sent.w, 'pg:2'); assert.equal(sent.slot, 600); assert.equal(sent.r, undefined);
  assert.deepEqual(s.nudges.words.pg[2], [1, 0, dn(add(D0, 3))]);
  N.ingest(s, [{ type: 'start', ref, at: t0 + 2 * 3600e3, level: 1 }], { today: add(D0, 3) });
  assert.equal(sent.r, true, 'answered');
  assert.deepEqual(s.nudges.words.pg[2], [1, 1, dn(add(D0, 3))]);
  S.validateState(s);
  // Four hours later is not an answer to the alert.
  const b = one(), t1 = localMs(add(D0, 3), '07:00');
  N.ingest(b.s, [{ type: 'shown', ref: b.ref, at: t1, level: 1, w: 'pg:3', slot: 420 }, { type: 'start', ref: b.ref, at: t1 + 4 * 3600e3, level: 1 }], { today: add(D0, 3) });
  assert.equal(b.s.nudges.log.find((e) => e.out === 'sent').r, undefined);
  assert.deepEqual(b.s.nudges.words.pg[3], [1, 0, dn(add(D0, 3))]);
  // A shown alert with a bad line or time keeps neither.
  const c = one();
  N.ingest(c.s, [{ type: 'shown', ref: c.ref, at: t0, level: 1, w: '<b>', slot: 2000 }], { today: add(D0, 3) });
  const e = c.s.nudges.log.at(-1);
  assert.equal(e.w, undefined); assert.equal(e.slot, undefined);
  assert.equal(c.s.nudges.words, undefined);
});

test('phone: an action already made on this device before the alert came in still answers it, once', () => {
  const { s, ref } = one();
  const today = N.nowLocal().date;
  N.start(s, ref, 10, { today });
  N.cancelTimer(s);
  const t0 = Date.now() - 3600e3;
  N.ingest(s, [{ type: 'shown', ref, at: t0, level: 2, w: 'pg:1', slot: 600 }], { today });
  const sent = s.nudges.log.find((e) => e.out === 'sent');
  assert.equal(sent.r, true);
  assert.equal(s.nudges.words.pg[1][1], 1);
  N.setDate(s, ref, add(today, 3), { today });
  assert.equal(s.nudges.words.pg[1][1], 1, 'credited once');
});

// ---------------------------------------------------------------- alert times
function phoneWorld() {
  const s = fresh(); s.nudges.startedOn = add(D0, -30);
  const a = G.add(s, { name: 'Secret name one', waitingOn: 'you', stage: 'building' }, add(D0, -30));
  const b = G.add(s, { name: 'Secret name two', waitingOn: 'you', stage: 'building' }, add(D0, -30));
  const win = {}; for (const d of N.DAYS) win[d] = ['10:00', '15:00'];
  N.setSettings(s, { windows: win, phone: { on: true, perDay: 2 } });
  return { s, refs: ['progress:' + a.id, 'progress:' + b.id] };
}
const sendAt = (s, ref, d, hm, r) => { const e = { at: localIso(d, hm), ref, level: 2, ch: 'phone', out: 'sent', slot: Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3)) }; if (r) e.r = true; s.nudges.log.push(e); };

test('alert times: a time whose last four alerts went unanswered rests for a week, the best time goes first, and alerts carry line and time', () => {
  const { s, refs } = phoneWorld(), now = at(D0, '08:00');
  const base = N.outbox(s, now);
  assert.ok(base.some((e) => e.slot === 600) && base.some((e) => e.slot === 900), 'both times in use before anything is learned');
  const hmOf = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  for (const e of base) { assert.match(e.w, /^(pg|pk|decide):\d+$/); assert.equal(e.at, localMs(N.nowLocal(new Date(e.at)).date, hmOf(e.slot)), 'slot is the planned local time'); }
  for (let k = 4; k >= 1; k--) { sendAt(s, refs[0], add(D0, -k), '10:00'); sendAt(s, refs[1], add(D0, -k), '15:00', true); }
  const ts = N.timeStats(s, now);
  assert.deepEqual(ts.map((x) => [x.time, x.sent, x.answered, x.restUntil]), [['10:00', 4, 0, add(D0, 6)], ['15:00', 4, 4, '']]);
  const box = N.outbox(s, now);
  for (const e of box) {
    const d = N.nowLocal(new Date(e.at)).date;
    if (d < add(D0, 6)) assert.equal(e.slot, 900, 'the resting time is skipped until ' + add(D0, 6));
  }
  assert.ok(box.some((e) => e.slot === 600 && N.nowLocal(new Date(e.at)).date === add(D0, 6)), 'it gets another try after a week');
  // Learning off: the set times again.
  N.setSettings(s, { learn: false });
  assert.deepEqual(N.outbox(s, now).map((e) => e.at), base.map((e) => e.at));
  N.setSettings(s, { learn: true });
  // When every time rests, the day keeps its best one.
  s.nudges.log = s.nudges.log.filter((e) => e.slot !== 900);
  for (let k = 4; k >= 1; k--) sendAt(s, refs[1], add(D0, -k), '15:00');
  const box2 = N.outbox(s, now).filter((e) => N.nowLocal(new Date(e.at)).date === D0);
  assert.equal(box2.length, 1, 'one time kept');
  assert.equal(box2[0].slot, 600, 'equal scores: the earlier time');
});

test('alert times: only the last four weeks count, and starting learning over forgets the lines and the earlier alerts', () => {
  const { s, refs } = phoneWorld(), now = at(D0, '08:00');
  for (let k = 40; k >= 37; k--) sendAt(s, refs[0], add(D0, -k), '10:00');
  assert.deepEqual(N.timeStats(s, now), [], 'older than 28 days');
  for (let k = 4; k >= 1; k--) sendAt(s, refs[0], add(D0, -k), '10:00');
  s.nudges.words = { pg: { 1: [5, 0, dn(D0) - 1] } };
  assert.equal(N.timeStats(s, now)[0].restUntil, add(D0, 6));
  N.resetLearning(s, D0);
  assert.deepEqual(s.nudges.words, {}); assert.equal(s.nudges.learnFrom, D0);
  assert.deepEqual(N.timeStats(s, now), [], 'alerts before the restart do not count');
  assert.ok(s.nudges.log.length >= 8, 'the log itself stays');
  S.validateState(s);
});

test('learning readout: times, the lines answered most with sample words, and the resting count; never an item name, never a dash', () => {
  const { s, refs } = phoneWorld(), now = at(D0, '08:00');
  for (let k = 4; k >= 1; k--) { sendAt(s, refs[0], add(D0, -k), '10:00'); sendAt(s, refs[1], add(D0, -k), '15:00', k % 2 === 0); }
  s.nudges.words = { 'do.1': { 0: [4, 3, dn(D0)], 1: [3, 0, dn(D0) - 2] }, pg: { 2: [6, 1, dn(D0)] }, 'followup.2': { 3: [2, 2, dn(D0)] } };
  const r = N.learning(s, now);
  assert.equal(r.on, true);
  assert.deepEqual(r.times.map((t) => [t.time, t.sent, t.answered, t.restUntil]), [['10:00', 4, 0, add(D0, 6)], ['15:00', 4, 2, '']]);
  assert.deepEqual(r.best.map((b) => b.w), ['followup.2:3', 'do.1:0', 'pg:2']);
  assert.equal(r.resting, 1);
  const json = JSON.stringify(r);
  assert.ok(!json.includes('Secret'), 'no item names');
  assert.ok(r.best.every((b) => !/[{}]/.test(b.text)), 'placeholders filled with sample words');
  assert.ok(!DASH.test(json));
  N.setSettings(s, { learn: false });
  assert.equal(N.learning(s, now).on, false);
});

// ---------------------------------------------------------------- stored shape
test('stored shape: schema 27 still; bad line names, times, answered marks and learning dates are refused', () => {
  const ok = fresh();
  ok.nudges.words = { 'do.1': { 0: [1, 0, 20000] }, pg: { 6: [2, 1, 20001] } };
  ok.nudges.learnFrom = D0;
  ok.nudges.log = [{ at: new Date().toISOString(), ref: 'progress:abc', level: 1, ch: 'phone', out: 'sent', w: 'pg:6', slot: 755, r: true }];
  const v = S.validateState(ok);
  assert.equal(v.schema, 27);
  assert.deepEqual(v.nudges.words, ok.nudges.words); assert.equal(v.nudges.learnFrom, D0);
  assert.deepEqual(v.nudges.log[0], ok.nudges.log[0]);
  const bad = [
    (s) => { s.nudges.words = { 'do.9': { 0: [1, 0, 1] } }; },
    (s) => { s.nudges.words = { 'do.1': { x: [1, 0, 1] } }; },
    (s) => { s.nudges.words = { 'do.1': { 0: [1, 0] } }; },
    (s) => { s.nudges.words = { 'do.1': { 0: [1001, 0, 1] } }; },
    (s) => { s.nudges.words = []; },
    (s) => { s.nudges.learnFrom = 'soon'; },
    (s) => { s.nudges.log = [{ at: 'x', ref: 'progress:abc', level: 1, ch: 'phone', out: 'sent', w: 'nope' }]; },
    (s) => { s.nudges.log = [{ at: 'x', ref: 'progress:abc', level: 1, ch: 'phone', out: 'sent', slot: 1440 }]; },
    (s) => { s.nudges.log = [{ at: 'x', ref: 'progress:abc', level: 1, ch: 'phone', out: 'sent', r: 'yes' }]; },
  ];
  for (const f of bad) { const s = fresh(); f(s); assert.throws(() => S.validateState(s), undefined, f.toString()); }
});

test('merge sync: counts changed on both copies take the larger number per line, with no conflict; a copy that started over wins', () => {
  const M = L.merge, base = fresh(), lo = fresh(), re = fresh();
  base.nudges.words = { 'do.1': { 0: [2, 1, 100] } };
  lo.nudges.words = { 'do.1': { 0: [3, 1, 101], 2: [1, 0, 101] } };
  re.nudges.words = { 'do.1': { 0: [2, 2, 102] }, pg: { 1: [1, 1, 102] } };
  const m = M.mergeState(base, lo, re, { prefer: 'local' });
  assert.deepEqual(m.state.nudges.words, { 'do.1': { 0: [3, 2, 102], 2: [1, 0, 101] }, pg: { 1: [1, 1, 102] } });
  assert.ok(!m.conflicts.some((c) => c.area === 'nudges'), 'no conflict');
  S.validateState(m.state);
  const reset = fresh(); reset.nudges.words = {}; reset.nudges.learnFrom = D0;
  const m2 = M.mergeState(base, reset, re, { prefer: 'local' });
  assert.deepEqual(m2.state.nudges.words, {});
  assert.equal(m2.state.nudges.learnFrom, D0);
  const m3 = M.mergeState(base, lo, base, { prefer: 'remote' });
  assert.deepEqual(m3.state.nudges.words, lo.nudges.words, 'one side changed: taken as is');
});

// ---------------------------------------------------------------- the service worker
function loadSW() {
  const handlers = {}, shown = [], idb = fakeIDB();
  const self = {
    location: { href: 'https://live.test/dist/sw.js', origin: 'https://live.test' },
    registration: { active: null, showNotification: async (t, opts) => { shown.push({ t, opts }); } },
    addEventListener: (t, f) => { handlers[t] = f; }, skipWaiting() {},
    clients: { claim: async () => {}, matchAll: async () => [], openWindow: async () => {} },
  };
  const ctx = vm.createContext({ self, caches: {}, indexedDB: idb, URL, Response, Uint8Array, String, JSON, Promise, Date, fetch: async () => { throw new Error('offline'); } });
  vm.runInContext(swFor(new URL('..', import.meta.url).pathname), ctx);
  const fire = async (type, ev) => { let p = Promise.resolve(); ev.waitUntil = (x) => { p = x; }; handlers[type](ev); await p; return ev; };
  return { shown, idb, fire };
}
test('service worker: the shown note carries the line and the planned time when they look right, and drops them otherwise', async () => {
  const w = loadSW(), now = Date.now();
  await w.fire('push', {});
  const kv = w.idb.kv();
  kv.set('outbox', [{ id: 'aaaa1', at: now - 60e3, ref: 'progress:p1', level: 2, title: 'LifeOS', body: 'A small next step is waiting.', step: '', min: 10, w: 'pg:4', slot: 775 }]);
  kv.delete('shown'); kv.delete('inbox');
  await w.fire('push', {});
  assert.deepEqual(JSON.parse(JSON.stringify(kv.get('inbox'))).map((e) => [e.type, e.w, e.slot]), [['shown', 'pg:4', 775]]);
  kv.set('outbox', [{ id: 'bbbb2', at: Date.now() - 30e3, ref: 'progress:p1', level: 2, title: 'LifeOS', body: 'x', step: '', min: 10, w: 'x'.repeat(30), slot: 99999 }]);
  kv.delete('inbox');
  await w.fire('push', {});
  const ev = JSON.parse(JSON.stringify(kv.get('inbox')))[0];
  assert.equal(ev.w, undefined); assert.equal(ev.slot, undefined);
});
