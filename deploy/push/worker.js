// Phone alerts for Taz's apps (first used by LifeOS 2.7.0). One Worker, push-hub, on each app's own /push/* path (LifeOS:
// dashboard.tazabbas.com/push/*), behind that app's Cloudflare Access application. Each app has its own store of phones and times (one
// Durable Object per app), its own Access audience, and shares the one VAPID key pair. The APPS variable maps a host to an app id;
// with no APPS it serves LifeOS only. For each phone it keeps the push address the browser gave and up to 21 alert times in the next
// 8 days, and at each time it sends a push with no payload. No text, name or step ever reaches this Worker or the push service: the
// phone's service worker shows the line its app saved on the phone. Every request must carry a valid Cloudflare Access token for this application (checked here as well as by
// Access), and every change must come from the app's own page. Secrets: ACCESS_TEAM, VAPID_PUBLIC, VAPID_PRIVATE_JWK, and one Access
// audience per app: ACCESS_AUD for LifeOS, ACCESS_AUD_<APP ID IN CAPITALS> for any other (ACCESS_AUD_PPL, ACCESS_AUD_WELLNESS ...).
const MAX_DEVICES = 4, DEVICES_CAP = 25, MAX_TIMES = 21, MAX_BODY = 4096, AHEAD_MS = 8 * 864e5, LATE_MS = 60e3, TTL = 3600, CERTS_MS = 3600e3;
// Only the push services of Chrome and Android (Google), Firefox (Mozilla), Edge (Microsoft) and Safari (Apple).
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/, /^web\.push\.apple\.com$/];
const ID_RE = /^[0-9a-f]{32}$/, APP_RE = /^[a-z][a-z0-9]{1,19}$/, HOST_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const DEFAULT_APPS = { 'dashboard.tazabbas.com': 'lifeos' };

// ---- which app a request is for: its host, looked up in APPS ----
export function appsOf(env) {
  let m = DEFAULT_APPS;
  if (env && env.APPS !== undefined && env.APPS !== '') {
    try { m = typeof env.APPS === 'string' ? JSON.parse(env.APPS) : env.APPS; } catch (e) { return {}; }
  }
  const out = {};
  if (!m || typeof m !== 'object' || Array.isArray(m)) return out;
  for (const h of Object.keys(m)) if (HOST_RE.test(h) && typeof m[h] === 'string' && APP_RE.test(m[h])) out[h] = m[h];
  return out;
}
// How many phones an app may have: 4 unless the DEVICES variable sets that app's own number (1 to 25), for an app with testers.
export function devicesFor(env, app) {
  let m = env && env.DEVICES;
  if (typeof m === 'string') { try { m = JSON.parse(m); } catch (e) { m = null; } }
  const n = m && typeof m === 'object' && !Array.isArray(m) ? m[app] : undefined;
  return Number.isInteger(n) && n >= 1 && n <= DEVICES_CAP ? n : MAX_DEVICES;
}
export const audFor = (env, app) => String((app === 'lifeos' ? env.ACCESS_AUD : env['ACCESS_AUD_' + app.toUpperCase()]) || '');

const enc = new TextEncoder();
const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function unb64u(s) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('bad base64url');
  const t = s.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(t + '='.repeat((4 - (t.length % 4)) % 4)), (c) => c.charCodeAt(0));
}
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' } });
const hexId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

// ---- Cloudflare Access: the token Access adds to every request it lets through ----
let certs = { at: 0, team: '', keys: [] };
async function accessKeys(team) {
  if (certs.team === team && certs.keys.length && Date.now() - certs.at < CERTS_MS) return certs.keys;
  const r = await fetch('https://' + team + '.cloudflareaccess.com/cdn-cgi/access/certs');
  if (!r.ok) throw new Error('Access keys unavailable');
  const j = await r.json(), keys = [];
  for (const k of (j && Array.isArray(j.keys) ? j.keys : [])) {
    try { keys.push({ kid: k.kid, key: await crypto.subtle.importKey('jwk', k, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']) }); } catch (e) { /* skip a key we cannot use */ }
  }
  certs = { at: Date.now(), team, keys };
  return keys;
}
export async function verifyAccess(req, env, nowMs, audience) {
  try {
    const team = String(env.ACCESS_TEAM || ''), aud = String(audience === undefined ? env.ACCESS_AUD || '' : audience);
    if (!/^[a-z0-9-]{1,63}$/.test(team) || !/^[0-9a-f]{64}$/.test(aud)) return false;
    const tok = req.headers.get('Cf-Access-Jwt-Assertion') || '', p = tok.split('.');
    if (p.length !== 3 || tok.length > 8192) return false;
    const head = JSON.parse(new TextDecoder().decode(unb64u(p[0]))), body = JSON.parse(new TextDecoder().decode(unb64u(p[1])));
    if (head.alg !== 'RS256') return false;
    const k = (await accessKeys(team)).find((x) => x.kid === head.kid);
    if (!k || !(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', k.key, unb64u(p[2]), enc.encode(p[0] + '.' + p[1])))) return false;
    const now = Math.floor((nowMs === undefined ? Date.now() : nowMs) / 1000), auds = Array.isArray(body.aud) ? body.aud : [body.aud];
    return auds.includes(aud) && body.iss === 'https://' + team + '.cloudflareaccess.com' && typeof body.exp === 'number' && body.exp > now && (typeof body.nbf !== 'number' || body.nbf <= now + 60);
  } catch (e) { return false; }
}

// ---- Web Push with VAPID (RFC 8292) and no payload (RFC 8030): nothing to encrypt, nothing to read ----
export function pushHostOk(endpoint) {
  try { const u = new URL(endpoint); return u.protocol === 'https:' && !u.port && !u.username && PUSH_HOSTS.some((re) => re.test(u.hostname)) && endpoint.length <= 1024; } catch (e) { return false; }
}
async function vapidJwt(endpoint, env, nowMs, site) {
  const key = await crypto.subtle.importKey('jwk', JSON.parse(env.VAPID_PRIVATE_JWK), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const exp = Math.floor((nowMs === undefined ? Date.now() : nowMs) / 1000) + 12 * 3600;
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))), body = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp, sub: String(site || env.SITE || 'https://dashboard.tazabbas.com') })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + body));
  return head + '.' + body + '.' + b64u(sig);
}
// 'ok', 'gone' (the phone dropped this address: forget it) or 'error'.
export async function sendPush(endpoint, env, nowMs, site) {
  if (!pushHostOk(endpoint)) return 'gone';
  try {
    const r = await fetch(endpoint, { method: 'POST', headers: { Authorization: 'vapid t=' + (await vapidJwt(endpoint, env, nowMs, site)) + ', k=' + env.VAPID_PUBLIC, TTL: String(TTL), Urgency: 'normal', 'Content-Length': '0' } });
    return r.status === 404 || r.status === 410 ? 'gone' : r.ok ? 'ok' : 'error';
  } catch (e) { return 'error'; }
}

// ---- one Durable Object per app holds that app's phones and their times ----
export class PushHub {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
  // The app's own address, sent with each request from the front Worker and kept for the alarm (the VAPID contact).
  async site(req) {
    const s = req && req.headers.get('X-Push-Site');
    if (s && /^https:\/\/[a-z0-9.-]+$/.test(s)) { if ((await this.ctx.storage.get('site')) !== s) await this.ctx.storage.put('site', s); return s; }
    return (await this.ctx.storage.get('site')) || '';
  }
  async devices() { const d = await this.ctx.storage.get('devices'); return d && typeof d === 'object' ? d : {}; }
  async save(d) {
    await this.ctx.storage.put('devices', d);
    let next = Infinity;
    for (const id of Object.keys(d)) for (const t of d[id].times) next = Math.min(next, t);
    if (next === Infinity) await this.ctx.storage.deleteAlarm(); else await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000));
  }
  async fetch(req) {
    const max = Number(req.headers.get('X-Push-Max')), limit = Number.isInteger(max) && max >= 1 && max <= DEVICES_CAP ? max : MAX_DEVICES;
    const u = new URL(req.url), site = await this.site(req), body = req.method === 'GET' ? {} : await req.json().catch(() => null), now = Date.now();
    if (!body || typeof body !== 'object') return json(400, { error: 'Bad request.' });
    const d = await this.devices();
    if (u.pathname === '/push/subscribe') {
      if (!pushHostOk(body.endpoint)) return json(400, { error: 'This browser gave a push address the alert server does not accept.' });
      const had = Object.keys(d).find((id) => d[id].endpoint === body.endpoint);
      if (had) { d[had].seen = now; await this.save(d); return json(200, { id: had }); }
      // A phone whose browser data was cleared never says goodbye: one with no times left that its app has not updated for 8 days
      // makes room for a new one.
      for (const old of Object.keys(d)) if (!d[old].times.length && (d[old].seen || d[old].since) < now - AHEAD_MS) delete d[old];
      if (Object.keys(d).length >= limit) return json(409, { error: 'Phone alerts are on for ' + limit + ' devices already. Turn them off on one first.' });
      const id = hexId();
      d[id] = { endpoint: body.endpoint, times: [], since: now, seen: now };
      await this.save(d);
      return json(200, { id });
    }
    const id = typeof body.id === 'string' && ID_RE.test(body.id) ? body.id : '';
    if (!id || !d[id]) return json(404, { error: 'This device is not set up for phone alerts. Turn them on again.' });
    if (u.pathname === '/push/schedule') {
      if (!Array.isArray(body.times) || body.times.length > MAX_TIMES) return json(400, { error: 'Up to ' + MAX_TIMES + ' alert times.' });
      const ts = [...new Set(body.times)].filter((t) => Number.isInteger(t) && t > now - LATE_MS && t <= now + AHEAD_MS).sort((a, b) => a - b);
      if (ts.length !== body.times.length) return json(400, { error: 'Alert times must be in the next 8 days.' });
      d[id].times = ts; d[id].seen = now;
      await this.save(d);
      return json(200, { count: ts.length });
    }
    if (u.pathname === '/push/test') {
      const r = await sendPush(d[id].endpoint, this.env, undefined, site);
      if (r === 'gone') { delete d[id]; await this.save(d); return json(410, { error: 'This phone no longer takes alerts. Turn them on again.' }); }
      return r === 'ok' ? json(200, { sent: true }) : json(502, { error: 'The push service did not take the alert. Try again later.' });
    }
    if (u.pathname === '/push/device') { delete d[id]; await this.save(d); return json(200, { removed: true }); }
    return json(404, { error: 'Not found.' });
  }
  async alarm() {
    const d = await this.devices(), now = Date.now(), site = await this.site(null);
    for (const id of Object.keys(d)) {
      const due = d[id].times.filter((t) => t <= now + 30e3);
      if (!due.length) continue;
      d[id].times = d[id].times.filter((t) => t > now + 30e3);
      // Several missed times (the Worker was asleep) make one alert, not a burst.
      if (due[due.length - 1] >= now - 15 * 60e3 && (await sendPush(d[id].endpoint, this.env, undefined, site)) === 'gone') delete d[id];
    }
    await this.save(d);
  }
}

const ROUTES = { '/push/key': 'GET', '/push/subscribe': 'POST', '/push/schedule': 'POST', '/push/test': 'POST', '/push/device': 'DELETE' };
export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    if (!(u.pathname in ROUTES)) return json(404, { error: 'Not found.' });
    if (req.method !== ROUTES[u.pathname]) return json(405, { error: 'Method not allowed.' });
    const app = appsOf(env)[u.hostname];
    if (!app) return json(404, { error: 'Not found.' });
    const aud = audFor(env, app);
    if (!env.ACCESS_TEAM || !aud || !env.VAPID_PUBLIC || !env.VAPID_PRIVATE_JWK) return json(503, { error: 'Phone alerts are not set up on the server yet.' });
    if (!(await verifyAccess(req, env, undefined, aud))) return json(403, { error: 'Sign in again, then try once more.' });
    if (req.method !== 'GET' && (req.headers.get('Origin') !== u.origin || (req.headers.get('Sec-Fetch-Site') || 'same-origin') !== 'same-origin')) return json(403, { error: 'Only the app\'s own page can change phone alerts.' });
    if (u.pathname === '/push/key') return json(200, { key: env.VAPID_PUBLIC });
    const len = Number(req.headers.get('Content-Length') || '0');
    if (len > MAX_BODY) return json(413, { error: 'Too large.' });
    const text = await req.text();
    if (text.length > MAX_BODY) return json(413, { error: 'Too large.' });
    const hub = env.HUB.get(env.HUB.idFromName('app:' + app));
    return hub.fetch(new Request('https://hub' + u.pathname, { method: 'POST', body: text, headers: { 'Content-Type': 'application/json', 'X-Push-Site': 'https://' + u.hostname, 'X-Push-Max': String(devicesFor(env, app)) } }));
  },
};
