# Phone alerts: setting up the push service

Dashboard (formerly LifeOS) can put alerts on your phone even while it is closed or locked: nudges at your nudge windows, one line a day for dates that
need you (bills, renewals, tax dates, invoices and the rest), and an evening line for daily checks left. A browser cannot schedule an alert
by itself, so that needs one small Worker of your own, `push-hub`, which your other apps share. It serves Dashboard, Live (formerly Wellness), Ppl and Work (formerly Resume Engine), each on its
own address's `/push/*`, behind that app's own Access application. Each app keeps its old id inside the Worker (`lifeos`, `wellness`,
`ppl`, `resume`), so the renames changed nothing for phones already signed up. Lead Engine runs on your PC and uses Windows alerts instead.

What it keeps, and nothing else:
- For each app, its own list of phones (four per app, or the number set for that app in `DEVICES`, up to 25; Work is set to 12 for its testers): the push address the browser gave, up to 21 alert times in the next 8 days, and when the app last updated it. A phone left with no times for 8 days makes room for a new one.
- At each time it sends a push with no text. The phone shows the line the app saved on the phone.
- No name, date, amount or note ever reaches the Worker, Cloudflare's logs (observability is off) or the push service.

It fails closed. Without its secrets, every request gets "not set up". Without a valid Access token for that app's own Access application,
every request is refused, so signing in to one app never opens another app's alerts. A change from any page other than the app's own is
refused too.

Cost: Durable Objects on the SQLite backend are part of the Workers Free plan. Each app makes a few dozen requests a day, far under the free
daily limits.

## Before you start
- Node 18 or later on your PC (https://nodejs.org, the LTS), and this repository on your PC.
- Each app you want alerts for is live at its address behind its own Access application, whose domain is the address with no path, so it also covers `/push/*`:
  - Dashboard at `dashboard.tazabbas.com` (needed; the other apps share its Worker).
  - Live at `live.tazabbas.com`, Ppl at `ppl.tazabbas.com`, Work at `work.tazabbas.com`.
- From Cloudflare Zero Trust (menu names may differ a little):
  - The team name: Settings. Your team domain is `<team>.cloudflareaccess.com`; the team name is the part before the first dot.
  - For each app, its Access application's audience (AUD) tag: Access, Applications, the app, Overview (or Configure). 64 letters and digits.

## One command (about 5 minutes)
On Windows, double-click **`deploy/push/Set up phone alerts.bat`**. Or, in a terminal in the repository folder:
```
node deploy/push/setup.mjs
```
It asks for the team name, then each app's AUD tag. Leave an app's tag empty to skip it; run the command
again later to add it. Then, by itself:
1. Signs you in to Cloudflare if this PC is not signed in yet (your browser opens; come back when it says you are signed in).
2. Makes the alert keys on your PC, the first time only. A rerun keeps the stored keys, so phones stay signed up.
3. Deploys `push-hub` with a route and an app entry for each app you gave a tag. Work gets 12 phones, the others 4.
4. Stores the secrets: `ACCESS_TEAM`, one AUD per app (`ACCESS_AUD` for Dashboard, `ACCESS_AUD_WELLNESS` for Live,
   `ACCESS_AUD_PPL`, `ACCESS_AUD_RESUME` for Work) and the two keys. They go straight to Cloudflare; none is shown or saved, except the public key on screen.
5. Checks each app's `https://<address>/push/key` without signing in. Each must ask for the Access sign-in; it tells you if one does not.

`node deploy/push/setup.mjs --dry-run` shows every step and changes nothing. `--new-keys` replaces the alert keys (every phone then turns
alerts on again, in every app). The only file it writes is `deploy/push/wrangler.setup.jsonc` (routes and app names, no secrets), which
git ignores.

Then on the Android phone, for each app:
1. Open the app's address in Chrome and sign in to Access. Install it if you have not (Chrome menu, Install app), then open it from the home screen.
2. Turn on phone alerts. Dashboard: unlock, then Settings, Alerts and calendar, Nudges, Phone alerts. The other apps: their alert settings (each app's getting started guide shows where).
3. Tap Turn on, then Allow, then send a test alert. It should show within a few seconds.

If no alert arrives:
- Check that Android allows notifications for the installed app.
- Check that battery saving does not restrict Chrome.
- If the command said an address answered without a sign-in, fix that app's Access application (domain with no path) and run it again.

## By hand (only if the command cannot run)
The same steps, for Dashboard only. To add the other apps by hand, see "Another app" below.
1. Make the alert keys: `node deploy/push/vapid-keys.mjs`. It prints VAPID_PUBLIC and VAPID_PRIVATE_JWK and saves nothing. Keep the private one out of chats, mail and the repository.
2. Sign in: `npx wrangler login`.
3. Deploy (until step 4 is done it answers every request with "not set up"): `npx wrangler deploy --config deploy/push/wrangler.jsonc`
4. Store the four secrets; each command asks you to paste one value:
   ```
   npx wrangler secret put ACCESS_TEAM --config deploy/push/wrangler.jsonc
   npx wrangler secret put ACCESS_AUD --config deploy/push/wrangler.jsonc
   npx wrangler secret put VAPID_PUBLIC --config deploy/push/wrangler.jsonc
   npx wrangler secret put VAPID_PRIVATE_JWK --config deploy/push/wrangler.jsonc
   ```
5. Open `https://dashboard.tazabbas.com/push/key` in a private window. The Access sign-in must show first. If it shows the key without a sign-in, delete the Worker (`npx wrangler delete --config deploy/push/wrangler.jsonc`) and check the Access application's domain.

## Good to know
- What an alert shows follows Settings, Nudges, "How much the alert shows":
  - "Never the name" keeps every alert to a general line, dates included.
  - The lines wait on the phone outside the encrypted vault, so the phone can show them while Dashboard is locked.
- On a nudge, Start opens a small Start screen that runs a timer without unlocking. Tomorrow snoozes the item. Both taps are recorded the next time you unlock Dashboard on that phone.
- A dates alert has no buttons. Tapping it opens Dashboard at Alerts once you unlock.
- Which dates alert, and how many days ahead, is in Settings, Due-date alerts.
- Alert times are worked out on the phone while Dashboard is unlocked, for the next week. If you do not open Dashboard for a week, the alerts stop until you do.
- Tapping an alert after your Access session has ended shows the Access sign-in first. A longer session length on the application avoids that.
- To stop alerts on one phone:
  - In Dashboard: Settings, Alerts and calendar, Nudges, Phone alerts, "Turn off on this device".
  - Or: Erase on this device.
  - The server forgets that phone either way.
- To stop them everywhere, delete the Worker: `npx wrangler delete --config deploy/push/wrangler.jsonc`.
- New keys (`--new-keys`, or `vapid-keys.mjs` by hand) mean every phone has to turn alerts on again, in every app.

## Another app
The Worker already keeps each app apart: its own phones, its own Access audience, its own alarm. Adding an app is a change here plus the
app's own client code.

Already listed (10 Dec 2026): Dashboard (`dashboard.tazabbas.com`, id `lifeos`), Ppl (`ppl.tazabbas.com`, id `ppl`) and Live, formerly
Wellness (`live.tazabbas.com`, id `wellness`, so phones and alert times carried over; the old wellness.tazabbas.com route was removed
10 Dec 2026) have their routes and `APPS` entries in `wrangler.jsonc`. Work, formerly Resume Engine (`work.tazabbas.com`, id `resume`),
is added by the setup command. The command covers all four apps; the steps below are only for a new app or for doing it by hand. Each app
can have 4 phones unless `vars.DEVICES` in `wrangler.jsonc` gives it its own number (1 to 25); Work is set to 12, for Taz and the
testers. A phone that has had no alerts scheduled for 8 days still makes room for a new one.

In this folder (example for Ppl at `ppl.tazabbas.com`; use the app's real address and a short lower-case id):
1. In `wrangler.jsonc`, add a route `{ "pattern": "ppl.tazabbas.com/push/*", "zone_name": "tazabbas.com" }` and add `"ppl.tazabbas.com": "ppl"` to `vars.APPS`.
2. Store that app's Access audience: `npx wrangler secret put ACCESS_AUD_PPL --config deploy/push/wrangler.jsonc` (the AUD tag of the app's own Access application, which must cover the whole host).
3. Deploy again: `npx wrangler deploy --config deploy/push/wrangler.jsonc`. The other apps keep working throughout.

In the app (the same contract Dashboard uses; see src/ui/push-ui.js and src/sw.js):
- `GET /push/key` returns `{ key }`, the VAPID public key for `pushManager.subscribe`.
- `POST /push/subscribe` with `{ endpoint }` returns `{ id }`, this phone's id for that app.
- `POST /push/schedule` with `{ id, times }` sets up to 21 times (milliseconds) within the next 8 days, replacing the earlier ones.
- `POST /push/test` with `{ id }` sends one push now. `DELETE /push/device` with `{ id }` forgets the phone.
- Requests go from the app's own page (same origin), so the Access cookie is sent and the Worker checks it.
- The app saves each alert's text on the phone, outside its encrypted data, and its service worker shows the line that is due when an empty push arrives. Nothing private goes into a line unless the owner allows it.
