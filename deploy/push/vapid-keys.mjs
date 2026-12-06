// v2.7.0: makes the VAPID key pair for phone alerts, on your own computer. Run it once:
//
//   node deploy/push/vapid-keys.mjs
//
// It prints two values to store as Worker secrets (deploy/push/README.md). Nothing is sent anywhere and nothing is written to disk.
// Keep the private key out of chats, mail and the repository. A new pair means every phone has to turn alerts on again.
const { subtle } = globalThis.crypto;
const b64u = (b) => Buffer.from(b).toString('base64url');
const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pub = b64u(await subtle.exportKey('raw', pair.publicKey));
const jwk = await subtle.exportKey('jwk', pair.privateKey);
process.stdout.write('VAPID_PUBLIC (paste when asked by: npx wrangler secret put VAPID_PUBLIC --config deploy/push/wrangler.jsonc)\n' + pub + '\n\n');
process.stdout.write('VAPID_PRIVATE_JWK (paste when asked by: npx wrangler secret put VAPID_PRIVATE_JWK --config deploy/push/wrangler.jsonc)\n' + JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }) + '\n');
