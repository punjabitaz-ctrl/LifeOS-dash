// A stand-in for wrangler, for test/v271-push-setup.test.mjs. Logs each call as one JSON line; never touches Cloudflare.
import { appendFileSync, readFileSync, existsSync } from 'node:fs';
const args = process.argv.slice(2), log = process.env.FAKE_WRANGLER_LOG;
const input = args[0] === 'secret' && args[1] === 'put' ? readFileSync(0, 'utf8') : '';
const rec = { args, cwd: process.cwd(), input };
if (args[0] === 'deploy') { const c = args[args.indexOf('--config') + 1]; rec.config = existsSync(c) ? readFileSync(c, 'utf8') : null; }
appendFileSync(log, JSON.stringify(rec) + '\n');
if (args[0] === 'whoami') { console.log(process.env.FAKE_LOGGED_OUT ? 'You are not authenticated. Please run `wrangler login`.' : 'You are logged in.'); process.exit(0); }
if (args[0] === 'login') process.exit(0);
if (args[0] === 'secret' && args[1] === 'list') { console.log(JSON.stringify(process.env.FAKE_HAVE_KEYS ? [{ name: 'ACCESS_TEAM', type: 'secret_text' }, { name: 'VAPID_PUBLIC', type: 'secret_text' }, { name: 'VAPID_PRIVATE_JWK', type: 'secret_text' }] : [])); process.exit(0); }
if (args[0] === 'deploy') process.exit(process.env.FAKE_DEPLOY_FAIL ? 1 : 0);
if (args[0] === 'secret' && args[1] === 'put') { if (process.env.FAKE_PUT_FAIL === args[2]) { console.error('Authentication error [code: 10000]'); process.exit(1); } process.exit(0); }
process.exit(2);
