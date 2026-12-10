// v2.7.0 Release B: the phone alert Worker (deploy/push/worker.js), run here with Node's own WebCrypto, Request and Response. It checks
// that the Worker fails closed (no secrets, no Access token, a forged or expired token, another site's page), that it keeps only push
// addresses and times, that the alarm sends one push with no payload at each due time and forgets a phone that has gone, and that the
// VAPID token it signs has the shape the push services expect.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker, { PushHub, verifyAccess, pushHostOk, sendPush, appsOf, audFor, devicesFor } from '../deploy/push/worker.js';

const enc = new TextEncoder();
const b64u = (b) => Buffer.from(b).toString('base64url');
const TEAM = 'tazteam', AUD = 'a'.repeat(64), SITE = 'https://dashboard.tazabbas.com';
const FCM = 'https://fcm.googleapis.com/fcm/send/abc123';

// An RSA key standing in for Cloudflare Access, and a P-256 key for VAPID.
const rsa = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const rsaPub = Object.assign(await crypto.subtle.exportKey('jwk', rsa.publicKey), { kid: 'k1', alg: 'RS256', use: 'sig' });
const other = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const ec = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const VAPID_PUBLIC = b64u(new Uint8Array(await crypto.subtle.exportKey('raw', ec.publicKey)));
const VAPID_PRIVATE_JWK = JSON.stringify(await crypto.subtle.exportKey('jwk', ec.privateKey));

async function token(claims, o = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(enc.encode(JSON.stringify({ alg: o.alg || 'RS256', kid: o.kid || 'k1', typ: 'JWT' })));
  const body = b64u(enc.encode(JSON.stringify(Object.assign({ aud: [AUD], iss: 'https://' + TEAM + '.cloudflareaccess.com', exp: now + 3600, nbf: now - 10, email: 'owner@example.test' }, claims))));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', (o.key || rsa).privateKey, enc.encode(head + '.' + body));
  return head + '.' + body + '.' + b64u(new Uint8Array(sig));
}

// The network the Worker sees: Access's public keys, and push services that answer with a set status.
const net = { calls: [], pushStatus: 201 };
globalThis.fetch = async (u, o) => {
  const url = typeof u === 'string' ? u : u.url;
  net.calls.push({ url, o });
  if (url === 'https://' + TEAM + '.cloudflareaccess.com/cdn-cgi/access/certs') return new Response(JSON.stringify({ keys: [rsaPub] }), { status: 200 });
  return new Response('', { status: net.pushStatus });
};

// An in-memory Durable Object store and a namespace with one hub.
function hubEnv(extra) {
  const data = new Map(), alarms = { at: null };
  const ctx = { storage: { get: async (k) => structuredClone(data.get(k)), put: async (k, v) => { data.set(k, structuredClone(v)); }, setAlarm: async (t) => { alarms.at = t; }, deleteAlarm: async () => { alarms.at = null; } } };
  const env = Object.assign({ ACCESS_TEAM: TEAM, ACCESS_AUD: AUD, VAPID_PUBLIC, VAPID_PRIVATE_JWK }, extra);
  const hub = new PushHub(ctx, env);
  env.HUB = { idFromName: (n) => n, get: (id) => { assert.equal(id, 'app:lifeos', 'one hub per app'); return hub; } };
  return { env, hub, data, alarms };
}
async function call(env, method, path, body, o = {}) {
  const h = { 'Origin': o.origin === undefined ? SITE : o.origin, 'Sec-Fetch-Site': o.site || 'same-origin' };
  if (o.origin === null) delete h.Origin;
  if (o.tok !== null) h['Cf-Access-Jwt-Assertion'] = o.tok || (await token({}));
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const r = await worker.fetch(new Request(SITE + path, { method, headers: h, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) }), env);
  return { status: r.status, j: await r.json(), headers: r.headers };
}

test('Access token: a valid one passes; another key, audience, issuer, an expired one, a bad algorithm or missing settings all fail', async () => {
  const env = { ACCESS_TEAM: TEAM, ACCESS_AUD: AUD };
  const req = (t) => new Request(SITE + '/push/key', { headers: t ? { 'Cf-Access-Jwt-Assertion': t } : {} });
  assert.equal(await verifyAccess(req(await token({})), env), true);
  assert.equal(await verifyAccess(req(await token({ aud: AUD })), env), true, 'a single audience string');
  assert.equal(await verifyAccess(req(await token({}, { key: other })), env), false, 'signed by someone else');
  assert.equal(await verifyAccess(req(await token({}, { kid: 'k2' })), env), false, 'unknown key id');
  assert.equal(await verifyAccess(req(await token({ aud: ['b'.repeat(64)] })), env), false, 'another Access application');
  assert.equal(await verifyAccess(req(await token({ iss: 'https://evil.cloudflareaccess.com' })), env), false);
  assert.equal(await verifyAccess(req(await token({ exp: Math.floor(Date.now() / 1000) - 5 })), env), false, 'expired');
  assert.equal(await verifyAccess(req(await token({ nbf: Math.floor(Date.now() / 1000) + 3600 })), env), false, 'not yet valid');
  assert.equal(await verifyAccess(req(await token({}, { alg: 'none' })), env), false);
  assert.equal(await verifyAccess(req(''), env), false);
  assert.equal(await verifyAccess(req('a.b'), env), false);
  assert.equal(await verifyAccess(req(await token({})), { ACCESS_TEAM: 'Bad Team', ACCESS_AUD: AUD }), false);
  assert.equal(await verifyAccess(req(await token({})), { ACCESS_TEAM: TEAM, ACCESS_AUD: 'short' }), false);
});

test('the Worker fails closed: unknown paths, wrong methods, missing secrets, no token, another page or a cross-site request', async () => {
  const { env } = hubEnv();
  assert.equal((await call(env, 'GET', '/push/other')).status, 404);
  assert.equal((await call(env, 'GET', '/push/subscribe')).status, 405);
  assert.equal((await call(env, 'POST', '/push/key', {})).status, 405);
  for (const k of ['ACCESS_TEAM', 'ACCESS_AUD', 'VAPID_PUBLIC', 'VAPID_PRIVATE_JWK']) {
    const e = hubEnv({ [k]: '' }).env;
    assert.equal((await call(e, 'GET', '/push/key')).status, 503, k);
  }
  assert.equal((await call(env, 'GET', '/push/key', undefined, { tok: null })).status, 403, 'no Access token');
  assert.equal((await call(env, 'GET', '/push/key', undefined, { tok: await token({}, { key: other }) })).status, 403);
  assert.equal((await call(env, 'POST', '/push/subscribe', { endpoint: FCM }, { origin: 'https://evil.test' })).status, 403, 'another site');
  assert.equal((await call(env, 'POST', '/push/subscribe', { endpoint: FCM }, { origin: null })).status, 403, 'no Origin');
  assert.equal((await call(env, 'POST', '/push/subscribe', { endpoint: FCM }, { site: 'cross-site' })).status, 403);
  const k = await call(env, 'GET', '/push/key');
  assert.equal(k.status, 200); assert.equal(k.j.key, VAPID_PUBLIC);
  assert.equal(k.headers.get('Cache-Control'), 'no-store');
  assert.equal((await call(env, 'POST', '/push/subscribe', 'x'.repeat(5000))).status, 413);
  assert.equal((await call(env, 'POST', '/push/subscribe', 'not json')).status, 400);
});

test('subscribe keeps a push address of a known push service only, at most four phones, the same phone once', async () => {
  const { env, data } = hubEnv();
  for (const bad of ['http://fcm.googleapis.com/x', 'https://evil.test/x', 'https://fcm.googleapis.com:8443/x', 'https://u@fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.test/x', 42, ''])
    assert.equal((await call(env, 'POST', '/push/subscribe', { endpoint: bad })).status, 400, String(bad));
  const a = await call(env, 'POST', '/push/subscribe', { endpoint: FCM });
  assert.equal(a.status, 200); assert.match(a.j.id, /^[0-9a-f]{32}$/);
  assert.equal((await call(env, 'POST', '/push/subscribe', { endpoint: FCM })).j.id, a.j.id, 'the same phone keeps its id');
  for (const e of ['https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-bl2p.notify.windows.com/w/?token=x', 'https://web.push.apple.com/x'])
    assert.equal((await call(env, 'POST', '/push/subscribe', { endpoint: e })).status, 200, e);
  assert.equal((await call(env, 'POST', '/push/subscribe', { endpoint: FCM + 'five' })).status, 409);
  const saved = data.get('devices');
  assert.equal(Object.keys(saved).length, 4);
  for (const d of Object.values(saved)) assert.deepEqual(Object.keys(d).sort(), ['endpoint', 'seen', 'since', 'times'], 'only the address, times and two dates');
  // A phone that went quiet for more than 8 days with nothing scheduled makes room; one with times does not.
  const ids = Object.keys(saved);
  saved[ids[0]].seen = Date.now() - 9 * 864e5; saved[ids[1]].seen = Date.now() - 9 * 864e5; saved[ids[1]].times = [Date.now() + 3600e3];
  data.set('devices', saved);
  assert.equal((await call(env, 'POST', '/push/subscribe', { endpoint: FCM + 'five' })).status, 200);
  assert.ok(!(ids[0] in data.get('devices')) && ids[1] in data.get('devices'));
  assert.equal((await call(env, 'POST', '/push/subscribe', { endpoint: FCM + 'six' })).status, 409);
  assert.equal(pushHostOk('https://android.googleapis.com/gcm/send/x'), true);
  assert.equal(pushHostOk('https://fcm.googleapis.com/' + 'x'.repeat(1100)), false);
});

test('schedule takes up to 21 future times in the next 8 days and sets the alarm at the first; delete forgets the phone', async () => {
  const { env, data, alarms } = hubEnv();
  const id = (await call(env, 'POST', '/push/subscribe', { endpoint: FCM })).j.id, now = Date.now(), H = 3600e3;
  assert.equal((await call(env, 'POST', '/push/schedule', { id: 'f'.repeat(32), times: [] })).status, 404, 'an unknown phone');
  assert.equal((await call(env, 'POST', '/push/schedule', { id: 'nope', times: [] })).status, 404);
  assert.equal((await call(env, 'POST', '/push/schedule', { id, times: [now - 5 * 60e3] })).status, 400, 'in the past');
  assert.equal((await call(env, 'POST', '/push/schedule', { id, times: [now + 9 * 24 * H] })).status, 400, 'too far ahead');
  assert.equal((await call(env, 'POST', '/push/schedule', { id, times: [now + H, now + H] })).status, 400, 'twice the same time');
  assert.equal((await call(env, 'POST', '/push/schedule', { id, times: [now + 1.5] })).status, 400, 'not a whole number');
  assert.equal((await call(env, 'POST', '/push/schedule', { id, times: Array.from({ length: 22 }, (_, i) => now + (i + 1) * H) })).status, 400);
  const r = await call(env, 'POST', '/push/schedule', { id, times: [now + 5 * H, now + 2 * H] });
  assert.equal(r.status, 200); assert.equal(r.j.count, 2);
  assert.deepEqual(data.get('devices')[id].times, [now + 2 * H, now + 5 * H]);
  assert.equal(alarms.at, now + 2 * H);
  assert.equal((await call(env, 'POST', '/push/schedule', { id, times: [] })).j.count, 0);
  assert.equal(alarms.at, null, 'nothing due: no alarm');
  await call(env, 'POST', '/push/schedule', { id, times: [now + H] });
  assert.equal((await call(env, 'DELETE', '/push/device', { id })).j.removed, true);
  assert.deepEqual(data.get('devices'), {}); assert.equal(alarms.at, null);
  assert.equal((await call(env, 'POST', '/push/test', { id })).status, 404);
});

test('the alarm sends one empty push per phone for due times, skips times missed long ago, and forgets a phone that has gone', async () => {
  const { env, hub, data } = hubEnv();
  const a = (await call(env, 'POST', '/push/subscribe', { endpoint: FCM })).j.id;
  const b = (await call(env, 'POST', '/push/subscribe', { endpoint: 'https://web.push.apple.com/b' })).j.id;
  const now = Date.now(), H = 3600e3;
  const d = data.get('devices');
  d[a].times = [now - 60e3, now - 30e3, now + 3 * H]; d[b].times = [now - 2 * H];
  data.set('devices', d);
  net.calls = []; net.pushStatus = 201;
  await hub.alarm();
  const pushes = net.calls.filter((c) => !c.url.includes('cloudflareaccess'));
  assert.equal(pushes.length, 1, 'two due times make one alert; a time missed by two hours makes none');
  assert.equal(pushes[0].url, FCM);
  assert.equal(pushes[0].o.method, 'POST'); assert.equal(pushes[0].o.body, undefined, 'no payload');
  assert.equal(pushes[0].o.headers['Content-Length'], '0');
  assert.deepEqual(data.get('devices')[a].times, [now + 3 * H]); assert.deepEqual(data.get('devices')[b].times, []);
  const d2 = data.get('devices'); d2[a].times = [now]; data.set('devices', d2);
  net.pushStatus = 410;
  await hub.alarm();
  assert.ok(!(a in data.get('devices')), 'the phone said the address is gone');
  assert.ok(b in data.get('devices'));
  net.pushStatus = 201;
});

test('a push carries a VAPID token for the push service, signed with the owner key, for twelve hours', async () => {
  net.calls = []; net.pushStatus = 201;
  const env = { VAPID_PUBLIC, VAPID_PRIVATE_JWK, SITE }, t0 = Date.now();
  assert.equal(await sendPush(FCM, env, t0), 'ok');
  const auth = net.calls.at(-1).o.headers.Authorization, m = /^vapid t=([^,]+), k=(.+)$/.exec(auth);
  assert.ok(m, auth); assert.equal(m[2], VAPID_PUBLIC);
  const [h, b, s] = m[1].split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { typ: 'JWT', alg: 'ES256' });
  const claims = JSON.parse(Buffer.from(b, 'base64url'));
  assert.deepEqual(Object.keys(claims).sort(), ['aud', 'exp', 'sub']);
  assert.equal(claims.aud, 'https://fcm.googleapis.com'); assert.equal(claims.sub, SITE);
  assert.equal(claims.exp, Math.floor(t0 / 1000) + 12 * 3600);
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, ec.publicKey, Buffer.from(s, 'base64url'), enc.encode(h + '.' + b)));
  assert.equal(net.calls.at(-1).o.headers.TTL, '3600');
  net.pushStatus = 404; assert.equal(await sendPush(FCM, env), 'gone');
  net.pushStatus = 500; assert.equal(await sendPush(FCM, env), 'error');
  assert.equal(await sendPush('https://evil.test/x', env), 'gone', 'never posts to another host');
  net.pushStatus = 201;
});

test('the push Worker source: no payload, no logging, no text fields, no other storage', () => {
  const s = readFileSync(new URL('../deploy/push/worker.js', import.meta.url), 'utf8');
  assert.ok(!/console\.|\bbody\.(title|text|name|step|ref)\b|aes128gcm|Content-Encoding|\.kv\b|KV|R2|D1/.test(s));
  assert.ok(!/—|–/.test(s));
  const c = readFileSync(new URL('../deploy/push/wrangler.jsonc', import.meta.url), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  const w = JSON.parse(c);
  assert.deepEqual(w.routes, ['dashboard', 'ppl', 'wellness', 'live'].map((h) => ({ pattern: h + '.tazabbas.com/push/*', zone_name: 'tazabbas.com' })));
  assert.equal(w.name, 'push-hub'); assert.deepEqual(w.vars.APPS, { 'dashboard.tazabbas.com': 'lifeos', 'ppl.tazabbas.com': 'ppl', 'wellness.tazabbas.com': 'wellness', 'live.tazabbas.com': 'wellness' });
  assert.deepEqual(w.vars.DEVICES, { resume: 12 }, 'Resume Engine is shared with testers');
  assert.equal(w.workers_dev, false); assert.equal(w.preview_urls, false); assert.equal(w.observability.enabled, false);
  assert.ok(!('kv_namespaces' in w) && !('d1_databases' in w) && !('r2_buckets' in w));
});

test('one service for several apps: each host has its own Access audience and its own store, and an unknown host is refused', async () => {
  const PPL = 'https://ppl.tazabbas.com', AUD2 = 'b'.repeat(64);
  assert.deepEqual(appsOf({}), { 'dashboard.tazabbas.com': 'lifeos' }, 'no APPS: LifeOS only');
  assert.deepEqual(appsOf({ APPS: '{"ppl.tazabbas.com":"ppl","bad host":"x","x.test":"Bad-Id"}' }), { 'ppl.tazabbas.com': 'ppl' });
  assert.deepEqual(appsOf({ APPS: 'not json' }), {});
  assert.equal(audFor({ ACCESS_AUD: AUD, ACCESS_AUD_PPL: AUD2 }, 'ppl'), AUD2); assert.equal(audFor({ ACCESS_AUD: AUD }, 'lifeos'), AUD);
  const stores = {}, hubs = {};
  const env = { ACCESS_TEAM: TEAM, ACCESS_AUD: AUD, ACCESS_AUD_PPL: AUD2, VAPID_PUBLIC, VAPID_PRIVATE_JWK, APPS: { 'dashboard.tazabbas.com': 'lifeos', 'ppl.tazabbas.com': 'ppl' } };
  env.HUB = { idFromName: (n) => n, get: (id) => {
    if (!hubs[id]) { const data = new Map(); stores[id] = data; hubs[id] = new PushHub({ storage: { get: async (k) => structuredClone(data.get(k)), put: async (k, v) => { data.set(k, structuredClone(v)); }, setAlarm: async () => {}, deleteAlarm: async () => {} } }, env); }
    return hubs[id];
  } };
  const at = async (site, method, path, body, aud) => {
    const r = await worker.fetch(new Request(site + path, { method, headers: { Origin: site, 'Sec-Fetch-Site': 'same-origin', 'Cf-Access-Jwt-Assertion': await token({ aud: [aud] }), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    return { status: r.status, j: await r.json() };
  };
  assert.equal((await at(PPL, 'GET', '/push/key', undefined, AUD)).status, 403, 'the LifeOS sign-in does not open another app');
  assert.equal((await at(SITE, 'GET', '/push/key', undefined, AUD2)).status, 403, 'and the other way round');
  assert.equal((await at(PPL, 'GET', '/push/key', undefined, AUD2)).status, 200);
  assert.equal((await at('https://other.tazabbas.com', 'GET', '/push/key', undefined, AUD)).status, 404, 'a host not in APPS');
  const a = await at(PPL, 'POST', '/push/subscribe', { endpoint: FCM + 'ppl' }, AUD2), b = await at(SITE, 'POST', '/push/subscribe', { endpoint: FCM + 'lifeos' }, AUD);
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.deepEqual(Object.keys(stores).sort(), ['app:lifeos', 'app:ppl'], 'one store per app');
  assert.ok(a.j.id in stores['app:ppl'].get('devices') && !(a.j.id in stores['app:lifeos'].get('devices')));
  assert.equal(stores['app:ppl'].get('site'), PPL, 'the app address is kept for its alarm');
  // a LifeOS phone id means nothing to another app
  assert.equal((await at(PPL, 'POST', '/push/schedule', { id: b.j.id, times: [] }, AUD2)).status, 404);
  // the alarm signs with the app's own address
  net.calls = []; net.pushStatus = 201;
  stores['app:ppl'].get('devices')[a.j.id].times = [Date.now() - 1000];
  stores['app:ppl'].set('devices', stores['app:ppl'].get('devices'));
  await hubs['app:ppl'].alarm();
  const auth = net.calls.at(-1).o.headers.Authorization, t = /vapid t=([^,]+)/.exec(auth)[1].split('.')[1];
  assert.equal(JSON.parse(Buffer.from(t, 'base64url')).sub, PPL);
  // missing the other app's audience: that app is not set up, LifeOS still is
  delete env.ACCESS_AUD_PPL;
  assert.equal((await at(PPL, 'GET', '/push/key', undefined, AUD2)).status, 503);
  assert.equal((await at(SITE, 'GET', '/push/key', undefined, AUD)).status, 200);
});

test("phones per app: 4 unless DEVICES sets the app's own number (1 to 25); the hub keeps to the number the front Worker sends", async () => {
  assert.equal(devicesFor({}, 'lifeos'), 4);
  assert.equal(devicesFor({ DEVICES: { resume: 12 } }, 'resume'), 12);
  assert.equal(devicesFor({ DEVICES: '{"resume":12}' }, 'resume'), 12, 'as text too');
  assert.equal(devicesFor({ DEVICES: { resume: 12 } }, 'lifeos'), 4, 'only that app');
  for (const bad of [0, 26, 2.5, '12', -1]) assert.equal(devicesFor({ DEVICES: { resume: bad } }, 'resume'), 4, String(bad));
  assert.equal(devicesFor({ DEVICES: 'not json' }, 'resume'), 4);
  // The front Worker passes LifeOS's number (4 with no DEVICES); with DEVICES for lifeos it passes that number.
  const { env, data } = hubEnv({ DEVICES: { lifeos: 6 } });
  for (let i = 0; i < 6; i++) assert.equal((await call(env, 'POST', '/push/subscribe', { endpoint: FCM + 'p' + i })).status, 200, 'phone ' + i);
  assert.equal((await call(env, 'POST', '/push/subscribe', { endpoint: FCM + 'p6' })).status, 409);
  assert.equal(Object.keys(data.get('devices')).length, 6);
  // A forged or out-of-range header at the hub falls back to 4.
  const h2 = hubEnv();
  const sub = (i, max) => h2.hub.fetch(new Request('https://hub/push/subscribe', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Push-Site': SITE, 'X-Push-Max': max }, body: JSON.stringify({ endpoint: FCM + 'q' + i }) }));
  for (let i = 0; i < 4; i++) assert.equal((await sub(i, '999')).status, 200);
  assert.equal((await sub(4, '999')).status, 409, 'above 25 is ignored');
});
