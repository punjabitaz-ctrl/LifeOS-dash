(function () {
  'use strict';
  // v2.7.0 (SPEC.md "v2.7.0 addendum: Start, follow-up and finish nudges"): a nudge engine for the things that wait on the owner.
  // Sources: Progress items, Work projects with a next date, job follow-ups and social check-ins, all read from the main state only, so a
  // private-vault record never gets a nudge, never reaches the phone outbox and never gets a runtime record here.
  // Each due item climbs a four-level ladder, one level every 2 days with no action: game-like, friendly, direct, then a daily decision
  // prompt that also shows in the weekly review until it is shrunk, dated, parked or finished. Any action drops it back to level 1.
  // Levels are worked out from dates, so the app and the phone schedule agree without any background work.
  // Text the owner types for a nudge (a first step, an if-then cue, a leave-off note, a nickname, a Finish line) is stored on the item
  // itself, so it moves with the item into and out of the private vault. state.nudges holds ids, dates and numbers only.
  // Nothing here sends anything to anyone: a follow-up line is offered to copy, never sent.
  const L = (globalThis.LifeOS = globalThis.LifeOS || {});
  const V = () => L.validate;

  // ---- limits and fixed lists ----
  const LEVEL_DAYS = 2, MAX_LEVEL = 4, SOCIAL_MAX = 2, START_DAYS = 2, COMEBACK_DAYS = 7, FOLLOW_DEFAULT_WORKDAYS = 3, PARK_DAYS = 14;
  const ITEMS_CAP = 1000, SESSIONS_CAP = 500, LOG_CAP = 500, WEEKS_CAP = 104, TOKENS_MAX = 2, TOKEN_EVERY = 4;
  const FIRST_STEP_MAX = 120, CUE_MAX = 120, LEFT_OFF_MAX = 500, NICK_MAX = 40, CHECK_MAX = 80, CHECKS_CAP = 12, CLOSE_MAX = 1000, LATER_MAX = 1000;
  const SESSION_MAX = 240, MINUTES = Object.freeze([5, 10, 15, 25, 45]), DEFAULT_MIN = 10;
  const OUTBOX_CAP = 20, OUTBOX_DAYS = 7, WINDOWS_PER_DAY = 3;
  const POINTS = Object.freeze({ session: 10, plan: 5, stage: 25, launched: 100, followup: 5 });
  const PHASES = Object.freeze(['start', 'finish', 'followup', 'comeback', 'cue', 'social']);
  const OUTS = Object.freeze(['started', 'snoozed', 'dated', 'parked', 'shrunk', 'dropped', 'done', 'sent', 'closed']);
  const CHANNELS = Object.freeze(['app', 'phone']);
  // v2.8.0 Release C: learning from what the owner answers. An answer is an action that moves the item (not a snooze).
  const ACTED = Object.freeze(['started', 'dated', 'parked', 'shrunk', 'dropped', 'done']);
  const LEARN_DAYS = 28, REPLY_MS = 3 * 3600000, REST_AFTER = 4, REST_DAYS = 7, LINE_REST = 3, LINE_KEEP = 5, LINE_BACK_DAYS = 21, WORD_HALF = 30, FOCUS_LINK_MAX = 300;
  // A wording key names one list of lines: a bank and level, or the phone's general (pg) and kind (pk) lines. 'do.2:4' is line 4 of BANK.do[2].
  const WKEY_RE = /^(do\.[1-3]|followup\.[1-3]|comeback\.[1-3]|social\.[12]|cue|ask|decide|pg|pk)$/;
  const W_RE = /^(do\.[1-3]|followup\.[1-3]|comeback\.[1-3]|social\.[12]|cue|ask|decide|pg|pk):\d{1,2}$/;
  const TEXT_CAPS = Object.freeze(['generic', 'kind', 'name']);
  const DAYS = Object.freeze(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
  const FINISH_STAGES = Object.freeze(['built', 'test', 'fixes']);
  const REF_RE = /^(progress|project|job|person):[A-Za-z0-9_-]{1,100}$/;
  const HM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
  const AT_RE = /^(\d{4}-\d{2}-\d{2})T(([01]\d|2[0-3]):[0-5]\d)$/;
  const BANNED = Object.freeze(['again', 'always', 'failed', 'lazy']);
  const SECRET_MESSAGE = 'That looks like an ID number or a card number. Do not enter ID numbers, account numbers or passwords here.';
  // Suggested windows from the owner's schedule (decision, 6 Dec 2026): three on Monday to Thursday, one on Friday, at most one a day
  // at the weekend. Quiet hours 11pm to 6am.
  const DEFAULT_WINDOWS = Object.freeze({ mon: ['07:15', '12:55', '20:55'], tue: ['07:15', '12:55', '20:55'], wed: ['07:15', '12:55', '20:55'], thu: ['07:15', '12:55', '20:55'], fri: ['12:55'], sat: ['10:00'], sun: ['10:00'] });

  // ---- Finish line defaults (imperative, so each reads as a next step) ----
  const FINISH_DEFAULTS = Object.freeze({
    app: Object.freeze(['Run the tests', 'Make the test copy', 'Do your test', 'Merge the fixes', 'Deploy it', 'Check the first-run guide', 'Take a backup', 'Write the close-out note']),
    website: Object.freeze(['Proofread the pages', 'Check the links', 'Set up search', 'Go live', 'Write the close-out note']),
    other: Object.freeze(['Check the done criteria', 'Park the loose ends', 'Write the close-out note']),
  });

  // ---- wording ----
  // At least seven lines per level, so with one line a day the same sentence does not repeat within a week. Placeholders: {name},
  // {step}, {days}, {cue}, {label}. A line whose placeholder has no value is skipped. Firm, never shaming: no banned word, no tally
  // of misses, no dashes.
  const BANK = Object.freeze({
    do: Object.freeze({
      1: ['Quest ready: a 10-minute first step is waiting on {name}.', 'New quest on {name}: {step}.', '{name} has a quick win ready: {step}.', 'Ten-minute challenge on {name}: {step}.',
        'Points on the table for {name}: {step}.', 'Side quest unlocked on {name}: {step}.', 'One small step on {name} today: {step}.'],
      2: ['{name}: next up is {step}. Ten minutes gets it moving.', 'A small one for {name}: {step}.', '{name} is ready for a 10-minute push: {step}.', 'Next on {name}: {step}. A short timer is all it takes.',
        'Got 10 minutes? {name} has a step ready: {step}.', '{name} moves forward with one step: {step}.', 'Easy start on {name}: {step}.'],
      3: ['{name} has waited on you for {days} days. Pick one: 10 minutes now, a new date, or park it.', '{name} is waiting on you. Next step: {step}. Ten minutes now, or set a date.',
        '{days} days on {name}. Start the 10-minute step or give it a date.', 'The next move on {name} is yours: {step}.', 'Ten minutes on {name} today keeps it moving. Next: {step}.',
        '{name} needs you. Start {step}, or choose a date that works.', 'Your move on {name}: {step}. Start, date, or park.'],
    }),
    followup: Object.freeze({
      1: ['Quick follow-up on {name}: a one-line check-in is enough.', 'Follow-up quest: check in on {name}.', '{name} is waiting on someone. A short note keeps it moving.', 'A 2-minute win: follow up on {name}.',
        'Time for a friendly check-in on {name}.', 'One message clears this: follow up on {name}.', '{name}: a quick follow-up is due today.'],
      2: ['{name}: your follow-up date is here. A short message is enough.', 'Still waiting on {name}? A one-line check-in usually gets things moving.', 'Follow up on {name} today. The line is ready to copy.',
        '{name} is due a follow-up. Two minutes, then it is off your plate.', 'A friendly nudge on {name} today keeps it from going quiet.', 'Check in on {name}: ask where it stands.', '{name} has been waiting {days} days. Send the follow-up.'],
      3: ['{name} has waited {days} days for a reply. Follow up now or set a new date.', 'Follow up on {name} today, or choose a date for it.', '{name} is stuck on someone else. One message, or a new date.',
        '{days} days without a reply on {name}. Send the line or park it.', '{name}: chase it today or decide when you will.', 'Your follow-up on {name} is past its date. Send it, date it, or park it.', '{name} needs a follow-up from you. Two minutes now.'],
    }),
    comeback: Object.freeze({
      1: ['Welcome back to {name}. Your leave-off note is ready.', 'Pick {name} back up: {step}.', 'Comeback quest on {name}: read your note, then {step}.', '{name} has been quiet for {days} days. A 10-minute session gets it warm.',
        'Ten minutes back in {name}: {step}.', 'Your note on {name} says where you stopped. Start there.', 'Easy way back into {name}: {step}.'],
      2: ['{name} has been resting for {days} days. Ten minutes brings it back.', 'Back to {name}? Next: {step}.', '{name}: one short session keeps it from going cold.', 'Restart {name} with one step: {step}.',
        '{name} is ready when you are. Start with {step}.', 'A short session on {name} today keeps the thread.', '{name}: your leave-off note is waiting. Ten minutes.'],
      3: ['{name} has been idle for {days} days. Ten minutes, a date, or park it.', 'Decide where {name} goes: a session today, a date, or the Park list.', '{name}: start {step}, or park it so it stops waiting.',
        '{days} days since {name} moved. Pick a next move.', '{name} needs a plan. Ten minutes now or a date.', 'Keep {name} or park it? Either one clears this.', '{name} is waiting. Start, date, or park.'],
    }),
    social: Object.freeze({
      1: ['Check-in quest: say hi to {name}.', '{name} would probably like to hear from you.', 'A quick hello to {name} keeps you close.', 'It has been a while with {name}. A short message is plenty.',
        'Reach out to {name} today: one line is enough.', 'Small win: check in with {name}.', '{name} is due a hello.'],
      2: ['{name} is past your usual check-in. A quick message works.', 'Send {name} a short note today.', 'Catch up with {name}: a text or a call.', 'It has been {days} days since you talked with {name}.',
        'A two-minute check-in with {name} today.', 'Reach out to {name}, or snooze it for a better day.', '{name}: a quick hello keeps things easy.'],
    }),
    cue: Object.freeze(['Your plan for {name}: {cue}, then {step}.', 'Plan time on {name}. You said: {cue}, then {step}.', 'It is the time you picked for {name}: {step}.', '{name}: this is your planned slot. Start {step}.',
      'Planned start on {name}: {step}.', 'You set this time for {name}. Ten minutes on {step}.', 'Your if-then plan is up: {step} on {name}.']),
    ask: Object.freeze(['{name} is waiting on someone. When should you follow up?', '{name} waits on someone else. Pick a follow-up date so it does not drift.', 'Set a follow-up date for {name}. Three working days is a good default.',
      '{name}: who is it waiting on, and when will you check? Pick a date.', 'Give {name} a follow-up date. You will get a nudge that day.', '{name} has no follow-up date yet. Pick one.', 'When do you check back on {name}? Set the date.']),
    decide: Object.freeze(['{name} needs a decision today: shrink it, give it a date, or park it.', 'Time to decide on {name}. Make it smaller, set a date, or park it for now.', '{name} has waited {days} days. Choose one: a smaller step, a date, or the Park list.',
      'Decision time for {name}. Any of the three choices clears this.', '{name}: keep it, but smaller? Or date it, or park it. Pick one today.', 'One decision on {name} today: shrink, date or park.', '{name} is still open. Shrink it to 10 minutes, date it, or park it.']),
  });
  // On the phone: generic at levels 1 and 2, a nickname or the kind of item at level 3, the name at level 4 (owner decision). A setting
  // caps how specific it gets.
  const PHONE = Object.freeze({
    generic: Object.freeze(['A 10-minute step is ready.', 'One small step is waiting.', 'Ten minutes gets something moving.', 'A quick win is ready when you are.', 'Your next step is ready.',
      'Got 10 minutes? Something is ready.', 'A short session is waiting.']),
    kind: Object.freeze(['{label} has waited {days} days. Ten minutes now?', '{label} is waiting on you. Start, date or park.', '{label}: a 10-minute step is ready.', '{label} needs a next move today.',
      '{label} is waiting. Ten minutes keeps it moving.', 'Your move on {label}: ten minutes or a date.', '{label} has a step ready. Start, date or park.']),
  });
  const KIND_LABEL = Object.freeze({ app: 'An app', website: 'A website', other: 'A project', project: 'A work project', job: 'A follow-up', person: 'A check-in' });

  // ---- small pure helpers ----
  const fail = (m) => { throw new Error(m); };
  const given = (v) => v !== undefined && v !== null && v !== '';
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(Date.parse(s + 'T00:00:00Z')).toISOString().slice(0, 10) === s;
  const ms = (s) => Date.parse(s + 'T00:00:00Z');
  const addDays = (s, n) => new Date(ms(s) + n * 864e5).toISOString().slice(0, 10);
  const daysBetween = (a, b) => Math.round((ms(a) - ms(b)) / 864e5);
  const dayNum = (s) => Math.round(ms(s) / 864e5);
  const dow = (s) => (new Date(ms(s)).getUTCDay() + 6) % 7; // 0 = Monday
  const weekStart = (s) => addDays(s, -dow(s));
  const maxDate = (...xs) => xs.filter(isDate).sort().pop() || '';
  const hm = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  const hmOf = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  const pad2 = (n) => String(n).padStart(2, '0');
  // The device's local day and minute; dates are local calendar days everywhere in LifeOS.
  function nowLocal(d) {
    const t = d instanceof Date && !isNaN(d.getTime()) ? d : new Date();
    return { date: t.getFullYear() + '-' + pad2(t.getMonth() + 1) + '-' + pad2(t.getDate()), min: t.getHours() * 60 + t.getMinutes(), ms: t.getTime() };
  }
  const nowOf = (now) => (now && isDate(now.date) ? { date: now.date, min: Number.isInteger(now.min) ? now.min : 0, ms: now.ms } : nowLocal());
  const localMs = (date, min) => { const p = date.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2], Math.floor(min / 60), min % 60, 0, 0).getTime(); };
  function addWorkdays(s, n) { let d = s, k = 0; while (k < n) { d = addDays(d, 1); if (dow(d) < 5) k++; } return d; }
  function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  const strip = (s) => (V() && V().strip ? V().strip(s) : String(s));
  const CTRL = /[\u0000-\u001f\u007f]+/g;
  const lcFirst = (s) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);
  const trimEnd = (s) => String(s || '').replace(/[\s.!?;:,]+$/, '');

  // ---- stored records (store.validateState calls these; messages are "Invalid data: ...") ----
  const TXT = (v, max, name) => V().str(strip(v === undefined || v === null ? '' : String(v)).replace(CTRL, ' ').replace(/\s+/g, ' ').trim(), max, name, true);
  const NOTE = (v, max, name) => V().str(strip(v === undefined || v === null ? '' : String(v)).trim(), max, name, true);
  function cleanAt(v, name) { if (typeof v !== 'string' || !AT_RE.test(v) || !isDate(v.slice(0, 10))) V().fail(name); return v; }
  function cleanFinish(x) {
    if (!V().isObj(x)) V().fail('finish line');
    const o = {};
    if (x.checks !== undefined) o.checks = V().arr(x.checks, CHECKS_CAP, 'finish line steps').map((c) => {
      if (!V().isObj(c)) V().fail('finish line step');
      const label = TXT(c.label, CHECK_MAX, 'finish line step');
      if (!label) V().fail('finish line step is empty');
      return { label, done: V().bool(c.done, 'finish line step done', false) };
    });
    if (given(x.close)) o.close = NOTE(x.close, CLOSE_MAX, 'close-out note');
    if (given(x.later)) o.later = NOTE(x.later, LATER_MAX, 'later list');
    if (given(x.closedOn)) o.closedOn = V().date(x.closedOn, 'close-out date');
    return o;
  }
  // The optional nudge fields on a Progress item or a Work project. Empty fields are left out.
  function cleanPlan(x, o) {
    if (given(x.firstStep)) { const v = TXT(x.firstStep, FIRST_STEP_MAX, 'first step'); if (v) o.firstStep = v; }
    if (given(x.cue)) { const v = TXT(x.cue, CUE_MAX, 'if-then cue'); if (v) o.cue = v; }
    if (given(x.planAt)) o.planAt = cleanAt(x.planAt, 'plan time');
    if (given(x.leftOff)) { const v = NOTE(x.leftOff, LEFT_OFF_MAX, 'leave-off note'); if (v) o.leftOff = v; }
    if (given(x.nickname)) { const v = TXT(x.nickname, NICK_MAX, 'nickname'); if (v) o.nickname = v; }
    if (x.finish !== undefined && x.finish !== null) { const f = cleanFinish(x.finish); if (Object.keys(f).length) o.finish = f; }
    return o;
  }
  const PLAN_FIELDS = Object.freeze(['firstStep', 'cue', 'planAt', 'leftOff', 'nickname', 'finish']);
  const hasPlan = (x) => !!x && PLAN_FIELDS.some((k) => x[k] !== undefined);

  // due: the due-date alert settings (reminders.js), kept beside the nudge settings so the phone setup, quiet hours and windows serve both.
  const dueDefaults = () => (L.reminders ? L.reminders.defaultSettings() : undefined);
  // learn (v2.8.0): rest alert times and lines the owner keeps passing over. focusLink (v2.8.0): the owner's own co-working room, opened only on a click.
  const defaultSettings = () => Object.assign({ on: true, game: true, badge: true, learn: true, focusLink: '', quietFrom: '23:00', quietTo: '06:00', windows: JSON.parse(JSON.stringify(DEFAULT_WINDOWS)), phone: { on: false, perDay: WINDOWS_PER_DAY, text: 'name', step: true } }, L.reminders ? { due: dueDefaults() } : {});
  const defaultState = () => ({ startedOn: '', settings: defaultSettings(), items: {}, sessions: [], log: [], game: { points: 0, weeks: [], tokens: 0, covered: [] } });
  function cleanHm(v, name) { if (typeof v !== 'string' || !HM_RE.test(v)) V().fail(name); return v; }
  function cleanWindows(w) {
    if (w === undefined) return JSON.parse(JSON.stringify(DEFAULT_WINDOWS));
    if (!V().isObj(w)) V().fail('nudge windows');
    const out = {};
    for (const d of DAYS) {
      const xs = V().arr(w[d] === undefined ? [] : w[d], WINDOWS_PER_DAY, 'nudge windows').map((t) => cleanHm(t, 'nudge window'));
      out[d] = [...new Set(xs)].sort();
    }
    return out;
  }
  // The co-working room link: https only, no user name or password in it, up to 300 characters. '' means none.
  function linkOf(v) {
    const s = String(v == null ? '' : v).trim();
    if (!s) return '';
    if (s.length > FOCUS_LINK_MAX || /[\s<>"'`\\\u0000-\u001f\u007f]/.test(s) || !/^https:\/\//i.test(s)) return null;
    try { const u = new URL(s); if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return null; return u.href.length <= FOCUS_LINK_MAX ? u.href : null; } catch (e) { return null; }
  }
  function cleanLink(v, name) { if (v === undefined || v === '') return ''; const u = typeof v === 'string' ? linkOf(v) : null; if (u === null) V().fail(name); return u; }
  function cleanSettings(x) {
    if (x === undefined) return defaultSettings();
    if (!V().isObj(x)) V().fail('nudge settings');
    const d = defaultSettings(), p = x.phone === undefined ? d.phone : x.phone;
    if (!V().isObj(p)) V().fail('phone nudge settings');
    return {
      on: V().bool(x.on, 'nudges on', true), game: V().bool(x.game, 'nudge points', true), badge: V().bool(x.badge, 'app badge', true),
      learn: V().bool(x.learn, 'learn from what you answer', true), focusLink: cleanLink(x.focusLink, 'co-working room link'),
      quietFrom: x.quietFrom === undefined ? d.quietFrom : cleanHm(x.quietFrom, 'quiet hours start'), quietTo: x.quietTo === undefined ? d.quietTo : cleanHm(x.quietTo, 'quiet hours end'),
      windows: cleanWindows(x.windows),
      phone: { on: V().bool(p.on, 'phone alerts on', false), perDay: p.perDay === undefined ? WINDOWS_PER_DAY : V().num(p.perDay, 1, WINDOWS_PER_DAY, 'phone alerts a day', true),
        text: p.text === undefined ? 'name' : V().oneOf(p.text, TEXT_CAPS, 'phone text'), step: V().bool(p.step, 'first step on the phone', true) },
      ...(L.reminders ? { due: L.reminders.cleanSettings(x.due) } : {}),
    };
  }
  function cleanRef(v, name) { if (typeof v !== 'string' || !REF_RE.test(v)) V().fail(name); return v; }
  function cleanItemRecs(x) {
    if (x === undefined) return {};
    if (!V().isObj(x)) V().fail('nudge records');
    const keys = Object.keys(x);
    if (keys.length > ITEMS_CAP) V().fail('nudge records has too many items');
    const out = {};
    for (const k of keys) {
      cleanRef(k, 'nudge record');
      const r = x[k];
      if (!V().isObj(r)) V().fail('nudge record');
      const o = {};
      for (const f of ['act', 'snooze', 'park', 'dateOn']) if (given(r[f])) o[f] = V().date(r[f], 'nudge record date');
      out[k] = o;
    }
    return out;
  }
  function cleanSessions(x) {
    if (x === undefined) return [];
    return V().arr(x, SESSIONS_CAP, 'work sessions').map((s) => {
      if (!V().isObj(s)) V().fail('work session');
      return { ref: cleanRef(s.ref, 'work session item'), on: V().date(s.on, 'work session date'), min: V().num(s.min, 1, SESSION_MAX, 'work session minutes', true) };
    });
  }
  function cleanLog(x) {
    if (x === undefined) return [];
    return V().arr(x, LOG_CAP, 'nudge log').map((e) => {
      if (!V().isObj(e)) V().fail('nudge log entry');
      const o = { at: V().str(e.at, 40, 'nudge log time'), ref: cleanRef(e.ref, 'nudge log item'), level: V().num(e.level, 0, MAX_LEVEL, 'nudge log level', true), ch: V().oneOf(e.ch, CHANNELS, 'nudge log channel'), out: V().oneOf(e.out, OUTS, 'nudge log outcome') };
      // v2.8.0: the line shown (w), the planned alert time in minutes (slot) and whether a phone alert was answered (r).
      if (given(e.w)) { if (typeof e.w !== 'string' || !W_RE.test(e.w)) V().fail('nudge log line'); o.w = e.w; }
      if (given(e.slot)) o.slot = V().num(e.slot, 0, 1439, 'nudge log alert time', true);
      if (e.r !== undefined) o.r = V().bool(e.r, 'nudge log answered', false);
      return o;
    });
  }
  // v2.8.0 line stats: { key: { index: [shown, answered, day number last shown] } }.
  function cleanWords(x) {
    if (!V().isObj(x)) V().fail('nudge wording');
    const out = {};
    for (const k of Object.keys(x)) {
      if (!WKEY_RE.test(k)) V().fail('nudge wording key');
      const m = x[k];
      if (!V().isObj(m)) V().fail('nudge wording');
      const o = {};
      for (const i of Object.keys(m)) {
        if (!/^\d{1,2}$/.test(i)) V().fail('nudge wording line');
        const a = m[i];
        if (!Array.isArray(a) || a.length !== 3) V().fail('nudge wording line');
        const sh = V().num(a[0], 0, 1000, 'nudge wording shown', true), ac = V().num(a[1], 0, 1000, 'nudge wording answered', true), d = V().num(a[2], 0, 200000, 'nudge wording day', true);
        o[i] = [sh, Math.min(ac, sh), d];
      }
      out[k] = o;
    }
    return out;
  }
  function cleanWeeks(x, name) {
    const out = [...new Set(V().arr(x === undefined ? [] : x, WEEKS_CAP, name).map((d) => V().date(d, name)))].sort();
    for (const d of out) if (dow(d) !== 0) V().fail(name + ' must start on a Monday');
    return out;
  }
  function cleanGame(x) {
    if (x === undefined) return defaultState().game;
    if (!V().isObj(x)) V().fail('nudge points');
    return { points: V().num(x.points === undefined ? 0 : x.points, 0, 1e9, 'nudge points', true), weeks: cleanWeeks(x.weeks, 'active weeks'), tokens: V().num(x.tokens === undefined ? 0 : x.tokens, 0, TOKENS_MAX, 'repair tokens', true), covered: cleanWeeks(x.covered, 'repaired weeks') };
  }
  function cleanTimer(x) {
    if (!V().isObj(x)) V().fail('nudge timer');
    return { ref: cleanRef(x.ref, 'nudge timer item'), at: V().num(x.at, 0, 1e14, 'nudge timer start', true), min: V().num(x.min, 1, SESSION_MAX, 'nudge timer minutes', true) };
  }
  function clean(x) {
    if (x === undefined || x === null) return defaultState();
    if (!V().isObj(x)) V().fail('nudges');
    const o = {
      startedOn: given(x.startedOn) ? V().date(x.startedOn, 'nudges start date') : '', settings: cleanSettings(x.settings), items: cleanItemRecs(x.items),
      sessions: cleanSessions(x.sessions), log: cleanLog(x.log), game: cleanGame(x.game),
    };
    // v2.7.0 due-date alerts: per-item snoozes and "got it" marks (reminders.js).
    if (L.reminders && x.due !== undefined) o.due = L.reminders.cleanRecs(x.due);
    if (x.words !== undefined) o.words = cleanWords(x.words);
    if (given(x.learnFrom)) o.learnFrom = V().date(x.learnFrom, 'learning start date');
    if (x.timer !== undefined && x.timer !== null) o.timer = cleanTimer(x.timer);
    return o;
  }
  const stateOf = (state) => (state && isObj(state.nudges) ? state.nudges : defaultState());
  const settingsOf = (state) => stateOf(state).settings || defaultSettings();
  // A write needs state.nudges in place (a state built before schema 27 in a test, for example).
  function own(state) { if (!isObj(state.nudges)) state.nudges = defaultState(); const n = state.nudges; n.items = n.items || {}; n.sessions = n.sessions || []; n.log = n.log || []; n.game = n.game || defaultState().game; return n; }

  // ---- reading the sources ----
  const listOf = (state, k) => (state && Array.isArray(state[k]) ? state[k] : []);
  function parse(ref) { const i = ref.indexOf(':'); return { src: ref.slice(0, i), id: ref.slice(i + 1) }; }
  function recordOf(state, ref) {
    const r = parse(ref);
    if (r.src === 'progress') return listOf(state, 'progress').find((x) => x.id === r.id) || null;
    if (r.src === 'project') return listOf(state, 'projects').find((x) => x.id === r.id) || null;
    if (r.src === 'job') return listOf(state, 'pipeline').find((x) => x.id === r.id) || null;
    if (r.src === 'person') return listOf(state, 'people').find((x) => x.id === r.id) || null;
    return null;
  }
  // The steps of an item's Finish line: its own list, or the defaults for its kind.
  function checksOf(item) {
    const f = item && item.finish;
    if (f && Array.isArray(f.checks)) return f.checks;
    return (FINISH_DEFAULTS[item && item.kind] || FINISH_DEFAULTS.other).map((label) => ({ label, done: false }));
  }
  function finishOf(item) {
    const checks = checksOf(item), done = checks.filter((c) => c.done).length, next = checks.find((c) => !c.done) || null;
    return { checks, done, total: checks.length, pct: checks.length ? Math.round((done / checks.length) * 100) : 0, next: next ? next.label : '', lastMile: checks.length > 0 && done < checks.length && done / checks.length >= 0.8 };
  }
  function lastSessions(n) {
    const m = new Map();
    for (const s of n.sessions || []) if (!m.has(s.ref) || m.get(s.ref) < s.on) m.set(s.ref, s.on);
    return m;
  }
  const levelFor = (due, date, max) => (date < due ? 0 : Math.min(max || MAX_LEVEL, 1 + Math.floor(daysBetween(date, due) / LEVEL_DAYS)));
  const stepText = (x, fallback) => trimEnd((x && x.firstStep) || fallback || '');

  // Every item that has a nudge due at `now` ({ date, min } local), most pressing first. Parked and snoozed items are left out.
  // Read from the main state only (the screens pass the main state; a private record is never a source).
  function candidates(state, now0) {
    const now = nowOf(now0), date = now.date, n = stateOf(state), st = n.settings || defaultSettings();
    if (st.on === false) return [];
    const start = isDate(n.startedOn) ? n.startedOn : date, items = n.items || {}, last = lastSessions(n), out = [], stats = statsOf(n);
    const hidden = (r) => !!r && ((r.park && date < r.park) || (r.snooze && date < r.snooze));
    const push = (c) => { c.line = lineFor(c, date, stats); out.push(c); };
    for (const p of listOf(state, 'progress')) {
      if (p.archived || p.stage === 'launched') continue;
      const ref = 'progress:' + p.id, r = items[ref] || {};
      if (hidden(r)) continue;
      const act = maxDate(r.act, last.get(ref)), base = maxDate(p.since, p.createdOn, start, act);
      const fin = FINISH_STAGES.includes(p.stage) ? finishOf(p) : null;
      const common = { ref, src: 'progress', id: p.id, name: p.name, kind: p.kind, nick: p.nickname || '', leftOff: p.leftOff || '', stage: p.stage, waitingOn: p.waitingOn, finish: fin, cue: p.cue || '', planAt: p.planAt || '' };
      // An if-then plan whose time has come today, with nothing done on it yet today.
      const pa = p.planAt ? AT_RE.exec(p.planAt) : null;
      if (pa && pa[1] === date && now.min >= hm(pa[2]) && act !== date && p.waitingOn !== 'claude') {
        push(Object.assign({}, common, { phase: 'cue', due: date, level: 1, max: 1, days: daysBetween(date, base), step: stepText(p, fin && fin.next ? lcFirst(fin.next) : '') }));
        continue;
      }
      if (p.waitingOn === 'you') {
        const due = maxDate(r.dateOn && r.dateOn >= maxDate(act, p.since) ? r.dateOn : addDays(base, START_DAYS), r.park), level = levelFor(due, date);
        if (level) push(Object.assign({}, common, { phase: fin ? 'finish' : 'start', due, level, max: MAX_LEVEL, days: daysBetween(date, base), step: stepText(p, fin && fin.next ? lcFirst(fin.next) : '') }));
      } else if (p.waitingOn === 'someone') {
        if (r.dateOn) {
          const due = maxDate(r.dateOn, r.park), level = levelFor(due, date);
          if (level) push(Object.assign({}, common, { phase: 'followup', due, level, max: MAX_LEVEL, days: null, step: 'send a one-line follow-up' }));
        } else push(Object.assign({}, common, { phase: 'followup', ask: true, due: base, level: 1, max: 1, days: daysBetween(date, base), step: 'pick a follow-up date' }));
      } else if (p.waitingOn === 'none' && p.stage !== 'idea') {
        const due = maxDate(r.dateOn && r.dateOn >= maxDate(act, p.since) ? r.dateOn : addDays(base, COMEBACK_DAYS), r.park), level = levelFor(due, date);
        if (level) push(Object.assign({}, common, { phase: 'comeback', due, level, max: MAX_LEVEL, days: daysBetween(date, base), step: stepText(p, fin && fin.next ? lcFirst(fin.next) : '') }));
      }
    }
    for (const p of listOf(state, 'projects')) {
      if (p.archived || p.status !== 'active' || !isDate(p.nextDate)) continue;
      const ref = 'project:' + p.id, r = items[ref] || {};
      if (hidden(r)) continue;
      const act = maxDate(r.act, last.get(ref)), due = maxDate(act && act >= p.nextDate ? addDays(act, START_DAYS) : p.nextDate, r.park), level = levelFor(due, date);
      if (level) push({ ref, src: 'project', id: p.id, name: p.name, kind: 'project', nick: p.nickname || '', leftOff: p.leftOff || '', phase: 'start', due, level, max: MAX_LEVEL, days: daysBetween(date, p.nextDate), step: stepText(p, p.nextAction), cue: p.cue || '' });
    }
    if (L.jobs) for (const j of L.jobs.followUps(state, date)) {
      if (!j.due) continue;
      const ref = 'job:' + j.id, r = items[ref] || {};
      if (hidden(r)) continue;
      const due = maxDate(j.date, r.park), level = levelFor(due, date);
      if (level) push({ ref, src: 'job', id: j.id, name: j.title || j.org || 'A job follow-up', kind: 'job', nick: '', phase: 'followup', due, level, max: MAX_LEVEL, days: null, step: 'send a short follow-up', job: true });
    }
    if (L.social) for (const x of L.social.overdueList(state, date)) {
      const ref = 'person:' + x.id, r = items[ref] || {};
      if (hidden(r)) continue;
      const due = maxDate(x.dueDate ? addDays(x.dueDate, 1) : start, r.park), level = levelFor(due, date, SOCIAL_MAX);
      if (!level) continue;
      push({ ref, src: 'person', id: x.id, name: x.name, kind: 'person', nick: '', phase: 'social', due, level, max: SOCIAL_MAX, days: x.never ? null : x.daysSince, step: 'send a quick hello' });
    }
    return out.sort(rank);
  }
  const SRC_ORDER = { progress: 0, project: 1, job: 2, person: 3 };
  function rank(a, b) {
    return ((b.phase === 'cue') - (a.phase === 'cue')) || (b.level - a.level) || (!!(b.finish && b.finish.lastMile) - !!(a.finish && a.finish.lastMile)) || ((!!a.ask) - (!!b.ask)) ||
      ((b.days || 0) - (a.days || 0)) || (SRC_ORDER[a.src] - SRC_ORDER[b.src]) || a.name.localeCompare(b.name) || a.ref.localeCompare(b.ref);
  }
  const top = (state, now) => candidates(state, now)[0] || null;
  // Level 4 items: the daily decision prompt, mirrored into the weekly review until each is resolved.
  const decisions = (state, now) => candidates(state, now).filter((c) => c.level >= MAX_LEVEL);
  function parked(state, now) {
    const date = nowOf(now).date, items = stateOf(state).items || {}, out = [];
    for (const ref of Object.keys(items)) {
      const r = items[ref];
      if (!r.park || date >= r.park) continue;
      const x = recordOf(state, ref);
      if (!x) continue;
      out.push({ ref, name: x.name || x.title || '', until: r.park });
    }
    return out.sort((a, b) => a.until.localeCompare(b.until) || a.name.localeCompare(b.name));
  }

  // ---- wording ----
  function fill(line, vals) {
    let ok = true;
    const s = line.replace(/\{(name|step|days|cue|label)\}/g, (m, k) => { const v = vals[k]; if (v === undefined || v === null || v === '') { ok = false; return ''; } return String(v); });
    return ok ? s : null;
  }
  // The list a candidate's line comes from: 'do.2', 'followup.3', 'decide' and so on (v2.8.0 learns per list).
  function keyOf(c) {
    if (c.phase === 'cue') return 'cue';
    if (c.ask) return 'ask';
    if (c.level >= MAX_LEVEL) return 'decide';
    if (c.phase === 'social') return 'social.' + Math.min(c.level, SOCIAL_MAX);
    if (c.phase === 'followup') return 'followup.' + c.level;
    if (c.phase === 'comeback') return 'comeback.' + c.level;
    return 'do.' + c.level;
  }
  function linesOf(key) {
    if (key === 'pg') return PHONE.generic;
    if (key === 'pk') return PHONE.kind;
    if (key === 'cue' || key === 'ask' || key === 'decide') return BANK[key];
    const p = key.split('.');
    return BANK[p[0]][Number(p[1])];
  }
  // Line stats are used only while learning is on (v2.8.0, Settings, Nudges).
  const statsOf = (n) => (n && n.settings && n.settings.learn === false ? null : (n && isObj(n.words) ? n.words : null));
  // Lines the owner keeps passing over rest: a line shown 3 times with no answer sits out until 21 days after it was last shown, as long
  // as five lines of its list (or all of them, if fewer fill) stay in turn; the rested lines shown least come back first. With nothing
  // resting, the pick is the same as before learning: the day's line in a fixed rotation, so a sentence does not repeat within a week.
  function restingOf(key, ok, stats, date) {
    const m = stats && stats[key];
    if (!m) return [];
    const today = dayNum(date);
    return ok.filter((i) => { const a = m[i]; return !!a && a[0] >= LINE_REST && a[1] === 0 && today - a[2] < LINE_BACK_DAYS; });
  }
  function pick(key, vals, seed, date, stats) {
    const lines = linesOf(key), ok = [];
    for (let i = 0; i < lines.length; i++) if (fill(lines[i], vals) !== null) ok.push(i);
    const fallback = { text: vals.name ? vals.name + ': a 10-minute step is ready.' : 'A 10-minute step is ready.', i: -1 };
    if (!ok.length) return fallback;
    const rest = restingOf(key, ok, stats, date);
    if (!rest.length) {
      const n = lines.length, start = (hash(seed) + dayNum(date)) % n;
      for (let k = 0; k < n; k++) { const i = (start + k) % n, t = fill(lines[i], vals); if (t !== null) return { text: t, i }; }
      return fallback;
    }
    const keep = ok.filter((i) => rest.indexOf(i) < 0), need = Math.min(LINE_KEEP, ok.length) - keep.length;
    const back = need > 0 ? rest.slice().sort((a, b) => stats[key][a][0] - stats[key][b][0] || a - b).slice(0, need) : [];
    const ids = keep.concat(back).sort((a, b) => a - b), i = ids[(hash(seed) + dayNum(date)) % ids.length];
    return { text: fill(lines[i], vals), i };
  }
  const NO_STEP = 'choose a first step you can do in 10 minutes';
  // The card's line. Sets c.w to the line shown ('do.2:4'), so an action on the card can credit it.
  function lineFor(c, date, stats) {
    const step = c.step ? c.step : NO_STEP, key = keyOf(c);
    const p = pick(key, { name: c.name, step, days: c.days > 0 ? c.days : '', cue: trimEnd(c.cue) }, c.ref + '|' + c.phase + '|' + c.level, date, stats);
    c.w = p.i >= 0 ? key + ':' + p.i : '';
    return p.text;
  }
  // Phone text for one candidate, capped by the owner's setting: { title, body, w }.
  function phoneText(c, settings, date, stats) {
    const cap = (settings && settings.phone && settings.phone.text) || 'name', seed = c.ref + '|phone|' + c.level, days = c.days > 0 ? c.days : '';
    const as = (key, p, title) => ({ title, body: p.text, w: p.i >= 0 ? key + ':' + p.i : '' });
    if (cap === 'generic' || c.level <= 2) return as('pg', pick('pg', {}, seed, date, stats), 'LifeOS');
    const label = c.nick || KIND_LABEL[c.kind] || 'An item';
    if (cap === 'kind' || c.level === 3) return as('pk', pick('pk', { label, days }, seed, date, stats), 'LifeOS');
    return as('decide', pick('decide', { name: c.name, days }, seed, date, stats), 'LifeOS: ' + c.name);
  }
  // The line offered to copy for a follow-up. LifeOS sends nothing: the owner copies it into their own message.
  function followUpLine(c) {
    if (c && c.src === 'job') return 'Hi, I wanted to follow up on my application. I am still very interested and happy to share anything else you need.';
    if (c && c.src === 'person') return 'Hi, it has been a while. How are you doing?';
    return 'Hi, just checking in on this. Is there anything you need from me to move it forward?';
  }

  // ---- writes by the owner (each is called inside a commit) ----
  function text(v, max, name, keepLines) {
    const s0 = strip(String(v == null ? '' : v));
    const s = keepLines ? s0.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim() : s0.replace(CTRL, ' ').replace(/\s+/g, ' ').trim();
    if (s.length > max) fail('The ' + name + ' can be up to ' + max + ' characters.');
    if (L.admin && L.admin.looksSecret(s)) fail(SECRET_MESSAGE);
    return s;
  }
  const day = (today) => (isDate(today) ? today : nowLocal().date);
  function rec(n, ref) { cleanRef(ref, 'nudge item'); const r = n.items[ref] || {}; n.items[ref] = r; return r; }
  function trim(n) {
    const keys = Object.keys(n.items);
    if (keys.length > ITEMS_CAP) keys.sort((a, b) => String(n.items[a].act || '').localeCompare(String(n.items[b].act || ''))).slice(0, keys.length - ITEMS_CAP).forEach((k) => delete n.items[k]);
    if (n.sessions.length > SESSIONS_CAP) n.sessions = n.sessions.slice(n.sessions.length - SESSIONS_CAP);
    if (n.log.length > LOG_CAP) n.log = n.log.slice(n.log.length - LOG_CAP);
  }
  // Records left behind by an item that is gone from this state (deleted) or is private now are dropped at the next nudge write, so no
  // private item's id or dates stay in the main state. needsTidy (on the main state) tells the app when a write is worth making.
  function needsTidy(state) {
    const n = stateOf(state), gone = (ref) => !recordOf(state, ref) || isPriv(ref);
    return Object.keys(n.items || {}).some(gone) || (!!n.timer && gone(n.timer.ref)) || (n.sessions || []).some((x) => isPriv(x.ref)) || (n.log || []).some((x) => isPriv(x.ref));
  }
  function tidy(state) {
    const n = own(state);
    const gone = (ref) => !recordOf(state, ref) || isPriv(ref);
    for (const ref of Object.keys(n.items)) if (gone(ref)) delete n.items[ref];
    if (n.timer && gone(n.timer.ref)) delete n.timer;
    if (n.sessions.some((x) => isPriv(x.ref))) n.sessions = n.sessions.filter((x) => !isPriv(x.ref));
    if (n.log.some((x) => isPriv(x.ref))) n.log = n.log.filter((x) => !isPriv(x.ref));
  }
  // extra: { w, slot, date } (v2.8.0): the line the owner saw, the planned alert time, and the local day of the action.
  function logOut(n, ref, level, ch, out, at, extra) {
    const x = isObj(extra) ? extra : {};
    const e = { at: typeof at === 'string' && at.length <= 40 ? at : new Date().toISOString(), ref, level: Number.isInteger(level) && level >= 0 && level <= MAX_LEVEL ? level : 0, ch: CHANNELS.includes(ch) ? ch : 'app', out };
    if (typeof x.w === 'string' && W_RE.test(x.w)) e.w = x.w;
    if (Number.isInteger(x.slot) && x.slot >= 0 && x.slot <= 1439) e.slot = x.slot;
    n.log.push(e);
    if (out === 'sent' || out === 'closed') return e;
    const atMs = Date.parse(e.at), date = isDate(x.date) ? x.date : isFinite(atMs) ? nowLocal(new Date(atMs)).date : day();
    if (e.ch === 'app' && e.w) { seenApp(n, ref, e.w, date); if (ACTED.includes(out) && learnOn(n)) bumpLine(n, e.w, 0, 1, date); }
    if (ACTED.includes(out) && isFinite(atMs)) answer(n, ref, atMs, date);
    return e;
  }

  // ---- learning (v2.8.0 Release C) ----
  const learnOn = (n) => !(n && n.settings && n.settings.learn === false);
  function bumpLine(n, w, shown, answered, date) {
    if (typeof w !== 'string' || !W_RE.test(w)) return;
    const c = w.indexOf(':'), k = w.slice(0, c), i = String(Number(w.slice(c + 1)));
    if (!isObj(n.words)) n.words = {};
    const m = n.words[k] || (n.words[k] = {}), a = m[i] || (m[i] = [0, 0, 0]);
    a[0] += shown; a[1] += answered;
    if (a[1] > a[0]) a[0] = a[1];
    if (shown && isDate(date)) a[2] = dayNum(date);
    if (a[0] > WORD_HALF) { a[0] = Math.ceil(a[0] / 2); a[1] = Math.floor(a[1] / 2); }
  }
  // A line on a card counts as shown at most once a day (the top card at unlock, and any card the owner acts on). The day it was last
  // shown is kept with its counts, so this needs nothing on the item's own record.
  function seenOn(n, w, date) {
    if (typeof w !== 'string' || !W_RE.test(w) || !isObj(n.words)) return false;
    const c = w.indexOf(':'), m = n.words[w.slice(0, c)], a = m && m[String(Number(w.slice(c + 1)))];
    return Array.isArray(a) && a[2] === dayNum(date);
  }
  function seenApp(n, ref, w, date) {
    if (!learnOn(n) || typeof w !== 'string' || !W_RE.test(w) || seenOn(n, w, date)) return;
    bumpLine(n, w, 1, 0, date);
  }
  // An action within 3 hours after a phone alert for the same item answers that alert (the latest one only, once): the alert is marked,
  // which is what the alert times learn from, and its line gets the credit.
  function answer(n, ref, atMs, date) {
    let best = null, bt = -Infinity;
    for (const e of n.log) {
      if (e.ref !== ref || e.ch !== 'phone' || e.out !== 'sent') continue;
      const t = Date.parse(e.at);
      if (!isFinite(t) || t > atMs || atMs - t > REPLY_MS || t <= bt) continue;
      best = e; bt = t;
    }
    if (!best || best.r) return;
    best.r = true;
    if (learnOn(n)) bumpLine(n, best.w, 0, 1, date);
  }
  // The top card's line counts as shown when LifeOS is unlocked (once a day per item). needsSeen tells the app a write is worth making.
  function topLine(state, now) {
    const n = stateOf(state);
    if (!learnOn(n) || n.timer || (n.settings && n.settings.on === false)) return null;
    const c = top(state, now);
    if (!c || !c.w) return null;
    return seenOn(n, c.w, nowOf(now).date) ? null : c;
  }
  const needsSeen = (state, now) => !!topLine(state, now);
  function seen(state, now0) {
    const now = nowOf(now0), c = topLine(state, now);
    if (!c) return false;
    const n = begin(state, now.date);
    seenApp(n, c.ref, c.w, now.date);
    return true;
  }
  // Phone alert times: for each window time, the phone alerts of the last 28 days (since learning started over) and how many were
  // answered. A time whose last four alerts all went unanswered rests for 7 days from the last of them, then gets one more try.
  function timeStats(state, now0) {
    const now = nowOf(now0), n = stateOf(state), from = maxDate(addDays(now.date, -LEARN_DAYS), n.learnFrom), by = new Map();
    for (const e of n.log || []) {
      if (e.ch !== 'phone' || e.out !== 'sent' || !Number.isInteger(e.slot)) continue;
      const t = Date.parse(e.at);
      if (!isFinite(t)) continue;
      const on = nowLocal(new Date(t)).date;
      if (on < from || on > now.date) continue;
      const s = by.get(e.slot) || { slot: e.slot, time: hmOf(e.slot), sent: 0, answered: 0, marks: [] };
      s.sent++; if (e.r) s.answered++;
      s.marks.push({ t, on, r: !!e.r });
      by.set(e.slot, s);
    }
    const out = [];
    for (const s of by.values()) {
      const last = s.marks.sort((a, b) => a.t - b.t).slice(-REST_AFTER);
      s.restUntil = last.length === REST_AFTER && last.every((m) => !m.r) ? addDays(last[last.length - 1].on, REST_DAYS) : '';
      s.score = (s.answered + 1) / (s.sent + 2);
      delete s.marks;
      out.push(s);
    }
    return out.sort((a, b) => a.slot - b.slot);
  }
  const SAMPLE = Object.freeze({ name: 'your project', step: 'the first step', days: '3', cue: 'after lunch', label: 'A project' });
  // What learning has found, for Settings and the weekly review: alert times with their counts (and any rest), the lines answered most,
  // and how many lines rest now. Counts only; never an item's name.
  function learning(state, now0) {
    const now = nowOf(now0), n = stateOf(state), today = dayNum(now.date), lines = [];
    const times = timeStats(state, now).map((x) => ({ time: x.time, sent: x.sent, answered: x.answered, restUntil: x.restUntil && now.date < x.restUntil ? x.restUntil : '' }));
    for (const k of Object.keys(isObj(n.words) ? n.words : {})) {
      if (!WKEY_RE.test(k)) continue;
      const ls = linesOf(k);
      for (const i of Object.keys(n.words[k])) {
        const a = n.words[k][i], t = ls[Number(i)];
        if (!t || !Array.isArray(a)) continue;
        lines.push({ w: k + ':' + i, text: fill(t, SAMPLE) || t, shown: a[0], answered: a[1], resting: a[0] >= LINE_REST && a[1] === 0 && today - a[2] < LINE_BACK_DAYS });
      }
    }
    const best = lines.filter((x) => x.answered > 0).sort((a, b) => (b.answered / b.shown) - (a.answered / a.shown) || b.answered - a.answered || a.w.localeCompare(b.w)).slice(0, 3);
    return { on: learnOn(n), since: n.learnFrom || n.startedOn || '', times, best, resting: lines.filter((x) => x.resting).length };
  }
  // Start learning over: line stats go, and alert times count only alerts from today on. The log itself stays.
  function resetLearning(state, today) {
    const n = begin(state, today);
    n.words = {};
    n.learnFrom = day(today);
  }
  function begin(state, today) { const n = own(state); if (!isDate(n.startedOn)) n.startedOn = day(today); return n; }
  // A private record never gets a nudge record (ids, dates and the log live in the main state), so every nudge action refuses one.
  const PRIV_COLL = Object.freeze({ progress: 'progress', project: 'projects', job: 'pipeline', person: 'people' });
  function isPriv(ref) {
    try { const r = parse(ref); return !!(L.priv && L.priv.isOpen && L.priv.isOpen() && L.priv.isPrivate(PRIV_COLL[r.src], r.id)); } catch (e) { return false; }
  }
  function need(state, ref) {
    cleanRef(ref, 'nudge item');
    const x = recordOf(state, ref);
    if (!x) fail('That item is gone. It may have been deleted or made private.');
    if (isPriv(ref)) fail('Nudges skip private items.');
    return x;
  }
  function touch(n, ref, today) { const r = rec(n, ref); r.act = day(today); delete r.snooze; delete r.park; return r; }
  // Records today as begun (sets startedOn), once. The app calls it after unlock, so the first ladder starts from that day.
  function startOnce(state, today) { begin(state, today); }

  // The timer: start, then stop with the minutes and a leave-off note. Starting counts as the action, so the ladder drops to level 1.
  function start(state, ref, minutes, opts) {
    const o = opts || {}, today = day(o.today), n = begin(state, today);
    need(state, ref);
    const min = Number.isInteger(minutes) && minutes >= 1 && minutes <= SESSION_MAX ? minutes : DEFAULT_MIN;
    n.timer = { ref, at: typeof o.at === 'number' && isFinite(o.at) ? Math.round(o.at) : Date.now(), min };
    touch(n, ref, today);
    logOut(n, ref, o.level, o.ch, 'started', o.stamp, { w: o.w, date: today });
    tidy(state); trim(n);
    return n.timer;
  }
  function timerOf(state, nowMs) {
    const t = stateOf(state).timer;
    if (!t) return null;
    const at = typeof nowMs === 'number' ? nowMs : Date.now(), elapsed = Math.max(0, at - t.at);
    return { ref: t.ref, at: t.at, min: t.min, elapsedMs: elapsed, leftMs: Math.max(0, t.min * 60000 - elapsed), done: elapsed >= t.min * 60000 };
  }
  // input: { minutes, leftOff, firstStep }. Returns the points earned.
  function stop(state, input, opts) {
    const o = opts || {}, today = day(o.today), n = begin(state, today), t = n.timer;
    if (!t) fail('No timer is running.');
    const i = isObj(input) ? input : {};
    const el = Math.round(((typeof o.at === 'number' ? o.at : Date.now()) - t.at) / 60000);
    const min = Number.isInteger(i.minutes) ? i.minutes : Math.max(1, Math.min(SESSION_MAX, el));
    if (!Number.isInteger(min) || min < 1 || min > SESSION_MAX) fail('Minutes must be a whole number from 1 to ' + SESSION_MAX + '.');
    const x = recordOf(state, t.ref);
    delete n.timer;
    if (!x || isPriv(t.ref)) { tidy(state); return 0; }
    if (i.leftOff !== undefined && (t.ref.indexOf('progress:') === 0 || t.ref.indexOf('project:') === 0)) {
      const v = text(i.leftOff, LEFT_OFF_MAX, 'leave-off note', true);
      if (v) x.leftOff = v; else delete x.leftOff;
    }
    if (i.firstStep !== undefined && (t.ref.indexOf('progress:') === 0 || t.ref.indexOf('project:') === 0)) {
      const v = text(i.firstStep, FIRST_STEP_MAX, 'first step');
      if (v) x.firstStep = v; else delete x.firstStep;
    }
    n.sessions.push({ ref: t.ref, on: today, min });
    touch(n, t.ref, today);
    const pts = award(n, POINTS.session, today, true);
    tidy(state); trim(n);
    return pts;
  }
  function cancelTimer(state) { const n = own(state); delete n.timer; }
  function snooze(state, ref, opts) {
    const o = opts || {}, today = day(o.today), n = begin(state, today);
    need(state, ref);
    rec(n, ref).snooze = addDays(today, 1);
    logOut(n, ref, o.level, o.ch, 'snoozed', o.stamp, { w: o.w, date: today });
    tidy(state); trim(n);
  }
  // A new date: a Work project's next date, a job's follow-up date, otherwise the date the owner set for the item.
  function setDate(state, ref, on, opts) {
    const o = opts || {}, today = day(o.today), n = begin(state, today), x = need(state, ref);
    if (!isDate(on)) fail('Pick a date.');
    if (on < today) fail('Pick today or a later date.');
    const src = parse(ref).src;
    if (src === 'project') x.nextDate = on;
    else if (src === 'job') x.followUp = on;
    const r = touch(n, ref, today);
    if (src === 'progress' || src === 'person') r.dateOn = on; else delete r.dateOn;
    logOut(n, ref, o.level, o.ch, 'dated', o.stamp, { w: o.w, date: today });
    tidy(state); trim(n);
  }
  function park(state, ref, until, opts) {
    const o = opts || {}, today = day(o.today), n = begin(state, today);
    need(state, ref);
    const to = isDate(until) ? until : addDays(today, PARK_DAYS);
    if (to <= today) fail('Pick a date after today.');
    const r = touch(n, ref, today);
    r.park = to;
    logOut(n, ref, o.level, o.ch, 'parked', o.stamp, { w: o.w, date: today });
    tidy(state); trim(n);
  }
  function unpark(state, ref, opts) {
    const o = opts || {}, today = day(o.today), n = begin(state, today);
    need(state, ref);
    touch(n, ref, today);
    tidy(state); trim(n);
  }
  // Shrink: a smaller first step (a Progress item or a Work project). Counts as an action and earns the plan points once a day.
  function shrink(state, ref, step, opts) {
    const o = opts || {}, today = day(o.today), n = begin(state, today), x = need(state, ref), src = parse(ref).src;
    if (src !== 'progress' && src !== 'project') fail('Only projects have a first step.');
    const v = text(step, FIRST_STEP_MAX, 'first step');
    if (!v) fail('Enter a first step you can do in 10 minutes.');
    x.firstStep = v;
    touch(n, ref, today);
    logOut(n, ref, o.level, o.ch, 'shrunk', o.stamp, { w: o.w, date: today });
    award(n, POINTS.plan, today, false);
    tidy(state); trim(n);
  }
  // Drop: a Progress item is archived, a Work project paused. Nothing is deleted.
  function drop(state, ref, opts) {
    const o = opts || {}, today = day(o.today), n = begin(state, today), x = need(state, ref), src = parse(ref).src;
    if (src === 'progress') x.archived = true;
    else if (src === 'project') x.status = 'paused';
    else fail('Snooze or park this one instead.');
    logOut(n, ref, o.level, o.ch, 'dropped', o.stamp, { w: o.w, date: today });
    delete n.items[ref];
    tidy(state); trim(n);
  }
  // Done: a job follow-up marked as done, or a person marked as reached out today.
  function done(state, ref, opts) {
    const o = opts || {}, today = day(o.today), n = begin(state, today), src = parse(ref).src;
    need(state, ref);
    if (src === 'job') L.jobs.markFollowedUp(state, parse(ref).id, today);
    else if (src === 'person') L.social.reachedOutToday(state, parse(ref).id, today);
    else fail('Start the timer on this one instead.');
    const r = touch(n, ref, today);
    delete r.dateOn;
    logOut(n, ref, o.level, o.ch, 'done', o.stamp, { w: o.w, date: today });
    const pts = award(n, POINTS.followup, today, true);
    tidy(state); trim(n);
    return pts;
  }
  // A follow-up done on a Progress item waiting on someone: logs it and sets the next follow-up date (default 3 working days).
  function followedUp(state, ref, next, opts) {
    const o = opts || {}, today = day(o.today), n = begin(state, today);
    need(state, ref);
    if (parse(ref).src !== 'progress') return done(state, ref, opts);
    const on = isDate(next) ? next : addWorkdays(today, FOLLOW_DEFAULT_WORKDAYS);
    if (on <= today) fail('Pick a date after today.');
    const r = touch(n, ref, today);
    r.dateOn = on;
    logOut(n, ref, o.level, o.ch, 'done', o.stamp, { w: o.w, date: today });
    const pts = award(n, POINTS.followup, today, true);
    tidy(state); trim(n);
    return pts;
  }
  // The first step, the if-then plan and the nickname of a Progress item or a Work project. A new first step or plan earns plan points.
  // input: { firstStep, cue, planAt ('YYYY-MM-DDTHH:MM' or ''), nickname }. opts.private: the item is being made private in this write
  // (an add with "New items are private" ticked), so it gets its fields and no nudge record.
  function setPlan(state, ref, input, opts) {
    const o = opts || {}, today = day(o.today), n = begin(state, today), src = parse(ref).src;
    cleanRef(ref, 'nudge item');
    const x = recordOf(state, ref), priv = isPriv(ref) || o.private === true;
    if (!x) fail('That item is gone. It may have been deleted or made private.');
    if (src !== 'progress' && src !== 'project') fail('Only projects have a first step and a plan.');
    const i = isObj(input) ? input : {}, before = (x.firstStep || '') + '|' + (x.cue || '') + '|' + (x.planAt || '');
    const set = (k, v) => { if (v) x[k] = v; else delete x[k]; };
    if (i.firstStep !== undefined) set('firstStep', text(i.firstStep, FIRST_STEP_MAX, 'first step'));
    if (i.cue !== undefined) set('cue', text(i.cue, CUE_MAX, 'if-then cue'));
    if (i.planAt !== undefined) {
      const v = String(i.planAt || '').trim();
      if (v && (!AT_RE.test(v) || !isDate(v.slice(0, 10)))) fail('Pick a date and a time for the plan.');
      set('planAt', v);
    }
    if (i.nickname !== undefined) set('nickname', text(i.nickname, NICK_MAX, 'nickname'));
    if (x.planAt && !x.firstStep) fail('Add the first step the plan starts with.');
    const after = (x.firstStep || '') + '|' + (x.cue || '') + '|' + (x.planAt || '');
    if (after !== before && (x.firstStep || x.planAt) && !priv) { touch(n, ref, today); award(n, POINTS.plan, today, false); }
    tidy(state); trim(n);
  }
  // ---- Finish line ----
  function finishFor(x) { if (!isObj(x.finish)) x.finish = {}; if (!Array.isArray(x.finish.checks)) x.finish.checks = checksOf(x).map((c) => ({ label: c.label, done: c.done })); return x.finish; }
  function toggleCheck(state, id, index, on) {
    const x = listOf(state, 'progress').find((p) => p.id === id);
    if (!x) fail('Project not found.');
    const f = finishFor(x);
    if (!Number.isInteger(index) || index < 0 || index >= f.checks.length) fail('That step is not on the Finish line.');
    f.checks[index].done = !!on;
  }
  // labels: the whole list, in order (up to 12). A step whose label is unchanged keeps its tick.
  function setChecks(state, id, labels) {
    const x = listOf(state, 'progress').find((p) => p.id === id);
    if (!x) fail('Project not found.');
    if (!Array.isArray(labels)) fail('The Finish line must be a list.');
    const clean = labels.map((l) => text(l, CHECK_MAX, 'Finish line step')).filter(Boolean);
    if (!clean.length) fail('Keep at least one step on the Finish line.');
    if (clean.length > CHECKS_CAP) fail('The Finish line can have up to ' + CHECKS_CAP + ' steps.');
    const was = new Map(checksOf(x).map((c) => [c.label, c.done]));
    finishFor(x).checks = clean.map((label) => ({ label, done: was.get(label) === true }));
  }
  function resetChecks(state, id) {
    const x = listOf(state, 'progress').find((p) => p.id === id);
    if (!x) fail('Project not found.');
    if (x.finish) { delete x.finish.checks; if (!Object.keys(x.finish).length) delete x.finish; }
  }
  // Close-out: the item moves to Launched (if it is not there yet), keeps a close-out note and its leftovers (the Later list), goes on
  // the trophy shelf and is archived. input: { close, later }. Returns the points earned.
  function closeOut(state, id, input, opts) {
    const o = opts || {}, today = day(o.today), n = begin(state, today);
    const x = listOf(state, 'progress').find((p) => p.id === id);
    if (!x) fail('Project not found.');
    const i = isObj(input) ? input : {}, close = text(i.close, CLOSE_MAX, 'close-out note', true), later = text(i.later, LATER_MAX, 'Later list', true);
    if (!close) fail('Write a short close-out note: what shipped and anything to remember.');
    let pts = 0;
    if (x.stage !== 'launched') L.progress.setStage(state, id, 'launched', today);
    const f = finishFor(x);
    f.close = close; if (later) f.later = later; else delete f.later; f.closedOn = today;
    x.archived = true;
    const ref = 'progress:' + id;
    delete n.items[ref];
    if (n.timer && n.timer.ref === ref) delete n.timer;
    if (!isPriv(ref)) logOut(n, ref, 0, 'app', 'closed', o.stamp);
    pts += award(n, POINTS.launched, today, true);
    tidy(state); trim(n);
    return pts;
  }
  // Launched and closed-out projects, newest first.
  function trophies(state) {
    return listOf(state, 'progress').filter((x) => x.stage === 'launched' && x.finish && x.finish.closedOn)
      .map((x) => ({ id: x.id, name: x.name, kind: x.kind, on: x.finish.closedOn, close: x.finish.close || '', later: x.finish.later || '' }))
      .sort((a, b) => b.on.localeCompare(a.on) || a.name.localeCompare(b.name));
  }
  const laterList = (state) => trophies(state).filter((t) => t.later);

  // ---- points and the weekly streak ----
  // A stage moved forward to one the item has never reached earns stage points once (moving back and forth earns nothing).
  function onStage(state, x, to, today) {
    if (!x || !L.progress) return 0;
    const S = L.progress.STAGES, i = S.indexOf(to);
    if (i <= S.indexOf(x.stage)) return 0;
    if ((x.history || []).some((h) => S.indexOf(h.stage) >= i)) return 0;
    const n = begin(state, today);
    return award(n, to === 'launched' ? 0 : POINTS.stage, day(today), false);
  }
  // Points always count; a week counts toward the streak when it has a work session or a follow-up done (active = true).
  function award(n, pts, today, active) {
    if (!n.game) n.game = defaultState().game;
    const g = n.game, game = !(n.settings && n.settings.game === false);
    if (game) g.points = Math.min(1e9, g.points + pts);
    if (active) markWeek(g, weekStart(today));
    return game ? pts : 0;
  }
  // Marks a week active. A gap of up to `tokens` weeks before it is covered by repair tokens, without asking; a longer gap simply
  // starts a new streak (nothing records or shows the break). One token is earned for every 4 weeks in a row, up to 2 held.
  function markWeek(g, wk) {
    if (g.weeks.includes(wk)) return;
    const all = new Set(g.weeks.concat(g.covered)), prior = [...all].filter((w) => w < wk).sort().pop();
    if (prior) {
      const gap = Math.round(daysBetween(wk, prior) / 7) - 1;
      if (gap > 0 && gap <= g.tokens) { for (let k = 1; k <= gap; k++) g.covered.push(addDays(prior, 7 * k)); g.tokens -= gap; }
    }
    g.weeks.push(wk);
    g.weeks = [...new Set(g.weeks)].sort().slice(-WEEKS_CAP);
    g.covered = [...new Set(g.covered)].sort().slice(-WEEKS_CAP);
    const run = streakFrom(g, wk);
    if (run > 0 && run % TOKEN_EVERY === 0) g.tokens = Math.min(TOKENS_MAX, g.tokens + 1);
  }
  function streakFrom(g, wk) {
    const all = new Set(g.weeks.concat(g.covered));
    let n = 0, w = wk;
    while (all.has(w)) { n++; w = addDays(w, -7); }
    return n;
  }
  // { points, streak, tokens, thisWeek }. The streak counts back from this week, or from last week when this week has nothing yet, so a
  // week in progress never reads as a break.
  function gameOf(state, today) {
    const g = stateOf(state).game || defaultState().game, wk = weekStart(day(today)), thisWeek = g.weeks.includes(wk);
    return { points: g.points, streak: streakFrom(g, thisWeek ? wk : addDays(wk, -7)), tokens: g.tokens, thisWeek, on: settingsOf(state).game !== false };
  }
  // Counts for the AI helper and the weekly review: numbers only, never a name or a line of text.
  function counts(state, now) {
    const n = stateOf(state), date = nowOf(now).date, wk = weekStart(date), c = candidates(state, now);
    const inWk = (d) => d >= wk && d <= addDays(wk, 6);
    return { due: c.length, decisions: c.filter((x) => x.level >= MAX_LEVEL).length, parked: parked(state, now).length,
      sessionsWeek: (n.sessions || []).filter((s) => inWk(s.on)).length, minutesWeek: (n.sessions || []).filter((s) => inWk(s.on)).reduce((a, s) => a + s.min, 0),
      startsWeek: (n.log || []).filter((e) => e.out === 'started' && inWk(String(e.at).slice(0, 10))).length };
  }

  // ---- settings ----
  // input: { on, game, badge, quietFrom, quietTo, windows: { mon: ['HH:MM'] ... }, phone: { perDay, text, step } } (any subset).
  function setSettings(state, input) {
    const n = own(state), cur = n.settings || defaultSettings(), i = isObj(input) ? input : {};
    const next = JSON.parse(JSON.stringify(cur));
    for (const k of ['on', 'game', 'badge', 'learn']) if (i[k] !== undefined) next[k] = !!i[k];
    if (i.focusLink !== undefined) {
      const u = linkOf(i.focusLink);
      if (u === null) fail('The co-working room link must start with https:// and have no spaces, user name or password (up to ' + FOCUS_LINK_MAX + ' characters).');
      next.focusLink = u;
    }
    for (const k of ['quietFrom', 'quietTo']) if (i[k] !== undefined) { if (typeof i[k] !== 'string' || !HM_RE.test(i[k])) fail('Enter quiet hours as HH:MM.'); next[k] = i[k]; }
    if (i.windows !== undefined) {
      if (!isObj(i.windows)) fail('Windows must be a list of times per day.');
      for (const d of DAYS) if (i.windows[d] !== undefined) {
        const xs = Array.isArray(i.windows[d]) ? i.windows[d] : String(i.windows[d]).split(/[,\s]+/);
        const ts = [...new Set(xs.map((t) => String(t).trim()).filter(Boolean))].sort();
        if (ts.length > WINDOWS_PER_DAY) fail('Up to ' + WINDOWS_PER_DAY + ' windows a day.');
        for (const t of ts) if (!HM_RE.test(t)) fail('Enter each window as HH:MM, for example 07:15.');
        next.windows[d] = ts;
      }
    }
    if (isObj(i.phone)) {
      if (i.phone.perDay !== undefined) { const v = Number(i.phone.perDay); if (!Number.isInteger(v) || v < 1 || v > WINDOWS_PER_DAY) fail('Phone alerts a day: 1 to ' + WINDOWS_PER_DAY + '.'); next.phone.perDay = v; }
      if (i.phone.text !== undefined) { if (!TEXT_CAPS.includes(i.phone.text)) fail('Pick how much the phone shows.'); next.phone.text = i.phone.text; }
      if (i.phone.step !== undefined) next.phone.step = !!i.phone.step;
      if (i.phone.on !== undefined) next.phone.on = !!i.phone.on;
    }
    for (const d of DAYS) for (const t of next.windows[d]) if (quiet(next, hm(t))) fail('The ' + t + ' window on ' + DAY_NAME[d] + ' falls in your quiet hours.');
    n.settings = next;
    return next;
  }
  const DAY_NAME = Object.freeze({ mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' });
  function quiet(st, min) {
    const a = hm(st.quietFrom || '23:00'), b = hm(st.quietTo || '06:00');
    if (a === b) return false;
    return a < b ? min >= a && min < b : min >= a || min < b;
  }

  // ---- the phone outbox (Release B) ----
  // The next sends for up to 7 days, worked out now from dates alone (as if nothing is done in between): the windows of each day outside
  // quiet hours, plus an if-then plan time, at most perDay a day and one per item a day, up to 20 in all. Each entry holds the text the
  // phone shows (capped by the owner's setting), the first step when the owner allows it, and the item's id; never a private item.
  // A follow-up that only asks for a date stays in the app.
  // v2.7.0 due-date alerts: on any day where a date alerts (reminders.js), the first free window carries one alert for all of them
  // (ref 'due:day', due: true) and counts toward the day's cap. That works even with nudges off.
  function outbox(state, now0, opts) {
    const now = nowOf(now0), st = settingsOf(state), out = [];
    const dueOn = !!L.reminders && !(st.due && st.due.on === false);
    // v2.8.0: with learning on, nudges skip a resting alert time (a day keeps its best time if all would rest) and take the best times
    // first. The dates line and the checks line keep their times.
    const learn = st.learn !== false, stats = statsOf(stateOf(state)), tm = new Map(learn ? timeStats(state, now).map((x) => [x.slot, x]) : []);
    const scoreOf = (x) => (tm.get(x.min) ? tm.get(x.min).score : 0.5);
    if (st.on === false && !dueOn) return out;
    // "Never the name" keeps every alert to a general line, so it hides the owner's first step too.
    const per = st.phone && st.phone.perDay ? st.phone.perDay : WINDOWS_PER_DAY, step = !(st.phone && (st.phone.step === false || st.phone.text === 'generic'));
    for (let k = 0; k < OUTBOX_DAYS && out.length < OUTBOX_CAP; k++) {
      const date = addDays(now.date, k), used = new Set(), slots = [];
      for (const t of (st.windows || DEFAULT_WINDOWS)[DAYS[dow(date)]] || []) slots.push({ min: hm(t), cue: false });
      for (const p of listOf(state, 'progress')) {
        const pa = p.planAt ? AT_RE.exec(p.planAt) : null;
        if (pa && pa[1] === date && !p.archived && p.stage !== 'launched') slots.push({ min: hm(pa[2]), cue: true, ref: 'progress:' + p.id });
      }
      slots.sort((a, b) => (b.cue - a.cue) || a.min - b.min);
      if (learn && tm.size) {
        const usable = slots.filter((x) => !x.cue && !quiet(st, x.min) && !(k === 0 && x.min <= now.min));
        const resting = (x) => { const t = tm.get(x.min); return !!t && !!t.restUntil && date < t.restUntil; };
        const fresh = usable.filter((x) => !resting(x));
        const keep = fresh.length ? null : usable.slice().sort((a, b) => scoreOf(b) - scoreOf(a) || a.min - b.min)[0];
        for (const x of usable) if (x !== keep && resting(x)) x.rest = true;
        slots.sort((a, b) => (b.cue - a.cue) || scoreOf(b) - scoreOf(a) || a.min - b.min);
      }
      let sent = 0;
      if (dueOn) {
        const sl = slots.filter((x) => !x.cue && !quiet(st, x.min) && !(k === 0 && x.min <= now.min)).sort((a, b) => a.min - b.min)[0];
        const dg = sl && out.length < OUTBOX_CAP ? L.reminders.digest(state, date, st.phone && st.phone.text, opts) : null;
        if (dg) { sl.used = true; sent++; out.push({ at: localMs(date, sl.min), ref: 'due:day', due: true, level: 0, title: dg.title, body: dg.body, step: '', min: DEFAULT_MIN, count: dg.count }); }
      }
      if (st.on !== false) for (const sl of slots) {
        if (sl.used || sl.rest) continue;
        if (sent >= per || out.length >= OUTBOX_CAP) break;
        if (quiet(st, sl.min) || (k === 0 && sl.min <= now.min)) continue;
        const cs = candidates(state, { date, min: sl.min }).filter((c) => !c.ask && !used.has(c.ref) && (!sl.cue || c.ref === sl.ref));
        const c = cs[0];
        if (!c) continue;
        used.add(c.ref); sent++; sl.used = true;
        const t = phoneText(c, st, date, stats);
        out.push({ at: localMs(date, sl.min), ref: c.ref, level: c.level, title: t.title, body: t.body, step: step && c.step ? c.step : '', min: DEFAULT_MIN, w: t.w, slot: sl.min });
      }
      // Daily checks left: one line at the last window from 5 pm that no nudge took.
      if (dueOn) {
        const ev = slots.filter((x) => !x.cue && !x.used && x.min >= L.reminders.EVENING && !quiet(st, x.min) && !(k === 0 && x.min <= now.min)).sort((a, b) => b.min - a.min)[0];
        const ck = ev && sent < per && out.length < OUTBOX_CAP ? L.reminders.checksLine(state, date, st.phone && st.phone.text) : null;
        if (ck) { ev.used = true; sent++; out.push({ at: localMs(date, ev.min), ref: 'due:checks', due: true, level: 0, title: ck.title, body: ck.body, step: '', min: DEFAULT_MIN, count: ck.count }); }
      }
    }
    return out.sort((a, b) => a.at - b.at);
  }
  // A phone tap or a shown push read from the inbox on unlock: { type: 'shown' | 'start' | 'snooze' | 'session', ref, at (ms), min?, level? }.
  // Each is applied only when its item is still in the main state; anything else is skipped. Returns how many were applied.
  function ingest(state, events, opts) {
    const o = opts || {}, today = day(o.today);
    let k = 0;
    if (!Array.isArray(events)) return 0;
    const n = begin(state, today);
    for (const e of events.slice(0, 200)) {
      if (!isObj(e) || typeof e.ref !== 'string' || !REF_RE.test(e.ref) || !recordOf(state, e.ref) || isPriv(e.ref)) continue;
      const at = typeof e.at === 'number' && isFinite(e.at) ? e.at : Date.now(), stamp = new Date(at).toISOString(), on = nowLocal(new Date(at)).date, lvl = Number.isInteger(e.level) ? e.level : 0;
      if (on > today) continue;
      if (e.type === 'shown') {
        const s = logOut(n, e.ref, lvl, 'phone', 'sent', stamp, { w: e.w, slot: e.slot });
        if (learnOn(n)) bumpLine(n, s.w, 1, 0, on);
        // LifeOS was open when the alert came: an action already logged within 3 hours after it answers it.
        if (n.log.some((x) => x !== s && x.ref === e.ref && ACTED.includes(x.out) && Date.parse(x.at) >= at && Date.parse(x.at) - at <= REPLY_MS)) { s.r = true; if (learnOn(n)) bumpLine(n, s.w, 0, 1, on); }
        k++;
      }
      else if (e.type === 'snooze') { rec(n, e.ref).snooze = maxDate(rec(n, e.ref).snooze, addDays(on, 1)); logOut(n, e.ref, lvl, 'phone', 'snoozed', stamp, { date: on }); k++; }
      else if (e.type === 'start') { touch(n, e.ref, on); logOut(n, e.ref, lvl, 'phone', 'started', stamp, { date: on }); k++; }
      else if (e.type === 'session') {
        const min = Number.isInteger(e.min) && e.min >= 1 && e.min <= SESSION_MAX ? e.min : DEFAULT_MIN;
        n.sessions.push({ ref: e.ref, on, min }); touch(n, e.ref, on); award(n, POINTS.session, on, true); k++;
      }
    }
    tidy(state); trim(n);
    return k;
  }

  // ---- calendar alarms (the stopgap until phone alerts are set up) ----
  // One timed event per due or soon-due item, at the first window of its day, for the calendar export. Generic titles; real names
  // only when the owner ticks real titles in the export.
  function alarms(state, now0) {
    const now = nowOf(now0), st = settingsOf(state), out = [], seen = new Set();
    if (st.on === false) return out;
    for (let k = 0; k < 14; k++) {
      const date = addDays(now.date, k), ws = ((st.windows || DEFAULT_WINDOWS)[DAYS[dow(date)]] || []).map(hm).filter((m) => !quiet(st, m) && (k > 0 || m > now.min));
      if (!ws.length) continue;
      for (const c of candidates(state, { date, min: ws[0] })) {
        if (seen.has(c.ref) || c.ask) continue;
        seen.add(c.ref);
        out.push({ ref: c.ref, date, time: hmOf(ws[0]), name: c.name });
      }
    }
    return out;
  }

  L.nudges = {
    LEVEL_DAYS, MAX_LEVEL, SOCIAL_MAX, START_DAYS, COMEBACK_DAYS, PARK_DAYS, ITEMS_CAP, SESSIONS_CAP, LOG_CAP, FIRST_STEP_MAX, CUE_MAX, LEFT_OFF_MAX, NICK_MAX, CHECK_MAX, CHECKS_CAP, CLOSE_MAX, LATER_MAX,
    SESSION_MAX, MINUTES, DEFAULT_MIN, OUTBOX_CAP, POINTS, PHASES, OUTS, TEXT_CAPS, DAYS, DAY_NAME, FINISH_DEFAULTS, FINISH_STAGES, BANK, PHONE, BANNED, REF_RE, DEFAULT_WINDOWS, PLAN_FIELDS,
    defaultState, defaultSettings, clean, cleanPlan, cleanSettings, hasPlan, stateOf, settingsOf, nowLocal, addWorkdays, quiet,
    candidates, top, decisions, parked, levelFor, lineFor, phoneText, followUpLine, recordOf, finishOf, checksOf, trophies, laterList, gameOf, counts,
    startOnce, start, stop, timerOf, cancelTimer, snooze, setDate, park, unpark, shrink, drop, done, followedUp, setPlan, toggleCheck, setChecks, resetChecks, closeOut, onStage,
    setSettings, outbox, ingest, alarms, tidy, needsTidy, isPriv,
    ACTED, LEARN_DAYS, REPLY_MS, REST_AFTER, REST_DAYS, LINE_REST, LINE_KEEP, LINE_BACK_DAYS, FOCUS_LINK_MAX, keyOf, linesOf, pick, linkOf, seen, needsSeen, timeStats, learning, resetLearning,
  };
})();
