// Turns a progress update file into the one-line code the Progress screen reads (v2.6.0, SPEC.md "v2.6.0 addendum: Project progress").
//
//   node scripts/progress-code.mjs update.json      (or pipe the JSON in)
//
// The file is { "v": 1, "on": "YYYY-MM-DD", "projects": [{ "key", "name", "kind", "stage", "next"?, "waitingOn"?, "status"? }] }.
// It is checked with the same rules LifeOS uses, so a code this prints is one LifeOS reads. It prints the code and nothing else, and
// exits 1 with the reason when the update is not valid. Nothing is sent anywhere and nothing is written.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import '../src/core/vault.js';
import '../src/core/ops.js';
import '../src/core/store.js';
import '../src/core/metrics.js';
import '../src/core/admin.js';
import '../src/core/progress.js';

const L = globalThis.LifeOS;
export async function code(text) { return L.progress.encode(JSON.parse(text)); }

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const text = process.argv[2] ? readFileSync(process.argv[2], 'utf8') : readFileSync(0, 'utf8');
    process.stdout.write(await code(text) + '\n');
  } catch (e) {
    process.stderr.write('Not a valid progress update: ' + e.message + '\n');
    process.exit(1);
  }
}
