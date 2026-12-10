# Phone alerts (v2.7.0): setting up the push service

LifeOS can put alerts on your phone even while LifeOS is closed or locked: nudges at your nudge windows, one line a day for dates that
need you (bills, renewals, tax dates, invoices and the rest), and an evening line for daily checks left. A browser cannot schedule an alert
by itself, so that needs one small Worker of your own, `push-hub`. It is built so Ppl, Wellness, Resume Engine and Lead Engine can use the
same Worker later ("Another app" below). Today it serves LifeOS only, on `dashboard.tazabbas.com/push/*`, behind the same Access
application as LifeOS at that address.

What it keeps, and nothing else:
- For each app, its own list of phones (four per app, or the number set for that app in `DEVICES`, up to 25; Resume Engine is set to 12 for its testers): the push address the browser gave, up to 21 alert times in the next 8 days, and when the app last updated it. A phone left with no times for 8 days makes room for a new one.
- At each time it sends a push with no text. The phone shows the line the app saved on the phone.
- No name, date, amount or note ever reaches the Worker, Cloudflare's logs (observability is off) or the push service.

It fails closed. Without its secrets, every request gets "not set up". Without a valid Access token for that app's own Access application,
every request is refused, so signing in to one app never opens another app's alerts. A change from any page other than the app's own is
refused too.

Cost: Durable Objects on the SQLite backend are part of the Workers Free plan. LifeOS makes a few dozen requests a day, far under the free
daily limits.

## Before you start
- LifeOS 2.7.0 runs at `https://dashboard.tazabbas.com` behind its Access application (docs/RUNBOOK.md, "LifeOS at dashboard.tazabbas.com").
- That Access application has the domain `dashboard.tazabbas.com` with no path, so it also covers `/push/*`.
- Node 18 or later on your computer, and this repository checked out on the branch under test.

## Steps (about 15 minutes, all yours)
1. **Find two values in Cloudflare.** Menu names may differ a little in your dashboard.
   - The team name: Zero Trust, Settings. Your team domain is `<team>.cloudflareaccess.com`; the team name is the part before the first dot.
   - The application audience (AUD) tag: Zero Trust, Access, Applications, the LifeOS application, Configure (or Overview). It is 64 letters and digits.
2. **Make the alert keys on your computer**, in the repository folder:
   ```
   node deploy/push/vapid-keys.mjs
   ```
   It prints two values, VAPID_PUBLIC and VAPID_PRIVATE_JWK. It sends nothing and saves nothing. Keep the private one out of chats, mail and the repository. Every app uses this one pair.
3. **Sign in to Cloudflare from the terminal**, if you have not before. It opens your browser for you to sign in:
   ```
   npx wrangler login
   ```
4. **Deploy the Worker.** Until step 5 is done it answers every request with "not set up", so nothing is open in between.
   ```
   npx wrangler deploy --config deploy/push/wrangler.jsonc
   ```
5. **Store the four secrets.** Each command asks you to paste one value:
   ```
   npx wrangler secret put ACCESS_TEAM --config deploy/push/wrangler.jsonc
   npx wrangler secret put ACCESS_AUD --config deploy/push/wrangler.jsonc
   npx wrangler secret put VAPID_PUBLIC --config deploy/push/wrangler.jsonc
   npx wrangler secret put VAPID_PRIVATE_JWK --config deploy/push/wrangler.jsonc
   ```
6. **Check it.**
   - Open `https://dashboard.tazabbas.com/push/key` in a private window. The Access sign-in must show first.
   - After you sign in, the page shows `{"key":"..."}` with the same value as VAPID_PUBLIC.
   - If it shows the key without a sign-in, delete the Worker (`npx wrangler delete --config deploy/push/wrangler.jsonc`) and check the Access application's domain before trying again.
7. **On the Android phone:**
   1. Open `https://dashboard.tazabbas.com` in Chrome and sign in to Access.
   2. Install the app if you have not (Chrome menu, Install app), then open it from the home screen.
   3. Unlock LifeOS, then go to Settings, Nudges, Phone alerts. (The getting started guide has the same step.)
   4. Tap "Turn on phone alerts on this device", then Allow.
   5. Tap "Send a test alert". It should show within a few seconds.
8. **If no alert arrives:**
   - Check that Android allows notifications for the installed LifeOS app.
   - Check that battery saving does not restrict Chrome.

## Good to know
- What an alert shows follows Settings, Nudges, "How much the alert shows":
  - "Never the name" keeps every alert to a general line, dates included.
  - The lines wait on the phone outside the encrypted vault, so the phone can show them while LifeOS is locked.
- On a nudge, Start opens a small Start screen that runs a timer without unlocking. Tomorrow snoozes the item. Both taps are recorded the next time you unlock LifeOS on that phone.
- A dates alert has no buttons. Tapping it opens LifeOS at Alerts once you unlock.
- Which dates alert, and how many days ahead, is in Settings, Due-date alerts.
- Alert times are worked out on the phone while LifeOS is unlocked, for the next week. If you do not open LifeOS for a week, the alerts stop until you do.
- Tapping an alert after your Access session has ended shows the Access sign-in first. A longer session length on the application avoids that.
- To stop alerts on one phone:
  - In LifeOS: Settings, Nudges, Phone alerts, "Turn off on this device".
  - Or: Erase on this device.
  - The server forgets that phone either way.
- To stop them everywhere, delete the Worker: `npx wrangler delete --config deploy/push/wrangler.jsonc`.
- New keys (step 2 again) mean every phone has to turn alerts on again, in every app.

## Another app (Ppl, Wellness, Resume Engine, Lead Engine)
The Worker already keeps each app apart: its own phones, its own Access audience, its own alarm. Adding an app is a change here plus the
app's own client code.

Already listed (9 Dec 2026): Ppl (`ppl.tazabbas.com`, id `ppl`) and Wellness, now called Live (`wellness.tazabbas.com` and its new address `live.tazabbas.com`, both id `wellness`, so phones and alert times carry over; remove the old route once the move is finished) have their routes and
`APPS` entries in `wrangler.jsonc`. Each still needs its own secret, `ACCESS_AUD_PPL` or `ACCESS_AUD_WELLNESS` (step 2 below), then a deploy.
Resume Engine (id `resume`) waits for its address. Each app can have 4 phones unless `vars.DEVICES` in `wrangler.jsonc` gives it its own number (1 to 25); Resume Engine is set to 12, for Taz and the testers. A phone that has had no alerts scheduled for 8 days still makes room for a new one.

In this folder (example for Ppl at `ppl.tazabbas.com`; use the app's real address and a short lower-case id):
1. In `wrangler.jsonc`, add a route `{ "pattern": "ppl.tazabbas.com/push/*", "zone_name": "tazabbas.com" }` and add `"ppl.tazabbas.com": "ppl"` to `vars.APPS`.
2. Store that app's Access audience: `npx wrangler secret put ACCESS_AUD_PPL --config deploy/push/wrangler.jsonc` (the AUD tag of the app's own Access application, which must cover the whole host).
3. Deploy again: `npx wrangler deploy --config deploy/push/wrangler.jsonc`. The other apps keep working throughout.

In the app (the same contract LifeOS uses; see src/ui/push-ui.js and src/sw.js):
- `GET /push/key` returns `{ key }`, the VAPID public key for `pushManager.subscribe`.
- `POST /push/subscribe` with `{ endpoint }` returns `{ id }`, this phone's id for that app.
- `POST /push/schedule` with `{ id, times }` sets up to 21 times (milliseconds) within the next 8 days, replacing the earlier ones.
- `POST /push/test` with `{ id }` sends one push now. `DELETE /push/device` with `{ id }` forgets the phone.
- Requests go from the app's own page (same origin), so the Access cookie is sent and the Worker checks it.
- The app saves each alert's text on the phone, outside its encrypted data, and its service worker shows the line that is due when an empty push arrives. Nothing private goes into a line unless the owner allows it.
