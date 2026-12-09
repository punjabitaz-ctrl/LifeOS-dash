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
12. Tick "Reconnect and sync by itself on this device" on your own phone and PC (leave it off on a shared or borrowed device), press Connect Google Drive, approve the consent screen (Google warns the app is unverified because it is in testing mode, which is expected for your own project), then unlock again when you return.
13. Press Sync now on the Google Drive card. The first sync uploads your encrypted vault. On a second device, create or unlock a vault, paste the same Client ID, connect, and press Sync now. You will be asked for the passphrase of the Drive copy once.
14. Once the NAS is set up, Sync now on the NAS card writes the NAS first, then Google Drive when it is connected. Sync now on the Google Drive card still writes Drive alone.
15. A copy this vault cannot open (v2.6.0), for example one left by a vault you erased with Start over: the passphrase dialog also offers Give this vault its own copy. The copy in Drive stays exactly as it is and nothing from it comes in. This vault then keeps its own files beside it (`lifeos-vault-<code>.json`, and notes and archive files with the same code), and on the NAS its own place too. To use that new copy on another device, set the device up from Google Drive on its lock screen (it tries the 5 newest LifeOS copies with your passphrase) or from a backup file. Bringing anything across from the old copy is a separate step later and needs its passphrase.

## Limits, stated plainly

- The Google sign-in token lasts about an hour and is kept in memory only, and locking drops it. With "Reconnect and sync by itself on this device" ticked (v2.6.3; tick it once on each of your own devices), LifeOS gets a new one without a prompt on the lock screen, at most every 10 minutes and never while you type. Google only allows that while you are signed in to Google in the same browser and have approved LifeOS before; otherwise it quietly does nothing and Connect works as before. Unticked, reconnect each session.
- Automatic sync (v2.6.3, devices that opted in): after unlock, a minute after a change, every 5 minutes for changes made elsewhere, and when the app is put away, while connected. If the hour runs out while unlocked, automatic sync waits until the next lock screen reconnects. Sync now works any time.
- Google stores only the encrypted vault, in a hidden app folder of your Drive that other apps cannot see. It never sees your data or your passphrase. If you lose the passphrase, neither you nor Google can recover the data.
- If both devices changed (v2.6.3), LifeOS merges them one item at a time against the copy as last synced: changes on either side are kept, a delete on one side goes to the other unless the item was edited there, and when the same item changed on both the newer change is kept. The two copies from before such a merge stay on the device (Save the copies from before the merge). The first merge after the update keeps everything from both sides. You still pick one copy (the other saved to a file first) when the copies use different passphrases, one comes from an older LifeOS and would drop data, a year was archived on one device only, or the private vaults use different passphrases. A private vault changed on both devices is merged only while it is open.
- Your AI provider and key (v2.6.3) stay on each device: they are never in a Drive or NAS copy, and a download never replaces them. Set the AI up on each device.
- Both devices need LifeOS 2.6.3 or later. A device still on 2.6.2 shows the old choose-a-copy dialog and, if it downloads a 2.6.3 copy, loses its AI setup (enter it again).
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

