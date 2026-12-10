(function () {
  'use strict';
  // v2.6.0: project progress. Each project (an app, a website or anything else) sits on one of seven stages, from Idea to Launched, and
  // the Progress screen draws a meter from the first stage to the last with the project's place on it. The owner adds, edits and moves
  // projects by hand. A progress update (a short code or a .json file written outside LifeOS, for example by a daily routine) is only
  // ever a proposal: plan() lists what it would add or change, and apply() writes only what the owner ticked. Nothing is fetched and
  // nothing applies by itself. A project that an update leaves out stays exactly as it is; an update never removes a project.
  // The owner's own notes on a project are never touched by an update. A stage move the owner said no to is held, so the same update
  // does not ask again; a new project the owner said no to is skipped by its key until the owner clears the skips.
  const L = (globalThis.LifeOS = globalThis.LifeOS || {});
  const V = () => L.validate, M = () => L.metrics;
  const STAGES = Object.freeze(['idea', 'spec', 'building', 'built', 'test', 'fixes', 'launched']);
  const STAGE_LABEL = Object.freeze({ idea: 'Idea', spec: 'Spec', building: 'Building', built: 'Built', test: 'Your test', fixes: 'Fixes', launched: 'Launched' });
  const KINDS = Object.freeze(['app', 'website', 'other']);
  const KIND_LABEL = Object.freeze({ app: 'App', website: 'Website', other: 'Other' });
  const WAITING = Object.freeze(['none', 'you', 'claude', 'someone']);
  const WAITING_LABEL = Object.freeze({ none: 'Nothing', you: 'You', claude: 'Claude', someone: 'Someone else' });
  const BY = Object.freeze(['you', 'update']);
  const ITEM_CAP = 200, HISTORY_CAP = 40, DECLINED_CAP = 200, NAME_MAX = 100, NEXT_MAX = 200, STATUS_MAX = 300, NOTES_MAX = 2000;
  const KEY_RE = /^[a-z0-9][a-z0-9._-]{0,59}$/;
  const PREFIX = 'LIFEOS-PROGRESS-1:';
  const TEXT_IN_MAX = 200000, JSON_MAX = 512000;
  const SECRET_MESSAGE = 'That looks like an ID number or a card number. Do not enter ID numbers, account numbers or passwords here.';
  const fail = (m) => { throw new Error(m); };
  const isDate = (s) => M().isDate(s);
  const given = (v) => v !== undefined && v !== null && v !== '';
  const norm = (s) => V().strip(String(s == null ? '' : s)).replace(/\s+/g, ' ').trim().toLowerCase();
  const list = (state) => (state && Array.isArray(state.progress) ? state.progress : []);
  const stageIndex = (stage) => STAGES.indexOf(stage);

  // ---- stored records (store.validateState calls these; messages are "Invalid data: ...") ----
  const CTRL = /[\u0000-\u001f\u007f]+/g;
  const TXT = (v, max, name) => V().str(V().strip(v === undefined || v === null ? '' : String(v)).replace(CTRL, ' ').replace(/\s+/g, ' ').trim(), max, name, true);
  const NOTE = (v, max, name) => V().str(V().strip(v === undefined || v === null ? '' : String(v)).trim(), max, name, true);
  function cleanHistory(h) {
    if (h === undefined) return [];
    return V().arr(h, HISTORY_CAP, 'progress history').map((x) => {
      if (!V().isObj(x)) V().fail('progress history step');
      return { stage: V().oneOf(x.stage, STAGES, 'progress history stage'), on: V().date(x.on, 'progress history date'), by: V().oneOf(x.by, BY, 'progress history by') };
    });
  }
  function cleanItems(items) {
    if (items === undefined) return [];
    const ids = new Set(), keys = new Set();
    return V().arr(items, ITEM_CAP, 'projects in progress').map((x) => {
      if (!V().isObj(x)) V().fail('progress project');
      const id = V().str(x.id, 100, 'progress project id');
      if (ids.has(id)) V().fail('duplicate progress project id');
      ids.add(id);
      const o = {
        id, name: V().str(V().strip(String(x.name === undefined ? '' : x.name)).replace(/\s+/g, ' ').trim(), NAME_MAX, 'progress project name'),
        kind: V().oneOf(x.kind, KINDS, 'progress project kind'), stage: V().oneOf(x.stage, STAGES, 'progress project stage'),
        since: V().date(x.since, 'progress project stage date'), next: TXT(x.next, NEXT_MAX, 'progress next step'),
        waitingOn: V().oneOf(x.waitingOn === undefined ? 'none' : x.waitingOn, WAITING, 'progress waiting on'),
        status: TXT(x.status, STATUS_MAX, 'progress status'), notes: NOTE(x.notes, NOTES_MAX, 'progress notes'),
        archived: V().bool(x.archived, 'progress archived', false), history: cleanHistory(x.history),
        createdOn: V().date(x.createdOn, 'progress created date'),
      };
      // A key links the project to an update. Two projects never share one: a repeat (possible only in a merged view or a hand-edited
      // copy) keeps the project and drops its key, so the next update can link it again or offer it as new.
      if (x.key !== undefined) {
        if (typeof x.key !== 'string' || !KEY_RE.test(x.key)) V().fail('progress project key');
        if (!keys.has(x.key)) { keys.add(x.key); o.key = x.key; }
      }
      if (x.checkedOn !== undefined) o.checkedOn = V().date(x.checkedOn, 'progress checked date');
      if (x.held !== undefined) {
        if (!V().isObj(x.held)) V().fail('progress held move');
        o.held = { stage: V().oneOf(x.held.stage, STAGES, 'progress held stage'), on: V().date(x.held.on, 'progress held date') };
      }
      // v2.7.0: the nudge fields (first step, if-then plan, leave-off note, nickname, Finish line). They move with the project.
      L.nudges.cleanPlan(x, o);
      return o;
    });
  }
  const defaultSettings = () => ({ declined: [], updateOn: '', appliedOn: '' });
  function cleanSettings(x) {
    if (x === undefined || x === null) return defaultSettings();
    if (!V().isObj(x)) V().fail('progress settings');
    const seen = new Set(), declined = [];
    for (const k of V().arr(x.declined === undefined ? [] : x.declined, DECLINED_CAP, 'skipped progress projects')) {
      if (typeof k !== 'string' || !KEY_RE.test(k)) V().fail('skipped progress project');
      if (!seen.has(k)) { seen.add(k); declined.push(k); }
    }
    const d = (v, name) => (v === undefined || v === '' ? '' : V().date(v, name));
    return { declined, updateOn: d(x.updateOn, 'progress update date'), appliedOn: d(x.appliedOn, 'progress applied date') };
  }
  const settingsOf = (state) => (state && state.settings && state.settings.progress) || defaultSettings();

  // ---- reading ----
  const active = (state) => list(state).filter((x) => !x.archived);
  // Waiting on the owner first, then the furthest along, then by name.
  function sorted(items) {
    return items.slice().sort((a, b) => ((b.waitingOn === 'you') - (a.waitingOn === 'you')) || (stageIndex(b.stage) - stageIndex(a.stage)) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }
  function summary(state) {
    const xs = active(state), byStage = {};
    for (const s of STAGES) byStage[s] = 0;
    for (const x of xs) byStage[x.stage]++;
    const ps = settingsOf(state);
    return { total: xs.length, launched: byStage.launched, inProgress: xs.length - byStage.launched - byStage.idea, needsYou: xs.filter((x) => x.waitingOn === 'you').length, byStage, updateOn: ps.updateOn, appliedOn: ps.appliedOn };
  }
  const find = (state, id) => list(state).find((x) => x.id === id) || null;

  // ---- writes by the owner (each is called inside a commit) ----
  function text(v, max, name, req, keepLines) {
    const s0 = V().strip(String(v == null ? '' : v));
    const s = keepLines ? s0.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim() : s0.replace(CTRL, ' ').replace(/\s+/g, ' ').trim();
    if (req && !s) fail('Enter the ' + name + '.');
    if (s.length > max) fail('The ' + name + ' can be up to ' + max + ' characters.');
    if (L.admin && L.admin.looksSecret(s)) fail(SECRET_MESSAGE);
    return s;
  }
  function pick(v, allowed, name, dflt) {
    if (!given(v)) { if (dflt !== undefined) return dflt; fail('Pick a ' + name + '.'); }
    if (!allowed.includes(v)) fail('Pick a ' + name + ' from the list.');
    return v;
  }
  function day(today) { return isDate(today) ? today : M().todayISO(); }
  function sameName(state, name, exceptId) { const n = norm(name); return list(state).some((x) => x.id !== exceptId && norm(x.name) === n); }
  // input: { name, kind, stage, next, waitingOn, status, notes }
  function add(state, input, today) {
    if (!input || typeof input !== 'object') fail('Project must be an object');
    if (list(state).length >= ITEM_CAP) fail('You can keep up to ' + ITEM_CAP + ' projects here. Delete one you no longer need.');
    const t = day(today), name = text(input.name, NAME_MAX, 'project name', true);
    if (sameName(state, name)) fail('A project with this name is already here.');
    const stage = pick(input.stage, STAGES, 'stage', 'idea');
    const item = {
      id: L.store.newId(), name, kind: pick(input.kind, KINDS, 'kind', 'app'), stage, since: t,
      next: text(input.next, NEXT_MAX, 'next step'), waitingOn: pick(input.waitingOn, WAITING, 'who it waits on', 'none'),
      status: text(input.status, STATUS_MAX, 'where it stands'), notes: text(input.notes, NOTES_MAX, 'notes', false, true),
      archived: false, history: [{ stage, on: t, by: 'you' }], createdOn: t,
    };
    state.progress = list(state).concat([item]);
    return item;
  }
  function edit(state, id, input, today) {
    const item = find(state, id);
    if (!item) fail('Project not found.');
    const name = text(input.name, NAME_MAX, 'project name', true);
    if (norm(name) !== norm(item.name) && sameName(state, name, id)) fail('A project with this name is already here.');
    const f = {
      name, kind: pick(input.kind, KINDS, 'kind'), next: text(input.next, NEXT_MAX, 'next step'),
      waitingOn: pick(input.waitingOn, WAITING, 'who it waits on'), status: text(input.status, STATUS_MAX, 'where it stands'), notes: text(input.notes, NOTES_MAX, 'notes', false, true),
    };
    Object.assign(item, f);
    if (given(input.stage) && input.stage !== item.stage) setStage(state, id, input.stage, today);
    return item;
  }
  function pushHistory(item, stage, on, by) {
    item.history = (item.history || []).concat([{ stage, on, by }]);
    if (item.history.length > HISTORY_CAP) item.history = item.history.slice(item.history.length - HISTORY_CAP);
  }
  function setStage(state, id, stage, today, by) {
    const item = find(state, id);
    if (!item) fail('Project not found.');
    if (!STAGES.includes(stage)) fail('Pick a stage from the list.');
    if (stage === item.stage) return item;
    const t = day(today);
    // v2.7.0: a move forward by the owner to a stage the project never reached earns nudge points once (an update's moves earn none).
    if (L.nudges && by !== 'update') L.nudges.onStage(state, item, stage, t);
    item.stage = stage; item.since = t;
    pushHistory(item, stage, t, by === 'update' ? 'update' : 'you');
    // The owner moved it by hand: a move they held back earlier no longer stands in the way of the next update.
    delete item.held;
    return item;
  }
  function step(state, id, dir, today) {
    const item = find(state, id);
    if (!item) fail('Project not found.');
    const i = stageIndex(item.stage) + (dir < 0 ? -1 : 1);
    if (i < 0 || i >= STAGES.length) return item;
    return setStage(state, id, STAGES[i], today);
  }
  function setArchived(state, id, flag) {
    const item = find(state, id);
    if (!item) fail('Project not found.');
    item.archived = !!flag;
    return item;
  }
  function remove(state, id) {
    if (!find(state, id)) fail('Project not found.');
    state.progress = list(state).filter((x) => x.id !== id);
  }
  function clearSkips(state) {
    const ps = settingsOf(state);
    state.settings.progress = { declined: [], updateOn: ps.updateOn, appliedOn: ps.appliedOn };
  }

  // ---- progress updates: reading the code or the file ----
  // An update is { v: 1, on: 'YYYY-MM-DD', projects: [{ key, name, kind, stage, next?, waitingOn?, status? }] }, shared either as JSON or
  // as PREFIX followed by the JSON compressed (deflate-raw) and written in base64url, so it fits in one line of a message.
  function cleanUpdate(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) fail('This is not a progress update.');
    if (o.v !== 1) fail('This progress update is from a newer version of Dashboard.');
    if (!isDate(o.on)) fail('The progress update has no valid date.');
    if (!Array.isArray(o.projects)) fail('The progress update lists no projects.');
    if (o.projects.length > ITEM_CAP) fail('The progress update lists more than ' + ITEM_CAP + ' projects.');
    const seen = new Set();
    const projects = o.projects.map((p, i) => {
      const where = 'Project ' + (i + 1) + ' in the update';
      if (!p || typeof p !== 'object' || Array.isArray(p)) fail(where + ' is not readable.');
      if (typeof p.key !== 'string' || !KEY_RE.test(p.key)) fail(where + ' has no valid key.');
      if (seen.has(p.key)) fail('The progress update lists ' + p.key + ' twice.');
      seen.add(p.key);
      const t = (v, max, name, req) => {
        if (v !== undefined && v !== null && typeof v !== 'string') fail(where + ' has a ' + name + ' that is not text.');
        const s = V().strip(v || '').replace(CTRL, ' ').replace(/\s+/g, ' ').trim();
        if (req && !s) fail(where + ' has no ' + name + '.');
        if (s.length > max) fail(where + ' has a ' + name + ' longer than ' + max + ' characters.');
        if (L.admin && L.admin.looksSecret(s)) fail(where + ' holds what looks like an ID number or a card number, so the update was not read.');
        return s;
      };
      const name = t(p.name, NAME_MAX, 'name', true);
      if (!KINDS.includes(p.kind)) fail(where + ' (' + name + ') has an unknown kind.');
      if (!STAGES.includes(p.stage)) fail(where + ' (' + name + ') has an unknown stage.');
      // next, waitingOn and status are optional: one the update leaves out (or sends as null) stays as it is on the project, and is
      // empty on a new one.
      const out = { key: p.key, name, kind: p.kind, stage: p.stage };
      // An empty text ("") clears it, and an empty waitingOn means nobody.
      const has = (v) => v !== undefined && v !== null;
      if (has(p.next)) out.next = t(p.next, NEXT_MAX, 'next step');
      if (has(p.waitingOn)) {
        const w = p.waitingOn === '' ? 'none' : p.waitingOn;
        if (!WAITING.includes(w)) fail(where + ' (' + name + ') says it waits on someone the update cannot name.');
        out.waitingOn = w;
      }
      if (has(p.status)) out.status = t(p.status, STATUS_MAX, 'status');
      return out;
    });
    return { v: 1, on: o.on, projects };
  }
  const B64U = /^[A-Za-z0-9_-]+$/;
  function fromB64u(s) {
    if (!B64U.test(s)) fail('The progress code is not complete. Copy the whole line and try again.');
    const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
    const out = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
    return out;
  }
  function toB64u(bytes) {
    let b = '';
    for (let i = 0; i < bytes.length; i += 0x8000) b += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  async function pipe(bytes, stream, max) {
    const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader(), parts = [];
    let n = 0;
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      n += r.value.length;
      if (n > max) { try { await reader.cancel(); } catch (e) { /* ignore */ } fail('The progress update is too large.'); }
      parts.push(r.value);
    }
    const out = new Uint8Array(n);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
  }
  function stream(kind, fmt) {
    const C = kind === 'in' ? globalThis.DecompressionStream : globalThis.CompressionStream;
    let x = null;
    try { if (typeof C === 'function') x = new C(fmt); } catch (e) { x = null; }
    if (!x) fail(kind === 'in' ? 'This browser cannot read progress codes. Import the update as a .json file instead.' : 'This browser cannot write progress codes.');
    return x;
  }
  async function fromCode(code) {
    const c = code.replace(/=+$/, '');
    const st = stream('in', 'deflate-raw');
    let bytes;
    try { bytes = await pipe(fromB64u(c), st, JSON_MAX); } catch (e) {
      if (/too large|not complete/.test(e.message)) throw e;
      fail('The progress code is damaged. Copy the whole line and try again.');
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
  function parse(json) {
    if (json.length > JSON_MAX) fail('The progress update is too large.');
    let o;
    try { o = JSON.parse(json); } catch (e) { fail('The progress update could not be read.'); }
    return cleanUpdate(o);
  }
  // Text pasted or read from a file to a clean update. The code may sit inside a longer message, and the prefix may also appear in
  // words before it (as in "the line that starts with LIFEOS-PROGRESS-1:"): each place it appears is tried in turn and the first
  // that reads is used. When none reads, the reason given is the one for the longest candidate, which is most likely the real code.
  // Plain JSON (a .json file) may be up to JSON_MAX characters; text holding a code up to TEXT_IN_MAX.
  async function decode(input) {
    const s = String(input == null ? '' : input);
    if (!s.trim()) fail('Paste the progress code first.');
    if (s.indexOf(PREFIX) < 0) {
      const json = s.trim();
      if (json.charAt(0) !== '{') fail('This is not a progress code. It starts with ' + PREFIX);
      return parse(json);
    }
    if (s.length > TEXT_IN_MAX) fail('The progress update is too large.');
    const tries = [];
    for (let at = s.indexOf(PREFIX); at >= 0; at = s.indexOf(PREFIX, at + PREFIX.length)) {
      const code = s.slice(at + PREFIX.length).split(/\s/).filter(Boolean)[0] || '';
      if (code && code.indexOf(PREFIX) < 0) tries.push(code);
    }
    if (!tries.length) fail('The progress code is not complete. Copy the whole line and try again.');
    let best = null;
    for (const code of tries) {
      try { return parse(await fromCode(code)); } catch (e) {
        if (!best || code.length > best.len) best = { len: code.length, err: e };
      }
    }
    throw best.err;
  }
  async function encode(update) {
    const u = cleanUpdate(update);
    const bytes = await pipe(new TextEncoder().encode(JSON.stringify(u)), stream('out', 'deflate-raw'), JSON_MAX);
    const code = PREFIX + toB64u(bytes);
    if (code.length > TEXT_IN_MAX) fail('The progress update is too large for one code. Share it as a .json file instead.');
    return code;
  }

  // ---- planning and applying an update ----
  // Which project an update entry means: the one with its key, else one without a key and the same name.
  function matchOf(items, u, taken) {
    return items.find((x) => x.key === u.key) || items.find((x) => !x.key && !taken.has(x.id) && norm(x.name) === norm(u.name)) || null;
  }
  const nextDay = (iso) => new Date(Date.parse(iso + 'T00:00:00Z') + 864e5).toISOString().slice(0, 10);
  // What the update would do, without changing anything. With today given, an update dated after tomorrow is refused, so a mistyped
  // year can never become the last update date that every later update is compared with.
  function plan(state, update, today) {
    const u = cleanUpdate(update), items = list(state), declined = new Set(settingsOf(state).declined), taken = new Set();
    if (isDate(today) && u.on > nextDay(today)) fail('This progress update is dated ' + u.on + ', which is after today. Check the date it was written.');
    const out = { on: u.on, older: !!(settingsOf(state).updateOn && u.on < settingsOf(state).updateOn), adds: [], moves: [], notes: [], skipped: [], held: [], clashes: [], archived: 0, unchanged: 0, notInUpdate: 0, full: false };
    const keys = new Set(u.projects.map((p) => p.key));
    // A new project whose name is already taken (by a project here, or by an earlier new one in this update) is left out and named,
    // so an update with a changed key never makes two projects of the same name.
    const names = new Set(items.map((x) => norm(x.name)));
    for (const p of u.projects) {
      const m = matchOf(items, p, taken);
      if (!m) {
        if (declined.has(p.key)) out.skipped.push({ key: p.key, name: p.name });
        else if (names.has(norm(p.name))) out.clashes.push({ key: p.key, name: p.name });
        else { out.adds.push(p); names.add(norm(p.name)); }
        continue;
      }
      taken.add(m.id);
      if (m.archived) { out.archived++; continue; }
      let changed = false;
      if (p.stage !== m.stage) {
        if (m.held && m.held.stage === p.stage) out.held.push({ id: m.id, name: m.name, to: p.stage });
        else out.moves.push({ id: m.id, key: p.key, name: m.name, from: m.stage, to: p.stage });
        changed = true;
      }
      // Only the fields the update sends: one it leaves out is never blanked.
      const was = { next: m.next || '', waitingOn: m.waitingOn || 'none', status: m.status || '' };
      const fields = ['next', 'waitingOn', 'status'].filter((k) => p[k] !== undefined && was[k] !== p[k]);
      if (fields.length) {
        const from = {}, to = {};
        for (const k of fields) { from[k] = was[k]; to[k] = p[k]; }
        out.notes.push({ id: m.id, key: p.key, name: m.name, fields, from, to });
        changed = true;
      }
      if (!changed) out.unchanged++;
    }
    out.notInUpdate = items.filter((x) => !x.archived && !taken.has(x.id) && !(x.key && keys.has(x.key))).length;
    out.full = items.length + out.adds.length > ITEM_CAP;
    return out;
  }
  // picks: { adds: [keys to add], moves: [project ids to move], notes: true to refresh next steps, waiting and status }. Everything the
  // update offered and the owner did not tick is remembered: an unticked stage move is held, an unticked new project is skipped.
  function apply(state, update, picks, today) {
    const u = cleanUpdate(update), t = day(today), p = plan(state, u, t), pk = picks || {};
    const addKeys = new Set(Array.isArray(pk.adds) ? pk.adds : []), moveIds = new Set(Array.isArray(pk.moves) ? pk.moves : []);
    const byKey = new Map(u.projects.map((x) => [x.key, x]));
    const adds = p.adds.filter((x) => addKeys.has(x.key));
    if (list(state).length + adds.length > ITEM_CAP) fail('You can keep up to ' + ITEM_CAP + ' projects here. Tick fewer new projects or delete one you no longer need.');
    const res = { added: 0, moved: 0, refreshed: 0, skipped: 0, held: 0 };
    // Link every matched project to the update's key and note when the update last saw it.
    const items = list(state), taken = new Set();
    for (const x of u.projects) {
      const m = matchOf(items, x, taken);
      if (!m) continue;
      taken.add(m.id);
      if (m.archived) continue;
      if (!m.key && !items.some((o) => o.key === x.key)) m.key = x.key;
      if (!m.checkedOn || m.checkedOn < u.on) m.checkedOn = u.on;
      if (m.held && m.held.stage !== x.stage) delete m.held;
    }
    for (const mv of p.moves) {
      const m = find(state, mv.id);
      if (moveIds.has(mv.id)) { setStage(state, mv.id, mv.to, t, 'update'); res.moved++; } else { m.held = { stage: mv.to, on: t }; res.held++; }
    }
    if (pk.notes === true) for (const n of p.notes) {
      const m = find(state, n.id), x = byKey.get(n.key);
      for (const k of n.fields) m[k] = x[k];
      res.refreshed++;
    }
    const ps = settingsOf(state), declined = ps.declined.slice();
    for (const x of p.adds) {
      if (!addKeys.has(x.key)) { if (!declined.includes(x.key)) declined.push(x.key); res.skipped++; continue; }
      state.progress = list(state).concat([{
        id: L.store.newId(), key: x.key, name: x.name, kind: x.kind, stage: x.stage, since: t, next: x.next || '', waitingOn: x.waitingOn || 'none', status: x.status || '',
        notes: '', archived: false, history: [{ stage: x.stage, on: t, by: 'update' }], checkedOn: u.on, createdOn: t,
      }]);
      res.added++;
    }
    state.settings.progress = {
      declined: declined.slice(Math.max(0, declined.length - DECLINED_CAP)),
      updateOn: ps.updateOn && ps.updateOn > u.on ? ps.updateOn : u.on, appliedOn: t,
    };
    return res;
  }

  L.progress = {
    STAGES, STAGE_LABEL, KINDS, KIND_LABEL, WAITING, WAITING_LABEL, ITEM_CAP, HISTORY_CAP, DECLINED_CAP, NAME_MAX, NEXT_MAX, STATUS_MAX, NOTES_MAX, PREFIX, KEY_RE,
    cleanItems, cleanSettings, defaultSettings, settingsOf, stageIndex, active, sorted, summary, find,
    add, edit, setStage, step, setArchived, remove, clearSkips, cleanUpdate, decode, encode, plan, apply,
  };
})();
