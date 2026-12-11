(function () {
  'use strict';
  // v2.9.0: the hub. Live, Work and Ppl (and from v2.11.0 the Pardesi and Thinkers command centers) each write a locked summary of their data (hub-feed-<app>.json) into the same hidden Google
  // Drive app folder this vault syncs through. Dashboard reads those files and never writes them. The format is docs/HUB-FEED.md;
  // src/core/hub-feed.js (the same file in every app) does the lock and the Drive calls.
  // - The hub code (settings.hub.code) opens the feeds. It lives in the vault, so it syncs between Dashboard devices like any setting.
  // - The sealed feed text is kept on this device (kv lifeos-hub-<app>) so the views show the last copy offline. It opens only after
  //   unlock and is held in memory until lock. Nothing from a feed is written into the vault, the audit, a digest, a prompt or an error.
  // - Every value is cleaned here before any screen sees it: known fields only, numbers in range, dates checked, text capped.
  const L = (globalThis.LifeOS = globalThis.LifeOS || {});
  const HF = () => globalThis.HubFeed;
  const APPS = Object.freeze([
    Object.freeze({ id: 'live', name: 'Live', what: 'food, drinks, sleep, workouts, steps, weight and vitals' }),
    Object.freeze({ id: 'work', name: 'Work', what: 'roles and where each application stands' }),
    Object.freeze({ id: 'ppl', name: 'Ppl', what: 'the decisions you logged and how they turned out' }),
    // v2.11.0: the two command centers (github.com/punjabitaz-ctrl/command-centers), shown on the Podcasts screen.
    Object.freeze({ id: 'pardesi', name: 'Pardesi Connections', what: 'the command center tasks: guests, episodes, editing, publishing and promotion' }),
    Object.freeze({ id: 'thinkers', name: 'Thinkers Dilemma', what: 'the command center tasks: articles, podcasts and clips' }),
  ]);
  const IDS = APPS.map((a) => a.id);
  const KV = (id) => 'lifeos-hub-' + id;
  const REFRESH_GAP_MS = 60 * 1000;
  const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  const BIDI = /[؜​-‏‪-‮⁠-⁩﻿]/g;
  const CTRL = /[\u0000-\u001f\u007f]/g;
  const WORK_STATUSES = Object.freeze(['Saved', 'Applied', 'Interview', 'Offer', 'Rejected', 'No response']);

  // ---- cleaning: whatever a feed says, only these shapes reach a screen ----
  const isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  function n(v, lo, hi, digits) {
    if (typeof v !== 'number' || !isFinite(v) || v < lo || v > hi) return undefined;
    const p = Math.pow(10, digits || 0);
    return Math.round(v * p) / p;
  }
  function day(v) {
    if (typeof v !== 'string' || !DAY_RE.test(v)) return null;
    const [y, m, d] = v.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d && y >= 2000 && y <= 2100 ? v : null;
  }
  function txt(v, max) {
    if (typeof v !== 'string') return '';
    return v.replace(BIDI, '').replace(CTRL, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
  }
  const list = (v, cap) => (Array.isArray(v) ? v.slice(0, cap) : []);
  function pick(src, spec) {
    const o = {};
    for (const k of Object.keys(spec)) { const x = n(src[k], spec[k][0], spec[k][1], spec[k][2]); if (x !== undefined) o[k] = x; }
    return o;
  }
  const DAY_SPEC = {
    kcal: [0, 30000, 0], protein: [0, 2000, 0], carbs: [0, 3000, 0], fat: [0, 2000, 0], waterMl: [0, 30000, 0], fluidMl: [0, 30000, 0],
    caffeineMg: [0, 5000, 0], alcoholMl: [0, 10000, 0], sleepH: [0, 24, 1], sessions: [0, 50, 0], trainMin: [0, 1440, 0], mindMin: [0, 1440, 0],
    steps: [0, 300000, 0], weightKg: [20, 400, 1], bodyFat: [1, 80, 1], waistCm: [30, 300, 1],
    rhr: [20, 250, 0], sys: [50, 260, 0], dia: [30, 200, 0], spo2: [50, 100, 0], hrv: [1, 400, 0], glucose: [1, 800, 1],
  };
  const TARGET_SPEC = { kcal: [500, 20000, 0], protein: [1, 1000, 0], waterMl: [100, 20000, 0], sleepH: [1, 24, 1], steps: [100, 200000, 0] };
  const CHECKIN_SPEC = { energy: [0, 10, 1], soreness: [0, 10, 1], stress: [0, 10, 1], mood: [0, 10, 1], recovery: [0, 10, 1] };
  function byDay(rows) { return rows.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0)); }
  function cleanLive(d) {
    const seen = new Set(), days = [];
    for (const r of list(d.days, 500)) {
      if (!isObj(r) || !day(r.d) || seen.has(r.d)) continue;
      const row = Object.assign({ d: r.d }, pick(r, DAY_SPEC));
      if (Object.keys(row).length > 1) { seen.add(r.d); days.push(row); }
    }
    const sessions = [];
    for (const r of list(d.sessions, 1000)) {
      if (!isObj(r) || !day(r.d)) continue;
      const s = { d: r.d, name: txt(r.name, 80) || 'Workout', min: n(r.min, 0, 1440, 0) || 0 };
      const rpe = n(r.rpe, 1, 10, 0); if (rpe !== undefined) s.rpe = rpe;
      const focus = txt(r.focus, 40); if (focus) s.focus = focus;
      sessions.push(s);
    }
    const out = { targets: isObj(d.targets) ? pick(d.targets, TARGET_SPEC) : {}, days: byDay(days), sessions: byDay(sessions) };
    if (Array.isArray(d.checkins)) {
      out.checkins = byDay(list(d.checkins, 400).filter((r) => isObj(r) && day(r.d)).map((r) => Object.assign({ d: r.d }, pick(r, CHECKIN_SPEC))).filter((r) => Object.keys(r).length > 1));
    }
    return out;
  }
  function cleanWork(d) {
    const jobs = [];
    for (const r of list(d.jobs, 500)) {
      if (!isObj(r) || !WORK_STATUSES.includes(r.status)) continue;
      const added = day(r.added);
      if (!added) continue;
      jobs.push({ id: txt(r.id, 80), company: txt(r.company, 120) || 'Unnamed company', title: txt(r.title, 160) || 'Untitled role', status: r.status, added: added, applied: day(r.applied), resumes: n(r.resumes, 0, 999, 0) || 0 });
    }
    jobs.sort((a, b) => (a.added < b.added ? 1 : a.added > b.added ? -1 : 0));
    return { jobs };
  }
  function cleanPpl(d) {
    const decisions = [];
    for (const r of list(d.decisions, 500)) {
      if (!isObj(r) || !day(r.d)) continue;
      decisions.push({ id: txt(r.id, 80), d: r.d, person: txt(r.person, 80), principle: txt(r.principle, 120), outcome: txt(r.outcome, 60) || 'Not logged', followUp: day(r.followUp), followUpDone: r.followUpDone === true, summary: txt(r.summary, 140) });
    }
    decisions.sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));
    return { decisions };
  }
  // v2.11.0: a command center's tasks (pardesi, thinkers). No notes are ever in these feeds.
  const CC_STATUSES = Object.freeze(['todo', 'doing', 'blocked', 'done']);
  const CC_TYPES = Object.freeze(['Task', 'Open item']);
  function cleanCC(d) {
    const areas = list(d.areas, 30).map((a) => txt(a, 60)).filter(Boolean);
    const tasks = [], seen = new Set();
    for (const r of list(d.tasks, 1000)) {
      if (!isObj(r) || !CC_STATUSES.includes(r.status)) continue;
      const id = txt(r.id, 80);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const t = { id, title: txt(r.title, 160) || 'Untitled', type: CC_TYPES.includes(r.type) ? r.type : 'Task', status: r.status, due: day(r.due), area: txt(r.area, 60), updated: day(r.updated) };
      tasks.push(t);
    }
    return { board: txt(d.board, 80), areas, tasks };
  }
  const CLEAN = { live: cleanLive, work: cleanWork, ppl: cleanPpl, pardesi: cleanCC, thinkers: cleanCC };
  function clean(id, data) { if (!CLEAN[id] || !isObj(data)) throw new Error('INVALID'); return CLEAN[id](data); }

  // ---- state: in memory only, from unlock to lock ----
  let feeds = {}, lastRefresh = 0, running = null, gen = 0;
  const codeOf = () => { const st = L.store && L.store.isUnlocked() ? L.store.getState() : null; return (st && st.settings.hub && st.settings.hub.code) || ''; };
  const kv = () => L.store._kv();
  function messageOf(e) {
    if (e && e.code === 'BAD_CODE') return 'The hub code here does not open this feed. Type the same hub code in the app.';
    if (e && e.code === 'RECONNECT') return 'Google sign-in has run out. Sync with Google Drive to read it again.';
    if (e && (e.code === 'NETWORK' || e.code === 'TIMEOUT')) return 'Could not reach Google Drive.';
    if (e && e.code === 'TOO_LARGE') return 'The feed file is too large to read.';
    return 'The feed file could not be read.';
  }
  // Opens a sealed feed into memory. Returns true when what a screen shows changed.
  async function openInto(id, text, code, my) {
    const key = HF().fingerprint({ t: text, c: HF().fingerprint(code) });
    const cur = feeds[id];
    if (cur && cur.key === key) return false;
    let next;
    try {
      const f = await HF().unseal(text, code, id);
      next = { state: 'ok', key, appVersion: f.appVersion, written: f.written, data: clean(id, f.data) };
    } catch (e) {
      next = { state: e && e.code === 'BAD_CODE' ? 'code' : 'invalid', key, message: messageOf(e) };
    }
    if (my !== gen) return false;
    feeds[id] = next;
    return true;
  }
  // After unlock: opens the copies kept on this device. No Drive call.
  async function loadCached() {
    const code = codeOf(), my = gen;
    if (!code) return false;
    let changed = false;
    for (const id of IDS) {
      let text;
      try { text = await kv().get(KV(id)); } catch (e) { text = null; }
      if (typeof text === 'string' && text) changed = (await openInto(id, text, code, my)) || changed;
    }
    return changed;
  }
  // Reads each feed from Drive (only while signed in to Google), keeps the sealed copy here and opens it. At most once a minute
  // unless forced. Never throws: a failure is shown on that app's line.
  function refresh(force) {
    if (running) return running;
    const code = codeOf();
    if (!code || !L.sync || !L.sync.isConnected() || !L.store.isUnlocked()) return Promise.resolve(false);
    if (!force && Date.now() - lastRefresh < REFRESH_GAP_MS) return Promise.resolve(false);
    const my = gen;
    running = (async () => {
      let changed = false;
      const drv = HF().drive(L.sync.hubGet);
      for (const id of IDS) {
        let text;
        try { text = await drv.read(id); } catch (e) {
          if (my !== gen) return false;
          const cur = feeds[id] || { state: 'none' };
          feeds[id] = Object.assign({}, cur, { error: messageOf(e) });
          changed = true;
          continue;
        }
        if (my !== gen) return false;
        if (text === null) {
          if (feeds[id] && feeds[id].state !== 'none') changed = true;
          feeds[id] = { state: 'none' };
          try { await kv().del(KV(id)); } catch (e) { /* the cache is only a convenience */ }
          continue;
        }
        try { await kv().set(KV(id), text); } catch (e) { /* the cache is only a convenience */ }
        const had = feeds[id] && feeds[id].error;
        if (had) { delete feeds[id].error; changed = true; }
        changed = (await openInto(id, text, code, my)) || changed;
      }
      lastRefresh = Date.now();
      return changed;
    })().catch(() => false).then((r) => { running = null; return r; });
    return running;
  }
  // On lock, and when the hub code changes: everything opened is dropped from memory.
  function clear() { gen++; feeds = {}; lastRefresh = 0; running = null; if (HF()) HF().forget(); }
  function status(id) { return feeds[id] || { state: codeOf() ? 'unknown' : 'off' }; }
  function feed(id) { const f = feeds[id]; return f && f.state === 'ok' ? f : null; }

  // ---- summaries for the screens (pure) ----
  function addDays(iso, k) {
    const p = iso.split('-').map(Number);
    const t = new Date(Date.UTC(p[0], p[1] - 1, p[2] + k));
    return t.getUTCFullYear() + '-' + String(t.getUTCMonth() + 1).padStart(2, '0') + '-' + String(t.getUTCDate()).padStart(2, '0');
  }
  const avg = (rows, k) => { const v = rows.map((r) => r[k]).filter((x) => typeof x === 'number'); return v.length ? { value: v.reduce((a, b) => a + b, 0) / v.length, days: v.length } : null; };
  // The last 7 days in Live (today included): averages over the days that have a value, totals for training, and the latest readings.
  function liveWeek(data, today) {
    const from = addDays(today, -6);
    const rows = data.days.filter((r) => r.d >= from && r.d <= today);
    const sum = (k) => rows.reduce((a, r) => a + (r[k] || 0), 0);
    const last = (k) => { for (let i = data.days.length - 1; i >= 0; i--) if (data.days[i].d <= today && typeof data.days[i][k] === 'number') return { value: data.days[i][k], d: data.days[i].d }; return null; };
    return {
      from, to: today, daysLogged: rows.length,
      kcal: avg(rows, 'kcal'), protein: avg(rows, 'protein'), waterMl: avg(rows, 'waterMl'), sleepH: avg(rows, 'sleepH'), steps: avg(rows, 'steps'),
      sessions: sum('sessions'), trainMin: sum('trainMin'), mindMin: sum('mindMin'),
      weight: last('weightKg'), rhr: last('rhr'), bp: (() => { const s = last('sys'); if (!s) return null; const r = data.days.find((x) => x.d === s.d); return r && r.dia ? { sys: r.sys, dia: r.dia, d: s.d } : null; })(),
      targets: data.targets,
      recent: data.sessions.filter((s) => s.d <= today).slice(-5).reverse(),
    };
  }
  function workCounts(data, today) {
    const by = {};
    for (const s of WORK_STATUSES) by[s] = 0;
    for (const j of data.jobs) by[j.status]++;
    const from = addDays(today, -29);
    return {
      total: data.jobs.length, by, active: by.Applied + by.Interview + by.Offer,
      applied30: data.jobs.filter((j) => j.applied && j.applied >= from && j.applied <= today).length,
      recent: data.jobs.slice(0, 5),
    };
  }
  function pplCounts(data, today) {
    const from = addDays(today, -29);
    const last30 = data.decisions.filter((x) => x.d >= from && x.d <= today);
    const outcomes = {};
    for (const x of last30) outcomes[x.outcome] = (outcomes[x.outcome] || 0) + 1;
    return {
      total: data.decisions.length, last30: last30.length, outcomes,
      due: data.decisions.filter((x) => x.followUp && !x.followUpDone && x.followUp <= today).sort((a, b) => (a.followUp < b.followUp ? -1 : 1)),
      recent: data.decisions.slice(0, 5),
    };
  }
  // A command center's open work as of today: counts, what is overdue or due in the next 7 days, and open tasks by area.
  function ccCounts(data, today) {
    const open = data.tasks.filter((x) => x.status !== 'done');
    const week = addDays(today, 7), from = addDays(today, -6);
    const byDue = (a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.title.localeCompare(b.title));
    const overdue = open.filter((x) => x.due && x.due < today).sort(byDue);
    const dueSoon = open.filter((x) => x.due && x.due >= today && x.due <= week).sort(byDue);
    const areas = data.areas.slice();
    for (const x of open) if (x.area && areas.indexOf(x.area) < 0) areas.push(x.area);
    const byArea = areas.map((a) => ({ area: a, open: open.filter((x) => x.area === a).length })).filter((a) => a.open > 0);
    const none = open.filter((x) => !x.area).length;
    if (none) byArea.push({ area: 'No area', open: none });
    return {
      open: open.length, overdue, dueSoon, blocked: open.filter((x) => x.status === 'blocked'),
      doneWeek: data.tasks.filter((x) => x.status === 'done' && x.updated && x.updated >= from && x.updated <= today).length,
      byArea,
    };
  }
  function ago(ms, now) {
    if (!ms) return 'unknown';
    const m = Math.round(((now || Date.now()) - ms) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    const h = Math.round(m / 60);
    if (h < 36) return h + ' h ago';
    return Math.round(h / 24) + ' days ago';
  }

  L.hub = {
    APPS, WORK_STATUSES, CC_STATUSES, clean, cleanLive, cleanWork, cleanPpl, cleanCC, ccCounts, loadCached, refresh, clear, status, feed, liveWeek, workCounts, pplCounts, ago,
    newCode: () => HF().newCode(), codeProblem: (c) => HF().codeProblem(c), _openInto: openInto, _gen: () => gen,
  };
})();
