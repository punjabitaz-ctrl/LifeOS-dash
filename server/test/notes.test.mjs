// v2.5.0: the notes copy route. The service checks only the outer fields of the sealed record, keeps nothing else, and writes with
// the same compare-and-swap and history as the vault, in its own directory with its own revision.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../lib/config.mjs';
import { createApp } from '../lib/app.mjs';
import { cleanNotesRecord } from '../lib/validate.mjs';

const APP = 'https://lifeos.example.test';
let dir, logs, ctx, base, tok;
const rec = (rev, extra = {}) => JSON.stringify(Object.assign({ v: 1, kind: 'lifeos-notes', kid: '0123456789abcdef', rev, updatedAt: '2026-12-04T10:00:00.000Z', deviceId: 'dev-1', iv: 'AAAAAAAAAAAAAAAA', ct: 'QUJDREVGR0hJSktMTU5PUA==' }, extra));
const env = (rev) => JSON.stringify({ v: 1, kdf: { name: 'PBKDF2', hash: 'SHA-256', iter: 600000, salt: 'AAAAAAAAAAAAAAAAAAAAAA==' }, iv: 'AAAAAAAAAAAAAAAA', ct: 'QUJDREVGR0hJSktMTU5PUA==', rev });
before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'lifeos-notes-srv-'));
  logs = [];
  const cfg = loadConfig({}, { configDir: join(dir, 'cfg'), dataDir: join(dir, 'data'), appOrigins: [APP], port: 0, writePerMin: 5000, log: (l) => logs.push(l), now: () => 1_800_000_000_000 });
  ctx = createApp(cfg);
  await new Promise((r) => ctx.server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + ctx.server.address().port;
  tok = ctx.tokens.add('laptop');
});
after(async () => { await new Promise((r) => { ctx.server.closeAllConnections(); ctx.server.close(r); }); rmSync(dir, { recursive: true, force: true }); });
const call = (path, o = {}) => fetch(base + path, Object.assign({}, o, { headers: Object.assign({ authorization: 'Bearer ' + tok }, o.headers || {}) }));
const put = (body, exp, extra = {}) => call('/v1/notes', { method: 'PUT', body, headers: Object.assign({ 'content-type': 'application/json', 'x-expected-rev': String(exp) }, extra) });

test('notes: empty is 404, needs a token, first write needs "none", then compare-and-swap on the notes revision', async () => {
  assert.equal((await fetch(base + '/v1/notes')).status, 401);
  assert.equal((await call('/v1/notes')).status, 404);
  assert.equal((await put(rec(1), 0)).status, 409);
  const a = await put(rec(1), 'none');
  assert.equal(a.status, 200);
  assert.deepEqual(await a.json(), { ok: true, rev: 0 });
  assert.equal((await put(rec(2), 'none')).status, 409);
  const c = await put(rec(2), 5);
  assert.equal(c.status, 409);
  assert.deepEqual(await c.json(), { code: 'CONFLICT', rev: 0 });
  assert.equal((await put(rec(2), 0)).status, 200);
  const g = await call('/v1/notes');
  assert.equal(g.status, 200);
  assert.equal(g.headers.get('x-rev'), '1');
  assert.equal(JSON.parse(await g.text()).rev, 2);
  assert.equal((await put(rec(3), undefined, { 'x-expected-rev': '' })).status, 400);
  assert.equal((await call('/v1/notes', { method: 'PUT', body: rec(3), headers: { 'content-type': 'text/plain', 'x-expected-rev': '1' } })).status, 415);
  assert.equal((await call('/v1/notes', { method: 'POST' })).status, 405);
});
test('notes: the vault and the notes keep separate revisions and directories; the vault history never lists notes', async () => {
  assert.equal((await call('/v1/vault', { method: 'PUT', body: env(1), headers: { 'content-type': 'application/json', 'x-expected-rev': 'none' } })).status, 200);
  const h = await (await call('/v1/health')).json();
  assert.equal(h.rev, 0);
  const vs = await (await call('/v1/versions')).json();
  assert.equal(vs.versions.length, 1);
  assert.equal(readdirSync(join(dir, 'data', 'notes')).filter((f) => f.endsWith('.json')).length, 2);
  assert.equal(readdirSync(join(dir, 'data', 'vault')).filter((f) => f.endsWith('.json')).length, 1);
  // A vault envelope is not a notes record, and a notes record is not a vault.
  assert.equal((await put(env(9), 1)).status, 422);
  assert.equal((await call('/v1/vault', { method: 'PUT', body: rec(9), headers: { 'content-type': 'application/json', 'x-expected-rev': '0' } })).status, 422);
});
test('notes: only the known outer fields are checked and stored; anything else is refused', async () => {
  for (const bad of [
    rec(3, { extra: 1 }), rec(3, { kind: 'other' }), rec(3, { v: 2 }), rec(3, { kid: 'ZZ' }), rec(-1), rec(1.5), rec(3, { iv: 'not base64!' }),
    rec(3, { ct: '' }), rec(3, { deviceId: 'x'.repeat(65) }), rec(3, { updatedAt: 5 }), '[]', 'nope', JSON.stringify({ __proto__: null }),
  ]) assert.equal((await put(bad, 1)).status, 422, bad.slice(0, 60));
  const stored = readdirSync(join(dir, 'data', 'notes')).filter((f) => f.endsWith('.json')).map((f) => readFileSync(join(dir, 'data', 'notes', f), 'utf8'));
  for (const t of stored) assert.deepEqual(Object.keys(JSON.parse(t)).sort(), ['ct', 'deviceId', 'iv', 'kid', 'kind', 'rev', 'updatedAt', 'v']);
  assert.throws(() => cleanNotesRecord(rec(1, { ct: 'A'.repeat(64 * 1024 * 1024 + 4) })), /encoding/);
});
test('notes: the last 30 copies are kept, and the log holds only the route label', async () => {
  let cur = 1;
  for (let i = 0; i < 32; i++) { const r = await put(rec(10 + i), cur); assert.equal(r.status, 200); cur = (await r.json()).rev; }
  assert.equal(readdirSync(join(dir, 'data', 'notes')).filter((f) => f.endsWith('.json')).length, 30);
  assert.ok(logs.some((l) => / route=notes status=200 /.test(l)));
  for (const l of logs) { assert.ok(!l.includes(tok)); assert.ok(!l.includes('QUJD')); assert.ok(!l.includes('0123456789abcdef')); }
});
