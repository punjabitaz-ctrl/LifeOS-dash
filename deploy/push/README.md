# Phone alerts (v2.7.0): setting up the push Worker

LifeOS can put a nudge on your phone at your nudge windows, even while LifeOS is locked. That needs one small Worker of your own,
`lifeos-push`, on `dashboard.tazabbas.com/push/*`, behind the same Access application as LifeOS at that address.

What it keeps, and nothing else:
- For each phone (at most four): the push address the browser gave, up to 21 alert times in the next 8 days, and when LifeOS last updated it. A phone left with no times for 8 days makes room for a new one.
- At each time it sends a push with no text. The phone shows the line LifeOS saved on the phone.
- No name, step or note ever reaches the Worker, Cloudflare's logs (observability is off) or the push service.

It fails closed. Without its four secrets, every request gets "not set up". Without a valid Access token for this application, every request is refused. A change from any page other than LifeOS's own is refused too.

Cost: Durable Objects on the SQLite backend are part of the Workers Free plan. LifeOS makes a few dozen requests a day, far under the free daily limits.

## Before you start
- LifeOS 2.6.0 or later already runs at `https://dashboard.tazabbas.com` behind its Access application (docs/RUNBOOK.md, "LifeOS at dashboard.tazabbas.com").
- That Access application has the domain `dashboard.tazabbas.com` with no path, so it also covers `/push/*`.
- Node 18 or later on your computer, and this repository checked out on the branch under test.

## Steps (about 15 minutes, all yours)
1. **Find two values in Cloudflare.** Menu names may differ a little in your dashboard.
   - The team name: Zero Trust, Settings. Your team domain is `<team>.cloudflareaccess.com`; the team name is the part before the first dot.
   - The application audience (AUD) tag: Zero Trust, Access, Applications, LifeOS dashboard, Configure (or Overview). It is 64 letters and digits.
2. **Make the alert keys on your computer**, in the repository folder:
   ```
   node deploy/push/vapid-keys.mjs
   ```
   It prints two values, VAPID_PUBLIC and VAPID_PRIVATE_JWK. It sends nothing and saves nothing. Keep the private one out of chats, mail and the repository.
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
   3. Unlock LifeOS, then go to Settings, Nudges, Phone alerts.
   4. Tap "Turn on phone alerts on this device", then Allow.
   5. Tap "Send a test alert". It should show within a few seconds.
8. **If no alert arrives:**
   - Check that Android allows notifications for the installed LifeOS app.
   - Check that battery saving does not restrict Chrome.

## Good to know
- What an alert shows follows Settings, Nudges, "On the phone":
  - "Never the name" keeps every alert to a general line.
  - The lines wait on the phone outside the encrypted vault, so the phone can show them while LifeOS is locked.
- Start on an alert opens a small Start screen that runs a timer without unlocking. Tomorrow snoozes the item.
- Both taps are recorded the next time you unlock LifeOS on that phone.
- Alert times are worked out on the phone while LifeOS is unlocked, for the next week. If you do not open LifeOS for a week, the alerts stop until you do.
- Tapping an alert after your Access session has ended shows the Access sign-in first. A longer session length on the application avoids that.
- To stop alerts on one phone:
  - In LifeOS: Settings, Nudges, Phone alerts, "Turn off on this device".
  - Or: Erase on this device.
  - The server forgets that phone either way.
- To stop them everywhere, delete the Worker: `npx wrangler delete --config deploy/push/wrangler.jsonc`.
- New keys (step 2 again) mean every phone has to turn alerts on again.
