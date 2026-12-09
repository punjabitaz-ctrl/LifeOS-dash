# NAS setup (v2.0.0, notes from v2.5.0)

Your NAS keeps the main encrypted copy of the vault and your archive files. Google Drive stays as the second copy. The service stores only ciphertext. It never receives your passphrase, recovery key or any readable data. You reach it over Tailscale, so it answers only on your tailnet.

Names below are the defaults in `config/hosts.json`. Change a name there, rebuild (`node build.mjs`), and use the new name everywhere in this guide.

| Role | Default name | Where it runs |
|---|---|---|
| App | `dashboard.tazabbas.com` | Cloudflare Worker behind Access (as today) |
| Sync service | `sync.lifeos.tazabbas.com` | NAS |
| Small model | `ai-nas.lifeos.tazabbas.com` | NAS (see docs/AI-SETUP.md) |
| Stronger model | `ai-pc.lifeos.tazabbas.com` | PC (see docs/AI-SETUP.md) |

## 1. What you need
- TrueNAS with the Apps feature (menu names differ between TrueNAS versions; follow the same steps in yours).
- Tailscale running on the NAS, your phone, laptop and desktop, all on one tailnet.
- Your Cloudflare account for `tazabbas.com`, and a Cloudflare API token limited to "Edit zone DNS" for that one zone. Keep the token on the NAS only: never in this repository, the app or a chat.

## 2. A dataset
Create a dataset for the service, for example `POOL/lifeos`, with two folders: `data` (ciphertext) and `config` (token hashes). Give the app user write access to both. Include `data` in your snapshots and backups: it holds the last 30 copies of the vault, the last 30 copies of your notes (v2.5.0, in `data/notes`), your archive files and any separate copies (v2.6.0, in `data/slots`).

## 3. Build and run the service as a custom app
The service is `server/` in this repository: Node built-ins only, nothing to install.

1. Copy the repository (or just `server/`) to the NAS and build the image from the repository root: `docker build -f server/Dockerfile -t lifeos-sync:2.0.0 .`
2. In Apps, install a custom app by YAML and paste `server/compose.yaml`. Replace the two `/mnt/POOL/lifeos/...` paths with your dataset paths. Set `LIFEOS_APP_ORIGINS` to the app address (`https://dashboard.tazabbas.com`). While you still use the workers.dev copy, add it comma separated (for example `https://dashboard.tazabbas.com,https://your-name.workers.dev`); remove it when you retire that address. CORS allows only the origins listed here.
3. The service listens on plain http on the NAS. The compose file publishes it on `127.0.0.1:8787` only, for Caddy on the same machine. Do not publish it to the internet and open no router ports.

Settings are environment variables (or `config/config.json` in the config folder): `LIFEOS_APP_ORIGINS`, `LIFEOS_DATA_DIR`, `LIFEOS_CONFIG_DIR`, `LIFEOS_PORT`, `LIFEOS_HOST`, `LIFEOS_TRUST_PROXY=1` (behind Caddy, so rate limits use the real client address). Limits: 64 MB per vault copy or archive file, 2 uploads read at a time (`maxUploads` in config.json, at most 16), 30 vault versions kept, 200 archive files, 20 devices, rate limits per client.

## 4. Tailscale and DNS
1. In the Tailscale admin page note the NAS's Tailscale address (it starts with 100.). Do not write it in this repository.
2. In Cloudflare DNS add an A record for `sync.lifeos` (and `ai-nas.lifeos`) pointing at that address. Set it to DNS only (grey cloud), never proxied. The name then resolves for anyone, but the address works only on your tailnet.
3. Add no port forwards on the router.

## 5. Caddy (TLS)
Caddy gets a Let's Encrypt certificate through the Cloudflare DNS challenge, so the NAS needs no open port.
1. Run Caddy on the NAS with the Cloudflare DNS module (for example an image built with `xcaddy build --with github.com/caddy-dns/cloudflare`).
2. Put the Cloudflare token in Caddy's environment as `CLOUDFLARE_API_TOKEN` (the app's environment settings, not a file in the repository).
3. Use `server/Caddyfile.example` as the Caddyfile. It reads the token from the environment and proxies `sync.lifeos.tazabbas.com` to `127.0.0.1:8787`.
4. On a device with Tailscale connected, open `https://sync.lifeos.tazabbas.com/v1/health`. Seeing `{"code":"AUTH"}` means TLS and the route work and the token check is waiting for a token.

## 6. The first device token
Tokens are made in the app and kept only inside the encrypted vault. The service registers a token by its hash.
1. In LifeOS, Settings, NAS sync: Create device token. Give the device a name (for example `laptop`). The app shows one line: `token register laptop <hash>`.
2. On the NAS run the service command with that line. In the container: `docker exec -it <container> node index.mjs token register laptop <hash>`. (In a plain checkout: `node server/index.mjs token register laptop <hash>`.)
3. Press Test connection in the app. Then Sync now: the vault is written to the NAS and, when Google Drive is connected, to Drive.
4. Repeat on each device with its own name. Other commands: `token list` (names and dates only), `token revoke <name>` (works on the next request, no restart), and `token add <name>` which makes a token on the service and prints it once (paste it in the app with "Use a token from the service").
Each device has its own token, so you can revoke one lost phone without touching the others. A token is never shown in the app, never in a URL, and the service stores only its hash.

## 7. Day to day
- NAS sync runs when you press Sync now. Settings, NAS sync, Sync now writes the NAS first, then Google Drive. Both statuses show. If both copies changed, LifeOS merges them one item at a time (v2.6.3, as in docs/SYNC-SETUP.md); only copies it cannot merge safely bring back the "Both copies changed" choice, and the copy you do not keep is saved to a file first.
- "NAS history" lists the last 30 copies; save one as a file and restore it with Settings, Restore from a backup file (it opens with the passphrase that was in force when it was made). Restoring on the service (`POST /v1/versions/<id>/restore`) exists for repairs. After such a restore, or after rolling the dataset back to a snapshot, the NAS holds a copy older than the one your devices last synced. The app never uses that copy: Sync now says it is older and offers "Replace the NAS copy", which saves the NAS copy to a file first and then uploads this device's copy. Do that only if you expected the older copy (check the NAS first if you did not).
- Archiving can keep a NAS copy: it is written, read back, decrypted and matched before anything leaves the vault.
- If a home name cannot be reached the app says "Connect Tailscale and try again". Check that Tailscale is connected on that device.

## 7a. Updating the service for notes (v2.5.0)
LifeOS 2.5.0 keeps notes in their own encrypted file and syncs it to the NAS at `/v1/notes`, next to the vault. A service built before 2.5.0 does not know that address: the vault still syncs, and the notes line under Sync now says "The NAS service is older than this app, so notes were not synced there." Your notes on the device are unchanged.
1. Copy the updated repository (or just `server/`) to the NAS and rebuild the image: `docker build -f server/Dockerfile -t lifeos-sync:2.5.0 .`
2. In Apps, edit the custom app and change the image tag to `lifeos-sync:2.5.0`. Keep the same dataset paths, environment and tokens. Save, and the app restarts.
3. The service makes `data/notes` itself on start. Like the vault, it keeps the last 30 notes copies and checks only their outer fields: it never holds a notes key and cannot read a note.
4. In LifeOS, Sync now. The line under it reads "Notes: N went out" the first time, then "Notes: already in sync."
After a NAS restore or a snapshot rollback, the notes copy may be older than the one your devices last synced. Sync then says so and offers "Replace the notes copy", which saves the NAS notes copy to a file first. That file can be brought back later on the Notes screen with "Bring back notes from a file".

## 7b. Updating the service for separate copies (v2.6.0)
LifeOS 2.6.0 lets a vault keep its own copy beside one it cannot open (for example a copy left by a vault erased with Start over), instead of replacing it. Such a vault syncs at `/v1/s/<code>/...`. A service built before 2.6.0 does not know those addresses: Sync now says "The NAS service is older than this app, so this vault was not synced there and nothing there changed." Vaults that use the first copy keep syncing as before.
1. Copy the updated repository (or just `server/`) to the NAS and rebuild the image: `docker build -f server/Dockerfile -t lifeos-sync:2.6.0 .`
2. In Apps, edit the custom app and change the image tag to `lifeos-sync:2.6.0`. Keep the same dataset paths, environment and tokens. Save, and the app restarts.
3. The service makes `data/slots/<code>/` the first time such a vault writes, with its own vault versions, notes and archive files. The first copy stays where it was, untouched. At most 20 separate copies are kept; past that the service refuses new ones. Include `data/slots` in snapshots and backups like the rest of `data`.
4. Device tokens are shared: the same token reaches every copy, and each copy is still only readable with its own passphrase.

## 8. Moving the vault to the new app address
Browser storage belongs to one address, so the vault does not follow you to `dashboard.tazabbas.com` by itself. Either way, the old address keeps working until you retire it.
- Backup and restore: on the old address, Settings, export an encrypted backup. On the new address, on the lock screen, restore from that backup with its passphrase (a recovery key works too). Then create a NAS token for the new address and sync.
- Or Google Drive: add the new origin to your Google OAuth client (authorised origin and redirect URI, docs/SYNC-SETUP.md), connect Drive on the new address and use the Drive copy as the first vault on the lock screen.
A restored or downloaded copy never brings another device's NAS token: each browser creates its own.

## 9. What the service sees and keeps
- It reads only the outer fields of an envelope (format, revision, sizes) and never decrypts. It rebuilds what it stores from the known fields, so nothing else a client sends is kept.
- Logs hold the method, a fixed route label, the status code and byte counts: no address, path value, token, header or content.
- CORS answers only the configured app origins. Every route needs a device token. Failed tokens are rate limited.
- Keep the dataset on the NAS only; it is useless without your passphrase or recovery key, but it is still your whole vault.
