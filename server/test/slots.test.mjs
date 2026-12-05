// v2.6.0: a vault's own place on the service (/v1/s/<slot>/...). The owner's rule (5 Dec 2026): a new vault never replaces an older
// vault's copy; it gets a separate one. Each place has its own vault, notes, history and archives, and the first place (/v1/...) is
// never read or written through another.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, LIMITS } from '../lib/config.mjs';
import { createApp } from '../lib/app.mjs';

const APP = 'https://lifeos.example.test';
let dir, logs, ctx, base, tok;
const env = (rev, salt = 'AAAAAAAAAAAAAAAAAAAAAA==') => JSON.stringify({ v: 1, kdf: { name: 'PBKDF2', hash: 'SHA-256', iter: 600000, salt }, iv: 'AAAAAAAAAAAAAAAA', ct: 'QUJDREVGR0hJSktMTU5PUA==', rev });
const rec = (rev) => JSON.stringify({ v: 1, kind: 'lifeos-notes', kid: '0123456789abcdef', rev, updatedAt: '2026-12-05T10:00:00.000Z', deviceId: 'dev-1', iv: 'AAAAAAAAAAAAAAAA', ct: 'QUJDREVGR0hJSktMTU5PUA==' });
const arch = (year) => JSON.stringify({ v: 1, kdf: { name: 'PBKDF2', hash: 'SHA-256', iter: 600000, salt: 'AAAAAAAAAAAAAAAAAAAAAA==' }, iv: 'AAAAAAAAAAAAAAAA', ct: 'QUJDREVGR0hJSktMTU5PUA==', arch: 1, year });
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'lifeos-slots-srv-'));
  logs = [];
  const cfg = loadConfig({}, { configDir: join(dir, 'cfg'), dataDir: join(dir, 'data'), appOrigins: [APP], port: 0, writePerMin: 5000, rateLimitPerMin: 5000, log: (l) => logs.push(l), now: () => 1_800_000_000_000 });
  ctx = createApp(cfg);
  await new Promise((r) => ctx.server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + ctx.server.address().port;
  tok = ctx.tokens.add('laptop');
});
after(async () => { await new Promise((r) => { ctx.server.closeAllConnections(); ctx.server.close(r); }); rmSync(dir, { recursive: true, force: true }); });
const call = (path, o = {}) => fetch(base + path, Object.assign({}, o, { headers: Object.assign({ authorization: 'Bearer ' + tok }, o.headers || {}) }));
const put = (path, body, exp) => call(path, { method: 'PUT', body, headers: { 'content-type': 'application/json', 'x-expected-rev': String(exp) } });
const A = 'aaaaaaaaaaa1', B = 'bbbbbbbbbbb2';

test('slots: health says the service keeps vault places apart; a place never written reads as empty and makes nothing', async () => {
  assert.deepEqual(await (await call('/v1/health')).json(), { ok: true, rev: null, slots: true });
  const v = await call('/v1/s/' + A + '/vault');
  assert.equal(v.status, 404); assert.deepEqual(await v.json(), { code: 'EMPTY' });
  const n = await call('/v1/s/' + A + '/notes');
  assert.equal(n.status, 404); assert.deepEqual(await n.json(), { code: 'EMPTY' });
  assert.deepEqual(await (await call('/v1/s/' + A + '/versions')).json(), { versions: [] });
  assert.deepEqual(await (await call('/v1/s/' + A + '/archives')).json(), { archives: [] });
  assert.equal((await call('/v1/s/' + A + '/versions/0')).status, 404);
  assert.equal((await call('/v1/s/' + A + '/archives/lifeos-archive-2025.json')).status, 404);
  const rs = await call('/v1/s/' + A + '/versions/0/restore', { method: 'POST', headers: { 'x-expected-rev': '0' } });
  assert.equal(rs.status, 409);
  assert.equal(existsSync(join(dir, 'data', 'slots', A)), false, 'reads never make a place');
});

test('slots: each place has its own vault, revision and history, and the first place is never touched', async () => {
  assert.equal((await put('/v1/vault', env(5), 'none')).status, 200);
  const first = await (await call('/v1/vault')).text();
  const a = await put('/v1/s/' + A + '/vault', env(1, 'BBBBBBBBBBBBBBBBBBBBBB=='), 'none');
  assert.equal(a.status, 200); assert.deepEqual(await a.json(), { ok: true, rev: 0 });
  // The place's own compare-and-swap: "none" now fails there, while the first place keeps its own revision.
  assert.equal((await put('/v1/s/' + A + '/vault', env(2), 'none')).status, 409);
  assert.equal((await put('/v1/s/' + A + '/vault', env(2, 'BBBBBBBBBBBBBBBBBBBBBB=='), 0)).status, 200);
  assert.equal((await put('/v1/s/' + B + '/vault', env(9, 'CCCCCCCCCCCCCCCCCCCCCC=='), 'none')).status, 200);
  assert.equal(await (await call('/v1/vault')).text(), first, 'the first copy is unchanged');
  assert.equal(JSON.parse(await (await call('/v1/s/' + A + '/vault')).text()).rev, 2);
  assert.equal(JSON.parse(await (await call('/v1/s/' + B + '/vault')).text()).rev, 9);
  assert.equal((await call('/v1/s/' + A + '/vault')).headers.get('x-rev'), '1');
  assert.equal((await (await call('/v1/versions')).json()).versions.length, 1);
  assert.equal((await (await call('/v1/s/' + A + '/versions')).json()).versions.length, 2);
  assert.equal((await (await call('/v1/s/' + B + '/versions')).json()).versions.length, 1);
  // A restore in a place stays in that place.
  const r = await call('/v1/s/' + A + '/versions/0/restore', { method: 'POST', headers: { 'x-expected-rev': '1' } });
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(await (await call('/v1/s/' + A + '/vault')).text()).rev, 1);
  assert.equal(await (await call('/v1/vault')).text(), first);
  assert.deepEqual(readdirSync(join(dir, 'data', 'slots')).sort(), [A, B]);
});

test('slots: notes and archives live in the place too; the first place\'s notes and archives are separate', async () => {
  assert.equal((await put('/v1/notes', rec(3), 'none')).status, 200);
  assert.equal((await put('/v1/s/' + A + '/notes', rec(1), 'none')).status, 200);
  assert.equal(JSON.parse(await (await call('/v1/notes')).text()).rev, 3);
  assert.equal(JSON.parse(await (await call('/v1/s/' + A + '/notes')).text()).rev, 1);
  const pa = await call('/v1/s/' + A + '/archives/lifeos-archive-2025.json', { method: 'PUT', body: arch(2025), headers: { 'content-type': 'application/json' } });
  assert.equal(pa.status, 200);
  assert.deepEqual((await (await call('/v1/archives')).json()).archives, []);
  assert.equal((await (await call('/v1/s/' + A + '/archives')).json()).archives.length, 1);
  assert.equal((await call('/v1/archives/lifeos-archive-2025.json')).status, 404);
});

test('slots: a place name that is not 12 lowercase letters or digits, a bare place and the place health route are not found; logs hold no place name', async () => {
  for (const p of ['/v1/s/AAAAAAAAAAAA/vault', '/v1/s/short/vault', '/v1/s/aaaaaaaaaaaa1/vault', '/v1/s/' + A, '/v1/s/' + A + '/health', '/v1/s//vault', '/v1/s/' + A + '/other']) {
    const r = await call(p);
    assert.equal(r.status, 404, p);
  }
  assert.equal((await fetch(base + '/v1/s/' + A + '/vault')).status, 401, 'a place needs a token too');
  assert.ok(logs.length > 0);
  for (const l of logs) assert.ok(!l.includes(A) && !l.includes(B), 'a log line held a place name');
});

test('slots: the service keeps at most MAX_SLOTS places; a write to one more is refused and nothing is made', async () => {
  const made = readdirSync(join(dir, 'data', 'slots')).length;
  for (let i = made; i < LIMITS.MAX_SLOTS; i++) {
    const s = 'c' + String(i).padStart(11, '0');
    assert.equal((await put('/v1/s/' + s + '/vault', env(1), 'none')).status, 200);
  }
  const extra = 'zzzzzzzzzzzz';
  const r = await put('/v1/s/' + extra + '/vault', env(1), 'none');
  assert.equal(r.status, 507); assert.deepEqual(await r.json(), { code: 'FULL' });
  assert.equal((await put('/v1/s/' + extra + '/notes', rec(1), 'none')).status, 507);
  assert.equal(existsSync(join(dir, 'data', 'slots', extra)), false);
  // A place that already exists still takes writes.
  assert.equal((await put('/v1/s/' + A + '/vault', env(3, 'BBBBBBBBBBBBBBBBBBBBBB=='), 2)).status, 200);
});
