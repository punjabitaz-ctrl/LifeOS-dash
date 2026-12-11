# Dashboard changelog (formerly LifeOS)

Newest first. One line per change. Versions come from package.json (see docs/RUNBOOK.md); fixes by number are described in docs/SECURITY.md.

## 2.11.0 (schema 28): The command centers feed Dashboard
- Owner request (11 Dec 2026): "Add the hub feed" for the Pardesi Connections and Thinkers Dilemma command centers (github.com/punjabitaz-ctrl/command-centers, 1.1.0). Each board writes `hub-feed-pardesi.json` or `hub-feed-thinkers.json` into the same hidden Drive app folder, locked with the hub code; Dashboard only reads them.
- Podcasts shows From Pardesi Connections and From Thinkers Dilemma: open, overdue, due in the next 7 days, blocked, done in the last 7 days, open by area, and the overdue, due-soon and blocked tasks. Read only, never copied into the vault. Settings, Connected apps lists both boards.
- src/core/hub-feed.js: `pardesi` and `thinkers` added to the list of apps (the only change; the other copies can take it on their next change). No schema change.

## 2.10.0 (schema 28): Follow-through
- Owner request (10 Dec 2026): "start with client mode and build each of the others as well". Five tools on a new Follow-through screen (Work group) for following through on your own work the way you do for clients and partners.
- Client mode: write your own work as a client brief (deliverable, why it matters, a two-minute first step, what done looks like, an optional due date). A Client: Taz card on the Overview shows the next brief with a coaching line in the third person ("Taz, what would you tell a partner stuck on this?"), Start with a witness, Delivered and a quick Save win box. A brief past its date asks for a fresh date, with no count of days missed. The name is set in Follow-through settings.
- If-then plans: "When X, then I will Y", optionally tied to a brief, with the most likely obstacle and the plan for it. Did it counts the times a plan worked and adds a win. Plans can be paused.
- Witness sessions: one task, with someone (in person, on a call, online co-working) or on your own with a check-in. Copy check-in line gives a line to send yourself (Dashboard sends nothing). Done asks whether you finished or showed up; both count. An optional co-working room link opens in the browser.
- Wins log: small wins by day, with days in a row that have a win, the best run and wins this week. Only wins are counted. Delivered briefs, plans that worked and sessions can add a win.
- Letters to future you: 1, 5, 10 or 20 years ahead, with a prompt for each, an optional one-line promise pinned on the Overview and an optional reread date (Mark as read clears it).
- Alerts: a new Due-date alerts area, Client briefs (Follow-through), off until you turn it on.
- Schema 28: `state.follow` (briefs, plans, sessions, wins, letters, settings), merged item by item by Drive and NAS sync. A 2.9.0 copy refuses a schema 28 vault, and the older-copy warnings name the Follow-through data. Older saved Overview layouts get the Client mode card right after Quick capture.

## 2.9.0 (schema 27): Connected apps feed Dashboard
- Connected apps (owner request "anything I do in any of the other apps feeds data back to LifeOS as the central main database", then "build the Feed files"). Live, Work and Ppl each write a locked summary, `hub-feed-<app>.json`, into the same hidden Google Drive app folder Dashboard syncs through. Dashboard reads them and never writes them. Format: docs/HUB-FEED.md.
- Settings has a Connected apps section: make or change the hub code (saved in the vault, so other Dashboard devices get it on sync), copy it, see when each app last sent, and read the feeds now. The feeds are read after each Google Drive sync, at most once a minute.
- Health shows From Live (7-day averages against your Live targets, workouts, weight, resting heart rate). Job search shows From Work (roles by status, applied in 30 days, newest roles). People shows From Ppl (decisions in 30 days, outcomes, follow-ups due). All read only, marked with the app name, and never copied into the vault.
- New: src/core/hub-feed.js (the same file in every app), src/core/hub.js, src/ui/hub-ui.js; `L.sync.hubGet` reads only. No schema change: `settings.hub` is optional.

## 2.7.2 (schema 27): LifeOS is now called Dashboard
- Owner request (10 Dec 2026): "rename lifeOS to Dashboard since that's the URL anyway".
- Every name you see says Dashboard: header, lock screen, tab title, home-screen name, guide, alerts, calendar file, messages, recovery sheet. The backup download is now dashboard-backup-<date>.json and the calendar file dashboard-calendar-<date>.ics.
- Nothing stored changes: the browser database, Drive and NAS file names (lifeos-vault.json and the rest), backup format and the address dashboard.tazabbas.com stay the same, so every vault, backup and sync copy still opens.
- Phone alert service settings: live.tazabbas.com only; the old wellness.tazabbas.com route is gone (owner removed the old address, 10 Dec 2026).

## 2.7.1 (schema 27): Simpler menus, Settings in sections, an eight-step guide
- Owner request (10 Dec 2026): "The menus are overly cluttered in LifeOS", "The getting started guide should not ideally be more than 8 steps".
- Wide screens: the top row is now Overview, Notes, Live, Work and People, with Review, Memory and Settings on the right, in place of every area at once. A group opens the area last used in it this session (else its first), and its areas show as a row of tabs under the bar. Phones keep the bottom bar and its sheets, and also get the row of tabs while in a group.
- Settings: the same cards, now in six named sections (Getting started, Preferences, Alerts and calendar, Sync and backup, Passphrase and security, AI) with a row at the top that jumps to each.
- The tour is 8 steps (was 22) and the setup steps page 8 (was 10): passphrase and recovery key are one step, first records and the weekly review another.
- No change to the vault, its schema, sync, alerts or anything stored.

## 2.7.0 (schema 27): Start, follow-up and finish nudges, and alerts for every date
- Built on 2.6.3 (Drive merge sync). Owner request (8 Dec 2026): "LifeOS has alerts for all the things it manages", delivered to the phone even while LifeOS is closed ("Push when closed").
- A nudge engine (src/core/nudges.js) for everything that waits on you: Progress items, Work projects with a next date, job follow-ups and social check-ins. Private-vault records are never nudged.
- A four-level ladder that climbs one level every 2 days with no action: game-like, friendly, direct, then a daily decision that also shows in the weekly review until it is shrunk, dated, parked or finished. Any action drops it back to level 1. Owner decisions in SPEC.md "v2.7.0 addendum: Start, follow-up and finish nudges".
- On the Overview: one nudge card at a time, hardest first, with Start (5 to 45 minutes), Make it smaller, Pick a date, Park it, Snooze, Drop, and Copy a follow-up line (LifeOS never sends it). A timer bar while a session runs, with a leave-off note and the next first step when you stop.
- On every Progress item and Work project: a first step, an if-then plan, a time and a nickname. Built, Your test and Fixes get a Finish line checklist, and Launched asks for a close-out note. A trophy shelf on the Progress screen.
- Game layer (on by default, can be turned off): points for sessions, plans, stage moves and launches, a weekly streak with up to two cover tokens. Never a tally of misses.
- Nudge settings: on or off, quiet hours (11pm to 6am by default), windows for each day, the app badge, alerts a day on the phone, what the phone may show (a general line only, the kind or nickname, or the name at the decision level) and the first step on the phone.
- Weekly review: a "Decisions and parked items" step with the week's sessions and minutes. The calendar file can carry nudge reminders with an alarm (generic titles unless real titles are ticked). A tour step after the Overview.
- Due-date alerts (src/core/reminders.js, src/ui/alerts-ui.js) for 14 areas: bills and recurring money, renewals and subscriptions, documents that expire, tax dates (checklist, estimated payments, 1099-NEC, filing by country), certifications that expire, home and vehicle maintenance, invoices past due, exams and learning dates, planned activities, goal due dates, client check-ins, daily checks left today, the backup reminder and the weekly review. Each date shows from its heads-up day (per area, 0 to 90 days; defaults from 0 for invoices to 60 for documents) and alerts that day, the day before, on the day, then 1, 3 and 7 days late and weekly after. Closing the thing in its own screen clears it; Tomorrow, Next week and Got it (quiet until the date changes) are on each alert. Private vault items never alert.
- An Alerts screen (Past their date, Today, Coming up, each with Open), a Dates card on the Overview with the three most urgent, the urgent count on the app badge, and Settings, Due-date alerts (on or off, each area on or off with its heads-up days). A tap on a dates alert opens Alerts after unlock.
- On the phone, a day's dates come as one alert at the first free nudge window (never in quiet hours, counted in the alerts a day), and daily checks left get one evening line at the last window from 5 pm that no nudge took. What the line shows follows the nudge setting: names (three at most), kinds, or counts only. The dates line works with nudges off.
- Getting started: a setup step "Turn on alerts on your phone", and tour steps for the Dates card and the alert settings (22 steps).
- Phone alerts (Release B): `deploy/push` is a second Worker, `push-hub`, on `dashboard.tazabbas.com/push/*` behind the same Access application, with a Durable Object that keeps only push addresses and times and sends a push with no text. It is built for Taz's other apps too: the `APPS` variable maps each app's address to an id, and each app gets its own Durable Object and its own Access audience (`ACCESS_AUD_<APP>`), so one app's sign-in never opens another's alerts. Today it serves LifeOS only. Each app has 4 phones unless `DEVICES` sets its own number (1 to 25); Resume Engine is set to 12 for Taz and the testers. The phone shows the line LifeOS saved on the phone (IndexedDB `lifeos-nudge`, outside the vault, disclosed in Settings), with Start and Tomorrow. A lock-free Start screen runs a timer without unlocking; taps are applied at the next unlock. Setup steps are the owner's: deploy/push/README.md.
- The page's connect-src adds 'self' (the push Worker on the same address); the service worker's policy adds img-src 'self' for the alert icon.
- Tests: test/nudges.test.mjs, test/nudges-render.test.mjs, test/v270-push-worker.test.mjs, test/v270-push-sw.test.mjs, test/v270-push-ui.test.mjs, test/v270-due.test.mjs. Existing tests: schema 26 to 27, version strings 2.6.3 to 2.7.0, tour 21 to 22 steps, setup steps 9 to 10, the deploy folder holds dashboard and push, the CSP lists, and the service worker may open the alert store only.

## 2.6.3 (schema 26): Merge sync with Google Drive and the NAS
- Owner request (8 Dec 2026): "ensure that all apps have a cross device sync ability that can be done through Google drive if not directly". Before, when this device and the sync copy both changed, LifeOS never merged: you kept one whole copy and the other went to a file. Now the two are merged one item at a time against the copy as last synced (kept encrypted on each device): a change on one side is taken, an item added on either side is kept, an item deleted on one side and untouched on the other is deleted, an edit beats a delete, and when the same field changed on both, the newer change is kept and counted. The two copies from before such a merge stay on the device until Settings > Save the copies from before the merge. Same on the NAS.
- What still asks you to pick a copy: another passphrase, an older LifeOS whose copy would drop data, a year archived on one device only, or private vaults with different passphrases. A private vault changed on both devices is merged while it is open; if it is closed, Sync now asks for its passphrase. The first merge after updating has no earlier copy to compare with, so it keeps everything from both sides (nothing deleted on one side is removed this once).
- Automatic Google Drive sync on devices that opt in (tick "Reconnect and sync by itself on this device" in Settings, Google Drive sync; off until you tick it on each device): LifeOS reconnects to Google without a prompt on the lock screen (at most every 10 minutes, never while you type the passphrase), syncs after unlock, a minute after a change, every 5 minutes for changes made elsewhere, and when the app is put away. Changes that come in redraw the screen unless you are typing. Anything that needs you stops the automatic sync until Sync now. The Google token stays in memory only and is still dropped on lock. The client ID is kept beside the vault on this device (not a secret); Disconnect leaves the choice, the checkbox turns it off. NAS sync stays on Sync now.
- The AI provider and key never leave the device in a sync copy: Drive and NAS copies carry no AI key (and no NAS token), and a download or merge never replaces this device's AI setup. A vault synced before 2.6.3 is not counted as changed by the update alone. SEC-157 in docs/SECURITY.md.
- Code: src/core/merge.js (new: the merge and the shared sync step), store.js (sync copy, merge base, copies from before a merge, the device choice), sync.js and nas.js (`run({ merge: true })`, three tries when the copy changes meanwhile, silent reconnect), priv.js (`mergeForSync`), src/ui/sync-ui.js, nas-ui.js, app.js (lock screen hook). Tests: test/v263-merge.test.mjs. Existing tests: version strings 2.6.2 to 2.6.3 and the changelog count; test/smoke-sync.mjs and test/smoke-archive.mjs follow the automatic sync after unlock (not run here: no Chrome).

## 2.6.2 (schema 26): Android install fix
- Chrome on Android said "This app cannot be installed": it loads the manifest icons under the page's image policy, which allowed only data: images, so it found no icon. The policy now also allows images from LifeOS's own address (`img-src data: 'self'`). Nothing else in the policy changes. SEC-156 in docs/SECURITY.md. Tests: test/build.test.mjs, test/v140-audit.test.mjs, test/v261-install.test.mjs; version strings 2.6.1 to 2.6.2 and the changelog count.

## 2.6.1 (schema 26): Install as an app on Android
- Install app button (owner request, 8 Dec 2026: "make it full screen and make it an installable app"): when Chrome offers to install LifeOS, the lock screen shows an Install as an app card with an Install app button, and Settings always has the card with where things stand (installed and open as an app, installed from this tab, ready to install, or how to install from the browser menu). The button opens Chrome's own install dialog; nothing installs without it. The installed app opens from the home screen with no address bar (display standalone, unchanged).
- The manifest link and the install listener are added as soon as the page script runs on the https copy, before the vault is unlocked, so Chrome sees an installable app on the first visit. The file:// copy and plain http still get neither (SEC-98).
- As an installed app, pulling down no longer reloads the page (a reload locks LifeOS) and a tap shows no grey flash. The page also carries `mobile-web-app-capable`, so even a plain home-screen shortcut opens without the address bar.
- The setup step Install on phone and PC points to the new button. Tests: test/v261-install.test.mjs. Existing tests: version strings 2.6.0 to 2.6.1 and the changelog count.

## 2.6.0 (schema 26): Project progress
- New Progress screen (in the Work group): every app, website and other project on a meter of seven stages, Idea, Spec, Building, Built, Your test, Fixes, Launched, with the date it reached its stage, who it waits on, where it stands, the next step and your own notes. Back and Forward move it one stage; Edit changes the rest; Archive and Delete. Filters for apps, websites, other, waiting on you and archived.
- A Project progress card on the Overview (waiting on you first, six at most) and a Projects key number in the picker.
- Daily refresh by paste: a progress code (one line starting LIFEOS-PROGRESS-1:) or a .json file, written outside LifeOS, is read on the Progress screen and shown as ticked proposals: new projects, stage moves and refreshed next steps. Nothing is saved until Apply selected. An unticked move is held, an unticked new project is skipped until you offer it again, your notes and archived projects are never touched, and nothing is ever removed. LifeOS fetches nothing.
- Schema 26 with migrations from 1 and a downgrade guard ("projects in progress", "progress update choices"). Private vault moves, a Progress search area, a tour step after Learning (19 steps). Decisions in SPEC.md "v2.6.0 addendum: Project progress". Tests: test/progress.test.mjs, test/progress-render.test.mjs, test/smoke-progress.mjs.
- After an independent check: an update that leaves out a next step, waiting on or status no longer blanks yours, and the list shows each change as what it becomes and what it was; a new project whose name is already taken is left out and named; an update dated after tomorrow is refused, and an older one starts with nothing ticked and never moves dates back; new projects from an update are no longer made private because the same update lists a private project; the Archived view can no longer hide every project; the Archive notice reads right; padded codes and a prefix mentioned in words before the code are read; a .json file may be up to 512 KB; control characters become spaces; Verify a backup counts projects; an all-private list with the vault closed says so. scripts/progress-code.mjs turns an update into a code for the daily routine.
- Start over (owner request, 5 Dec 2026): the lock screen has "Forgot your passphrase?" with Erase everything and start over. It needs no passphrase; typing RESET confirms it, and the dialog says it erases the vault, the private vault, notes, projects, settings and history in this browser, that it cannot be undone, and that backup files and copies on the NAS or Google Drive are not touched (they stay locked with the old passphrase). It deletes every LifeOS record, then the browser's `lifeos` database itself, the LifeOS theme setting and an unfinished Google sign-in, and shows the first-run screen. Settings > Wipe all data now erases the same things. Tests: test/v260-reset.test.mjs.
- Separate sync copies (owner decision, 5 Dec 2026: "no replacing, a new separate file should be created"): when Sync now meets a NAS or Drive copy this vault cannot open, the passphrase dialog offers "Give this vault its own copy". The old copy stays exactly as it is and nothing from it comes in; this vault starts its own copy beside it (`lifeos-vault-<slot>.json` and matching notes and archive files on Drive, `/v1/s/<slot>/...` on the NAS, kept in `data/slots/<slot>/`, at most 20). The lock-screen Drive install tries the 5 newest LifeOS copies and uses the one the passphrase opens. The NAS service must be updated for this (an older one is detected and nothing there changes). Merging old data is its own later step and needs the old passphrase. Settings key `syncSlot`. Tests: test/v260-slots.test.mjs, server/test/slots.test.mjs.
- Live, Work, People (owner decision, 5 Dec 2026): every area sits in one of three groups. The phone bar is Overview, Live, Work, People and More (a group opens a sheet of its areas; More holds Notes, the tools and search). On a wide screen one labelled groups bar shows Overview and Notes, then every area under its group's name (Live, Work, People), then the tools on the right, so every area is one click away. Personal money, Learning and Goals are under Live; Business is under Work. The Work area is now called Projects and pipeline, and Social is now People, with two new lists: Podcast guests and Work contacts. The tour's Getting around step says this.
- LifeOS at dashboard.tazabbas.com (owner request, 5 Dec 2026): a second Worker with static assets only, behind its own Access application, installable on an Android phone. `deploy/dashboard/wrangler.jsonc` (custom domain only, no workers.dev or preview address) serves `site/`, a lean folder `node scripts/site.mjs` makes from a current build. Every page now sends `X-Robots-Tag: noindex, nofollow, noarchive` and robots.txt turns every crawler away, GPTBot by name. The app host in config/hosts.json is dashboard.tazabbas.com. Steps in docs/RUNBOOK.md.
- Existing tests: schema numbers 25 to 26, "newer schema" fixtures 26 to 27, the `[1..24, SCHEMA]` patterns, version strings 2.5.0 to 2.6.0, settings keys (adds `progress` and `syncSlot`), the Drive test stand-in now names its files, the NAS health reply adds `slots: true`, the Overview card list (Project progress last), the private vault fixtures and move-control map (the adversarial vault now has a project), the search fixture (now at the current schema, with a Progress area), the tour (19 steps). For the groups and the new address: the phone bar, wide tabs and More lists, the Work-group placement of Progress and the three media screens, the tour text, the app host name, and the live check's header count (7).

## 2.5.0 (schema 25): Notes core, the first part of the second brain
- New Notes area: a tab right after Overview on wide screens, and Notes in More on the phone (the bottom bar is unchanged). New note, a notes-only search box, chips for All, Inbox, Pinned, Notes, Projects, Areas and Resources, a folder picker (with sub-folders), a tag picker and Show archived. Pinned notes come first, then the most recently changed.
- A note has a title, a Markdown text, a type (note, capture, project, area, resource), a folder (up to three levels), tags, pin and archive. Reading view draws Markdown safely with plain elements only: headings, bold, italic, code, lists, task boxes (shown, not clickable), quotes and rules. Links with http, https or mailto open in a new tab with no referrer and show their address; any other link, image or HTML stays plain text.
- Version history: one version per 10 minutes of editing, the newest 20 kept; Restore keeps the current text first.
- Quick capture: a card that leads the Overview (it can be moved or hidden like any card) with Add to inbox. The first line becomes the title. Captures wait in the Notes inbox and are filed with one tap (note, project, area or resource).
- Unsaved changes in the editor are never dropped quietly: moving away inside the app asks (Discard or Keep editing), and after the back button the editor comes back with them. Locking the app or closing the private vault drops the draft.
- Notes are kept in their own encrypted record (AES-GCM 256 under a random notes key held inside the vault), so saving an entry does not re-encrypt notes and saving a note does not re-encrypt the vault. Private notes live in the private vault, are hidden while it is closed, and move both ways with Make private and Make public.
- Search covers note titles, text, folders and tags (private notes only while the private vault is open). Backups carry the notes; a restore says how many notes each side has before replacing; a backup from before 2.5.0 leaves notes alone. Notes never go into yearly archives.
- Sync: after the vault, the notes copy syncs with the NAS (`/v1/notes`, the service keeps the last 30 copies; the service needs the 2.5.0 update, docs/NAS-SETUP.md step 7a) and Google Drive (`lifeos-notes.json` in the hidden app folder). Merged one note at a time: a change on one side wins, a change on both sides keeps a conflict copy, an edit beats a delete. An older copy (rollback) or a copy under an unknown key is refused; "Replace the notes copy" saves that copy to a file first.
- Bring back notes from a file (Notes screen): a notes file LifeOS saved is merged in without removing anything. If the notes on a device ever cannot be opened, Notes offers to restore a backup or to start over (the unreadable copy is saved to a file first).
- Notes never reach the weekly digest, an insight, a lesson, an AI prompt, the audit log, diagnostics (counts only), an error message, a URL or browser storage outside their record.
- Independent security audit (docs/SECURITY.md "v2.5.0 audit"): 11 findings, all fixed with a regression test. Delete markers are kept for two years; "Replace the notes copy" is also offered for a damaged or altered copy (saved to a file first); Make private says that backups and older NAS copies made before still hold the note.
- The tour gains Quick capture and Notes steps (18 steps). Schema 25 adds `notesKeys` with migrations from 1; downgrade guards keep every notes key a device knew. Decisions in SPEC.md "v2.5.0 addendum: Notes core". Tests: test/v250-notes.test.mjs, test/v250-sync.test.mjs, test/v250-render.test.mjs, test/smoke-notes.mjs.
- Existing tests: schema numbers 24 to 25, version strings 2.4.0 to 2.5.0, the Overview card list and default order (Quick capture first), the More list and wide tabs (Notes), the tour counts.

Also in this release, made after 2.4.0 and shipped without a version number until now:

### Navigation fixes after the final review (25 Nov 2026)
- Phone: the bottom bar stays on screen. The progress bar rule (`.bar`, 8px tall) also matched the bottom bar (`nav.nav.bar`), so its buttons sat below the screen; the rule now targets `svg.bar` only.
- Wide screens: the tabs now include By country, Job search, Learning, Goals, Admin and Podcasts, which could only be reached by search or shortcuts, and a More button lists every other area. The tabs wrap to a second row instead of scrolling sideways out of sight. The phone keeps its bar of Overview, Money, Work and Health plus More.
- Tour: the "Key numbers" and "Getting around" steps describe what is on screen. No schema change, no version bump. Tests: test/v240-nav.test.mjs.

### First-run tour (getting started guide)
- A 16-step tour starts once per vault on the first Overview and walks the real screens: Overview, key numbers, shortcuts, choose what shows, getting around, Money, Assets, By country, Health and eating, Learning, Admin and taxes, weekly review, Settings, Drive sync. Back, Next, Skip tour, Escape; locking ends it.
- Rerun it any time from Settings, Getting started, "Rerun getting started guide". One optional vault flag (`settings.setup.tour`), no schema change, no records read, no network call. Details in docs/TOUR.md. Tests: test/tour.test.mjs, test/smoke-tour.mjs.

### Shared design language v1.1 (same look as Resume Engine and ChannelVu)
- New look from tazabbas.com and ayinadvisors.com (docs/DESIGN.md): a navy top bar with a gold ring mark and a serif wordmark, a warm white page with a faint gold wash, white cards, serif page titles (Cormorant Garamond), Hanken Grotesk for everything else, gold main buttons with navy text, blue for links, focus and selection, green for good news, a colour per area on the key numbers, and a gold underline on the current tab. The indigo gradient is gone.
- Theme switch in the top bar: Auto (follows the device), Light, Dark; one button that steps through them on phones. The choice is kept on the device under one key (`lifeos-theme`), outside the vault, because it holds no personal data and the lock screen should open in the same theme.
- The Overview opens on a navy welcome band with the title, the date and the quick actions.
- The two typefaces are built into the page (SIL OFL, src/fonts); the CSP adds `font-src data:` only. The browser bar colour and the app icons turn navy.
- No feature, screen, data field or schema changed. Tests: test/design.test.mjs; existing CSP directive lists gain font-src, and the dark-token test reads the switch-aware selector.

## 2.4.0 (schema 24): Taxes and assets by country
- New "By country" screen (under More, and a button on Assets): chips for All countries, United States and Spain, and a tax year picker. All countries shows assets, amounts owed and net worth per country, and paid, owed, refunds, checklist and residency per country for the year. One country shows its accounts, its tax-year details, its tax amounts and its checklist count.
- Every account now has a country and a currency, set when it is added and changed with Edit (it was Rename). A balance is entered and shown in the account's own currency. Tax checklist items in Admin get a country.
- Money in another currency is never added to dollars without a rate the owner types (one unit in the vault currency, with its date). Until then the Assets totals leave that account out and say so, and By country shows each currency side by side with "No combined total yet". LifeOS never looks rates up.
- Tax amounts per country and year (tax paid, tax owed, refund; title, amount, currency, date, notes) and a tax-year profile per country (residency as the owner states it, days in the country, filing date, a note). These are the owner's own numbers: there are no Spanish tax rules or rates. The US estimated payments already logged under Business show under the United States.
- More countries can be added (two-letter code, name, currency) and removed when nothing uses them; the home country stays. Tax IDs and ID numbers (SSN, EIN, Spanish NIE and DNI) are refused in every new text field. Search finds country tax amounts and notes. Tax amounts and tax years can be moved to the private vault.
- Schema 24 with migrations from 1: every existing account and tax item becomes United States and USD, which is how they were read before, so nothing changes until the owner adds something in another country. Downgrade guards name account countries and currencies, country tax records and profiles, checklist countries, exchange rates and the country list. Decisions in SPEC.md "v2.4.0 addendum: Taxes and assets by country". Tests: test/v240.test.mjs, test/v240-render.test.mjs.
- Existing tests: schema numbers 23 to 24, "newer schema" fixtures 24 to 25, version strings 2.3.0 to 2.4.0, the `[1..22, SCHEMA]` patterns, settings keys (adds `countries`, `fx`), build order, the private vault fixtures and move-control map, the search fixture (now schema 24, with a By country area).

## 2.3.0 (schema 23): Overview and a brighter look
- The Dashboard becomes the Overview, one screen for everything: a Key numbers card (up to 12 numbers the owner picks from 16, such as savings rate, net worth, revenue this month, net this month, expected income, workouts, learning, goals, applications this week, the next 30 days and the review streak) and a Shortcuts card (up to 12 areas, one tap each) sit above the existing cards. A tap on a number opens its area. Wellbeing has no key number; it stays in the private vault.
- "Choose what shows" opens one dialog for the key numbers (tick, untick, move up and down), the cards on this screen width (show or hide) and the shortcuts, with "Back to the defaults". Nothing is saved until Save. "Customize" is now "Arrange" (order and size, unchanged).
- The bottom bar and the top bar call the screen Overview (it was Home, easily confused with Home and property); "Back to dashboard" buttons read "Back to overview".
- New look: bright, modern SaaS style. Indigo accent with a soft gradient brand mark, a light blue-grey page, white cards with soft layered shadows and larger radius, pill navigation, tinted key number cards, hover lift on tiles, clearer buttons and inputs, a frosted sticky header. Dark mode follows the system with the same structure. No feature was removed and no screen changed its layout beyond the Overview.
- Schema 23 (`settings.overview` = custom flag, key number ids, shortcut keys; ids whitelisted, 12 each at most) with migrations from 1 and a downgrade guard ("Overview choices"). A layout saved before schema 23 gets Key numbers and Shortcuts at the top, where a new vault has them. The digest and the AI boundary are unchanged. Decisions in SPEC.md "v2.3.0 addendum: Overview and visual refresh". Tests: test/v230.test.mjs and test/smoke-overview.mjs.
- Existing tests: schema numbers 22 to 23, "newer schema" fixtures 23 to 24, version strings 2.2.0 to 2.3.0, the `[1..22, SCHEMA]` patterns, 21 to 23 dashboard modules, nav('Home') to nav('Overview') in the smokes.

## 2.2.0 (schema 22): Learning goals
- Learning gains two kinds, Degree and Language, beside Certification, Skill, Course, Book, Project and Other. Certifications, degrees and languages offer an exam date; only certifications an expiry date. Edit can change an item's kind and provider.
- Each item can carry a next step (up to 200 characters) with an optional date, set from a "Next step" button, and its own minutes per week; each active row shows this week's minutes on it.
- "Due in the next 30 days" card on the Learning screen: target dates and next steps of active and planned items, overdue first. Kind filter chips on the active list when more than one kind is active.
- The Learning tile sub line adds overdue and due counts only when there are some. The weekly review lists the same dates. At a glance gains a Learning provider (target dates, next steps and exams within 30 days).
- Schema 22 (degree and language kinds; `nextAction`, `nextDate`, `weeklyMinutes` on learning items) with migrations from 1 and downgrade guards. The digest and the AI boundary are unchanged. Decisions in SPEC.md "v2.2.0 addendum: Learning goals". Tests: test/v220.test.mjs and a new step in test/smoke-learning.mjs.
- Existing tests: schema numbers 21 to 22, "newer schema" fixtures 22 to 23, version strings 2.1.0 to 2.2.0, the `[1..21, SCHEMA]` patterns.

## 2.1.0 (schema 21): Eating in Health
- Health gains an Eating card: saved meals (fixed portions with one protein number, up to 50, grouped by breakfast, lunch, dinner, snack and any time), one tap logs a meal for the chosen day and copies its protein, a one-off meal by protein only, an optional "Ate for health?" yes or no per meal, and the day's protein against an optional target the owner sets (never suggested).
- "Eating this week": average protein per logged day, days at or over the target, meals logged and the ate-for-health share; a week with nothing logged reads "no data". Search finds saved meal names.
- Saved meals and logged meals can move to the private vault (a meal moves with its logged rows). Meal names never leave the vault; the weekly digest gains four numbers (meals, average protein, days at target, ate-for-health share) and they are not sent to any AI provider.
- Weekly review, Job search follow-ups: a follow-up due later this week is no longer labelled "(overdue)"; only a date before today is (`jobs.reviewWeek`).
- Weekly review, "This week vs last week": amounts as currency, rates with "%", counts with grouped digits and their unit (singular for one), and each change signed (a change in a rate is in points). `metrics.fmtDigest`.
- Podcasts: the platform chip buttons read "Rename" and "Remove", and the release chip button "Remove", instead of "r" and "x".
- Schema 21 (meals, mealLog, settings.food) with migrations from 1 and downgrade guards. Decisions in SPEC.md "v2.1.0 addendum: Eating". Tests: test/v210.test.mjs.
- Existing tests: schema numbers 20 to 21, "newer schema" fixtures 21 to 22, version strings 2.0.0 to 2.1.0.
- Security: audit SEC-140 (a logged meal can no longer seem to leave the private vault while its meal stays private) and SEC-141 (the picked Eating day resets on lock); full review SEC-142 (the home host names are frozen after load). Tests: test/v210-audit.test.mjs.

## 2.0.0 (schema 20): NAS sync and home model hosts
- config/hosts.json (app, sync, ai-nas, ai-pc) is read by build.mjs into connect-src: exactly the three home https origins are added, nothing user-entered.
- server/: the NAS sync service (Node built-ins only). Ciphertext-only storage, compare-and-swap puts with atomic writes, the last 30 versions with list and restore, archive files, hashed per-device bearer tokens (add, register, revoke), CORS only for the configured app origins, rate limits, logs with codes and sizes only. Dockerfile, compose file, Caddyfile example, docs/NAS-SETUP.md.
- App: the NAS is the primary sync target and Drive the second copy (Sync now writes the NAS, then Drive; status for both; same conflict dialog and rules; manual only). Device tokens are made in Settings and kept only inside the encrypted vault. Archive copies can go to the NAS and count as verified when read back and decrypted. "Connect Tailscale and try again" when a home host cannot be reached.
- AI: providers "NAS model" and "PC model" beside Anthropic, local, manual and none, an optional fallback, Test connection for each; the numbers-only boundary is unchanged. docs/AI-SETUP.md covers Ollama behind Caddy.
- Schema 20 (settings.nas, settings.aiHosts), migrations from 1 and downgrade guards. Decisions in SPEC.md "Amendment (v2.0.0 build)". Tests: server/test/, test/v200.test.mjs, test/v200-hosts.test.mjs, test/v200-ai.test.mjs, test/smoke-nas.mjs, test/smoke-nas-service.mjs.
- Existing tests: schema numbers 19 to 20 and "newer schema" fixtures 20 to 21, one connect-src pattern, and the v1.8.0 older-app emulation (see the build notes in docs/HANDOFF.md).

## 1.8.0 (schema 19): Passphrase recovery
- Envelope v2: each vault (main and private) has a random 256-bit data key, kept only wrapped under the passphrase and, when turned on, a recovery key. v1 files still open and are rewritten as v2 on the next save. An older app opens a v2 file with the passphrase, reads a stub that says "schema 20" and refuses it with its newer-version message.
- Optional recovery keys, separate for the main and the private vault: 256 random bits as grouped base32 with a checksum, shown once, retyped to confirm, never stored. Turn on, replace, turn off and a passphrase change replace the data key. "Use recovery key" on the lock screen and the private unlock sets a new passphrase and a new key. Wrong keys share the unlock attempt delays.
- Backups and archive files carry the recovery wrap when a key is on (the key is typed at export and checked, never stored). Drive copies carry the wraps as stored.
- Recovery sheet (in-app print view, no key by default) and docs/RECOVERY.md.
- First run: the setup checklist prompts for the main recovery key (Turn on now, Later; it stays on the checklist until done or dismissed), creating the private vault prompts for its key, and a "Getting started" view (setup checklist and Settings) with docs/GETTING-STARTED.md lists the first-time steps in order.
- No schema change. Decisions in SPEC.md "Amendment (v1.8.0 build)". Tests: test/v180.test.mjs and test/smoke-recovery.mjs.

## 1.7.0 (schema 19): AYiN and clients, Podcasts, Websites
- AYiN and clients tab (beside Business): a roll-up of the business lines (revenue this month, quarter and year, open and overdue invoices, budget against spending), and clients with status, line of work, budget, people from Social, invoices linked to a client, a one-tap contact log, and two flags (an overdue invoice, no contact for N days, default 30, set in Settings).
- Podcasts tab: shows with their own platform list (YouTube, Spotify, Apple Podcasts, YouTube Podcasts and Website offered), episodes in video, audio and text with a release date per format and platform, guests from Social (an Episodes card on the person), numbers typed per platform, monthly platform tables (a month with nothing typed shows "no data"; measures are never added together), release cadence, and the show's money from its line of work.
- Websites tab: sites with domain, host, purpose, linked show and line of work, domain and hosting renewals created in Admin with generic titles, and monthly traffic typed by hand.
- Private vault: clients, shows, episodes, platform numbers, sites and traffic can be private; a show moves with its episodes and numbers, a site with its traffic. Search, at a glance, the weekly review and the calendar file carry generic labels and counts only. The digest gains three numbers (clients with an overdue invoice, episodes this month, sites renewing).
- Schema 19 with migrations from 1 to 18 and downgrade guards. Decisions recorded in SPEC.md "Amendment (v1.7.0 build)". Tests: test/v170.test.mjs and test/smoke-media.mjs.

## 1.6.0 (schema 18): Job search and search across everything
- Job search tab (Work, or More): applications are the Work pipeline items of kind job, with role, company, location type, compensation target and offer (OTE and base, integer cents), source, applied date, resume version label, follow-up date and an outcome reason when lost. Board on desktop, stage list on phones, one-tap stage moves, funnel counts and rates ("no data" at a zero denominator), a weekly view, people from Social linked to an application with a one-tap contact log, follow-ups in the weekly review, at a glance and the calendar file (generic title by default), and a tracker CSV import (map, preview, no duplicates, unknown values offered).
- The digest gains four numbers (applications this week, follow-ups due, interviews, offers). Company names, roles, people, notes and compensation never leave the vault.
- Search box in the More sheet and the desktop header over every area; the index is built in memory on unlock, includes private and Wellbeing text only while the private vault is open, and is dropped on lock and on private close. Never stored, never sent.
- Test fix: smoke-home-admin waited on a notice whose text did not change between adds.

## 1.5.0 (schema 17): Weekly loop
- Weekly review due card on the dashboard after 7 days (a one-line notice after unlock), a review streak, and offers to consolidate the last month or quarter with what would be merged. Nothing starts by itself.
- Rejecting an insight asks for one fixed reason (wrong number, not relevant, already known, too vague, other). Counts per reason and area over 12 weeks may reach the AI; typed notes never do. A kind of rules suggestion rejected 3 times in the same area within 8 weeks is muted, listed under Memory with one-tap unmute.
- Insights may propose a numeric target change inside the Settings ranges; approving shows before and after and applies it only on the Apply tap.
- Settings: Test connection (fixed message, no vault data, coded errors) and a calendar file (.ics) of dated items in the next 12 months, generic titles by default. docs/AI-SETUP.md.

## 1.4.0 (schema 16): Phone first
- Phone navigation: a bottom bar (Home, Money, Work, Health, More) under 820 px and a More sheet that lists every other area, so each area is two taps away. In-app history holds only a view name; back moves between views and closes dialogs; locking clears the history and a reload returns to the lock screen.
- Install as an app: manifest, PNG icons drawn in the repo and one service worker (https only) that keeps only the app shell for offline use and shows a reload prompt for a new version.
- Lock screen paths for a new device: create a vault, restore from a backup file, or use the Google Drive copy. Setup checklist on the dashboard (state-driven, dismissible; schema 16 stores the dismissal).
- Dashboard defaults on narrow screens: empty modules are one line; business and tax modules start hidden until a tax profile exists. A saved layout wins.
- Accessibility checks and 44 px targets for small buttons on narrow screens; browser smokes for WebKit and Firefox are ready.

## 1.3.0 (schema 15): Safe to live in
- Storage: asks the browser to keep the vault on each unlock until granted, records the result, and shows "kept by the browser" or "may be cleared by the browser" with the storage in use. A missing or refusing API never blocks the app.
- Backups: last backup and last sync dates are kept inside the encrypted state and shown on the dashboard and in Settings; a non-blocking banner offers Export backup after the chosen number of days (default 7, 1 to 60) or more than 200 saves, with Snooze one day. Never automatic.
- Verify a backup file: decrypts in memory, shows schema, revision, date and per-collection counts against the vault, writes nothing.
- Optional "Remind me to sync" notice on lock and when the tab is hidden, only when changes are not on Drive. Never a sync.
- Diagnostics: a ring of the last 200 fixed codes inside the encrypted state; uncaught errors and unhandled rejections map to a code by area and never keep message text, stack, values, ids or names. Copy diagnostics and Clear diagnostics in Settings.
- Release engineering: package.json is the one version source (injected into the app and README, checked in HANDOFF, enforced by a test); tag workflow; this changelog; docs/RUNBOOK.md; per-script smoke timeout.
- scripts/check-live.mjs (live header check with an Access service token from the environment) and docs/FIRST-RUN.md.
- Fixed: test/smoke-command.mjs waited 15 s nine times per screen size for a selector that never matched (about 287 s in all); it now takes well under a minute.
- Docs: Cloudflare Access section in docs/SYNC-SETUP.md.

## 1.2.0 (schema 14)
- Vault archiving: one verified, encrypted file per archivable year, yearly summaries keep every figure, archive screen, restore by year (SEC-84 to SEC-92).
- Activity CSV import (schema 13): map, preview, confirm, import as private, batch Money offer.
- Spell check, auto-correct and auto-capitalize are off on every field except passphrases.
- Audit fixes SEC-84 to SEC-92.

## 1.1.0 (schema 12)
- Business expenses, invoices and aging, mileage with dated rates, home office, 1099-NEC payees, project budgets, NJ single-member LLC tax profile, self-employment tax, federal and NJ estimates, safe harbor, accountant export and print views, five home modules.
- Audit fixes SEC-71 to SEC-83.

## 1.0.0 (schema 11)
- Command center: lines of work, revenue tracker, expected income, ledger CSV import, customizable home.
- Final complete review by three independent reviewers; 30 findings fixed (CR-1 to CR-10, PV-1 to PV-10, UI-1 to UI-10).

## 0.11.0 (schema 10)
- Private vault with its own passphrase inside the encrypted state; Wellbeing check-ins only inside it.
- Audit fixes SEC-62 to SEC-70.

## 0.10.0 (schema 9)
- Social: groups, people, contact log, important dates, facts, links to Work. Audit fixes SEC-57 to SEC-61.

## 0.9.0 (schema 8)
- Activities: planned, done and skipped, cost and ROI, provider list, whole-app leak check. Audit fixes SEC-51 to SEC-54.

## 0.8.0 (schema 7)
- Learning: items, study sessions, takeaways, weekly study target, certification expiry in the Admin timeline. Audit fixes SEC-49 and SEC-50.

## 0.7.0 (schema 6)
- Home (properties, vehicles, maintenance, household bills) and Admin (renewals, subscriptions, document index, tax checklist, 30/60/90 timeline). Audit fixes SEC-44 to SEC-48.

## 0.6.0 (schema 5)
- Goals with linked metrics, horizons and a ladder; CSV workout fields. Audit fixes SEC-40 to SEC-43.

## 0.5.0 (schema 4)
- Health: body metrics, workouts, training cycle, sleep, daily checks; project delete. Audit fixes SEC-32 to SEC-36.

## 0.4.0 (schema 3)
- Work: projects, weekly outcomes, pipeline. Audit fixes SEC-27 to SEC-29.

## 0.3.0 (schema 2)
- Money and Assets in depth, Google Drive sync, Cloudflare headers, proprietary licence.

## 0.2.0
- All first-audit findings fixed, CSV column mapping, phone-size smoke test. Pages entry point added.

## 0.1.0 (schema 1)
- Ten thin domains, encrypted vault, weekly review memory loop.
