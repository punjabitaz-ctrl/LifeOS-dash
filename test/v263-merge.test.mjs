// v2.6.3: merge sync. Two devices that both changed the vault since the last sync are merged record by record against the copy as last
// synced (the base), on Google Drive and on the NAS. The AI provider and key never leave the device. Copies that cannot be merged safely
// still ask the owner to choose a copy.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { L, memAdapter, PASS, E } from './_load.mjs';
import { fastKeys, realKeys, clone } from './_archive.mjs';
import { loadConfig } from '../server/lib/config.mjs';
import { createApp } from '../server/lib/app.mjs';

const live = (k) => new Proxy({}, { get: (_, p) => L[k][p] });
const S = live('store'), D = live('sync'), M = live('merge'), P = live('priv'), NAS = live('nas');
const TOKEN = 'ya29.SECRETTOKENVALUE_1234567890abcdef';
const PRIV = 'a private passphrase 99';
const AIKEY = 'sk-ant-api03-NEVERSYNCED-0123456789abcdefghij';

function drive() {
  const d = { file: null, version: 1, etag: '"e1"', calls: [] };
  const res = (status, body, headers = {}) => ({ status, ok: status >= 200 && status < 300, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  d.put = (text) => { d.file = { id: 'file12345', text }; d.version++; d.etag = '"e' + d.version + '"'; };
  d.fetch = async (url, o) => {
    d.calls.push({ url, method: o.method, body: o.body });
    const u = new URL(url);
    if (u.pathname === '/drive/v3/files') return res(200, { files: d.file ? [{ id: d.file.id, size: String(d.file.text.length), version: String(d.version) }] : [] });
    if (u.pathname.startsWith('/drive/v3/files/') && u.searchParams.get('alt') === 'media') return res(200, d.file.text, { etag: d.etag });
    if (u.pathname.startsWith('/drive/v3/files/')) return res(200, { id: d.file.id, version: String(d.version) });
    if (o.method === 'POST') { d.put(o.body.split('Content-Type: application/json\r\n\r\n')[1].split('\r\n--')[0]); return res(200, { id: 'file12345' }); }
    if (o.method === 'PATCH') { if (o.headers['If-Match'] && o.headers['If-Match'] !== d.etag) return res(412, ''); d.put(o.body); return res(200, { id: 'file12345' }); }
    return res(500, 'x');
  };
  return d;
}
const test = (name, fn) => nodeTest(name, async (t) => {
  fastKeys();
  try { return await fn(t); } finally { try { S.lock(); } catch (e) { /* locked */ } D._setFetch(null); D._setToken(null); realKeys(); }
});
const copyOf = (ad) => { const b = memAdapter(); for (const [k, v] of ad._m) b._m.set(k, clone(v)); return b; };
async function use(ad) { S.lock(); S._setAdapter(ad); await S.unlock(PASS); }
// Device A with one entry, synced to Drive; device B a copy of A after that sync (same vault, same base). Returns both adapters.
async function twoDevices(d) {
  const a = memAdapter(); S._setAdapter(a); S.lock(); await S.init(PASS);
  await S.commit((s) => { s.entries.push(E({ domain: 'money', type: 'expense', value: 5, title: 'shared' })); });
  D._setFetch(d.fetch); D._setToken(TOKEN, 3600);
  assert.equal((await D.run({ merge: true })).kind, 'uploaded');
  const b = copyOf(a);
  return { a, b };
}
const titles = () => S.getState().entries.map((e) => e.title).sort();
const driveState = async (d) => (await S.inspectEnvelope(JSON.parse(d.file.text))).state;

nodeTest('mergeState: one-sided changes, adds, deletes, an edit beating a delete, and a field changed on both sides', () => {
  const r = (id, t, v) => ({ id, title: t, value: v });
  const base = { entries: [r('a', 'A', 1), r('b', 'B', 2), r('c', 'C', 3), r('d', 'D', 4)], kinds: ['run', 'lift'], settings: { currency: 'USD', provider: { apiKey: 'base' } }, audit: [{ ts: '1', action: 'x' }] };
  const local = { entries: [r('a', 'A2', 1), r('b', 'B', 2), r('d', 'D', 40), r('l', 'L', 9)], kinds: ['run', 'lift', 'swim'], settings: { currency: 'EUR', provider: { apiKey: 'mine' } }, audit: [{ ts: '1', action: 'x' }, { ts: '3', action: 'l' }] };
  const remote = { entries: [r('a', 'A', 1), r('c', 'C3', 3), r('d', 'D', 41), r('r', 'R', 8)], kinds: ['lift', 'yoga'], settings: { currency: 'USD', provider: { apiKey: 'theirs' } }, audit: [{ ts: '1', action: 'x' }, { ts: '2', action: 'r' }] };
  const out = M.mergeState(base, local, remote, { prefer: 'remote' });
  const by = Object.fromEntries(out.state.entries.map((e) => [e.id, e]));
  assert.equal(by.a.title, 'A2'); // changed here only
  assert.equal(by.b, undefined); // deleted there, unchanged here
  assert.equal(by.c.title, 'C3'); // deleted here, edited there: kept
  assert.equal(by.d.value, 41); // changed on both: the preferred (newer) side
  assert.ok(by.l && by.r); // added on either side
  assert.deepEqual(out.state.kinds.sort(), ['lift', 'swim', 'yoga']); // 'run' removed there
  assert.equal(out.state.settings.currency, 'EUR');
  assert.equal(out.state.settings.provider.apiKey, 'mine'); // this device's AI setup never comes from the other copy
  assert.deepEqual(out.state.audit.map((x) => x.ts), ['1', '2', '3']);
  assert.deepEqual(out.conflicts.map((x) => [x.area, x.count]), [['entries', 1]]);
  assert.deepEqual(out.revived, ['entries']);
  // Without a base nothing counts as deleted.
  const nb = M.mergeState(null, local, remote, { prefer: 'local' });
  assert.deepEqual(nb.state.entries.map((e) => e.id).sort(), ['a', 'b', 'c', 'd', 'l', 'r']);
  // A record's own updatedAt beats the copy-level choice.
  const u = M.mergeState({ goals: [{ id: 'g', t: 1, updatedAt: '2026-01-01' }] }, { goals: [{ id: 'g', t: 2, updatedAt: '2026-03-01' }] }, { goals: [{ id: 'g', t: 3, updatedAt: '2026-02-01' }] }, { prefer: 'remote' });
  assert.equal(u.state.goals[0].t, 2);
});

test('Drive: records added on two devices are merged, both copies end the same, and nothing asks to choose a copy', async () => {
  const d = drive();
  const { a, b } = await twoDevices(d);
  await S.commit((s) => { s.entries.push(E({ domain: 'money', type: 'expense', value: 7, title: 'from A' })); });
  assert.equal((await D.run({ merge: true })).kind, 'uploaded');
  await use(b);
  await S.commit((s) => { s.entries.push(E({ domain: 'money', type: 'income', value: 9, title: 'from B' })); });
  const r = await D.run({ merge: true });
  assert.equal(r.kind, 'merged');
  assert.equal(r.uploaded, true); assert.equal(r.incoming, 1); assert.equal(r.outgoing, 1); assert.deepEqual(r.conflicts, []);
  assert.deepEqual(titles(), ['from A', 'from B', 'shared']);
  assert.deepEqual((await driveState(d)).entries.map((e) => e.title).sort(), ['from A', 'from B', 'shared']);
  assert.equal((await D.run({ merge: true })).kind, 'in-sync');
  await use(a);
  const ra = await D.run({ merge: true });
  assert.equal(ra.kind, 'downloaded'); assert.equal(ra.incoming, 1);
  assert.deepEqual(titles(), ['from A', 'from B', 'shared']);
  assert.ok(S.getState().audit.some((x) => x.action === 'sync: downloaded from Drive'));
});

test('Drive: a delete on one device goes to the other even when the other changed something else; the base survives a lock', async () => {
  const d = drive();
  const { a, b } = await twoDevices(d);
  await S.commit((s) => { s.entries.push(E({ domain: 'money', type: 'expense', value: 1, title: 'second' })); });
  await D.run({ merge: true });
  await use(b);
  assert.equal((await D.run({ merge: true })).kind, 'downloaded');
  // A deletes 'shared'; B (after locking and unlocking) edits 'second'.
  await use(a);
  await S.commit((s) => { s.entries = s.entries.filter((e) => e.title !== 'shared'); });
  assert.equal((await D.run({ merge: true })).kind, 'uploaded');
  await use(b);
  await S.commit((s) => { const e = s.entries.find((x) => x.title === 'second'); e.value = 2; });
  const r = await D.run({ merge: true });
  assert.equal(r.kind, 'merged'); assert.equal(r.firstMerge, false);
  assert.deepEqual(titles(), ['second']);
  assert.equal(S.getState().entries[0].value, 2);
});

test('Drive: the same field changed on both devices takes the copy saved last, counts it, and keeps both copies from before the merge', async () => {
  const d = drive();
  const { b } = await twoDevices(d);
  await S.commit((s) => { s.entries[0].title = 'A wins?'; });
  assert.equal((await D.run({ merge: true })).kind, 'uploaded');
  await new Promise((r) => setTimeout(r, 5));
  await use(b);
  await S.commit((s) => { s.entries[0].title = 'B saved last'; });
  const r = await D.run({ merge: true });
  assert.equal(r.kind, 'merged');
  assert.deepEqual(r.conflicts.map((x) => [x.area, x.count]), [['entries', 1]]);
  assert.equal(r.premerge, true);
  assert.deepEqual(titles(), ['B saved last']);
  const pm = await S.getPremerge();
  assert.equal(pm.target, 'drive');
  assert.ok(JSON.parse(pm.remote).ct && JSON.parse(pm.local).ct, 'both copies stay encrypted');
  assert.ok(S.getState().audit.some((x) => x.action === 'sync: merged with Drive (1 changed on both)'));
  await S.dropPremerge();
  assert.equal(await S.getPremerge(), null);
});

test('Drive: the AI provider and key never go up, and a download or merge never replaces this device\'s AI setup', async () => {
  const d = drive();
  const { b } = await twoDevices(d);
  await S.commit((s) => { s.settings.provider = { kind: 'anthropic', baseUrl: '', model: 'claude-test', apiKey: AIKEY }; });
  const r = await D.run({ merge: true });
  assert.equal(r.kind, 'in-sync', 'the AI setup alone is not a change to sync');
  await S.commit((s) => { s.entries.push(E({ domain: 'money', type: 'expense', value: 3, title: 'after key' })); });
  assert.equal((await D.run({ merge: true })).kind, 'uploaded');
  const up = await driveState(d);
  assert.equal(up.settings.provider.kind, 'none'); assert.equal(up.settings.provider.apiKey, '');
  assert.ok(!JSON.stringify(up).includes(AIKEY));
  assert.equal(S.getState().settings.provider.apiKey, AIKEY);
  await use(b);
  await S.commit((s) => { s.settings.provider = { kind: 'manual', baseUrl: '', model: '', apiKey: '' }; });
  assert.equal((await D.run({ merge: true })).kind, 'downloaded');
  assert.equal(S.getState().settings.provider.kind, 'manual');
  assert.ok(titles().includes('after key'));
});

test('Drive: a vault from before 2.6.3 (fingerprint that counted the AI setup) is not taken for a local change', async () => {
  const d = drive();
  await twoDevices(d);
  const st = S.getState();
  const legacy = await D.fingerprint(st, true);
  await S.commit((s) => { s.settings.sync.fp = legacy; }, { quiet: true });
  assert.equal((await D.run({ merge: true })).kind, 'in-sync');
});

test('Drive: without merge, both changed still asks to choose a copy (the old flow is unchanged)', async () => {
  const d = drive();
  const { b } = await twoDevices(d);
  await S.commit((s) => { s.entries.push(E({ domain: 'money', type: 'expense', value: 7, title: 'from A' })); });
  await D.run({ merge: true });
  await use(b);
  await S.commit((s) => { s.entries.push(E({ domain: 'money', type: 'expense', value: 8, title: 'from B' })); });
  const r = await D.run();
  assert.equal(r.kind, 'conflict');
});

test('Drive: copies with different archived years are not merged and still ask to choose a copy', async () => {
  const d = drive();
  const { b } = await twoDevices(d);
  await S.commit((s) => { s.entries.push(E({ domain: 'money', type: 'expense', value: 7, title: 'from A' })); });
  await D.run({ merge: true });
  await use(b);
  await S.commit((s) => { s.entries.push(E({ domain: 'money', type: 'expense', value: 8, title: 'from B' })); });
  const st = S.getState();
  const orig = st.archives;
  Object.defineProperty(st, 'archives', { value: [{ year: 2020 }], configurable: true, writable: true, enumerable: true });
  const r = await D.run({ merge: true });
  st.archives = orig;
  assert.equal(r.kind, 'conflict');
  assert.deepEqual(titles(), ['from B', 'shared'], 'nothing changed on this device');
});

test('Drive: private vault changed on both devices: closed asks for it, open merges the private records too', async () => {
  const d = drive();
  const a = memAdapter(); S._setAdapter(a); S.lock(); await S.init(PASS);
  await P.setUp(PRIV);
  await P.write((x) => { x.accounts.push({ id: 'p0', name: 'Secret base', kind: 'cash', liability: false, archived: false }); }, { newPrivate: true });
  P.close();
  D._setFetch(d.fetch); D._setToken(TOKEN, 3600);
  assert.equal((await D.run({ merge: true })).kind, 'uploaded');
  const b = copyOf(a);
  await P.open(PRIV);
  await P.write((x) => { x.accounts.push({ id: 'pa', name: 'Secret A', kind: 'cash', liability: false, archived: false }); }, { newPrivate: true });
  P.close();
  assert.equal((await D.run({ merge: true })).kind, 'uploaded');
  await use(b);
  await P.open(PRIV);
  await P.write((x) => { x.accounts.push({ id: 'pb', name: 'Secret B', kind: 'cash', liability: false, archived: false }); }, { newPrivate: true });
  P.close();
  const r0 = await D.run({ merge: true });
  assert.equal(r0.kind, 'needs-private');
  await P.open(PRIV);
  const r = await D.run({ merge: true });
  assert.equal(r.kind, 'merged');
  assert.equal(P.isOpen(), false, 'the private vault closes after its copy was replaced');
  assert.equal(S.getState().accounts.length, 0, 'private records stay out of the main state');
  await P.open(PRIV);
  assert.deepEqual(P.view(S.getState()).accounts.map((x) => x.name).sort(), ['Secret A', 'Secret B', 'Secret base']);
  P.close();
  assert.ok(!d.file.text.includes('Secret'));
});

test('Drive: auto reconnect asks Google for no prompt, and its failure is dropped quietly', () => {
  const store = new Map(), storage = { setItem: (k, v) => store.set(k, v), getItem: (k) => (store.has(k) ? store.get(k) : null), removeItem: (k) => store.delete(k) };
  const loc = { protocol: 'https:', hostname: 'x.example', origin: 'https://x.example', pathname: '/' };
  const url = new URL(D.begin('abc.apps.googleusercontent.com', { loc, storage, silent: true }));
  assert.equal(url.searchParams.get('prompt'), 'none');
  const nonce = url.searchParams.get('state');
  const hist = { replaceState: () => {} };
  D.consumeReturn({ hash: '#error=interaction_required&state=' + nonce, pathname: '/', search: '' }, storage, hist);
  assert.deepEqual(D.takeReturn(), { silentFailed: true });
  const u2 = new URL(D.begin('abc.apps.googleusercontent.com', { loc, storage }));
  assert.equal(u2.searchParams.get('prompt'), null);
  D.consumeReturn({ hash: '#error=access_denied&state=' + u2.searchParams.get('state'), pathname: '/', search: '' }, storage, hist);
  assert.match(D.takeReturn().error, /cancelled/);
});

nodeTest('NAS: two devices merge through the service too', async () => {
  fastKeys();
  const dir = mkdtempSync(join(tmpdir(), 'lifeos-v263-'));
  const cfg = loadConfig({}, { configDir: join(dir, 'cfg'), dataDir: join(dir, 'data'), appOrigins: ['https://lifeos.example.test'], port: 0, writePerMin: 5000, rateLimitPerMin: 50000, log: () => {} });
  const app = createApp(cfg);
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  L.nas._setFetch((url, o) => fetch(url, o)); L.nas._setBase('http://127.0.0.1:' + app.server.address().port);
  try {
    const a = memAdapter(); S._setAdapter(a); S.lock(); await S.init(PASS);
    const { hash } = await NAS.createToken();
    app.tokens.register('laptop', hash);
    await S.commit((s) => { s.entries.push(E({ domain: 'money', type: 'expense', value: 5, title: 'shared' })); });
    assert.equal((await NAS.run({ merge: true })).kind, 'uploaded');
    const b = copyOf(a);
    await S.commit((s) => { s.entries.push(E({ domain: 'money', type: 'expense', value: 7, title: 'from A' })); s.entries = s.entries.filter((e) => e.title !== 'shared'); });
    assert.equal((await NAS.run({ merge: true })).kind, 'uploaded');
    await use(b);
    await S.commit((s) => { s.entries.push(E({ domain: 'money', type: 'expense', value: 9, title: 'from B' })); });
    const r = await NAS.run({ merge: true });
    assert.equal(r.kind, 'merged'); assert.equal(r.target, 'nas');
    assert.deepEqual(titles(), ['from A', 'from B']);
    assert.ok(S.getState().audit.some((x) => x.action === 'sync: merged with NAS'));
  } finally {
    try { S.lock(); } catch (e) { /* locked */ }
    L.nas._setFetch(null); L.nas._setBase(null);
    app.server.closeAllConnections(); await new Promise((r) => app.server.close(r));
    rmSync(dir, { recursive: true, force: true });
    realKeys();
  }
});

nodeTest('the merge module is in the build before sync.js and the docs describe merge sync', () => {
  const b = readFileSync(new URL('../build.mjs', import.meta.url), 'utf8');
  assert.ok(b.indexOf("'src/core/merge.js'") > 0 && b.indexOf("'src/core/merge.js'") < b.indexOf("'src/core/sync.js'"));
  const ch = readFileSync(new URL('../docs/CHANGELOG.md', import.meta.url), 'utf8');
  assert.match(ch, /## 2\.6\.3/);
  assert.ok(!/—/.test(readFileSync(new URL('../src/core/merge.js', import.meta.url), 'utf8')));
});
