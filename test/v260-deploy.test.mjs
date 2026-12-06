// v2.6.0: LifeOS at dashboard.tazabbas.com (owner request, 5 Dec 2026: "use dashboard.tazabbas.com instead"). A second Worker with
// static assets only, behind its own Access application, installable on an Android phone. These check the config, the lean site/ folder
// the Worker serves, the noindex header and robots.txt, and that nothing here can touch the existing Worker that deploys from the root.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync, rmSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildAll, headersFor } from '../build.mjs';
import { makeSite, siteFiles, staleFiles, OUT } from '../scripts/site.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (f) => readFileSync(join(ROOT, f), 'utf8');
const CONFIG = 'deploy/dashboard/wrangler.jsonc';
// The config has comments on their own lines only, so dropping those lines leaves plain JSON.
const jsonc = (t) => JSON.parse(t.split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n'));
const walk = (dir) => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)]));
const ALL = buildAll(ROOT);

test('dashboard: the app host is dashboard.tazabbas.com; the NAS and model hosts are unchanged', () => {
  assert.deepEqual(JSON.parse(src('config/hosts.json')), { app: 'dashboard.tazabbas.com', sync: 'sync.lifeos.tazabbas.com', 'ai-nas': 'ai-nas.lifeos.tazabbas.com', 'ai-pc': 'ai-pc.lifeos.tazabbas.com' });
  assert.match(src('server/compose.yaml'), /LIFEOS_APP_ORIGINS: "https:\/\/dashboard\.tazabbas\.com"/);
  for (const f of ['docs/NAS-SETUP.md', 'docs/AI-SETUP.md', 'docs/SYNC-SETUP.md']) assert.ok(!/(^|[^\w.-])lifeos\.tazabbas\.com/.test(src(f)), f + ' names the new app address');
});

test('dashboard: the Worker config serves site/ at the custom domain only, with no workers.dev or preview address and no script', () => {
  const c = jsonc(src(CONFIG));
  assert.equal(c.name, 'lifeos-dashboard');
  assert.match(c.compatibility_date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(resolve(ROOT, 'deploy/dashboard', c.assets.directory), join(ROOT, OUT), 'the assets are the lean site/ folder');
  assert.equal(c.assets.html_handling, 'auto-trailing-slash', 'the page answers at /dist/lifeos, as the manifest start_url expects');
  assert.deepEqual(c.routes, [{ pattern: 'dashboard.tazabbas.com', custom_domain: true }]);
  assert.equal(c.workers_dev, false); assert.equal(c.preview_urls, false);
  assert.ok(!('main' in c), 'no Worker script: nothing runs on the server');
  for (const k of ['vars', 'kv_namespaces', 'd1_databases', 'r2_buckets', 'services', 'durable_objects', 'secrets']) assert.ok(!(k in c), k);
  // the existing Worker deploys from the root with no config, and must keep finding none (test/v130 B6 too)
  for (const f of ['wrangler.toml', 'wrangler.json', 'wrangler.jsonc']) assert.ok(!existsSync(join(ROOT, f)), f);
  assert.deepEqual(readdirSync(join(ROOT, 'deploy')).sort(), ['dashboard', 'push']); assert.deepEqual(readdirSync(join(ROOT, 'deploy/dashboard')), ['wrangler.jsonc']);
  assert.ok(src('.gitignore').split('\n').includes('site/'), 'site/ is never committed');
});

test('dashboard: every page says noindex, robots.txt turns every crawler away and names GPTBot, on both addresses', () => {
  const h = headersFor('x');
  const star = h.slice(0, h.indexOf('\n\n'));
  assert.ok(star.includes('  X-Robots-Tag: noindex, nofollow, noarchive'), 'in the /* block');
  assert.ok(src('_headers').includes('X-Robots-Tag: noindex, nofollow, noarchive') && src('dist/_headers') === src('_headers'));
  const r = src('robots.txt');
  assert.match(r, /User-agent: GPTBot\nDisallow: \/\n/);
  assert.match(r, /User-agent: \*\nDisallow: \/\n/);
  assert.ok(!/Allow:/.test(r.replace(/Disallow:/g, '')), 'nothing is allowed');
});

test('dashboard: site/ holds only the runtime files, copied byte for byte from a current build', () => {
  const out = mkdtempSync(join(tmpdir(), 'lifeos-site-'));
  try {
    const files = makeSite(ROOT, out);
    assert.deepEqual(files, siteFiles(ALL));
    assert.deepEqual(files.slice(0, 6), ['index.html', '_headers', 'robots.txt', 'dist/lifeos.html', 'dist/sw.js', 'dist/manifest.webmanifest']);
    const got = walk(out).map((f) => relative(out, f).split('\\').join('/')).sort();
    assert.deepEqual(got, [...files].sort(), 'nothing else: no sources, tests, docs, server or config');
    for (const f of files) assert.ok(readFileSync(join(out, f)).equals(readFileSync(join(ROOT, f))), f);
    const m = JSON.parse(readFileSync(join(out, 'dist/manifest.webmanifest'), 'utf8'));
    assert.equal(m.start_url, './lifeos'); assert.equal(m.scope, './'); assert.equal(m.display, 'standalone');
    for (const i of m.icons) assert.ok(files.includes('dist/' + i.src), i.src + ' is served');
    assert.match(readFileSync(join(out, '_headers'), 'utf8'), /\n\/dist\/sw\.js\n {2}! Content-Security-Policy\n/, 'the service worker keeps its own policy');
    assert.ok(readFileSync(join(out, 'index.html'), 'utf8').includes('url=dist/lifeos.html'));
  } finally { rmSync(out, { recursive: true, force: true }); }
});

test('dashboard: a stale or missing build is refused, so an old page is never deployed', () => {
  assert.deepEqual(staleFiles(ROOT, ALL), [], 'the committed build is current');
  assert.deepEqual(staleFiles(ROOT, Object.assign({}, ALL, { html: ALL.html + ' ' })), ['dist/lifeos.html is out of date']);
  assert.deepEqual(staleFiles(ROOT, Object.assign({}, ALL, { headers: ALL.headers + '\n' })), ['_headers is out of date']);
  const empty = mkdtempSync(join(tmpdir(), 'lifeos-empty-'));
  try {
    const p = staleFiles(empty, ALL);
    assert.equal(p.length, siteFiles(ALL).length); assert.ok(p.every((x) => / is missing$/.test(x)));
  } finally { rmSync(empty, { recursive: true, force: true }); }
});

test('dashboard: the runbook gives the steps in a safe order and keeps the vault and the old address in mind', () => {
  const r = src('docs/RUNBOOK.md');
  const sec = r.slice(r.indexOf('## LifeOS at dashboard.tazabbas.com'), r.indexOf('## Verify a release'));
  assert.ok(sec.length > 500);
  const at = (t) => { const i = sec.indexOf(t); assert.ok(i >= 0, t); return i; };
  assert.ok(at('Make the Access application first') < at('import a repository'), 'Access before the first deploy');
  at('node build.mjs && node scripts/site.mjs'); at('npx wrangler deploy --config deploy/dashboard/wrangler.jsonc'); at('lifeos-dashboard');
  at('The Access sign-in must show, not LifeOS'); at('Install app'); at('Not yet tried on a real phone');
  at('does not follow you'); at('LIFEOS_APP_ORIGINS');
  assert.ok(!/[\u2013\u2014]/.test(sec), 'no dashes');
  assert.ok(!/(token|secret|password)\s*[:=]\s*\S{8,}/i.test(sec.replace(/CF_ACCESS_CLIENT_(ID|SECRET)=\.\.\./g, '')), 'no secret in the steps');
});
