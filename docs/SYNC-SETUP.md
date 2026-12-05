# Google Drive sync setup

You do this once. It uses your own Google Cloud project, so no one else holds your credentials.

Since v2.0.0 the NAS is the main sync copy and Google Drive is the second copy (see docs/NAS-SETUP.md). Drive works on its own too, so you can set it up before or without the NAS. In the app the Drive card is "Google Drive sync (second copy)".

1. Go to https://console.cloud.google.com and sign in with the Google account whose Drive will hold the vault.
2. Create a project (for example "LifeOS sync") from the project picker at the top.
3. Open APIs and Services, then Library. Search for "Google Drive API" and press Enable.
4. Open APIs and Services, then OAuth consent screen. Choose "External", fill in an app name (for example "LifeOS") and your email address for support and developer contact, and save.
5. On the Scopes step, add nothing. LifeOS asks for the Drive app-data scope at sign-in.
6. On the Test users step, add your own Google account as the only test user. Leave the publishing status on "Testing". Do not publish the app.
7. Open APIs and Services, then Credentials. Press Create credentials, then OAuth client ID, and choose application type "Web application".
8. Under Authorised JavaScript origins, add the origin of the site that serves LifeOS, for example `https://lifeos.example.com` (no trailing slash, no path).
9. Under Authorised redirect URIs, add the full address of the LifeOS page, for example `https://lifeos.example.com/`. It must match exactly, including the trailing slash if there is one.
10. Create the client and copy the Client ID (it ends in `.apps.googleusercontent.com`). You do not need the client secret and LifeOS never asks for it.
11. Open LifeOS over https, unlock, go to Settings, then Google Drive sync (second copy). Paste the Client ID and press Save client ID.
12. Press Connect Google Drive, approve the consent screen (Google warns the app is unverified because it is in testing mode, which is expected for your own project), then unlock again when you return.
13. Press Sync now on the Google Drive card. The first sync uploads your encrypted vault. On a second device, create or unlock a vault, paste the same Client ID, connect, and press Sync now. You will be asked for the passphrase of the Drive copy once.
14. Once the NAS is set up, Sync now on the NAS card writes the NAS first, then Google Drive when it is connected. Sync now on the Google Drive card still writes Drive alone.
15. A copy this vault cannot open (v2.6.0), for example one left by a vault you erased with Start over: the passphrase dialog also offers Give this vault its own copy. The copy in Drive stays exactly as it is and nothing from it comes in. This vault then keeps its own files beside it (`lifeos-vault-<code>.json`, and notes and archive files with the same code), and on the NAS its own place too. To use that new copy on another device, set the device up from Google Drive on its lock screen (it tries the 5 newest LifeOS copies with your passphrase) or from a backup file. Bringing anything across from the old copy is a separate step later and needs its passphrase.

## Limits, stated plainly

- The Google sign-in token lasts about an hour and is kept in memory only. Reconnect each session (after closing the tab or after it expires).
- Sync is manual. Nothing syncs in the background. LifeOS offers to sync after you unlock if you are connected, and you can press Sync now any time.
- Google stores only the encrypted vault, in a hidden app folder of your Drive that other apps cannot see. It never sees your data or your passphrase. If you lose the passphrase, neither you nor Google can recover the data.
- If both devices changed, LifeOS never merges. You pick one copy, and the other is saved to a file first.
- While the app is in testing mode, Google may expire its authorisation after seven days. Reconnect if sign-in fails.
- If you change your passphrase on one device, the Drive copy still uses the old one until you sync again, and other devices need the old passphrase once to read it.
- LifeOS never replaces a copy made by another vault: it keeps its own copy beside it when you choose that (step 15).
- Sync is only offered over https (plus localhost for testing).

## Cloudflare Access in front of the live copy

The live copy sits behind a Cloudflare Access sign-in. Google's sign-in sends the browser back to the LifeOS page, and that return trip has to pass Access too.

1. In step 8 and step 9 use the exact live origin and page address, for example origin `https://lfs-dsh.punjabitaz.workers.dev` and redirect URI `https://lfs-dsh.punjabitaz.workers.dev/dist/lifeos`. The redirect URI must match the address in the browser bar when you press Connect, including any path and trailing slash.
2. Sign in to Access first, then open LifeOS, unlock and press Connect Google Drive. After you approve at Google, the browser must come back to the same LifeOS address with the vault lock screen. Unlock again; the Connected line shows in Settings.
3. If Access intercepts the return (you see the Access sign-in or an Access error page instead of LifeOS): sign in to Access again in the same tab and reload the page. If that does not work, close the tab, open LifeOS fresh, and press Connect again. Check that the Access session has not expired and that the Access policy allows your account for the exact path above.
4. If it keeps failing, test the same sign-in once from `http://localhost` (Sync is offered over localhost as well, see the limits above) to tell an Access problem from a Google Cloud setting problem, then compare the redirect URI in Google Cloud with the address in the browser bar character by character.
5. When you move LifeOS to its own address (origin `https://dashboard.tazabbas.com`, page address `https://dashboard.tazabbas.com/dist/lifeos`, see docs/NAS-SETUP.md and docs/RUNBOOK.md), add that origin and that page address to the same OAuth client in step 8 and step 9. Keep the workers.dev entries until you retire that address.
6. The optional "Remind me to sync" setting (Settings, Storage and backup safety) shows a one-line notice on lock and when you leave the tab if this device has changes that are not on Drive. It never syncs by itself.

