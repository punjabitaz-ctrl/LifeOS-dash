// v2.6.0: a copy of its own on the NAS and Google Drive. The owner's rule (5 Dec 2026): a new vault never replaces an older vault's copy;
// a new separate copy is made, and old data is merged in on its own, later. A vault that meets a copy it cannot open may be given a copy
// of its own (settings.syncSlot): its files and its place on the service are named after it, and the other copy is never read, changed
// or deleted. A vault from before 2.6.0 keeps the copies it already has.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { L, PASS, memAdapter } from './_load.mjs';
import { fastKeys, realKeys, clone } from './_archive.mjs';
import { loadConfig } from '../server/lib/config.mjs';
import { createApp } from '../server/lib/app.mjs';

const live = (k) => new Proxy({}, { get: (_, p) => L[k][p] });
const S = live('store'), NAS = live('nas'), D = live('sync'), N = live('notes'), O = live('ops');
const APP = 'https://lifeos.example.test';
const PASS2 = 'a different passphrase for the new vault 2026';
const SLOT = /^[a-z0-9]{12}$/;
const src = (f) => readFileSync(new URL('../src/' + f, import.meta.url), 'utf8');
let srv = null, sent = [], dir = null;
async function startService() {
  dir = mkdtempSync(join(tmpdir(), 'lifeos-v260s-'));
  const cfg = loadConfig({}, { configDir: join(dir, 'cfg'), dataDir: join(dir, 'data'), appOrigins: [APP], port: 0, writePerMin: 5000, rateLimitPerMin: 50000, log: () => {} });
  const a = createApp(cfg);
  await new Promise((r) => a.server.listen(0, '127.0.0.1', r));
  srv = Object.assign(a, { base: 'http://127.0.0.1:' + a.server.address().port });
  sent = [];
  L.nas._setFetch(async (url, o) => { sent.push({ url: String(url), method: o.method }); return fetch(url, o); });
  L.nas._setBase(srv.base);
}
async function stopService() {
  L.nas._setFetch(null); L.nas._setBase(null);
  if (srv) { srv.server.closeAllConnections(); await new Promise((r) => srv.server.close(r)); srv = null; }
  if (dir) rmSync(dir, { recursive: true, force: true });
}
const test = (name, fn) => nodeTest(name, async (t) => {
  fastKeys(); O._reset(); await startService();
  try { return await fn(t); } finally { try { S.lock(); } catch (e) { /* locked */ } await stopService(); L.sync._setFetch(null); L.sync._setToken(null); realKeys(); }
});
const rej = async (p, code) => { try { await p; } catch (e) { if (code) assert.equal(e.code, code, e.message); return e; } assert.fail('expected a rejection'); };

// A Drive stand-in that answers name='x' and name contains 'x' queries, newest first, with names.
function drive() {
  const d = { files: new Map(), calls: [], seq: 0 };
  const res = (status, body, headers = {}) => ({ status, ok: status >= 200 && status < 300, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  const etag = (f) => '"e' + f.version + '"';
  d.fetch = async (url, o) => {
    d.calls.push({ url, method: o.method || 'GET' });
    const u = new URL(url);
    if (u.pathname === '/drive/v3/files') {
      const q = u.searchParams.get('q');
      const eq = /name='([^']+)'/.exec(q), has = /name contains '([^']+)'/.exec(q);
      const list = [...d.files.values()].filter((f) => (eq ? f.name === eq[1] : f.name.startsWith(has[1]))).sort((a, b) => b.at - a.at);
      return res(200, { files: list.map((f) => ({ id: f.id, name: f.name, size: String(f.text.length), version: String(f.version) })) });
    }
    const m = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    if (m) { const f = d.files.get(m[1]); if (!f) return res(404, ''); return u.searchParams.get('alt') === 'media' ? res(200, f.text, { etag: etag(f) }) : res(200, { id: f.id, version: String(f.version) }); }
    if (o.method === 'POST') {
      const meta = JSON.parse(o.body.split('\r\n\r\n')[1].split('\r\n--')[0]);
      const text = o.body.split('Content-Type: application/json\r\n\r\n')[1].split('\r\n--')[0];
      const id = 'file' + String(++d.seq).padStart(6, '0');
      d.files.set(id, { id, name: meta.name, text, version: 1, at: d.seq });
      return res(200, { id });
    }
    const pm = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    if (o.method === 'PATCH' && pm) {
      const f = d.files.get(pm[1]); if (!f) return res(404, '');
      if (o.headers['If-Match'] && o.headers['If-Match'] !== etag(f)) return res(412, '');
      f.text = o.body; f.version++; f.at = ++d.seq; return res(200, { id: f.id });
    }
    return res(500, 'x');
  };
  d.byName = (n) => [...d.files.values()].filter((f) => f.name === n);
  d.names = () => [...d.files.values()].map((f) => f.name).sort();
  d.snapshot = () => JSON.stringify([...d.files.values()].map((f) => [f.id, f.name, f.version, f.text]));
  return d;
}
async function vaultWith(pass, mutate) {
  const ad = memAdapter(); S._setAdapter(ad); S.lock(); await S.init(pass);
  await S.commit((x) => { x.settings.sync = Object.assign({}, x.settings.sync, { clientId: 'abc-123.apps.googleusercontent.com' }); if (mutate) mutate(x); });
  return ad;
}
async function use(ad, pass) { S.lock(); S._setAdapter(ad); await S.unlock(pass); }
const acct = (id) => ({ id, name: 'Account ' + id, kind: 'cash', liability: false, archived: false });
const archText = (year) => JSON.stringify({ v: 1, kdf: { name: 'PBKDF2', hash: 'SHA-256', iter: 600000, salt: 'AAAAAAAAAAAAAAAAAAAAAA==' }, iv: 'AAAAAAAAAAAAAAAA', ct: 'QUJDREVGR0hJSktMTU5PUA==', arch: 1, year });

test('the sync copy name: a new vault and a vault from before 2.6.0 keep the first copy; a bad name is refused; the name is 12 lowercase letters or digits', async () => {
  assert.equal(S.defaultState().settings.syncSlot, '');
  const v25 = clone(S.defaultState()); v25.schema = 25; delete v25.settings.syncSlot; v25.settings.syncSlot = 'abcdefghijkl';
  assert.equal(S.validateState(v25).settings.syncSlot, '', 'a schema 25 vault never names a copy');
  const v26 = clone(S.defaultState()); v26.settings.syncSlot = 'abcdefghij12';
  assert.equal(S.validateState(v26).settings.syncSlot, 'abcdefghij12');
  for (const bad of ['ABCDEFGHIJKL', 'abc', 'abcdefghijklm', 'abcdefghij-1', 7, null]) {
    const x = clone(S.defaultState()); x.settings.syncSlot = bad;
    assert.throws(() => S.validateState(x), /syncSlot/, String(bad));
  }
  await vaultWith(PASS);
  assert.equal(S.getState().settings.syncSlot, '');
  assert.equal(D.vaultName(), 'lifeos-vault.json'); assert.equal(D.notesName(), 'lifeos-notes.json');
});

test('newSyncSlot: a fresh random name, sync bookkeeping starts over on both targets, the NAS device token stays, and the audit says so', async () => {
  await vaultWith(PASS, (x) => {
    x.settings.sync = Object.assign({}, x.settings.sync, { remoteRev: 7, fp: 'a'.repeat(64), fileId: 'file000001', keySalt: 'AAAAAAAAAAAAAAAAAAAAAA==' });
    x.settings.nas = Object.assign({}, x.settings.nas, { token: 'lfs_' + 'A'.repeat(43), tokenAt: '2026-12-01', remoteRev: 4, srev: 3, fp: 'b'.repeat(64), keySalt: 'AAAAAAAAAAAAAAAAAAAAAA==' });
  });
  const slot = await S.newSyncSlot();
  assert.match(slot, SLOT);
  const st = S.getState().settings;
  assert.equal(st.syncSlot, slot);
  assert.deepEqual(st.sync, { clientId: 'abc-123.apps.googleusercontent.com', remoteRev: -1, fp: '', fileId: '', keySalt: '' });
  assert.deepEqual(st.nas, { token: 'lfs_' + 'A'.repeat(43), tokenAt: '2026-12-01', remoteRev: -1, srev: -1, fp: '', keySalt: '' });
  assert.equal(S.getState().audit.at(-1).action, 'sync: this vault now has its own copy');
  const names = new Set();
  for (let i = 0; i < 40; i++) names.add(await S.newSyncSlot());
  assert.equal(names.size, 40);
  for (const n of names) assert.match(n, SLOT);
  // The name survives a lock and unlock (it is part of the vault).
  const kept = S.getState().settings.syncSlot; S.lock(); await S.unlock(PASS);
  assert.equal(S.getState().settings.syncSlot, kept);
});

test('Drive: a new vault meets an older vault\'s copy, nothing is written; given its own copy it writes new files and the older copy is never touched', async () => {
  const d = drive(); L.sync._setFetch(d.fetch); L.sync._setToken('ya29.TOKEN', 3600);
  // The older vault, with a note and an archive, synced as before 2.6.0.
  const old = await vaultWith(PASS, (x) => { x.accounts.push(acct('old1')); });
  // (the first note adds the notes key to the vault, so notes are made before the vault syncs)
  await N.create({ title: 'Old note', body: 'old' });
  assert.equal((await D.run()).kind, 'uploaded');
  assert.equal((await N.sync(D.notesTarget())).kind, 'uploaded');
  await D.putNamed('lifeos-archive-2025.json', archText(2025));
  assert.deepEqual(d.names(), ['lifeos-archive-2025.json', 'lifeos-notes.json', 'lifeos-vault.json']);
  const before = d.snapshot();
  // Start over: a new vault under another passphrase. Its first sync cannot open the older copy and writes nothing.
  await vaultWith(PASS2, (x) => { x.accounts.push(acct('new1')); });
  await rej(D.run({}), 'NEED_PASSPHRASE');
  assert.equal(d.snapshot(), before);
  assert.equal(d.calls.filter((c) => c.method === 'PATCH' || c.method === 'DELETE').length, 0);
  const slot = await S.newSyncSlot();
  await N.create({ title: 'New note', body: 'new' });
  assert.equal((await D.run({})).kind, 'uploaded');
  assert.equal((await N.sync(D.notesTarget())).kind, 'uploaded');
  await D.putNamed('lifeos-archive-2025.json', archText(2025));
  assert.deepEqual(d.names(), ['lifeos-archive-2025.json', 'lifeos-archive-' + slot + '-2025.json', 'lifeos-notes-' + slot + '.json', 'lifeos-notes.json', 'lifeos-vault-' + slot + '.json', 'lifeos-vault.json'].sort());
  // The older vault's three files are exactly as they were: same ids, versions and bytes.
  const oldNow = JSON.parse(d.snapshot()).filter((f) => !f[1].includes(slot));
  assert.equal(JSON.stringify(oldNow), before);
  assert.equal(await D.getNamed('lifeos-archive-2025.json'), archText(2025));
  // Syncing again stays on the vault's own files.
  assert.equal((await D.run({})).kind, 'in-sync');
  // The older vault (on its own device) still syncs with its own copy, untouched by the new one.
  await use(old, PASS);
  assert.equal((await D.run({})).kind, 'in-sync');
  assert.deepEqual(S.getState().accounts.map((a) => a.id), ['old1']);
});

test('Drive on the lock screen: with two vaults\' copies, the passphrase picks the copy; neither passphrase opens nothing; the installed vault keeps that copy', async () => {
  const d = drive(); L.sync._setFetch(d.fetch); L.sync._setToken('ya29.TOKEN', 3600);
  await vaultWith(PASS, (x) => { x.accounts.push(acct('old1')); });
  assert.equal((await D.run()).kind, 'uploaded');
  await vaultWith(PASS2, (x) => { x.accounts.push(acct('new1')); });
  const slot = await S.newSyncSlot();
  assert.equal((await D.run()).kind, 'uploaded');
  const before = d.snapshot();
  // A third device: no vault yet. The newer copy is the new vault's; the older vault's passphrase still finds the older copy.
  const install = async (pass) => { const ad = memAdapter(); S._setAdapter(ad); S.lock(); const c = await D.fetchCopy(); assert.equal(c.copies, 2); return [ad, await D.installCopy(c, pass, 'abc-123.apps.googleusercontent.com')]; };
  const e = await rej(install('not either passphrase at all'), 'WRONG_PASSPHRASE');
  assert.match(e.message, /None of the newest 2 Dashboard copies on Drive opens with that passphrase/);
  assert.equal(S.isUnlocked(), false);
  const [, r1] = await install(PASS);
  assert.equal(r1.kind, 'downloaded');
  assert.deepEqual(S.getState().accounts.map((a) => a.id), ['old1']); assert.equal(S.getState().settings.syncSlot, '');
  assert.equal((await D.run()).kind, 'in-sync');
  const [, r2] = await install(PASS2);
  assert.equal(r2.kind, 'downloaded');
  assert.deepEqual(S.getState().accounts.map((a) => a.id), ['new1']); assert.equal(S.getState().settings.syncSlot, slot);
  assert.equal(S.getState().settings.sync.fileId, d.byName('lifeos-vault-' + slot + '.json')[0].id);
  assert.equal((await D.run()).kind, 'in-sync');
  assert.equal(d.snapshot(), before, 'installing reads only');
});

test('a download and a restored backup never move a vault to another copy', async () => {
  const d = drive(); L.sync._setFetch(d.fetch); L.sync._setToken('ya29.TOKEN', 3600);
  const a = await vaultWith(PASS);
  const slot = await S.newSyncSlot();
  assert.equal((await D.run()).kind, 'uploaded');
  // A second device with this vault downloads an edit: its own copy name stays.
  const b = memAdapter(); b._m.set('envelope', clone(a._m.get('envelope')));
  await S.commit((x) => { x.accounts.push(acct('a1')); });
  assert.equal((await D.run()).kind, 'uploaded');
  await use(b, PASS);
  const offer = await D.run();
  assert.equal(offer.kind, 'download-offer');
  assert.equal((await D.apply(offer, 'download')).kind, 'downloaded');
  assert.equal(S.getState().settings.syncSlot, slot);
  // A backup of a vault from before 2.6.0 restored into this vault keeps this vault's copy name.
  const backup = clone(S.getState()); backup.settings.syncSlot = ''; backup.accounts = [acct('b1')];
  await S.replaceState(Object.assign(S.validateState(backup), {}), { allowWorkLoss: true });
  assert.equal(S.getState().settings.syncSlot, slot);
  assert.deepEqual(S.getState().accounts.map((x) => x.id), ['b1']);
});

async function nasVault(pass, mutate) {
  const ad = memAdapter(); S._setAdapter(ad); S.lock(); await S.init(pass);
  if (mutate) await S.commit(mutate);
  const { hash } = await NAS.createToken();
  srv.tokens.register('dev' + Math.random().toString(36).slice(2, 8), hash);
  return ad;
}
const vaultFiles = (sub) => readdirSync(join(dir, 'data', ...sub)).filter((f) => f.endsWith('.json')).sort();
const readAll = (sub) => vaultFiles(sub).map((f) => readFileSync(join(dir, 'data', ...sub, f), 'utf8'));

test('NAS: a new vault meets an older vault\'s copy, nothing is written; given its own copy it gets its own place, and the first place is never touched', async () => {
  const old = await nasVault(PASS, (x) => { x.accounts.push(acct('old1')); });
  await N.create({ title: 'Old note', body: 'old' });
  assert.equal((await NAS.run()).kind, 'uploaded');
  assert.equal((await N.sync(NAS.notesTarget())).kind, 'uploaded');
  const vBefore = readAll(['vault']), nBefore = readAll(['notes']);
  await nasVault(PASS2, (x) => { x.accounts.push(acct('new1')); });
  sent = [];
  await rej(NAS.run({}), 'NEED_PASSPHRASE');
  assert.equal(sent.filter((x) => x.method === 'PUT' || x.method === 'POST').length, 0);
  const slot = await S.newSyncSlot();
  assert.equal((await NAS.test()).ok, true);
  await N.create({ title: 'New note', body: 'new' });
  assert.equal((await NAS.run({})).kind, 'uploaded');
  assert.equal((await N.sync(NAS.notesTarget())).kind, 'uploaded');
  await NAS.putNamed('lifeos-archive-2025.json', archText(2025));
  assert.equal(await NAS.getNamed('lifeos-archive-2025.json'), archText(2025));
  assert.ok(sent.filter((x) => x.method === 'PUT').every((x) => x.url.startsWith(srv.base + '/v1/s/' + slot + '/')), 'every write went to the vault\'s own place');
  assert.deepEqual(readAll(['vault']), vBefore); assert.deepEqual(readAll(['notes']), nBefore);
  assert.deepEqual(vaultFiles(['archives']), []);
  assert.equal(vaultFiles(['slots', slot, 'vault']).length, 1); assert.equal(vaultFiles(['slots', slot, 'notes']).length, 1);
  assert.deepEqual(vaultFiles(['slots', slot, 'archives']), ['lifeos-archive-2025.json']);
  assert.equal((await NAS.versions()).length, 1);
  assert.equal((await NAS.run({})).kind, 'in-sync');
  // The older vault still syncs with the first place.
  await use(old, PASS);
  assert.equal((await NAS.run({})).kind, 'in-sync');
  assert.equal((await NAS.versions()).length, 1);
});

test('NAS: a service from before 2.6.0 never takes a vault\'s own copy: every call says to update the service and nothing is written', async () => {
  await nasVault(PASS);
  await S.newSyncSlot();
  // A stand-in for an older service: it knows only /v1/..., so /v1/s/... is NOT_FOUND, and health has no slots line.
  const writes = [];
  L.nas._setFetch(async (url, o) => {
    const u = new URL(url);
    if (o.method === 'PUT' || o.method === 'POST') writes.push(u.pathname);
    if (u.pathname === '/v1/health') return new Response(JSON.stringify({ ok: true, rev: 3 }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ code: 'NOT_FOUND' }), { status: 404, headers: { 'content-type': 'application/json' } });
  });
  const t = await NAS.test();
  assert.equal(t.ok, false); assert.equal(t.code, 'NAS_OLD'); assert.match(t.message, /older than this app/);
  const e = await rej(NAS.run({}), 'NAS_OLD');
  assert.match(e.message, /Update the service \(docs\/NAS-SETUP\.md, section 7b\)/);
  await rej(N.sync(NAS.notesTarget()), 'NAS_OLD');
  await rej(NAS.putNamed('lifeos-archive-2025.json', archText(2025)), 'NAS_OLD');
  await rej(NAS.versions(), 'NAS_OLD');
  assert.deepEqual(writes, ['/v1/s/' + S.getState().settings.syncSlot + '/archives/lifeos-archive-2025.json'], 'only the archive write was tried, and the old service refused it');
  for (const p of writes) assert.ok(!p.startsWith('/v1/vault') && !p.startsWith('/v1/notes'));
});

test('the passphrase dialogs offer to give the vault its own copy, in plain words that say the other copy is left as it is', () => {
  const sync = src('ui/sync-ui.js'), nas = src('ui/nas-ui.js');
  assert.ok(sync.includes("ownCopyButton(c, 'Google Drive', function () { return start(''); }, 'sync')"));
  assert.ok(nas.includes("L.syncUI._ownCopyButton(c, 'the NAS', function () { return start(''); }, 'nas')"));
  assert.ok(sync.includes('return L.store.newSyncSlot().then(function () { return then(); })'));
  for (const s of ['Give this vault its own copy', 'stays exactly as it is: nothing there is replaced, changed or deleted, and nothing from it comes into this vault', 'for example one you erased with Start over']) assert.ok(sync.includes(s), s);
  for (const f of ['ui/sync-ui.js', 'ui/nas-ui.js', 'core/sync.js', 'core/nas.js']) assert.ok(!/—/.test(src(f)), f + ' has an em dash');
  // The lock screen says the passphrase picks among several copies.
  assert.ok(src('ui/app.js').includes('one for each vault. The one your passphrase opens is used.'));
});
