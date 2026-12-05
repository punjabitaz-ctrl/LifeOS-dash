// v2.5.0: the notes copy on the NAS service and on Google Drive. The vault syncs first (it carries the notes keys), then the notes copy
// is merged one note at a time with a compare-and-swap on the target. Nothing but the sealed record ever leaves the device.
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
const MARK = 'NOTESYNCLEAK4410';
const rej = async (p, re) => { try { await p; } catch (e) { if (re) assert.match(String(e.message) + ' ' + e.code, re); return e; } assert.fail('expected a rejection'); };
let srv = null, sent = [], dir = null;
async function startService() {
  dir = mkdtempSync(join(tmpdir(), 'lifeos-v250-'));
  const cfg = loadConfig({}, { configDir: join(dir, 'cfg'), dataDir: join(dir, 'data'), appOrigins: [APP], port: 0, writePerMin: 5000, rateLimitPerMin: 50000, log: () => {} });
  const a = createApp(cfg);
  await new Promise((r) => a.server.listen(0, '127.0.0.1', r));
  srv = Object.assign(a, { base: 'http://127.0.0.1:' + a.server.address().port });
  sent = [];
  L.nas._setFetch(async (url, o) => { sent.push({ url: String(url), method: o.method, headers: Object.assign({}, o.headers), body: typeof o.body === 'string' ? o.body : undefined }); return fetch(url, o); });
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
async function device() {
  const ad = memAdapter(); S._setAdapter(ad); S.lock(); await S.init(PASS);
  const { hash } = await NAS.createToken();
  srv.tokens.register('laptop', hash);
  return ad;
}
// A second device with a copy of this device's stored vault (same passphrase, same token, no notes yet).
function copyOf(ad) { const b = memAdapter(); b._m.set('envelope', clone(ad._m.get('envelope'))); return b; }
async function use(ad) { S.lock(); S._setAdapter(ad); await S.unlock(PASS); }
const titles = () => N.list().map((n) => n.title).sort();
const notesFiles = () => readdirSync(join(dir, 'data', 'notes')).filter((f) => f.endsWith('.json'));

test('NAS: the notes copy goes up after the vault, comes down on a second device, and edits on both sides merge one note at a time', async () => {
  const a = await device();
  const id1 = await N.create({ title: 'Plan ' + MARK, body: 'Body ' + MARK });
  await N.create({ title: 'Ideas', body: 'one' });
  assert.equal((await NAS.run()).kind, 'uploaded');
  const r1 = await N.sync(NAS.notesTarget());
  assert.deepEqual([r1.kind, r1.outgoing], ['uploaded', 2]);
  const put1 = sent.find((x) => x.method === 'PUT' && x.url.endsWith('/v1/notes'));
  assert.equal(put1.headers['X-Expected-Rev'], 'none');
  assert.equal(notesFiles().length, 1);
  // Nothing readable leaves the device: no request body, no stored file and no URL holds the note text.
  for (const x of sent) { assert.ok(!(x.body || '').includes(MARK)); assert.ok(!x.url.includes(MARK)); }
  for (const f of notesFiles()) assert.ok(!readFileSync(join(dir, 'data', 'notes', f), 'utf8').includes(MARK));
  assert.equal((await N.sync(NAS.notesTarget())).kind, 'in-sync');

  const b = copyOf(a);
  await use(b);
  assert.deepEqual(N.list(), []);
  assert.equal((await NAS.run()).kind, 'in-sync');
  const r2 = await N.sync(NAS.notesTarget());
  assert.deepEqual([r2.kind, r2.incoming], ['downloaded', 2]);
  assert.deepEqual(titles(), ['Ideas', 'Plan ' + MARK]);
  // Both devices change different notes, and both change the same one.
  await N.update(id1, { body: 'B side' });
  const idB = await N.create({ title: 'From B', body: 'b' });
  assert.equal((await N.sync(NAS.notesTarget())).kind, 'uploaded');
  await use(a);
  await N.update(id1, { body: 'A side' });
  const r3 = await N.sync(NAS.notesTarget());
  assert.equal(r3.kind, 'merged'); assert.equal(r3.conflicts, 1);
  assert.ok(N.get(idB));
  assert.ok(titles().includes('Plan ' + MARK + ' (conflict copy)'));
  const put = sent.filter((x) => x.method === 'PUT' && x.url.endsWith('/v1/notes')).pop();
  assert.match(put.headers['X-Expected-Rev'], /^\d+$/);
  await use(b);
  assert.equal((await N.sync(NAS.notesTarget())).kind, 'downloaded');
  assert.equal(N.list().length, 4);
});

test('NAS: a delete on one device removes the note on the other, unless the other edited it', async () => {
  const a = await device();
  const k1 = await N.create({ title: 'Keep me', body: 'x' }), k2 = await N.create({ title: 'Drop me', body: 'y' });
  await NAS.run(); await N.sync(NAS.notesTarget());
  const b = copyOf(a);
  await use(b); await NAS.run(); await N.sync(NAS.notesTarget());
  await N.remove(k1); await N.remove(k2);
  await N.sync(NAS.notesTarget());
  await use(a);
  await N.update(k1, { body: 'edited after the delete' });
  await N.sync(NAS.notesTarget());
  assert.deepEqual(titles(), ['Keep me'], 'the edit beats the delete; the unchanged note goes');
  await use(b); await N.sync(NAS.notesTarget());
  assert.deepEqual(titles(), ['Keep me']);
});

test('NAS: keeping this device in a vault conflict keeps the other device\'s notes key, so its notes copy still opens', async () => {
  const a = await device();
  await NAS.run();
  const b = copyOf(a);
  // Each device makes its first note offline, so each makes its own notes key.
  await N.create({ title: 'From A', body: 'a' });
  const ka = S.getState().notesKeys[0];
  await use(b);
  await N.create({ title: 'From B', body: 'b' });
  const kb = S.getState().notesKeys[0];
  assert.notEqual(ka, kb);
  await use(a);
  assert.equal((await NAS.run()).kind, 'uploaded');
  assert.equal((await N.sync(NAS.notesTarget())).kind, 'uploaded');
  await use(b);
  const d = await NAS.run();
  assert.equal(d.kind, 'conflict');
  const saved = [];
  assert.equal((await NAS.apply(d, 'local', { saveBackup: async (t, n) => { saved.push(n); } })).kind, 'uploaded');
  assert.deepEqual(S.getState().notesKeys, [kb, ka], 'this device\'s key stays first; the other one is kept');
  const r = await N.sync(NAS.notesTarget());
  assert.equal(r.kind, 'merged');
  assert.deepEqual(titles(), ['From A', 'From B']);
  await use(a);
  const off = await NAS.run();
  assert.equal(off.kind, 'download-offer');
  await NAS.apply(off, 'download');
  assert.deepEqual(S.getState().notesKeys.slice().sort(), [ka, kb].sort());
  assert.equal((await N.sync(NAS.notesTarget())).kind, 'downloaded');
  assert.deepEqual(titles(), ['From A', 'From B']);
});

test('NAS: an older notes copy is refused; replacing it saves the old copy to a file first and is a compare-and-swap', async () => {
  const a = await device();
  await N.create({ title: 'One', body: '1' });
  await NAS.run(); await N.sync(NAS.notesTarget());
  const old = await (await fetch(srv.base + '/v1/notes', { headers: { authorization: 'Bearer ' + S.getState().settings.nas.token } })).text();
  await N.create({ title: 'Two', body: '2' });
  await N.sync(NAS.notesTarget());
  // Put the older copy back on the service, as a restore or snapshot rollback there would.
  const h = { authorization: 'Bearer ' + S.getState().settings.nas.token, 'content-type': 'application/json', 'x-expected-rev': '1' };
  assert.equal((await fetch(srv.base + '/v1/notes', { method: 'PUT', body: old, headers: h })).status, 200);
  const before = JSON.stringify(N.list());
  const e = await rej(N.sync(NAS.notesTarget()), /NOTES_ROLLBACK/);
  assert.match(e.message, /older than the last sync/);
  assert.equal(JSON.stringify(N.list()), before, 'nothing on this device changed');
  await rej(N.replaceRemote(NAS.notesTarget(), {}), /NEED_BACKUP/);
  const saved = {};
  const r = await N.replaceRemote(NAS.notesTarget(), { saveBackup: async (t, n) => { saved[n] = t; } });
  assert.equal(r.kind, 'uploaded');
  const names = Object.keys(saved);
  assert.equal(names.length, 1); assert.match(names[0], /^lifeos-notes-nas-copy-\d{4}-\d{2}-\d{2}\.json$/);
  assert.equal(saved[names[0]], old);
  assert.equal((await N.sync(NAS.notesTarget())).kind, 'in-sync');
  assert.deepEqual(titles(), ['One', 'Two']);
  // replaceRemote refuses when the copy there is no longer older.
  await rej(N.replaceRemote(NAS.notesTarget(), { saveBackup: async () => {} }), /BAD_DECISION/);
});

test('NAS: a notes copy from a separate vault (another notes key) is never opened or merged; it can only be replaced', async () => {
  await device();
  await N.create({ title: 'Mine', body: 'm' });
  const token = S.getState().settings.nas.token;
  // A record sealed under a key this vault does not hold.
  const foreign = JSON.stringify({ v: 1, kind: 'lifeos-notes', kid: 'ffffffffffffffff', rev: 3, updatedAt: '2026-12-01T00:00:00.000Z', deviceId: 'x', iv: 'AAAAAAAAAAAAAAAA', ct: 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldY' });
  assert.equal((await fetch(srv.base + '/v1/notes', { method: 'PUT', body: foreign, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'x-expected-rev': 'none' } })).status, 200);
  await rej(N.sync(NAS.notesTarget()), /NOTES_KEY/);
  assert.deepEqual(titles(), ['Mine']);
  const saved = [];
  assert.equal((await N.replaceRemote(NAS.notesTarget(), { saveBackup: async (t, n) => saved.push(t) })).kind, 'uploaded');
  assert.equal(saved[0], foreign);
  assert.equal((await N.sync(NAS.notesTarget())).kind, 'in-sync');
});

// ---------------------------------------------------------------- Google Drive
function drive() {
  const d = { files: new Map(), calls: [], seq: 0, fail: null };
  const res = (status, body, headers = {}) => ({ status, ok: status >= 200 && status < 300, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  const etag = (f) => '"e' + f.version + '"';
  d.fetch = async (url, o) => {
    d.calls.push({ url, method: o.method, headers: o.headers, body: o.body });
    assert.equal(o.credentials, 'omit'); assert.equal(o.redirect, 'error');
    if (d.fail) { const f = d.fail(url, o); if (f) return f; }
    const u = new URL(url);
    if (u.pathname === '/drive/v3/files') {
      const name = /name='([^']+)'/.exec(u.searchParams.get('q'))[1];
      const list = [...d.files.values()].filter((f) => f.name === name).reverse();
      return res(200, { files: list.map((f) => ({ id: f.id, size: String(f.text.length), version: String(f.version) })) });
    }
    const m = /^\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    if (m) { const f = d.files.get(m[1]); if (!f) return res(404, ''); return u.searchParams.get('alt') === 'media' ? res(200, f.text, { etag: etag(f) }) : res(200, { id: f.id, version: String(f.version) }); }
    if (o.method === 'POST') {
      const meta = JSON.parse(o.body.split('\r\n\r\n')[1].split('\r\n--')[0]);
      assert.deepEqual(meta.parents, ['appDataFolder']);
      const text = o.body.split('Content-Type: application/json\r\n\r\n')[1].split('\r\n--')[0];
      const id = 'file' + String(++d.seq).padStart(6, '0');
      d.files.set(id, { id, name: meta.name, text, version: 1 });
      return res(200, { id });
    }
    const pm = /^\/upload\/drive\/v3\/files\/([^/]+)$/.exec(u.pathname);
    if (o.method === 'PATCH' && pm) {
      const f = d.files.get(pm[1]); if (!f) return res(404, '');
      if (o.headers['If-Match'] && o.headers['If-Match'] !== etag(f)) return res(412, '');
      f.text = o.body; f.version++; return res(200, { id: f.id });
    }
    return res(500, 'x');
  };
  d.byName = (n) => [...d.files.values()].filter((f) => f.name === n);
  return d;
}
async function driveDevice() {
  const ad = memAdapter(); S._setAdapter(ad); S.lock(); await S.init(PASS);
  await S.commit((x) => { x.settings.sync = Object.assign({}, x.settings.sync, { clientId: 'abc-123.apps.googleusercontent.com' }); });
  return ad;
}

test('Drive: the notes copy is its own file in the hidden app folder; writes check the version and send If-Match; no second file is made', async () => {
  const d = drive(); L.sync._setFetch(d.fetch); L.sync._setToken('ya29.TOKEN', 3600);
  const a = await driveDevice();
  await N.create({ title: 'Drive ' + MARK, body: 'x ' + MARK });
  assert.equal((await D.run()).kind, 'uploaded');
  assert.equal((await N.sync(D.notesTarget())).kind, 'uploaded');
  assert.equal(D.NOTES_FILE, 'lifeos-notes.json');
  assert.equal(d.byName('lifeos-notes.json').length, 1); assert.equal(d.byName('lifeos-vault.json').length, 1);
  for (const c of d.calls) { assert.ok(!String(c.body || '').includes(MARK)); assert.ok(!c.url.includes(MARK)); }
  const vaultText = d.byName('lifeos-vault.json')[0].text;
  // A second device adds a note; the write re-reads the version and sends the etag.
  const b = copyOf(a);
  await use(b);
  assert.equal((await D.run()).kind, 'in-sync');
  assert.equal((await N.sync(D.notesTarget())).kind, 'downloaded');
  await N.create({ title: 'Second', body: 'y' });
  d.calls.length = 0;
  assert.equal((await N.sync(D.notesTarget())).kind, 'uploaded');
  const patch = d.calls.find((c) => c.method === 'PATCH');
  assert.equal(patch.headers['If-Match'], '"e1"');
  assert.ok(d.calls.findIndex((c) => c.method === 'GET' && /fields=id%2Cversion|fields=id,version/.test(c.url)) < d.calls.indexOf(patch));
  assert.equal(d.byName('lifeos-vault.json')[0].text, vaultText, 'the vault file is never touched by the notes step');
  // The file changes between the read and the write: the write is refused and the merge runs again.
  await use(a);
  await N.create({ title: 'Third', body: 'z' });
  let once = true;
  d.fail = (url, o) => {
    if (once && o.method === 'PATCH') { once = false; const f = d.byName('lifeos-notes.json')[0]; f.version++; return { status: 412, ok: false, headers: { get: () => null }, text: async () => '' }; }
    return null;
  };
  const r = await N.sync(D.notesTarget());
  assert.equal(r.kind, 'merged');
  assert.deepEqual(titles(), ['Drive ' + MARK, 'Second', 'Third']);
  d.fail = null;
  // A version that moved after the read is caught before writing.
  const t = D.notesTarget(), g = await t.get();
  d.byName('lifeos-notes.json')[0].version++;
  await rej(t.put(g.text, g.tag), /REMOTE_CHANGED/);
  // Creating the file when one appeared in the meantime is refused, so there is never a second notes file.
  await rej(t.put(g.text, null), /REMOTE_CHANGED/);
  assert.equal(d.byName('lifeos-notes.json').length, 1);
  await rej(t.put(g.text, { id: '../x', version: '1', etag: '' }), /BAD_DECISION/);
});

test('NAS and Drive keep separate notes bookkeeping; a merge with one never confuses the other', async () => {
  const d = drive(); L.sync._setFetch(d.fetch); L.sync._setToken('ya29.TOKEN', 3600);
  await device();
  await N.create({ title: 'Both', body: '1' });
  await NAS.run(); await N.sync(NAS.notesTarget());
  await D.run(); await N.sync(D.notesTarget());
  await N.create({ title: 'Later', body: '2' });
  assert.equal((await N.sync(NAS.notesTarget())).kind, 'uploaded');
  assert.equal((await N.sync(D.notesTarget())).kind, 'uploaded');
  assert.equal((await N.sync(NAS.notesTarget())).kind, 'in-sync');
  assert.equal((await N.sync(D.notesTarget())).kind, 'in-sync');
  await rej(N.sync({ name: 'evil', get: async () => null, put: async () => 0 }), /BAD_TARGET/);
});

test('notes keys: over the cap, the key each side uses now is never dropped', () => {
  const ks = Array.from({ length: 9 }, () => N._newKey());
  const incoming = ks.slice(0, 8), local = [ks[8]];
  const m = N.mergeKeys(incoming, local);
  assert.equal(m.length, 8);
  assert.equal(m[0], ks[0]); assert.ok(m.includes(ks[8]));
  assert.deepEqual(N.mergeKeys(undefined, undefined), undefined);
});

test('NAS: a service from before v2.5.0 (no /v1/notes) gets a plain message, and the vault sync and the notes on this device are untouched', async () => {
  await device();
  await N.create({ title: 'Kept here', body: 'x' });
  assert.equal((await NAS.run()).kind, 'uploaded');
  // the older service answers NOT_FOUND for a route it does not know
  L.nas._setFetch(async (url, o) => {
    if (String(url).endsWith('/v1/notes')) return new Response(JSON.stringify({ code: 'NOT_FOUND' }), { status: 404, headers: { 'content-type': 'application/json' } });
    return fetch(url, o);
  });
  const e = await rej(N.sync(NAS.notesTarget()), /NAS_OLD/);
  assert.match(e.message, /older than this app.*Your notes on this device are unchanged\./);
  assert.deepEqual(titles(), ['Kept here']);
  // a PUT refused the same way says the same
  const e2 = await rej(NAS.notesTarget().put('{}', null), /NAS_OLD/);
  assert.equal(e2.message, e.message);
  // a current service with no notes copy yet still reads as empty
  L.nas._setFetch(async (url, o) => fetch(url, o));
  assert.equal((await N.sync(NAS.notesTarget())).kind, 'uploaded');
});
