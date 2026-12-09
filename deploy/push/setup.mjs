#!/usr/bin/env node
// Phone alerts: the whole Cloudflare setup of the push service (push-hub) in one command, run on your own computer.
//
//   node deploy/push/setup.mjs            (or double-click "Set up phone alerts.bat" on Windows)
//   node deploy/push/setup.mjs --dry-run  (shows every step and command, changes nothing)
//   node deploy/push/setup.mjs --new-keys (makes a new alert key pair; every phone then turns alerts on again)
//
// It asks for your Access team name and, for each app, the Access application's audience (AUD) tag. Leave an app's tag empty to
// skip that app; run the command again later to add it. Then it signs you in to Cloudflare (your browser opens), makes the alert keys
// on this computer (only the first time), deploys the Worker, stores the secrets, and checks that each app's /push/key asks for the
// Access sign-in. Secrets go straight from this script to Cloudflare; nothing is written to disk but the Worker's settings file
// deploy/push/wrangler.setup.jsonc (routes and app names only), and nothing is printed but the public key.
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
export const BASE_CONFIG = join(HERE, 'wrangler.jsonc');
export const SETUP_CONFIG = join(HERE, 'wrangler.setup.jsonc');

// The apps that can use the push service. LifeOS is required (it holds the shared ACCESS_AUD secret); the others are optional.
export const APPS = Object.freeze([
  { id: 'lifeos', name: 'LifeOS', host: 'dashboard.tazabbas.com', secret: 'ACCESS_AUD', required: true },
  { id: 'wellness', name: 'Wellness', host: 'wellness.tazabbas.com', secret: 'ACCESS_AUD_WELLNESS' },
  { id: 'ppl', name: 'Ppl', host: 'ppl.tazabbas.com', secret: 'ACCESS_AUD_PPL' },
  { id: 'resume', name: 'Resume Engine', host: '', secret: 'ACCESS_AUD_RESUME' },
]);

export const TEAM_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const AUD_RE = /^[a-z0-9]{64}$/;
export const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export const cleanTeam = (v) => {
  let t = String(v || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.cloudflareaccess\.com$/, '');
  return TEAM_RE.test(t) ? t : '';
};
export const cleanAud = (v) => { const a = String(v || '').trim().toLowerCase(); return AUD_RE.test(a) ? a : ''; };
export const cleanHost = (v) => { const h = String(v || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, ''); return HOST_RE.test(h) ? h : ''; };
// The zone a host sits in: its last two labels (tazabbas.com). Hosts on a two-part country domain are not supported here.
export const zoneOf = (host) => host.split('.').slice(-2).join('.');

// The base settings file with its comment lines removed.
export function readBase(text) { return JSON.parse(String(text).replace(/^\s*\/\/.*$/gm, '')); }

// The Worker's settings for the apps chosen: [{ id, host }]. Everything else (Durable Object, migrations, phone numbers) stays as in
// wrangler.jsonc.
export function buildConfig(baseText, chosen) {
  const w = readBase(baseText);
  if (!chosen.length || chosen[0].id !== 'lifeos') throw new Error('LifeOS comes first.');
  const seen = new Set();
  for (const c of chosen) {
    if (!HOST_RE.test(c.host)) throw new Error('Not an address: ' + c.host);
    if (seen.has(c.host)) throw new Error('Two apps on one address: ' + c.host);
    seen.add(c.host);
  }
  w.routes = chosen.map((c) => ({ pattern: c.host + '/push/*', zone_name: zoneOf(c.host) }));
  w.vars = Object.assign({}, w.vars, { APPS: Object.fromEntries(chosen.map((c) => [c.host, c.id])) });
  return '// Made by deploy/push/setup.mjs from wrangler.jsonc. Routes and app names only; no secrets. Safe to delete.\n' + JSON.stringify(w, null, 2) + '\n';
}

// The secrets to store, in order. keys: { pub, jwk } or null to keep the ones already stored.
export function secretsFor(team, chosen, keys) {
  const out = [['ACCESS_TEAM', team]];
  for (const c of chosen) out.push([APPS.find((a) => a.id === c.id).secret, c.aud]);
  if (keys) out.push(['VAPID_PUBLIC', keys.pub], ['VAPID_PRIVATE_JWK', keys.jwk]);
  return out;
}

// The alert key pair, made on this computer (as vapid-keys.mjs does).
export async function makeKeys() {
  const { subtle } = globalThis.crypto;
  const b64u = (b) => Buffer.from(b).toString('base64url');
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = b64u(await subtle.exportKey('raw', pair.publicKey));
  const j = await subtle.exportKey('jwk', pair.privateKey);
  return { pub, jwk: JSON.stringify({ kty: j.kty, crv: j.crv, x: j.x, y: j.y, d: j.d }) };
}

// What a check of https://<host>/push/key without signing in means.
export function judgeKeyCheck(status, location) {
  if (status === 200) return { ok: false, text: 'answered WITHOUT a sign-in. Phone alerts are open to anyone at this address. Check that the app\'s Access application covers the whole address (no path), then run this again.' };
  if ((status === 301 || status === 302 || status === 303 || status === 307) && /cloudflareaccess\.com/.test(location || '')) return { ok: true, text: 'asks for the Access sign-in, as it should.' };
  if (status === 401 || status === 403) return { ok: true, text: 'refused without a sign-in, as it should.' };
  if (status === 0) return { ok: false, text: 'did not answer. Check the address and that the app is live there.' };
  return { ok: false, text: 'answered ' + status + (location ? ' (to ' + location + ')' : '') + '. Expected the Access sign-in. Check that the app is live at this address behind Access.' };
}

// ---- running things ----
const WIN = process.platform === 'win32';
function wranglerCmd() {
  const custom = process.env.PUSH_SETUP_WRANGLER; // tests point this at a stand-in
  return custom ? [process.execPath, [custom]] : [WIN ? 'npx.cmd' : 'npx', ['--yes', 'wrangler@4']];
}
function wrangler(args, o = {}) {
  const [cmd, pre] = wranglerCmd();
  // Runs in this folder with plain file names, so a path with spaces (C:\Users\Taz Abbas\...) never reaches the Windows shell.
  const r = spawnSync(cmd, [...pre, ...args], { cwd: HERE, input: o.input, stdio: o.inherit ? 'inherit' : ['pipe', 'pipe', 'pipe'], encoding: 'utf8', shell: WIN && !process.env.PUSH_SETUP_WRANGLER, env: Object.assign({}, process.env, { WRANGLER_SEND_METRICS: 'false' }) });
  return { code: r.status === null ? 1 : r.status, out: r.stdout || '', err: r.stderr || '' };
}

// Reads answers one line at a time, from a terminal or from a pipe.
function asker() {
  const rl = createInterface({ input: process.stdin, terminal: false });
  const lines = [], waiting = [];
  let closed = false;
  rl.on('line', (l) => { if (waiting.length) waiting.shift()(l); else lines.push(l); });
  rl.on('close', () => { closed = true; while (waiting.length) waiting.shift()(null); });
  const ask = (q) => { process.stdout.write(q); if (lines.length) return Promise.resolve(lines.shift()); if (closed) return Promise.resolve(null); return new Promise((res) => waiting.push(res)); };
  return { ask, close: () => rl.close() };
}

const say = (s = '') => process.stdout.write(s + '\n');

async function main(argv) {
  const dry = argv.includes('--dry-run'), newKeys = argv.includes('--new-keys'), skipCheck = argv.includes('--no-check');
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 18) { say('This needs Node 18 or later. You have ' + process.versions.node + '. Install the current Node LTS and run it again.'); return 1; }
  const io = asker();
  const need = async (q, clean, msg) => {
    for (let i = 0; i < 3; i++) {
      const a = await io.ask(q);
      if (a === null) throw new Error('Stopped: no answer.');
      const v = clean(a);
      if (v) return v;
      say('  ' + msg);
    }
    throw new Error('Stopped after three tries.');
  };
  try {
    say('Phone alerts: setting up the push service (push-hub) on your Cloudflare account.' + (dry ? ' DRY RUN: nothing will change.' : ''));
    say('You will need, from Cloudflare Zero Trust: your team name (Settings), and for each app its Access application\'s AUD tag');
    say('(Access, Applications, the app, Overview or Configure). Leave an app\'s tag empty to skip it for now.');
    say('');
    const team = await need('Access team name (the part before .cloudflareaccess.com): ', cleanTeam, 'Letters, digits and dashes only, like "taz" or "tazabbas".');
    const chosen = [];
    for (const app of APPS) {
      say('');
      say(app.name + (app.required ? ' (needed)' : ' (optional)'));
      let host = app.host;
      if (!host) {
        const a = await io.ask('  Its address, like resume.tazabbas.com (empty to skip): ');
        if (a === null || !a.trim()) { say('  Skipped.'); continue; }
        host = cleanHost(a);
        if (!host) { say('  That is not an address. Skipped; run this again to add it.'); continue; }
      }
      const prompt = '  AUD tag of the Access application for ' + host + (app.required ? ': ' : ' (empty to skip): ');
      if (app.required) { chosen.push({ id: app.id, host, aud: await need(prompt, cleanAud, '64 letters and digits, copied from the application.') }); continue; }
      let aud = '';
      for (let i = 0; i < 3 && !aud; i++) {
        const a = await io.ask(prompt);
        if (a === null || !a.trim()) break;
        aud = cleanAud(a);
        if (!aud) say('  64 letters and digits, copied from the application. Or leave it empty to skip.');
      }
      if (aud) chosen.push({ id: app.id, host, aud }); else say('  Skipped.');
    }
    if (new Set(chosen.map((c) => c.aud)).size !== chosen.length) say('\nNote: two apps share one AUD tag, so one sign-in opens both apps\' alerts. Each app should have its own Access application.');

    say('\nApps: ' + chosen.map((c) => APPS.find((a) => a.id === c.id).name + ' at ' + c.host).join(', ') + '.');

    // The team's sign-in keys must be published, or every request would be refused.
    if (!dry) {
      try {
        const r = await fetch('https://' + team + '.cloudflareaccess.com/cdn-cgi/access/certs');
        const j = r.ok ? await r.json() : null;
        if (!j || !Array.isArray(j.keys) || !j.keys.length) { say('\nCould not find the Access team "' + team + '". Check the team name in Zero Trust, Settings, and run this again.'); return 1; }
        say('Access team found.');
      } catch (e) { say('\nCould not reach ' + team + '.cloudflareaccess.com. Check your internet connection and the team name.'); return 1; }
    }

    // Sign in to Cloudflare (once per computer).
    say('\nStep 1 of 4: sign in to Cloudflare.');
    if (dry) say('  would run: wrangler whoami, and wrangler login if needed');
    else {
      const who = wrangler(['whoami']);
      if (who.code !== 0 || /not authenticated|You are not logged in/i.test(who.out + who.err)) {
        say('  Your browser opens for the Cloudflare sign-in. Come back here when it says you are signed in.');
        if (wrangler(['login'], { inherit: true }).code !== 0) { say('  The sign-in did not finish. Run this again.'); return 1; }
      } else say('  Already signed in.');
    }

    // Alert keys: keep the ones already stored, so phones stay signed up.
    say('\nStep 2 of 4: the alert keys.');
    let keys = null;
    const list = dry ? { code: 1, out: '' } : wrangler(['secret', 'list', '--format', 'json', '--config', 'wrangler.jsonc']);
    let have = [];
    try { have = JSON.parse(list.out).map((x) => x.name); } catch (e) { have = (list.out.match(/\b(VAPID_PUBLIC|VAPID_PRIVATE_JWK)\b/g) || []); } // a text list still counts, so a rerun never replaces keys by mistake
    if (have.includes('VAPID_PUBLIC') && have.includes('VAPID_PRIVATE_JWK') && !newKeys) say('  Keeping the keys already stored (phones stay signed up). Use --new-keys only to replace them.');
    else if (dry) { keys = { pub: '', jwk: '' }; say('  would keep the stored keys if there are any, or make a new pair on this computer'); }
    else { keys = await makeKeys(); say('  Made a new key pair on this computer.' + (have.includes('VAPID_PUBLIC') ? ' Every phone has to turn alerts on again.' : '')); }

    // Deploy with this setup's routes and apps.
    say('\nStep 3 of 4: deploy the Worker.');
    const cfg = buildConfig(readFileSync(BASE_CONFIG, 'utf8'), chosen);
    if (dry) say('  would write ' + SETUP_CONFIG + ' with routes ' + chosen.map((c) => c.host + '/push/*').join(', ') + '\n  would run: wrangler deploy --config ' + SETUP_CONFIG);
    else {
      writeFileSync(SETUP_CONFIG, cfg);
      const d = wrangler(['deploy', '--config', 'wrangler.setup.jsonc'], { inherit: true });
      if (d.code !== 0) { say('  The deploy did not go through. Nothing else was changed. Read the message above, then run this again.'); return 1; }
    }

    // Secrets: piped to wrangler, never shown or saved.
    say('\nStep 4 of 4: store the secrets.');
    for (const [name, value] of secretsFor(team, chosen, keys)) {
      if (dry) { say('  would store ' + name); continue; }
      const r = wrangler(['secret', 'put', name, '--config', 'wrangler.setup.jsonc'], { input: value });
      if (r.code !== 0) { say('  Could not store ' + name + '. ' + (r.err || r.out).split('\n').filter(Boolean).slice(-1)[0] + '\n  Run this again; it picks up where it stopped.'); return 1; }
      say('  Stored ' + name + '.');
    }
    if (keys && keys.pub) say('  Public key: ' + keys.pub);

    // Check: without a sign-in, each app's /push/key must ask for Access.
    let bad = 0;
    if (!dry && !skipCheck) {
      say('\nChecking each address without signing in (Cloudflare can take a minute to start the routes):');
      await new Promise((r) => setTimeout(r, Number(process.env.PUSH_SETUP_WAIT_MS || 20000)));
      for (const c of chosen) {
        let status = 0, loc = '';
        try { const r = await fetch('https://' + c.host + '/push/key', { redirect: 'manual' }); status = r.status; loc = r.headers.get('location') || ''; } catch (e) { status = 0; }
        const v = judgeKeyCheck(status, loc);
        if (!v.ok) bad++;
        say('  ' + c.host + '/push/key ' + v.text);
      }
      if (bad) say('\nFix the address' + (bad > 1 ? 'es' : '') + ' above before turning alerts on. To take the Worker down: npx wrangler delete --config deploy/push/wrangler.setup.jsonc');
    }

    say('\nDone. On your phone, for each app:');
    say('  1. Open the app\'s address in Chrome and sign in to Access. Install it if you have not (Chrome menu, Install app).');
    say('  2. Open it from the home screen, then turn on phone alerts (LifeOS: Settings, Nudges, Phone alerts; the other apps: their alert settings).');
    say('  3. Allow notifications, then send a test alert.');
    say('Run this again any time to add an app; it keeps the alert keys.');
    return bad ? 1 : 0;
  } catch (e) {
    say('\n' + e.message);
    return 1;
  } finally { io.close(); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2)).then((c) => { process.exitCode = c; });
