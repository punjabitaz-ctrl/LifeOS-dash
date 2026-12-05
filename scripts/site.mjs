// v2.6.0: makes `site/`, the folder the dashboard.tazabbas.com Worker serves (deploy/dashboard/wrangler.jsonc). Run it after the build:
//
//   node build.mjs && node scripts/site.mjs
//
// It copies only what the app needs at runtime: the start page, the headers file, robots.txt and the built app (page, service worker,
// manifest and icons). Sources, tests, docs, the NAS service and config never go in. It first checks that the built files on disk
// match what the build makes from the current sources, so a stale build is never deployed. Nothing is fetched and no secret is read.
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAll } from '../build.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const OUT = 'site';
// The runtime files, as paths from the repository root. The served path is the same path inside site/.
export function siteFiles(all) {
  return ['index.html', '_headers', 'robots.txt', 'dist/lifeos.html', 'dist/sw.js', 'dist/manifest.webmanifest'].concat(all.icons.map((i) => 'dist/' + i.path));
}
const same = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;

// Returns the list of problems (empty means the built files are current).
export function staleFiles(root = ROOT, all = buildAll(root)) {
  const want = { '_headers': all.headers, 'dist/lifeos.html': all.html, 'dist/sw.js': all.sw, 'dist/manifest.webmanifest': all.manifest };
  for (const i of all.icons) want['dist/' + i.path] = i.data;
  const out = [];
  for (const f of siteFiles(all)) {
    const p = join(root, f);
    if (!existsSync(p)) { out.push(f + ' is missing'); continue; }
    if (want[f] !== undefined && !same(readFileSync(p), want[f])) out.push(f + ' is out of date');
  }
  return out;
}

export function makeSite(root = ROOT, outDir = join(root, OUT)) {
  const all = buildAll(root), problems = staleFiles(root, all);
  if (problems.length) throw new Error('Run node build.mjs first: ' + problems.join('; '));
  rmSync(outDir, { recursive: true, force: true });
  const files = siteFiles(all);
  for (const f of files) {
    mkdirSync(dirname(join(outDir, f)), { recursive: true });
    writeFileSync(join(outDir, f), readFileSync(join(root, f)));
  }
  return files;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const files = makeSite();
    process.stdout.write('Made ' + OUT + '/ with ' + files.length + ' files\n');
  } catch (e) { process.stderr.write(e.message + '\n'); process.exit(1); }
}
