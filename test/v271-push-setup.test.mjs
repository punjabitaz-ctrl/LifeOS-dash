// The one-command push service setup (deploy/push/setup.mjs), run against a stand-in for wrangler and for the web.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, existsSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import * as S from '../deploy/push/setup.mjs';
import { devicesFor, appsOf } from '../deploy/push/worker.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SETUP = join(ROOT, 'deploy/push/setup.mjs');
const FIX = join(ROOT, 'test/fixtures');
const BASE = readFileSync(join(ROOT, 'deploy/push/wrangler.jsonc'), 'utf8');
const A = (c) => c.repeat(64);

function run(answers, { args = [], env = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pushsetup-'));
  const log = join(dir, 'calls.jsonl');
  const r = spawnSync(process.execPath, ['--import', join(FIX, 'fake-fetch.mjs'), SETUP, ...args], {
    input: answers.join('\n') + '\n', encoding: 'utf8', timeout: 30000,
    env: Object.assign({}, process.env, { PUSH_SETUP_WRANGLER: join(FIX, 'fake-wrangler.mjs'), FAKE_WRANGLER_LOG: log, PUSH_SETUP_WAIT_MS: '0' }, env),
  });
  const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  rmSync(dir, { recursive: true, force: true });
  rmSync(S.SETUP_CONFIG, { force: true });
  return { code: r.status, out: r.stdout + r.stderr, calls };
}
const puts = (calls) => Object.fromEntries(calls.filter((c) => c.args[0] === 'secret' && c.args[1] === 'put').map((c) => [c.args[2], c.input]));
const ALL = ['taz', A('a'), A('b'), A('c'), A('d')];

test('input checks: team, AUD and address', () => {
  assert.equal(S.cleanTeam(' Taz '), 'taz');
  assert.equal(S.cleanTeam('https://tazabbas.cloudflareaccess.com/'), 'tazabbas');
  assert.equal(S.cleanTeam('taz abbas'), '');
  assert.equal(S.cleanAud(A('F')), A('f'));
  assert.equal(S.cleanAud('abc'), '');
  assert.equal(S.cleanHost('https://Resume.tazabbas.com/'), 'resume.tazabbas.com');
  assert.equal(S.cleanHost('localhost'), '');
  assert.equal(S.zoneOf('resume.tazabbas.com'), 'tazabbas.com');
});

test('the four apps, Dashboard first and needed, each with its old id', () => {
  assert.deepEqual(S.APPS.map((a) => a.id), ['lifeos', 'wellness', 'ppl', 'resume']);
  assert.deepEqual(S.APPS.map((a) => a.host), ['dashboard.tazabbas.com', 'live.tazabbas.com', 'ppl.tazabbas.com', 'work.tazabbas.com']);
  assert.equal(S.APPS[0].required, true);
  assert.deepEqual(S.APPS.map((a) => a.name), ['Dashboard', 'Live', 'Ppl', 'Work']);
  assert.deepEqual(S.APPS.map((a) => a.secret), ['ACCESS_AUD', 'ACCESS_AUD_WELLNESS', 'ACCESS_AUD_PPL', 'ACCESS_AUD_RESUME']);
});

test('settings for the chosen apps keep the Durable Object and the phone numbers', () => {
  const chosen = [{ id: 'lifeos', host: 'dashboard.tazabbas.com' }, { id: 'resume', host: 'resume.tazabbas.com' }];
  const w = JSON.parse(S.buildConfig(BASE, chosen).replace(/^\s*\/\/.*$/gm, ''));
  const base = S.readBase(BASE);
  assert.deepEqual(w.routes, [{ pattern: 'dashboard.tazabbas.com/push/*', zone_name: 'tazabbas.com' }, { pattern: 'resume.tazabbas.com/push/*', zone_name: 'tazabbas.com' }]);
  assert.deepEqual(w.vars.APPS, { 'dashboard.tazabbas.com': 'lifeos', 'resume.tazabbas.com': 'resume' });
  assert.deepEqual(w.vars.DEVICES, { resume: 12 });
  assert.deepEqual(w.durable_objects, base.durable_objects);
  assert.deepEqual(w.migrations, base.migrations);
  assert.equal(w.name, 'push-hub'); assert.equal(w.workers_dev, false); assert.equal(w.preview_urls, false);
  // What the Worker makes of those settings: Work 12 phones, Dashboard 4.
  const env = { APPS: w.vars.APPS, DEVICES: w.vars.DEVICES };
  assert.deepEqual(appsOf(env), w.vars.APPS);
  assert.equal(devicesFor(env, 'resume'), 12);
  assert.equal(devicesFor(env, 'lifeos'), 4);
  assert.throws(() => S.buildConfig(BASE, [{ id: 'ppl', host: 'ppl.tazabbas.com' }]), /Dashboard/);
  assert.throws(() => S.buildConfig(BASE, [{ id: 'lifeos', host: 'a.tazabbas.com' }, { id: 'ppl', host: 'a.tazabbas.com' }]), /Two apps/);
});

test('secrets: team, one AUD per app, keys only when new', () => {
  const chosen = [{ id: 'lifeos', aud: 'L' }, { id: 'ppl', aud: 'P' }];
  assert.deepEqual(S.secretsFor('taz', chosen, null), [['ACCESS_TEAM', 'taz'], ['ACCESS_AUD', 'L'], ['ACCESS_AUD_PPL', 'P']]);
  assert.deepEqual(S.secretsFor('taz', chosen, { pub: 'K', jwk: 'J' }).slice(-2), [['VAPID_PUBLIC', 'K'], ['VAPID_PRIVATE_JWK', 'J']]);
});

test('alert keys are a P-256 pair in the form the Worker reads', async () => {
  const k = await S.makeKeys();
  assert.equal(Buffer.from(k.pub, 'base64url').length, 65);
  const j = JSON.parse(k.jwk);
  assert.deepEqual(Object.keys(j).sort(), ['crv', 'd', 'kty', 'x', 'y']);
  assert.equal(j.crv, 'P-256');
});

test('the sign-in check reads each answer', () => {
  assert.equal(S.judgeKeyCheck(302, 'https://taz.cloudflareaccess.com/cdn-cgi/access/login').ok, true);
  assert.equal(S.judgeKeyCheck(403, '').ok, true);
  assert.equal(S.judgeKeyCheck(200, '').ok, false);
  assert.match(S.judgeKeyCheck(200, '').text, /WITHOUT a sign-in/);
  assert.equal(S.judgeKeyCheck(0, '').ok, false);
  assert.equal(S.judgeKeyCheck(302, 'https://example.com/').ok, false);
});

test('first run: all four apps deployed, every secret stored, new keys, Resume Engine at 12 phones', () => {
  const r = run(ALL);
  assert.equal(r.code, 0, r.out);
  const kinds = r.calls.map((c) => c.args.slice(0, 2).join(' '));
  assert.equal(kinds[0], 'whoami');
  assert.ok(kinds.indexOf('deploy --config') < kinds.indexOf('secret put'), 'deploys before storing secrets');
  const dep = r.calls.find((c) => c.args[0] === 'deploy');
  assert.equal(dep.cwd, join(ROOT, 'deploy/push'));
  const w = JSON.parse(dep.config.replace(/^\s*\/\/.*$/gm, ''));
  assert.deepEqual(w.vars.APPS, { 'dashboard.tazabbas.com': 'lifeos', 'live.tazabbas.com': 'wellness', 'ppl.tazabbas.com': 'ppl', 'work.tazabbas.com': 'resume' });
  assert.equal(w.routes.length, 4);
  assert.equal(devicesFor({ DEVICES: w.vars.DEVICES }, 'resume'), 12);
  for (const app of ['lifeos', 'wellness', 'ppl']) assert.equal(devicesFor({ DEVICES: w.vars.DEVICES }, app), 4);
  const p = puts(r.calls);
  assert.deepEqual(Object.keys(p), ['ACCESS_TEAM', 'ACCESS_AUD', 'ACCESS_AUD_WELLNESS', 'ACCESS_AUD_PPL', 'ACCESS_AUD_RESUME', 'VAPID_PUBLIC', 'VAPID_PRIVATE_JWK']);
  assert.equal(p.ACCESS_TEAM, 'taz'); assert.equal(p.ACCESS_AUD, A('a')); assert.equal(p.ACCESS_AUD_RESUME, A('d'));
  assert.equal(JSON.parse(p.VAPID_PRIVATE_JWK).crv, 'P-256');
  // The private key never shows on screen; the public one does.
  assert.ok(!r.out.includes(JSON.parse(p.VAPID_PRIVATE_JWK).d));
  assert.ok(r.out.includes(p.VAPID_PUBLIC));
  assert.match(r.out, /work\.tazabbas\.com\/push\/key asks for the Access sign-in/);
  assert.ok(!existsSync(S.SETUP_CONFIG));
});

test('second run keeps the stored keys, so phones stay signed up', () => {
  const r = run(ALL, { env: { FAKE_HAVE_KEYS: '1' } });
  assert.equal(r.code, 0, r.out);
  const p = puts(r.calls);
  assert.ok(!('VAPID_PUBLIC' in p) && !('VAPID_PRIVATE_JWK' in p));
  assert.match(r.out, /Keeping the keys already stored/);
});

test('--new-keys replaces them and says phones must turn alerts on again', () => {
  const r = run(ALL, { args: ['--new-keys'], env: { FAKE_HAVE_KEYS: '1' } });
  assert.equal(r.code, 0, r.out);
  assert.ok('VAPID_PUBLIC' in puts(r.calls));
  assert.match(r.out, /Every phone has to turn alerts on again/);
});

test('empty answers skip the optional apps', () => {
  const r = run(['taz', A('a'), '', '', '']);
  assert.equal(r.code, 0, r.out);
  const w = JSON.parse(r.calls.find((c) => c.args[0] === 'deploy').config.replace(/^\s*\/\/.*$/gm, ''));
  assert.deepEqual(w.vars.APPS, { 'dashboard.tazabbas.com': 'lifeos' });
  assert.deepEqual(Object.keys(puts(r.calls)), ['ACCESS_TEAM', 'ACCESS_AUD', 'VAPID_PUBLIC', 'VAPID_PRIVATE_JWK']);
});

test('a mistyped answer gets asked again', () => {
  const r = run(['taz abbas', 'taz', 'short', A('a'), '', '', '']);
  assert.equal(r.code, 0, r.out);
  assert.equal(puts(r.calls).ACCESS_TEAM, 'taz');
  assert.match(r.out, /Letters, digits and dashes only/);
});

test('signs in when wrangler is signed out', () => {
  const r = run(ALL, { env: { FAKE_LOGGED_OUT: '1' } });
  assert.equal(r.code, 0, r.out);
  assert.ok(r.calls.some((c) => c.args[0] === 'login'));
});

test('an unknown Access team stops before anything changes', () => {
  const r = run(['nosuchteam', A('a'), '', '', '']);
  assert.equal(r.code, 1);
  assert.match(r.out, /Could not find the Access team/);
  assert.equal(r.calls.length, 0);
});

test('a failed deploy stores no secrets', () => {
  const r = run(ALL, { env: { FAKE_DEPLOY_FAIL: '1' } });
  assert.equal(r.code, 1);
  assert.equal(Object.keys(puts(r.calls)).length, 0);
  assert.match(r.out, /deploy did not go through/);
});

test('a failed secret says which one and stops', () => {
  const r = run(ALL, { env: { FAKE_PUT_FAIL: 'ACCESS_AUD_PPL' } });
  assert.equal(r.code, 1);
  assert.match(r.out, /Could not store ACCESS_AUD_PPL/);
  assert.ok(!('ACCESS_AUD_RESUME' in puts(r.calls)));
});

test('an address open without a sign-in is flagged', () => {
  const r = run(ALL, { env: { FAKE_OPEN_HOSTS: 'live.tazabbas.com' } });
  assert.equal(r.code, 1);
  assert.match(r.out, /live\.tazabbas\.com\/push\/key answered WITHOUT a sign-in/);
});

test('--dry-run changes nothing and calls no wrangler', () => {
  const r = run(ALL, { args: ['--dry-run'] });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.calls.length, 0);
  assert.match(r.out, /DRY RUN/);
  assert.match(r.out, /would store ACCESS_AUD_RESUME/);
});

test('the generated settings file is kept out of git, and the Windows wrapper runs the script', () => {
  assert.match(readFileSync(join(ROOT, '.gitignore'), 'utf8'), /^deploy\/push\/wrangler\.setup\.jsonc$/m);
  const bat = readFileSync(join(ROOT, 'deploy/push/Set up phone alerts.bat'), 'utf8');
  assert.match(bat, /node deploy\\push\\setup\.mjs/);
  assert.match(bat, /\r\n/);
});
