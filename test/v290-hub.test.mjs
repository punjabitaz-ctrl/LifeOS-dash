// v2.9.0: Connected apps. The feeds Live, Work and Ppl write to the shared Drive app folder, read by Dashboard.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { L, memAdapter, PASS } from './_load.mjs';

const HF = globalThis.HubFeed;
const TOKEN = 'ya29.SECRETTOKENVALUE_1234567890abcdef';
const CODE = 'ABCD-EFGH-JKLM-NPQR-STUV-WXYZ';
const src = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

// A Drive app folder holding named files, as Google lists them.
function drive() {
  const d = { files: new Map(), calls: [] };
  const res = (status, body) => ({ status, ok: status >= 200 && status < 300, headers: { get: () => null }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  d.fetch = async (url, o) => {
    d.calls.push({ url, method: o.method });
    assert.equal(o.credentials, 'omit');
    const u = new URL(url);
    if (o.method !== 'GET') return res(500, 'no writes expected');
    if (u.pathname === '/drive/v3/files') {
      assert.equal(u.searchParams.get('spaces'), 'appDataFolder');
      const name = /name='([^']+)'/.exec(u.searchParams.get('q'))[1];
      return res(200, { files: [...d.files.entries()].filter(([, f]) => f.name === name).map(([id, f]) => ({ id, size: String(f.text.length) })) });
    }
    const m = /^\/drive\/v3\/files\/([A-Za-z0-9_-]+)$/.exec(u.pathname);
    if (m && u.searchParams.get('alt') === 'media') { const f = d.files.get(m[1]); return f ? res(200, f.text) : res(404, ''); }
    return res(500, 'x');
  };
  d.put = async (source, data, code, version) => {
    const text = await HF.seal(source, version || '1.0.0', data, code || CODE);
    const id = 'feed' + source + '0001';
    d.files.set(id, { name: 'hub-feed-' + source + '.json', text });
    return text;
  };
  return d;
}
const TODAY = '2026-12-10';
const LIVE = {
  units: 'metric', targets: { kcal: 2200, protein: 160, waterMl: 3000, sleepH: 8, steps: 9000 },
  days: [
    { d: '2026-12-08', kcal: 2000, protein: 150, waterMl: 2500, sleepH: 7, steps: 8000, sessions: 1, trainMin: 45, weightKg: 94.2, rhr: 58 },
    { d: '2026-12-10', kcal: 2400, protein: 170, waterMl: 3500, sleepH: 8, steps: 10000 },
    { d: '2026-11-01', weightKg: 96 },
  ],
  sessions: [{ d: '2026-12-08', name: 'Kettlebell strength', min: 45, rpe: 7 }],
};
async function setup(code) {
  L.store._setAdapter(memAdapter());
  L.store.lock();
  L.hub.clear();
  await L.store.init(PASS);
  if (code !== undefined) await L.store.commit((s) => { s.settings.hub = { code }; });
  const d = drive();
  L.sync._setFetch(d.fetch);
  L.sync._setToken(TOKEN, 3600);
  return d;
}

test('settings.hub: optional, defaults to no code, kept through clean, rejects junk', async () => {
  assert.deepEqual(L.store.defaultState().settings.hub, { code: '' });
  await setup(CODE);
  assert.equal(L.store.getState().settings.hub.code, CODE);
  const st = L.store.defaultState(); delete st.settings.hub;
  assert.deepEqual(L.store.validateState(st).settings.hub, { code: '' });
  const bad = L.store.defaultState(); bad.settings.hub = 'x';
  assert.throws(() => L.store.validateState(bad));
  const long = L.store.defaultState(); long.settings.hub = { code: 'x'.repeat(201) };
  assert.throws(() => L.store.validateState(long));
});

test('hubGet only reads the app folder: no writes, no other paths', async () => {
  await setup(CODE);
  await assert.rejects(L.sync.hubGet('/upload/drive/v3/files?uploadType=multipart'), /only reads/);
  await assert.rejects(L.sync.hubGet('/drive/v3/files/abc12345', { method: 'DELETE' }), /only reads/);
  await assert.rejects(L.sync.hubGet('/drive/v3/files/abc12345?alt=media', { method: 'PATCH' }), /only reads/);
  await assert.rejects(L.sync.hubGet('/drive/v3/files?q=x'), /only reads/);
  await assert.rejects(L.sync.hubGet('https://evil.example/drive/v3/files/abc12345?alt=media'), /only reads/);
  const r = await L.sync.hubGet('/drive/v3/files/abc12345?alt=media');
  assert.equal(r.status, 404);
});

test('refresh reads each feed, keeps the sealed copy here, opens it; lock clears; unlock reopens from the copy', async () => {
  const d = await setup(CODE);
  const text = await d.put('live', LIVE, CODE, '1.5.0');
  await d.put('work', { jobs: [{ id: 'j1', company: 'Anthropic', title: 'Partner lead', status: 'Interview', added: '2026-12-01', applied: '2026-12-02', resumes: 2, jdText: 'secret jd', url: 'https://x' }] });
  assert.equal(await L.hub.refresh(true), true);
  const f = L.hub.feed('live');
  assert.equal(f.appVersion, '1.5.0'); assert.ok(f.written > 0);
  assert.equal(f.data.days.length, 3); assert.equal(f.data.days[0].d, '2026-11-01', 'sorted by day');
  assert.equal(L.hub.feed('work').data.jobs[0].company, 'Anthropic');
  assert.ok(!('jdText' in L.hub.feed('work').data.jobs[0]) && !('url' in L.hub.feed('work').data.jobs[0]), 'unknown fields are dropped');
  assert.equal(L.hub.status('ppl').state, 'none');
  assert.equal(await L.store._kv().get('lifeos-hub-live'), text, 'the sealed copy is kept on this device');
  assert.ok(!JSON.stringify(L.store.getState()).includes('Kettlebell'), 'nothing from a feed goes into the vault');
  assert.ok(d.calls.every((c) => c.method === 'GET'), 'Dashboard never writes to Drive for the hub');
  // A second refresh within a minute does nothing unless forced; a forced one with nothing new changes nothing.
  const n = d.calls.length;
  assert.equal(await L.hub.refresh(false), false); assert.equal(d.calls.length, n);
  assert.equal(await L.hub.refresh(true), false);
  // Lock: everything opened is gone from memory.
  L.hub.clear();
  assert.equal(L.hub.feed('live'), null);
  // Unlock, offline: the kept copy opens with no Drive call.
  L.sync.disconnect();
  const m = d.calls.length;
  assert.equal(await L.hub.loadCached(), true);
  assert.equal(L.hub.feed('live').data.sessions[0].name, 'Kettlebell strength');
  assert.equal(d.calls.length, m);
  assert.equal(await L.hub.refresh(true), false, 'no refresh without Google sign-in');
});

test('a wrong hub code shows on that app line and opens nothing; no code reads nothing', async () => {
  const d = await setup('WRONG-CODE-1234');
  await d.put('live', LIVE, CODE);
  await L.hub.refresh(true);
  assert.equal(L.hub.feed('live'), null);
  assert.equal(L.hub.status('live').state, 'code');
  assert.match(L.hub.status('live').message, /hub code/);
  const d2 = await setup('');
  await d2.put('live', LIVE, CODE);
  assert.equal(await L.hub.refresh(true), false);
  assert.equal(d2.calls.length, 0);
  assert.equal(L.hub.status('live').state, 'off');
});

test('a file swapped from another app does not open', async () => {
  const d = await setup(CODE);
  const workText = await HF.seal('work', '1.0.0', { jobs: [] }, CODE);
  d.files.set('feedlive0001', { name: 'hub-feed-live.json', text: workText });
  await L.hub.refresh(true);
  assert.equal(L.hub.feed('live'), null);
  assert.equal(L.hub.status('live').state, 'invalid');
});

test('clean: numbers in range, real dates, text capped and stripped, caps on list length', () => {
  const live = L.hub.cleanLive({
    targets: { kcal: 1e9, protein: 150, sleepH: -1 },
    days: [{ d: '2026-02-30', kcal: 100 }, { d: '2026-12-01', kcal: 'lots', steps: 5000, weightKg: 1, evil: 'x' }, { d: '2026-12-01', steps: 1 }, { d: 'x' }, null],
    sessions: [{ d: '2026-12-01', name: '‮evil‬ <b>name</b>'.padEnd(200, 'x'), min: 99999, rpe: 11 }],
    checkins: [{ d: '2026-12-01', mood: 3, note: 'private' }],
  });
  assert.deepEqual(live.targets, { protein: 150 });
  assert.deepEqual(live.days, [{ d: '2026-12-01', steps: 5000 }]);
  assert.equal(live.sessions[0].name.length, 80); assert.ok(!live.sessions[0].name.includes('‮'));
  assert.equal(live.sessions[0].min, 0); assert.ok(!('rpe' in live.sessions[0]));
  assert.deepEqual(live.checkins, [{ d: '2026-12-01', mood: 3 }]);
  const work = L.hub.cleanWork({ jobs: Array.from({ length: 600 }, (_, i) => ({ id: 'j' + i, company: 'C', title: 'T', status: i === 0 ? 'Hacked' : 'Applied', added: '2026-12-01' })) });
  assert.equal(work.jobs.length, 499, 'capped at 500, bad status dropped');
  const ppl = L.hub.cleanPpl({ decisions: [{ id: 'a', d: '2026-12-01', person: 'Sam', principle: 'Law 4', outcome: '', followUp: 'soon', followUpDone: 'yes', summary: 'y'.repeat(300) }] });
  assert.deepEqual(ppl.decisions[0], { id: 'a', d: '2026-12-01', person: 'Sam', principle: 'Law 4', outcome: 'Not logged', followUp: null, followUpDone: false, summary: 'y'.repeat(140) });
  assert.throws(() => L.hub.clean('evil', {}));
});

test('summaries: Live week, Work counts, Ppl counts', () => {
  const w = L.hub.liveWeek(L.hub.cleanLive(LIVE), TODAY);
  assert.equal(w.from, '2026-12-04'); assert.equal(w.daysLogged, 2);
  assert.equal(w.kcal.value, 2200); assert.equal(w.kcal.days, 2);
  assert.equal(w.sessions, 1); assert.equal(w.trainMin, 45);
  assert.deepEqual(w.weight, { value: 94.2, d: '2026-12-08' });
  assert.equal(w.recent[0].name, 'Kettlebell strength');
  const wc = L.hub.workCounts(L.hub.cleanWork({ jobs: [
    { id: '1', company: 'A', title: 'x', status: 'Applied', added: '2026-12-01', applied: '2026-12-02' },
    { id: '2', company: 'B', title: 'y', status: 'Interview', added: '2026-10-01', applied: '2026-10-02' },
    { id: '3', company: 'C', title: 'z', status: 'Saved', added: '2026-12-09' },
  ] }), TODAY);
  assert.equal(wc.total, 3); assert.equal(wc.active, 2); assert.equal(wc.applied30, 1); assert.equal(wc.recent[0].company, 'C');
  const pc = L.hub.pplCounts(L.hub.cleanPpl({ decisions: [
    { id: '1', d: '2026-12-05', person: 'Sam', principle: 'Law 1', outcome: 'Worked', followUp: '2026-12-09' },
    { id: '2', d: '2026-12-06', person: 'Ana', principle: 'Law 2', followUp: '2026-12-20' },
    { id: '3', d: '2026-10-01', person: 'Old', principle: 'Law 3', outcome: 'Worked', followUp: '2026-10-05', followUpDone: true },
  ] }), TODAY);
  assert.equal(pc.last30, 2); assert.deepEqual(pc.outcomes, { 'Not logged': 1, Worked: 1 }); assert.equal(pc.due.length, 1); assert.equal(pc.due[0].person, 'Sam');
});

test('hub-feed.js is the shared file, built in; the hub never reaches a prompt, the digest or an error', () => {
  const b = src('build.mjs');
  assert.ok(b.includes("'hub-feed', 'hub'") && b.includes("optional('src/ui/hub-ui.js')"));
  const html = src('dist/lifeos.html');
  assert.ok(html.includes('hub-feed/v') && html.includes('L.hubUI'));
  for (const f of ['src/core/ai.js', 'src/core/memory.js', 'src/core/nudges.js', 'src/core/ops.js']) assert.ok(!/\bL\.hub\b|settings\.hub/.test(src(f)), f + ' does not read the hub');
});
