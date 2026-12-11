# Hub feed: how the apps feed Dashboard

Dashboard (dashboard.tazabbas.com) is the central view. Live, Work and Ppl each
send it a summary of their data, and so do the Pardesi Connections and Thinkers
Dilemma command centers (2.11.0). Lead Engine and ChannelVu come later.

## How it works

- Every app already syncs through the hidden app-data folder of the same Google
  Drive, signed in with the same Google OAuth client. Files in that folder are
  shared by all apps on that client and invisible to everything else.
- Each app writes one more file there: `hub-feed-<source>.json`, where source
  is `live`, `work`, `ppl`, `pardesi` or `thinkers` (later `leads`, `channelvu`).
- Dashboard reads those files and never writes them. Each app writes only its
  own. No server, no cost.
- The file is locked with the **hub code**, which Dashboard makes (Settings,
  Connected apps) and you type once into each app. It is separate from each
  app's sync passphrase.
- An app writes its feed after a successful sync, and only when the content
  changed since the last write from that device.

`hub-feed.js` (the same file in every repo) does the locking and the Drive
calls. Each app builds its own `data` and each reader cleans what it reads.

## File

```json
{ "app": "hub-feed", "kind": "feed", "v": 1, "source": "live", "sealed": true,
  "kdf": "PBKDF2-SHA256", "iterations": 600000, "salt": "<b64 16 bytes>",
  "iv": "<b64 12 bytes>", "ct": "<b64 AES-256-GCM ciphertext>" }
```

- Key: PBKDF2-SHA256 of the hub code (spaces at the ends trimmed), 600,000
  rounds, 16-byte salt, AES-256-GCM.
- Additional data: the UTF-8 text `hub-feed/v1/<source>`. A file renamed or
  relabelled as another app's does not open.
- Plain text inside:
  `{ "app": "hub-feed", "kind": "feed", "v": 1, "source", "appVersion": "1.5.0", "written": "<ISO time>", "data": { … } }`
- Files are at most 4 MB.

## Data, version 1

Dates are `YYYY-MM-DD` on the device's calendar. Fields with no value are left
out. No free-text notes go in any feed.

### live

```
units: "metric"
targets: { kcal, protein, waterMl, sleepH, steps }
days: [ { d, kcal, protein, carbs, fat, waterMl, fluidMl, caffeineMg, alcoholMl,
          sleepH, sessions, trainMin, mindMin, steps, weightKg, bodyFat, waistCm,
          rhr, sys, dia, spo2, hrv, glucose } ]      last 400 days, days with data only
sessions: [ { d, name, min, rpe, focus } ]          last 90 days
checkins: [ { d, energy, soreness, stress, mood, recovery } ]   only when turned on in Live
```

No food names. Weight in kg, waist in cm, water in ml, glucose as logged.

### work

```
jobs: [ { id, company, title, status, added, applied, resumes } ]   newest 500
```

status is one of Saved, Applied, Interview, Offer, Rejected, No response.
`added` and `applied` are dates (applied may be null). `resumes` is how many
resumes were made for the role. No job descriptions, links or analysis.

### ppl

```
decisions: [ { id, d, person, principle, outcome, followUp, followUpDone, summary } ]
```

Last 365 days, newest 500, demo records left out. Written only while Ppl's
history is unlocked. `summary` is at most 140 characters. `outcome` is the
logged result or "Not logged". `followUp` is a date or null.

### pardesi and thinkers

Written by the command centers (github.com/punjabitaz-ctrl/command-centers), one file per board.

```
board: "Pardesi Connections" | "Thinkers Dilemma"
areas: [ "Guests", ... ]                                   the board's areas, in order
tasks: [ { id, title, type, status, due, area, updated } ]   at most 1000
```

status is `todo`, `doing`, `blocked` or `done`; type is `Task` or `Open item`.
`due` and `updated` are dates. Open tasks, plus done tasks changed in the last
90 days. `title` at most 160 characters. No notes, no names of who changed a task.
The command center's page writes the feed (signed in to Google in the browser),
so it updates when a browser with the feed turned on has the board open.

## Adding a field or an app

Add fields freely: readers ignore what they do not know. Removing or changing
a field's meaning needs `v: 2` and a reader that knows both.
