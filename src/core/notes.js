(function () {
  'use strict';
  // v2.5.0: notes, the first part of the second brain (SPEC.md "v2.5.0 addendum: Notes core").
  // Public notes live in their own encrypted record (IndexedDB key `notes`), not in the main vault, so a note save does not re-encrypt
  // the vault and a vault save does not re-encrypt the notes. The record is sealed with AES-GCM 256 under a random notes key; the keys
  // live in the main vault's encrypted state (`notesKeys`, newest first), so the passphrase, a passphrase change and recovery cover notes
  // with no extra step. Private notes live inside the private vault (inner `notes`, next to Wellbeing). The plaintext and the keys are
  // held in this module only while LifeOS is unlocked. Nothing here ever reaches the weekly digest, a prompt, the audit log, a
  // diagnostic, an error message, the console or a URL: errors carry fixed messages only.
  const L = (globalThis.LifeOS = globalThis.LifeOS || {});
  const REC = 'notes', KIND = 'lifeos-notes', AAD = 'lifeos-notes-v1:';
  const TYPES = Object.freeze(['note', 'capture', 'project', 'area', 'resource']);
  const TYPE_LABELS = Object.freeze({ note: 'Note', capture: 'Capture', project: 'Project', area: 'Area', resource: 'Resource' });
  const TITLE_MAX = 200, BODY_MAX = 200000, TAGS_MAX = 20, TAG_MAX = 40, PART_MAX = 60, DEPTH_MAX = 3, FOLDERS_MAX = 300;
  const NOTES_MAX = 10000, VERSIONS_MAX = 20, VERSION_GAP_MS = 10 * 60 * 1000, STORE_MAX = 30000000, TOMB_MAX = 20000, TOMB_DAYS = 730, KEYS_MAX = 8;
  const PRIV_NOTES_MAX = 1000, PRIV_CHARS_MAX = 4000000;
  const REMOTE_MAX = 64 * 1024 * 1024;
  const BIDI = /[؜​-‏‪-‮⁠-⁩﻿]/g;
  const CTRL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
  const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
  const ID_RE = /^[A-Za-z0-9-]{1,64}$/;
  const TAG_RE = /^[a-z0-9_-]{1,40}$/;
  const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
  const KID_RE = /^[0-9a-f]{16}$/;
  const BLOCKED = new Set(['__proto__', 'constructor', 'prototype']);
  const enc = new TextEncoder(), dec = new TextDecoder();
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const W = () => L._webcrypto;
  const sub = () => { const c = W(); if (!c || !c.subtle) throw new Error('WEBCRYPTO_UNAVAILABLE'); return c.subtle; };

  // Errors: a fixed message (shown to the owner as is) and a stable code. Nothing from a note, a file or a reply is ever copied in.
  function err(code, message) { const e = new Error(message); e.code = code; return e; }
  const invalid = (m) => err('NOTES_INVALID', 'Invalid note: ' + m);
  const UNREADABLE_FIRST = 'Your notes on this device could not be opened. A copy of them must be saved to a file before a backup\'s notes replace them, so nothing was replaced.';

  // ---------------------------------------------------------------- validation
  const strip = (s) => s.replace(BIDI, '');
  function cleanTitle(v) {
    if (typeof v !== 'string') throw invalid('the title must be text');
    const t = strip(v).replace(CTRL, '').replace(/[\r\n\t]+/g, ' ').trim();
    if (!t) throw invalid('a title is needed');
    if (t.length > TITLE_MAX) throw invalid('the title can have at most ' + TITLE_MAX + ' characters');
    return t;
  }
  function cleanBody(v) {
    if (v === undefined || v === null) return '';
    if (typeof v !== 'string') throw invalid('the text must be text');
    const b = strip(v).replace(CTRL, '').replace(/\r\n?/g, '\n');
    if (b.length > BODY_MAX) throw invalid('a note can have at most ' + BODY_MAX.toLocaleString('en-US') + ' characters');
    return b;
  }
  // '' or up to three parts joined by "/", each 1 to 60 characters. Spaces around the parts and empty parts are dropped.
  function cleanFolder(v) {
    if (v === undefined || v === null || v === '') return '';
    if (typeof v !== 'string' || v.length > 400) throw invalid('the folder is not valid');
    const parts = strip(v).replace(CTRL, '').split('/').map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (parts.length > DEPTH_MAX) throw invalid('a folder can be at most ' + DEPTH_MAX + ' levels deep');
    for (const p of parts) if (p.length > PART_MAX) throw invalid('each folder name can have at most ' + PART_MAX + ' characters');
    return parts.join('/');
  }
  // Tags: an array, or text with commas or spaces between tags. Lower case; a leading # is dropped.
  function cleanTags(v) {
    if (v === undefined || v === null || v === '') return [];
    let list;
    if (typeof v === 'string') { if (v.length > 2000) throw invalid('too many tags'); list = v.split(/[\s,]+/); }
    else if (Array.isArray(v)) { if (v.length > TAGS_MAX * 2) throw invalid('too many tags'); list = v; }
    else throw invalid('the tags are not valid');
    const out = [];
    for (const raw of list) {
      if (typeof raw !== 'string') throw invalid('the tags are not valid');
      const t = strip(raw).trim().replace(/^#+/, '').toLowerCase();
      if (!t) continue;
      if (!TAG_RE.test(t)) throw invalid('a tag can have 1 to ' + TAG_MAX + ' letters a to z, digits, "-" and "_"');
      if (!out.includes(t)) out.push(t);
    }
    if (out.length > TAGS_MAX) throw invalid('a note can have at most ' + TAGS_MAX + ' tags');
    return out;
  }
  const cleanIso = (v, name) => { if (typeof v !== 'string' || !ISO.test(v) || !isFinite(Date.parse(v))) throw invalid(name + ' is not a valid time'); return v; };
  function cleanVersions(list) {
    if (list === undefined) return [];
    if (!Array.isArray(list) || list.length > VERSIONS_MAX * 2) throw invalid('the history is not valid');
    const out = [];
    for (const x of list) {
      if (!isObj(x)) throw invalid('the history is not valid');
      out.push({ at: cleanIso(x.at, 'a version'), kept: cleanIso(x.kept === undefined ? x.at : x.kept, 'a version'), title: cleanTitle(x.title), body: cleanBody(x.body) });
    }
    out.sort((a, b) => (a.kept < b.kept ? 1 : a.kept > b.kept ? -1 : 0));
    return out.slice(0, VERSIONS_MAX);
  }
  // One note, rebuilt from its known fields only (anything else a copy carried is dropped).
  function cleanNote(x) {
    if (!isObj(x)) throw invalid('a note must be an object');
    if (typeof x.id !== 'string' || !ID_RE.test(x.id) || BLOCKED.has(x.id)) throw invalid('a note id is not valid');
    if (!TYPES.includes(x.type)) throw invalid('the type must be one of ' + TYPES.join(', '));
    const n = {
      id: x.id, title: cleanTitle(x.title), body: cleanBody(x.body), type: x.type, folder: cleanFolder(x.folder), tags: cleanTags(x.tags),
      pinned: x.pinned === true, archived: x.archived === true, createdAt: cleanIso(x.createdAt, 'the created time'), updatedAt: cleanIso(x.updatedAt, 'the changed time'),
      versions: cleanVersions(x.versions),
    };
    if (x.pinned !== undefined && typeof x.pinned !== 'boolean') throw invalid('pinned must be true or false');
    if (x.archived !== undefined && typeof x.archived !== 'boolean') throw invalid('archived must be true or false');
    return n;
  }
  function cleanList(list, max, what) {
    if (list === undefined) return [];
    if (!Array.isArray(list)) throw invalid(what + ' must be a list');
    if (list.length > max) throw invalid('at most ' + max.toLocaleString('en-US') + ' ' + what);
    const out = [], seen = new Set();
    for (const x of list) { const n = cleanNote(x); if (seen.has(n.id)) throw invalid('two notes share an id'); seen.add(n.id); out.push(n); }
    const folders = new Set(out.map((n) => n.folder).filter(Boolean));
    if (folders.size > FOLDERS_MAX) throw invalid('at most ' + FOLDERS_MAX + ' folders can be in use');
    return out;
  }
  function cleanTomb(list, ids) {
    if (list === undefined) return [];
    if (!Array.isArray(list) || list.length > TOMB_MAX * 2) throw invalid('the delete markers are not valid');
    const by = new Map();
    for (const t of list) {
      if (!isObj(t) || typeof t.id !== 'string' || !ID_RE.test(t.id) || BLOCKED.has(t.id)) throw invalid('a delete marker is not valid');
      const at = cleanIso(t.at, 'a delete marker');
      if (ids.has(t.id)) continue;
      if (!by.has(t.id) || by.get(t.id) < at) by.set(t.id, at);
    }
    return pruneTomb(Array.from(by, ([id, at]) => ({ id, at })));
  }
  function pruneTomb(list, nowMs) {
    const cut = (nowMs === undefined ? Date.now() : nowMs) - TOMB_DAYS * 86400000;
    const keep = list.filter((t) => Date.parse(t.at) >= cut);
    keep.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    return keep.slice(0, TOMB_MAX);
  }
  // The notes data: { schema: 1, notes, tomb }. Throws NOTES_INVALID; the size check covers the whole data with history.
  function cleanData(d) {
    if (!isObj(d)) throw invalid('the notes data must be an object');
    if (d.schema !== 1) throw invalid('unknown notes format');
    const notes = cleanList(d.notes, NOTES_MAX, 'notes');
    const out = { schema: 1, notes, tomb: cleanTomb(d.tomb, new Set(notes.map((n) => n.id))) };
    // Counted in UTF-8 bytes, so a sealed copy (base64 of these bytes) always stays under the 64 MB a record may have, whatever the script.
    const js = JSON.stringify(out);
    if (js.length > STORE_MAX || (js.length * 3 > STORE_MAX && enc.encode(js).length > STORE_MAX)) throw err('NOTES_FULL', 'Your notes would pass the notes size limit (30 MB with history). Nothing was saved. Delete or shorten old notes first.');
    return out;
  }
  // Private notes (inside the private vault): the same notes, a smaller cap, no delete markers (the private vault syncs with the main vault).
  function cleanPrivate(list) {
    const out = cleanList(list, PRIV_NOTES_MAX, 'private notes');
    if (JSON.stringify(out).length > PRIV_CHARS_MAX) throw err('NOTES_FULL', 'Your private notes would pass their size limit (4 million characters with history). Nothing was saved. Delete or shorten old private notes first.');
    return out;
  }
  // The keys list kept in the main state: base64 of 32 random bytes each, newest first, no repeats, at most KEYS_MAX.
  function cleanKeys(list) {
    if (list === undefined) return undefined;
    if (!Array.isArray(list) || !list.length || list.length > KEYS_MAX) throw new Error('Invalid data: notes keys');
    const out = [];
    for (const k of list) {
      if (typeof k !== 'string' || k.length !== 44 || !B64.test(k) || !k.endsWith('=')) throw new Error('Invalid data: notes keys');
      let raw;
      try { raw = atob(k); } catch (e) { throw new Error('Invalid data: notes keys'); }
      if (raw.length !== 32) throw new Error('Invalid data: notes keys');
      if (!out.includes(k)) out.push(k);
    }
    return out;
  }
  // A copy that replaces the main state (a download or a restore) keeps every notes key this device knew, after its own, so a notes
  // record sealed under any of them still opens. Newest first, at most KEYS_MAX.
  function mergeKeys(incoming, local) {
    const out = [];
    for (const k of (incoming || []).concat(local || [])) if (!out.includes(k)) out.push(k);
    if (!out.length) return undefined;
    if (out.length <= KEYS_MAX) return out;
    // Over the cap: the oldest keys go, but never the key each side uses now (its first), since a record sealed under it must stay readable.
    const keep = out.slice(0, KEYS_MAX), must = (local || [])[0];
    if (must && !keep.includes(must)) keep[KEYS_MAX - 1] = must;
    return keep;
  }

  // ---------------------------------------------------------------- crypto
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  function unb64(s, max) {
    if (typeof s !== 'string' || s.length > max || s.length % 4 || !B64.test(s)) throw err('NOTES_INVALID', 'The notes copy is not valid.');
    const bin = atob(s), out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const hex = (u8) => Array.from(u8, (x) => x.toString(16).padStart(2, '0')).join('');
  // The key id is public (it is on the sealed record): the first 8 bytes of a SHA-256 over a label and the key. It tells which key to use.
  async function kidOf(keyB64) { return hex(new Uint8Array(await sub().digest('SHA-256', enc.encode('lifeos-notes-kid:' + keyB64))).subarray(0, 8)); }
  async function importKeys(list) {
    const out = [];
    for (const k of list || []) {
      const raw = unb64(k, 44);
      try { out.push({ kid: await kidOf(k), key: await sub().importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']) }); }
      finally { raw.fill(0); }
    }
    return out;
  }
  function newKeyB64() { const raw = W().getRandomValues(new Uint8Array(32)); try { return b64(raw); } finally { raw.fill(0); } }
  const REC_KEYS = ['v', 'kind', 'kid', 'rev', 'updatedAt', 'deviceId', 'iv', 'ct'];
  // The sealed record, checked without any key. Unknown fields are refused.
  function parseRecord(r) {
    const no = () => err('NOTES_INVALID', 'The notes copy is not valid.');
    if (!isObj(r) || r.v !== 1 || r.kind !== KIND) throw no();
    for (const k of Object.keys(r)) if (!REC_KEYS.includes(k)) throw no();
    if (typeof r.kid !== 'string' || !KID_RE.test(r.kid)) throw no();
    if (!Number.isInteger(r.rev) || r.rev < 0 || r.rev > 1e9) throw no();
    if (typeof r.updatedAt !== 'string' || r.updatedAt.length > 40 || typeof r.deviceId !== 'string' || r.deviceId.length > 64) throw no();
    if (unb64(r.iv, 16).length !== 12) throw no();
    if (typeof r.ct !== 'string' || r.ct.length < 24 || r.ct.length > REMOTE_MAX) throw no();
    if (r.ct.length % 4 || !B64.test(r.ct)) throw no();
    return { v: 1, kind: KIND, kid: r.kid, rev: r.rev, updatedAt: r.updatedAt, deviceId: r.deviceId, iv: r.iv, ct: r.ct };
  }
  async function seal(k, plain, m) {
    const iv = W().getRandomValues(new Uint8Array(12));
    const body = Object.assign({}, plain, { _meta: { rev: m.rev, updatedAt: m.updatedAt, deviceId: m.deviceId } });
    const ct = new Uint8Array(await sub().encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(AAD + k.kid) }, k.key, enc.encode(JSON.stringify(body))));
    return { v: 1, kind: KIND, kid: k.kid, rev: m.rev, updatedAt: m.updatedAt, deviceId: m.deviceId, iv: b64(iv), ct: b64(ct) };
  }
  // Open a record with one of the known keys. NOTES_KEY: sealed under a key this vault does not hold. NOTES_TAMPER: the outer and inner
  // revision fields disagree. NOTES_INVALID: anything else.
  async function openRecord(rec, ks) {
    const r = parseRecord(rec);
    const k = (ks || []).find((x) => x.kid === r.kid);
    if (!k) throw err('NOTES_KEY', 'These notes were saved under a notes key this vault does not hold.');
    let p;
    try {
      const pt = await sub().decrypt({ name: 'AES-GCM', iv: unb64(r.iv, 16), additionalData: enc.encode(AAD + r.kid) }, k.key, unb64(r.ct, REMOTE_MAX));
      p = JSON.parse(dec.decode(pt));
    } catch (e) { throw err('NOTES_INVALID', 'The notes copy could not be opened. It may be damaged.'); }
    const m = isObj(p) ? p._meta : null;
    if (!isObj(m) || m.rev !== r.rev || m.updatedAt !== r.updatedAt || m.deviceId !== r.deviceId) throw err('NOTES_TAMPER', 'The notes copy failed its revision check. It may have been altered.');
    return { plain: p, meta: { rev: r.rev, updatedAt: r.updatedAt, deviceId: r.deviceId }, kid: r.kid };
  }

  // ---------------------------------------------------------------- module state (only while unlocked)
  // status: 'closed' (locked), 'ready', or 'error' (the record on this device did not open; nothing is written over it).
  let status = 'closed', errCode = null, keys = null, data = null, local = null, meta = null, deviceId = '', queue = Promise.resolve(), gen = 0;
  const serial = (fn) => { const run = queue.then(fn); queue = run.catch(() => {}); return run; };
  const S = () => L.store;
  const adapter = () => S()._kv();
  const emptyData = () => ({ schema: 1, notes: [], tomb: [] });
  const emptyLocal = () => ({ sync: {} });
  function cleanLocal(x) {
    const out = emptyLocal();
    if (!isObj(x) || !isObj(x.sync)) return out;
    for (const t of ['nas', 'drive']) {
      const s = x.sync[t];
      if (!isObj(s) || !Number.isInteger(s.rev) || s.rev < 0 || s.rev > 1e9 || !isObj(s.base)) continue;
      const base = {};
      let n = 0;
      for (const id of Object.keys(s.base)) {
        if (!ID_RE.test(id) || BLOCKED.has(id) || typeof s.base[id] !== 'string' || !/^[0-9a-f]{32}$/.test(s.base[id])) continue;
        if (++n > NOTES_MAX * 2) break;
        base[id] = s.base[id];
      }
      out.sync[t] = { rev: s.rev, base };
    }
    return out;
  }
  const isReady = () => status === 'ready';
  const requireReady = () => {
    if (status === 'closed') throw new Error('LOCKED');
    if (status === 'error') throw err('NOTES_UNAVAILABLE', 'Your notes on this device could not be opened, so nothing was saved. Open Notes for the ways to bring them back.');
  };
  const mainKeys = () => { const st = S().getState(); return Array.isArray(st.notesKeys) ? st.notesKeys.slice() : []; };

  // Called by the store after an unlock, a new vault, a restore onto a new device or a download onto a new device. Never throws:
  // a record that does not open leaves the notes unavailable (status 'error') and the record untouched.
  async function load() {
    const g = ++gen;
    status = 'closed'; errCode = null; keys = null; data = null; local = null; meta = null;
    if (!S() || !S().isUnlocked()) return;
    try {
      const ks = await importKeys(mainKeys());
      const rec = await adapter().get(REC);
      if (g !== gen) return;
      let oldKid = false;
      if (!rec) { keys = ks; data = emptyData(); local = emptyLocal(); meta = { rev: 0, updatedAt: '', deviceId: '' }; status = 'ready'; }
      else {
        const o = await openRecord(rec, ks);
        if (g !== gen) return;
        const d = cleanData({ schema: o.plain.schema, notes: o.plain.notes, tomb: o.plain.tomb });
        keys = ks; data = d; local = cleanLocal(o.plain.local); meta = o.meta; status = 'ready';
        oldKid = o.kid !== ks[0].kid;
      }
      deviceId = (meta && meta.deviceId) || deviceId || S().newId();
      // Sealed under an older key of the list: sealed again under the current one now, so dropping old keys later never strands it.
      if (oldKid) await reseal();
    } catch (e) {
      if (g !== gen) return;
      status = 'error'; errCode = e && typeof e.code === 'string' ? e.code : 'NOTES_INVALID';
      if (L.ops && L.ops.record) { try { L.ops.record(errCode === 'NOTES_TAMPER' ? 'NOTES_TAMPER' : errCode === 'NOTES_KEY' ? 'NOTES_KEY' : 'NOTES_OPEN_FAIL', 'notes'); } catch (x) { /* diagnostics never block */ } }
    }
    if (L.search) L.search.invalidate();
  }
  // The keys list in the main state changed (a download or restore merged keys): import them again. The notes stay as they are.
  async function reloadKeys() {
    if (status === 'closed') return;
    if (status === 'error') { await load(); return; }
    const g = gen, ks = await importKeys(mainKeys());
    if (g !== gen || status !== 'ready') return;
    const was = keys.length ? keys[0].kid : '';
    keys = ks;
    if (keys.length && keys[0].kid !== was && meta.rev > 0) await reseal();
  }
  // When the notes record does not open (status 'error'), the owner may save it to a file and start an empty notes store, so notes work
  // again on this device; a sync then brings back the notes kept on the NAS or Drive. The record is saved first (opts.saveBackup), never
  // used, and nothing else changes. If the record opens after all (for example a storage error that has passed), nothing is removed.
  async function startOver(opts) {
    if (!opts || typeof opts.saveBackup !== 'function') throw err('NEED_BACKUP', 'A copy of the unreadable notes is required first.');
    const r = await serial(async () => {
      if (status !== 'error') throw err('BAD_DECISION', 'Your notes open normally, so nothing was changed.');
      const g = gen;
      const ks = await importKeys(mainKeys());
      const rec = await adapter().get(REC);
      if (g !== gen) throw new Error('LOCKED');
      if (rec) {
        let opens = false;
        try { await openRecord(rec, ks); opens = true; } catch (e) { /* stays unreadable */ }
        if (opens) return 'opens';
        await opts.saveBackup(JSON.stringify(rec), 'lifeos-notes-unreadable-' + now().slice(0, 10) + '.json');
        if (g !== gen) throw new Error('LOCKED');
        await adapter().del(REC);
      }
      if (g !== gen) throw new Error('LOCKED');
      keys = ks; data = emptyData(); local = emptyLocal(); meta = { rev: 0, updatedAt: '', deviceId: '' }; status = 'ready'; errCode = null;
      deviceId = deviceId || S().newId();
      return 'started';
    });
    if (r === 'opens') { await load(); throw err('BAD_DECISION', 'Your notes opened this time, so nothing was changed.'); }
    if (L.search) L.search.invalidate();
    return { kind: 'started' };
  }
  // Seal the notes again under the current key (no change to the notes). Failures are left for the next save to retry.
  function reseal() { return write(() => {}).catch(() => {}); }
  function drop() {
    gen++;
    if (data) { try { for (const n of data.notes) { n.body = ''; n.title = ''; n.versions = []; } } catch (e) { /* ignore */ } }
    status = 'closed'; errCode = null; keys = null; data = null; local = null; meta = null;
  }

  // The current key, made on the first save that needs one: a new random key is written into the main vault first (the main save
  // happens before any record is sealed under it, so a record never exists under a key the vault does not hold).
  // SEC-148: keys imported while LifeOS locked are never kept (the lock has already dropped everything).
  async function currentKey() {
    if (!keys.length) {
      const g = gen;
      await S().commit((st) => { if (!Array.isArray(st.notesKeys) || !st.notesKeys.length) st.notesKeys = [newKeyB64()]; });
      const ks = await importKeys(mainKeys());
      if (g !== gen) throw new Error('LOCKED');
      if (!ks.length) throw err('NOTES_INVALID', 'The notes key could not be made.');
      keys = ks;
    }
    return keys[0];
  }
  // One write of the notes record: fn changes a copy of the data (and local bookkeeping); it is checked, sealed and stored, then swapped in.
  // writeIn runs inside the serial queue already (a move between the notes store and the private vault is one queued task, SEC-149).
  async function writeIn(fn) {
    requireReady();
    const g = gen;
    const work = clone(data), loc = clone(local);
    const r = await fn(work, loc);
    if (g !== gen) throw new Error('LOCKED');
    const clean = cleanData(work);
    const k = await currentKey();
    if (g !== gen) throw new Error('LOCKED');
    const m = { rev: meta.rev + 1, updatedAt: new Date().toISOString(), deviceId };
    const rec = await seal(k, Object.assign({}, clean, { local: cleanLocal(loc) }), m);
    if (g !== gen) throw new Error('LOCKED');
    await adapter().set(REC, rec);
    if (g !== gen) throw new Error('LOCKED');
    data = clean; local = cleanLocal(loc); meta = m;
    if (L.search) L.search.invalidate();
    return r;
  }
  const write = (fn) => serial(() => writeIn(fn));

  // ---------------------------------------------------------------- reading
  const now = () => new Date().toISOString();
  const privList = () => { if (!L.priv || !L.priv.isOpen() || !L.priv.getNotes) return []; try { return L.priv.getNotes(); } catch (e) { return []; } };
  // Every note this screen may show: the public ones, and the private ones while the private vault is open. Each carries `priv`.
  function list() {
    if (status !== 'ready') return [];
    const out = data.notes.map((n) => Object.assign(clone(n), { priv: false }));
    for (const n of privList()) out.push(Object.assign(n, { priv: true }));
    return out;
  }
  // priv: true for the private copy, false for the public one; left out, the first found. A note can have a copy on each side with the
  // same id (a move cut short, or a note made private here and edited elsewhere), so the screen always says which one it shows (SEC-150).
  function get(id, priv) { return list().find((n) => n.id === id && (typeof priv !== 'boolean' || n.priv === priv)) || null; }
  const sortNotes = (a, b) => (a.pinned !== b.pinned ? (a.pinned ? -1 : 1) : a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : a.title.localeCompare(b.title));
  // filter: { q, type ('' | 'inbox' | 'pinned' | a type), folder, tag, archived }
  function find(f) {
    f = f || {};
    const q = L.search ? L.search.fold(f.q || '') : String(f.q || '').toLowerCase();
    return list().filter((n) => {
      if (!f.archived && n.archived) return false;
      if (f.type === 'inbox' && n.type !== 'capture') return false;
      if (f.type === 'pinned' && !n.pinned) return false;
      if (f.type && TYPES.includes(f.type) && n.type !== f.type) return false;
      if (f.folder && n.folder !== f.folder && n.folder.indexOf(f.folder + '/') !== 0) return false;
      if (f.tag && !n.tags.includes(f.tag)) return false;
      if (q) { const fold = L.search ? L.search.fold : (s) => s.toLowerCase(); if (fold(n.title + ' ' + n.tags.join(' ') + ' ' + n.folder).indexOf(q) < 0 && fold(n.body).indexOf(q) < 0) return false; }
      return true;
    }).sort(sortNotes);
  }
  function folders() {
    const m = new Map();
    for (const n of list()) if (n.folder) { const parts = n.folder.split('/'); for (let i = 1; i <= parts.length; i++) { const p = parts.slice(0, i).join('/'); m.set(p, (m.get(p) || 0) + (i === parts.length ? 1 : 0)); } }
    return Array.from(m, ([path, count]) => ({ path, count })).sort((a, b) => a.path.localeCompare(b.path));
  }
  function tags() {
    const m = new Map();
    for (const n of list()) for (const t of n.tags) m.set(t, (m.get(t) || 0) + 1);
    return Array.from(m, ([tag, count]) => ({ tag, count })).sort((a, b) => a.tag.localeCompare(b.tag));
  }
  const publicCount = () => (status === 'ready' ? data.notes.length : 0);
  // Counts only (the Overview card and diagnostics).
  function counts() {
    const all = list();
    return { total: all.length, inbox: all.filter((n) => n.type === 'capture' && !n.archived).length, pinned: all.filter((n) => n.pinned && !n.archived).length, privateCount: all.filter((n) => n.priv).length };
  }

  // ---------------------------------------------------------------- writing
  function makeNote(input) {
    const t = now();
    return cleanNote({ id: S().newId(), title: input.title, body: input.body || '', type: input.type || 'note', folder: input.folder || '', tags: input.tags || [], pinned: !!input.pinned, archived: false, createdAt: t, updatedAt: t, versions: [] });
  }
  // The history rule: a save that changes the title or text keeps the earlier title and text, unless the newest kept version is less than
  // 10 minutes old (one version per 10 minutes of editing). The newest 20 are kept.
  function applyPatch(n, patch, force) {
    const t = now();
    const next = clone(n);
    if (patch.title !== undefined) next.title = cleanTitle(patch.title);
    if (patch.body !== undefined) next.body = cleanBody(patch.body);
    if (patch.type !== undefined) { if (!TYPES.includes(patch.type)) throw invalid('the type must be one of ' + TYPES.join(', ')); next.type = patch.type; }
    if (patch.folder !== undefined) next.folder = cleanFolder(patch.folder);
    if (patch.tags !== undefined) next.tags = cleanTags(patch.tags);
    if (patch.pinned !== undefined) next.pinned = patch.pinned === true;
    if (patch.archived !== undefined) next.archived = patch.archived === true;
    const textChanged = next.title !== n.title || next.body !== n.body;
    if (textChanged) {
      const newest = n.versions[0];
      if (force || !newest || Date.parse(t) - Date.parse(newest.kept) >= VERSION_GAP_MS) next.versions = [{ at: n.updatedAt, kept: t, title: n.title, body: n.body }].concat(n.versions).slice(0, VERSIONS_MAX);
    }
    const changed = JSON.stringify(Object.assign({}, next, { versions: 0 })) !== JSON.stringify(Object.assign({}, n, { versions: 0 }));
    if (changed) next.updatedAt = t;
    return { note: cleanNote(next), changed };
  }
  function privCommit(fn) {
    if (!L.priv || !L.priv.isOpen()) return Promise.reject(new Error('The private vault is closed.'));
    return L.priv.commit((inner) => { inner.notes = Array.isArray(inner.notes) ? inner.notes : []; return fn(inner.notes); });
  }
  const isPrivNote = (id) => privList().some((n) => n.id === id);
  // Which copy a change is for: opts.priv when given (the screen always gives it), else the private copy when there is one.
  const onPriv = (id, opts) => (opts && typeof opts.priv === 'boolean' ? opts.priv : isPrivNote(id));
  // A note's content, compared without any await (the fields a fingerprint covers).
  const contentKey = (n) => JSON.stringify([n.title, n.body, n.type, n.folder, n.tags, n.pinned, n.archived]);
  // SEC-146: the private vault holds notes and is closed, so which notes were made private here cannot be checked.
  const privHidden = () => { if (!S() || !S().isUnlocked()) return false; try { return !!(L.priv && !L.priv.isOpen() && L.priv.marks(S().getState()).includes('notes')); } catch (e) { return true; } };
  // New note. opts.priv: save it inside the private vault (it must be open).
  async function create(input, opts) {
    if (!isObj(input)) throw invalid('nothing to save');
    const n = makeNote(input);
    if (opts && opts.priv) { await privCommit((list) => { list.push(n); }); if (L.search) L.search.invalidate(); return n.id; }
    await write((d) => {
      if (d.notes.length >= NOTES_MAX) throw err('NOTES_FULL', 'You have ' + NOTES_MAX.toLocaleString('en-US') + ' notes, the most Dashboard keeps. Delete old notes first.');
      d.notes.push(n);
    });
    return n.id;
  }
  // Quick capture: the first line is the title (up to 200 characters; any more of that line starts the text), the rest is the text.
  function splitCapture(text) {
    if (typeof text !== 'string') throw invalid('nothing to save');
    const t = strip(text).replace(/\r\n?/g, '\n').trim();
    if (!t) throw invalid('type something to capture');
    const nl = t.indexOf('\n'), first = (nl < 0 ? t : t.slice(0, nl)).trim(), rest = nl < 0 ? '' : t.slice(nl + 1);
    if (first.length <= TITLE_MAX) return { title: first, body: rest };
    const cut = first.lastIndexOf(' ', TITLE_MAX) > 40 ? first.lastIndexOf(' ', TITLE_MAX) : TITLE_MAX;
    return { title: first.slice(0, cut).trim(), body: (first.slice(cut).trim() + (rest ? '\n' + rest : '')) };
  }
  function capture(text, opts) { const p = splitCapture(text); return create({ title: p.title, body: p.body, type: 'capture' }, opts); }
  // opts.priv: which copy (see get). opts.base: the title and text the editor started from. When the note's text changed since (a sync
  // brought in an edit from another device), that text is always kept in the history, whatever its age (SEC-151).
  async function update(id, patch, opts) {
    if (!isObj(patch)) throw invalid('nothing to save');
    const base = opts && isObj(opts.base) ? opts.base : null;
    const apply = (n) => applyPatch(n, patch, !!base && (n.title !== base.title || n.body !== base.body)).note;
    if (onPriv(id, opts)) {
      await privCommit((list) => { const i = list.findIndex((n) => n.id === id); if (i < 0) throw err('NOTES_GONE', 'That note is no longer here.'); list[i] = apply(cleanNote(list[i])); });
      if (L.search) L.search.invalidate();
      return;
    }
    await write((d) => {
      const i = d.notes.findIndex((n) => n.id === id);
      if (i < 0) throw err('NOTES_GONE', 'That note is no longer here. It may have been deleted on another device.');
      d.notes[i] = apply(d.notes[i]);
    });
  }
  async function remove(id, opts) {
    if (onPriv(id, opts)) {
      await privCommit((list) => { const i = list.findIndex((n) => n.id === id); if (i >= 0) list.splice(i, 1); });
      if (L.search) L.search.invalidate();
      return;
    }
    await write((d) => {
      const i = d.notes.findIndex((n) => n.id === id);
      if (i < 0) return;
      d.notes.splice(i, 1);
      d.tomb = pruneTomb(d.tomb.filter((t) => t.id !== id).concat([{ id, at: now() }]));
    });
  }
  // Restore a version: the current title and text join the history first, then the chosen version becomes current.
  async function restoreVersion(id, kept, opts) {
    const pick = (n) => { const v = n.versions.find((x) => x.kept === kept); if (!v) throw err('NOTES_GONE', 'That version is no longer in the history.'); return applyPatch(n, { title: v.title, body: v.body }, true).note; };
    if (onPriv(id, opts)) {
      await privCommit((list) => { const i = list.findIndex((n) => n.id === id); if (i < 0) throw err('NOTES_GONE', 'That note is no longer here.'); list[i] = pick(cleanNote(list[i])); });
      if (L.search) L.search.invalidate();
      return;
    }
    await write((d) => { const i = d.notes.findIndex((n) => n.id === id); if (i < 0) throw err('NOTES_GONE', 'That note is no longer here.'); d.notes[i] = pick(d.notes[i]); });
  }
  // Moves between the notes store and the private vault. The note is saved on its new side first, then removed from the old one: a
  // failure in between leaves two copies, never none. A note leaving the public store gets a delete marker so other devices drop it.
  // SEC-149: each move is one task in the notes queue, so the note copied is the one stored (a sync running at that moment finishes
  // first). SEC-150: when the other side already holds a note with this id and other content, the moved note comes in under a new id,
  // so neither text is lost. Resolves to the moved note's id.
  function makePrivate(id) {
    return serial(async () => {
      if (!L.priv || !L.priv.isOpen()) throw new Error('The private vault is closed.');
      requireReady();
      const g = gen;
      const n = data.notes.find((x) => x.id === id);
      if (!n) throw err('NOTES_GONE', 'That note is no longer here.');
      const copy = clone(n);
      let newId = id;
      await privCommit((list) => {
        const i = list.findIndex((x) => x.id === id);
        if (i >= 0 && contentKey(list[i]) === contentKey(copy)) return;
        if (list.length >= PRIV_NOTES_MAX) throw err('NOTES_FULL', 'The private vault holds ' + PRIV_NOTES_MAX.toLocaleString('en-US') + ' notes, the most it keeps.');
        if (i >= 0) { newId = S().newId(); copy.id = newId; }
        list.push(copy);
      });
      if (g !== gen) throw new Error('LOCKED');
      await writeIn((d) => {
        const i = d.notes.findIndex((x) => x.id === id);
        if (i >= 0) d.notes.splice(i, 1);
        d.tomb = pruneTomb(d.tomb.filter((t) => t.id !== id).concat([{ id, at: now() }]));
      });
      return newId;
    }).then((r) => { if (L.search) L.search.invalidate(); return r; });
  }
  function makePublic(id) {
    return serial(async () => {
      if (!L.priv || !L.priv.isOpen()) throw new Error('The private vault is closed.');
      requireReady();
      const g = gen;
      const n = privList().find((x) => x.id === id);
      if (!n) throw err('NOTES_GONE', 'That note is no longer here.');
      const copy = cleanNote(n), was = contentKey(copy);
      let newId = id;
      await writeIn((d) => {
        const i = d.notes.findIndex((x) => x.id === id);
        if (i >= 0 && contentKey(d.notes[i]) === was) return;
        if (d.notes.length >= NOTES_MAX) throw err('NOTES_FULL', 'You have ' + NOTES_MAX.toLocaleString('en-US') + ' notes, the most Dashboard keeps. Delete old notes first.');
        if (i >= 0) { newId = S().newId(); copy.id = newId; }
        d.notes.push(copy);
        if (i < 0) d.tomb = d.tomb.filter((t) => t.id !== id);
      });
      if (g !== gen) throw new Error('LOCKED');
      // Removed from the private vault only as it was copied: a change made there meanwhile keeps both copies.
      await privCommit((list) => { const i = list.findIndex((x) => x.id === id); if (i >= 0 && contentKey(list[i]) === was) list.splice(i, 1); });
      return newId;
    }).then((r) => { if (L.search) L.search.invalidate(); return r; });
  }

  // ---------------------------------------------------------------- backups
  // The public notes as plaintext for a backup file (the backup is sealed under its own passphrase). Private notes travel inside the
  // private vault, which is part of the main state. Null when this device has no readable notes (nothing is added then).
  function forBackup() { return status === 'ready' && data.notes.length + data.tomb.length ? { schema: 1, notes: clone(data.notes), tomb: clone(data.tomb) } : null; }
  // A restored backup's notes replace this device's notes (checked first). Works on a device whose own record did not open: that record
  // is saved to a file first (opts.saveBackup(text, name)), as Start over does, and without opts.saveBackup nothing is written (SEC-145).
  function replaceAll(plain, opts) {
    const clean = cleanData(plain);
    const save = opts && typeof opts.saveBackup === 'function' ? opts.saveBackup : null;
    return serial(async () => {
      if (status === 'closed') throw new Error('LOCKED');
      const g = gen;
      // The restore may have brought keys with it: always use the main state's list as it is now.
      let ks = await importKeys(mainKeys());
      if (g !== gen) throw new Error('LOCKED');
      if (status === 'error') {
        const old = await adapter().get(REC);
        if (g !== gen) throw new Error('LOCKED');
        if (old) {
          if (!save) throw err('NEED_BACKUP', UNREADABLE_FIRST);
          await save(JSON.stringify(old), 'lifeos-notes-unreadable-' + now().slice(0, 10) + '.json');
          if (g !== gen) throw new Error('LOCKED');
        }
        local = emptyLocal(); meta = { rev: 0, updatedAt: '', deviceId: deviceId || S().newId() };
      }
      // A restore starts the sync bookkeeping over: the restored notes are merged with each copy as new, so nothing there is lost.
      const loc = emptyLocal();
      if (!ks.length) {
        await S().commit((st) => { if (!Array.isArray(st.notesKeys) || !st.notesKeys.length) st.notesKeys = [newKeyB64()]; });
        ks = await importKeys(mainKeys());
      }
      if (g !== gen) throw new Error('LOCKED');
      keys = ks;
      const m = { rev: meta.rev + 1, updatedAt: now(), deviceId: deviceId || S().newId() };
      const rec = await seal(keys[0], Object.assign({}, clean, { local: loc }), m);
      if (g !== gen) throw new Error('LOCKED');
      await adapter().set(REC, rec);
      data = clean; local = loc; meta = m; status = 'ready'; errCode = null;
      if (L.search) L.search.invalidate();
    });
  }
  // The notes part of a backup file: validated, or null when the file has none. Throws NOTES_INVALID for a damaged notes part.
  const readBackupPart = (x) => (x === undefined || x === null ? null : cleanData(x));

  // ---------------------------------------------------------------- sync (a second file next to the vault)
  // A target: { name: 'nas' | 'drive', get(): Promise<null | { text, tag }>, put(text, tag): Promise<tag> }. `tag` is the target's
  // compare-and-swap token for the copy just read (the NAS service revision, or the Drive file and its version); put refuses with
  // REMOTE_CHANGED when the copy changed in between.
  // Merge, one note at a time, against what this device last synced with this target (`base`: id -> content fingerprint).
  async function fpOf(n) {
    const s = JSON.stringify([n.title, n.body, n.type, n.folder, n.tags, n.pinned, n.archived]);
    return hex(new Uint8Array(await sub().digest('SHA-256', enc.encode(s))).subarray(0, 16));
  }
  async function merge(loc, rem, base, nowIso) {
    const t = nowIso || now();
    const lm = new Map(loc.notes.map((n) => [n.id, n])), rm = new Map(rem.notes.map((n) => [n.id, n]));
    const lt = new Map(loc.tomb.map((x) => [x.id, x.at])), rt = new Map(rem.tomb.map((x) => [x.id, x.at]));
    const ids = new Set([...lm.keys(), ...rm.keys()]);
    const out = [], stats = { incoming: 0, outgoing: 0, conflicts: 0, deleted: 0 };
    const tomb = new Map();
    for (const [id, at] of lt) tomb.set(id, at);
    for (const [id, at] of rt) if (!tomb.has(id) || tomb.get(id) < at) tomb.set(id, at);
    for (const id of ids) {
      const inBase = Object.prototype.hasOwnProperty.call(base, id), l = lm.get(id), r = rm.get(id), b = inBase ? base[id] : undefined;
      if (l && r) {
        const hl = await fpOf(l), hr = await fpOf(r);
        if (hl === hr) { out.push(l); continue; }
        const lch = hl !== b, rch = hr !== b;
        if (lch && !rch) { out.push(l); stats.outgoing++; continue; }
        if (rch && !lch) { out.push(r); stats.incoming++; continue; }
        // Changed on both sides: the more recent one stays; the other is kept as a new note.
        const keepL = l.updatedAt >= r.updatedAt, win = keepL ? l : r, lose = keepL ? r : l;
        out.push(win);
        out.push(cleanNote({ id: S().newId(), title: (lose.title + ' (conflict copy)').slice(0, TITLE_MAX), body: lose.body, type: lose.type, folder: lose.folder, tags: lose.tags, pinned: false, archived: lose.archived, createdAt: t, updatedAt: t, versions: [] }));
        stats.conflicts++; stats.incoming++; stats.outgoing++;
        continue;
      }
      if (l) {
        const changed = (await fpOf(l)) !== b;
        if (rt.has(id) && !changed) { stats.deleted++; continue; } // deleted there, unchanged here: deleted
        out.push(l); // new here, changed here (an edit beats a delete), or missing there with no marker: kept
        if (changed || !rt.has(id)) stats.outgoing += b === undefined || changed ? 1 : 0;
        continue;
      }
      const changed = (await fpOf(r)) !== b;
      if (lt.has(id) && !changed) continue; // deleted here, unchanged there: stays deleted
      // SEC-147: here at the last sync and gone from here since, unchanged there: deleted (or made private) here, even when its marker
      // has already expired. A note leaves this device only with a marker or in a merge (which moves the base on), so nothing else
      // matches. The marker is set again, so the delete reaches the other devices too.
      if (inBase && !changed) { if (!tomb.has(id)) tomb.set(id, t); continue; }
      out.push(r); stats.incoming++;
    }
    const present = new Set(out.map((n) => n.id));
    const tl = pruneTomb(Array.from(tomb, ([id, at]) => ({ id, at })).filter((x) => !present.has(x.id)), Date.parse(t));
    return { data: { schema: 1, notes: out, tomb: tl }, stats };
  }
  async function fpMap(notes) { const m = {}; for (const n of notes) m[n.id] = await fpOf(n); return m; }
  const sameSet = (a, b) => { const ka = Object.keys(a), kb = Object.keys(b); if (ka.length !== kb.length) return false; for (const k of ka) if (a[k] !== b[k]) return false; return true; };
  const tombKey = (list) => list.map((x) => x.id).sort().join(',');
  function decodeRemote(text) {
    if (typeof text !== 'string' || text.length > REMOTE_MAX) throw err('NOTES_INVALID', 'The notes copy is not valid.');
    let o;
    try { o = JSON.parse(text); } catch (e) { throw err('NOTES_INVALID', 'The notes copy is not valid.'); }
    return o;
  }
  async function openRemote(text, ks) {
    const o = await openRecord(decodeRemote(text), ks || keys);
    const d = cleanData({ schema: o.plain.schema, notes: o.plain.notes, tomb: o.plain.tomb });
    return { data: d, meta: o.meta };
  }
  const targetName = (t) => (t && (t.name === 'nas' || t.name === 'drive') ? t.name : null);
  // Sync the notes with one target. Resolves to { kind: 'none' | 'uploaded' | 'downloaded' | 'merged' | 'in-sync', incoming, outgoing, conflicts }.
  // Refuses with NOTES_ROLLBACK (an older copy than last synced) or NOTES_KEY (a copy under a key this vault does not hold); both leave
  // everything as it was, and replaceRemote then decides.
  function sync(target) {
    const name = targetName(target);
    if (!name) return Promise.reject(err('BAD_TARGET', 'Unknown sync target.'));
    return serial(async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        requireReady();
        const g = gen;
        const book = (local.sync && local.sync[name]) || { rev: 0, base: {} };
        const remote = await target.get();
        if (g !== gen) throw new Error('LOCKED');
        if (!remote) {
          if (!data.notes.length && !data.tomb.length) return { kind: 'none', incoming: 0, outgoing: 0, conflicts: 0 };
          const rev = book.rev + 1;
          const k = await currentKey();
          const rec = await seal(k, { schema: 1, notes: data.notes, tomb: data.tomb }, { rev, updatedAt: now(), deviceId });
          try { await target.put(JSON.stringify(rec), null); } catch (e) { if (e && e.code === 'REMOTE_CHANGED' && attempt < 2) continue; throw e; }
          if (g !== gen) throw new Error('LOCKED');
          await saveBook(name, rev, await fpMap(data.notes), g);
          return { kind: 'uploaded', incoming: 0, outgoing: data.notes.length, conflicts: 0 };
        }
        const r = await openRemote(remote.text);
        if (g !== gen) throw new Error('LOCKED');
        if (r.meta.rev < book.rev) throw err('NOTES_ROLLBACK', 'The notes copy is older than the last sync. It was not used and nothing changed.');
        const mg = await merge({ notes: data.notes, tomb: data.tomb }, r.data, book.base);
        const merged = cleanData(mg.data);
        const mfp = await fpMap(merged.notes), rfp = await fpMap(r.data.notes), lfp = await fpMap(data.notes);
        const remoteSame = sameSet(mfp, rfp) && tombKey(merged.tomb) === tombKey(r.data.tomb);
        const localSame = sameSet(mfp, lfp) && tombKey(merged.tomb) === tombKey(data.tomb);
        let rev = r.meta.rev;
        if (!remoteSame) {
          rev = Math.max(r.meta.rev, book.rev) + 1;
          const k = await currentKey();
          const rec = await seal(k, { schema: 1, notes: merged.notes, tomb: merged.tomb }, { rev, updatedAt: now(), deviceId });
          try { await target.put(JSON.stringify(rec), remote.tag); } catch (e) { if (e && e.code === 'REMOTE_CHANGED' && attempt < 2) continue; throw e; }
        }
        if (g !== gen) throw new Error('LOCKED');
        await commitMerged(name, localSame ? null : merged, rev, mfp, g);
        const kind = remoteSame && localSame ? 'in-sync' : remoteSame ? 'downloaded' : localSame ? 'uploaded' : 'merged';
        return { kind, incoming: mg.stats.incoming, outgoing: remoteSame ? 0 : mg.stats.outgoing, conflicts: mg.stats.conflicts };
      }
      throw err('REMOTE_CHANGED', 'The notes copy kept changing while syncing. Nothing was overwritten. Run sync again.');
    });
  }
  // Inside the serial queue already: store the merged notes (or only the bookkeeping) in one write.
  async function commitMerged(name, merged, rev, base, g) {
    const work = merged ? clone(merged) : clone(data), loc = clone(local);
    loc.sync[name] = { rev, base };
    const clean = cleanData(work);
    const k = await currentKey();
    if (g !== gen) throw new Error('LOCKED');
    const m = { rev: meta.rev + 1, updatedAt: now(), deviceId };
    const rec = await seal(k, Object.assign({}, clean, { local: cleanLocal(loc) }), m);
    if (g !== gen) throw new Error('LOCKED');
    await adapter().set(REC, rec);
    data = clean; local = cleanLocal(loc); meta = m;
    if (L.search) L.search.invalidate();
  }
  const saveBook = (name, rev, base, g) => commitMerged(name, null, rev, base, g);
  // After NOTES_ROLLBACK or NOTES_KEY: replace the target's notes copy with this device's notes. The copy there is checked again, saved
  // to a file first (opts.saveBackup(text, name)), never used; the write is a compare-and-swap on the copy just read.
  const REPLACEABLE = ['NOTES_KEY', 'NOTES_TAMPER', 'NOTES_INVALID'];
  function replaceRemote(target, opts) {
    const name = targetName(target);
    if (!name) return Promise.reject(err('BAD_TARGET', 'Unknown sync target.'));
    if (!opts || typeof opts.saveBackup !== 'function') return Promise.reject(err('NEED_BACKUP', 'A backup of the notes copy is required first.'));
    return serial(async () => {
      requireReady();
      const g = gen;
      const book = (local.sync && local.sync[name]) || { rev: 0, base: {} };
      const remote = await target.get();
      if (g !== gen) throw new Error('LOCKED');
      if (!remote) throw err('BAD_DECISION', 'There is no notes copy there now. Run sync again.');
      let older = false, remoteRev = 0;
      try { const r = await openRemote(remote.text); remoteRev = r.meta.rev; older = r.meta.rev < book.rev; }
      // SEC-154: a copy that does not open (another key, damaged, or altered) may be replaced too, after it is saved to a file.
      catch (e) { if (!e || !REPLACEABLE.includes(e.code)) throw e; older = true; try { remoteRev = parseRecord(decodeRemote(remote.text)).rev; } catch (x) { remoteRev = 0; } }
      if (!older) throw err('BAD_DECISION', 'The notes copy there opens and is not older than the last sync, so nothing was replaced. Run sync again.');
      await opts.saveBackup(remote.text, 'lifeos-notes-' + name + '-copy-' + now().slice(0, 10) + '.json');
      if (g !== gen) throw new Error('LOCKED');
      const rev = Math.max(remoteRev, book.rev) + 1;
      const k = await currentKey();
      const rec = await seal(k, { schema: 1, notes: data.notes, tomb: data.tomb }, { rev, updatedAt: now(), deviceId });
      await target.put(JSON.stringify(rec), remote.tag);
      if (g !== gen) throw new Error('LOCKED');
      await saveBook(name, rev, await fpMap(data.notes), g);
      return { kind: 'uploaded', incoming: 0, outgoing: data.notes.length, conflicts: 0 };
    });
  }
  // Bring back the notes in a notes file LifeOS saved (start over, Replace the notes copy). Nothing here is lost: a note that is not here
  // is added; one that is here with other text comes in as a copy titled "(from file)"; text already here is not added twice; a note
  // deleted or made private here since is left out (its marker is here); the file's delete markers delete nothing here. A file under a
  // notes key this vault does not hold is refused (restore the backup or vault copy from that time first), and so is any file while the
  // private vault holds notes and is closed (SEC-146). Resolves to counts only.
  const FROM_FILE = ' (from file)';
  const PRIV_FIRST = 'Open the private vault first, so a note you made private is not brought back as a public note. Nothing changed.';
  const sameText = (n) => n.title.replace(/ \((?:conflict copy|from file)\)$/, '') + '\u0000' + n.body;
  function mergeFile(text) {
    if (typeof text !== 'string' || !text) return Promise.reject(err('NOTES_INVALID', 'This is not a Dashboard notes file. Nothing changed.'));
    if (privHidden()) return Promise.reject(err('PRIV_CLOSED', PRIV_FIRST));
    return write(async (d) => {
      // SEC-148: the keys for this file are held here only, never kept in the module after a lock.
      const ks = await importKeys(mainKeys());
      let r;
      try { r = await openRemote(text, ks); }
      catch (e) {
        if (e && e.code === 'NOTES_KEY') throw err('NOTES_KEY', 'This notes file was locked with a notes key this vault does not hold, so nothing changed. Restore the backup or vault copy from that time, then try again.');
        if (e && e.code === 'NOTES_TAMPER') throw e;
        throw err('NOTES_INVALID', 'This is not a Dashboard notes file, or it is damaged. Nothing changed.');
      }
      // SEC-146: which notes are private is read once, while the private vault is open (checked again here, as it may have closed).
      if (privHidden()) throw err('PRIV_CLOSED', PRIV_FIRST);
      const privIds = new Set(privList().map((n) => n.id));
      const have = new Map(d.notes.map((n) => [n.id, n])), gone = new Set(d.tomb.map((x) => x.id)), seen = new Set(d.notes.map(sameText));
      const st = { added: 0, copies: 0, same: 0, left: 0 }, t = now();
      for (const n of r.data.notes) {
        if (gone.has(n.id) || privIds.has(n.id)) { st.left++; continue; }
        const l = have.get(n.id);
        if (l && (await fpOf(l)) === (await fpOf(n))) { st.same++; continue; }
        if (seen.has(sameText(n))) { st.same++; continue; }
        if (d.notes.length >= NOTES_MAX) throw err('NOTES_FULL', 'Bringing these notes back would pass ' + NOTES_MAX.toLocaleString('en-US') + ' notes, the most Dashboard keeps. Nothing changed.');
        if (l) {
          d.notes.push(cleanNote({ id: S().newId(), title: (n.title.slice(0, TITLE_MAX - FROM_FILE.length) + FROM_FILE), body: n.body, type: n.type, folder: n.folder, tags: n.tags, pinned: false, archived: n.archived, createdAt: t, updatedAt: t, versions: n.versions }));
          st.copies++;
        } else { d.notes.push(n); have.set(n.id, n); st.added++; }
        seen.add(sameText(n));
      }
      return st;
    }).then((st) => { if (L.search) L.search.invalidate(); return st; });
  }
  // One line for the owner about a sync result (numbers only).
  function syncLine(r) {
    if (!r || r.kind === 'none') return 'Notes: nothing to sync yet.';
    if (r.kind === 'in-sync') return 'Notes: already in sync.';
    const parts = [];
    if (r.incoming) parts.push(r.incoming + ' came in');
    if (r.outgoing) parts.push(r.outgoing + ' went out');
    if (r.conflicts) parts.push(r.conflicts + ' saved as conflict copies');
    return 'Notes: ' + (parts.length ? parts.join(', ') : 'synced') + '.';
  }

  // ---------------------------------------------------------------- reading view: a small Markdown subset, parsed to plain objects
  // The UI draws these objects with its h() builder only; nothing is ever treated as HTML. Inline marks are looked for within a short
  // window, and a paragraph longer than 20,000 characters is shown as plain text, so no input can make the parser slow.
  const SAFE_URL = /^(https?:\/\/[^\s<>"'`\\\u0000-\u001F\u007F]{1,2000}|mailto:[^\s<>"'`\\\u0000-\u001F\u007F]{1,320})$/i;
  function safeUrl(u) {
    if (typeof u !== 'string' || !SAFE_URL.test(u)) return null;
    if (/^https?:/i.test(u)) { try { const x = new URL(u); if (x.protocol !== 'http:' && x.protocol !== 'https:') return null; if (x.username || x.password) return null; return x.href; } catch (e) { return null; } }
    return u;
  }
  const WINDOW = 500, INLINE_MAX = 20000, ESCAPABLE = '\\`*_[]()#+-.!>~|';
  const wordy = (ch) => !!ch && /[A-Za-z0-9]/.test(ch);
  const TRAIL = '.,;:!?)\'"';
  // The first `ch` at or after `from` and within `span` characters of it, or -1: every search is bounded, so no input is slow to draw.
  const near = (s, ch, from, span) => { const k = s.indexOf(ch, from); return k >= 0 && k - from < span ? k : -1; };
  function inline(s, depth) {
    const out = [];
    if (s.length > INLINE_MAX) return [{ t: 'text', v: s }];
    let buf = '', i = 0;
    const flush = () => { if (buf) { out.push({ t: 'text', v: buf }); buf = ''; } };
    while (i < s.length) {
      const ch = s[i];
      if (ch === '\n') { flush(); out.push({ t: 'br' }); i++; continue; }
      if (ch === '\\' && i + 1 < s.length && ESCAPABLE.indexOf(s[i + 1]) >= 0) { buf += s[i + 1]; i += 2; continue; }
      if (ch === '`') {
        const j = near(s, '`', i + 1, WINDOW);
        if (j > i + 1 && s.slice(i + 1, j).indexOf('\n') < 0) { flush(); out.push({ t: 'code', v: s.slice(i + 1, j) }); i = j + 1; continue; }
      }
      if ((ch === '*' || ch === '_') && depth < 4 && !(ch === '_' && wordy(s[i - 1]))) {
        const dbl = s[i + 1] === ch, mark = dbl ? ch + ch : ch, start = i + mark.length;
        if (start < s.length && s[start] !== ' ' && s[start] !== ch) {
          const win = s.slice(start, start + WINDOW);
          let j = -1, from = 0;
          while (from < win.length) {
            const k = win.indexOf(mark, from);
            if (k < 0) break;
            const after = win[k + mark.length];
            if (k > 0 && win[k - 1] !== ' ' && (dbl || after !== ch) && !(ch === '_' && wordy(after))) { j = k; break; }
            from = k + 1;
          }
          if (j > 0 && win.slice(0, j).indexOf('\n\n') < 0) { flush(); out.push({ t: dbl ? 'b' : 'i', c: inline(win.slice(0, j), depth + 1) }); i = start + j + mark.length; continue; }
        }
      }
      if (ch === '[' && depth < 4) {
        const close = near(s, ']', i + 1, WINDOW);
        if (close > i && s[close + 1] === '(') {
          const end = near(s, ')', close + 2, 2100);
          if (end > close) {
            const url = safeUrl(s.slice(close + 2, end).trim());
            const label = s.slice(i + 1, close);
            if (url && label.indexOf('\n') < 0) { flush(); out.push({ t: 'a', href: url, c: inline(label || url, depth + 1) }); i = end + 1; continue; }
          }
        }
      }
      if ((ch === 'h' || ch === 'H') && (i === 0 || /[\s(]/.test(s[i - 1]))) {
        const m = /^https?:\/\/[^\s<>"'`]{1,2000}/i.exec(s.slice(i, i + 2010));
        if (m) {
          let e = m[0].length;
          while (e && TRAIL.indexOf(m[0][e - 1]) >= 0) e--;
          const u = m[0].slice(0, e);
          const url = safeUrl(u);
          if (url) { flush(); out.push({ t: 'a', href: url, c: [{ t: 'text', v: u }] }); i += u.length; continue; }
        }
      }
      buf += ch; i++;
    }
    flush();
    return out;
  }
  // A heading: one to six # and a space, then the text without trailing spaces or a closing run of #. Read by hand, not by a pattern
  // with a lazy part and optional tails, which takes cubic time on a long line of spaces.
  const sp = (c) => c === ' ' || c === '\t';
  function heading(line) {
    let n = 0;
    while (n < line.length && n < 7 && line[n] === '#') n++;
    if (n < 1 || n > 6 || !sp(line[n])) return null;
    let a = n, e = line.length;
    while (a < e && sp(line[a])) a++;
    while (e > a && sp(line[e - 1])) e--;
    let k = e;
    while (k > a && line[k - 1] === '#') k--;
    if (k < e && (k === a || sp(line[k - 1]))) { e = k; while (e > a && sp(line[e - 1])) e--; }
    return { level: n, text: line.slice(a, e) };
  }
  const RE_HR = /^ {0,3}([-*_])([ \t]*\1){2,}[ \t]*$/, RE_FENCE = /^ {0,3}(`{3,}|~{3,})/;
  const RE_UL = /^( *)[-*+][ \t]+(.*)$/, RE_OL = /^( *)(\d{1,9})[.)][ \t]+(.*)$/, RE_TASK = /^\[([ xX])\][ \t]+(.*)$/;
  function listItem(m, ordered) {
    const indent = m[1].length, text = ordered ? m[3] : m[2], tk = RE_TASK.exec(text);
    return { level: Math.min(3, Math.floor(indent / 2)), ordered, start: ordered ? Number(m[2]) : 1, task: tk ? tk[1] !== ' ' : null, text: tk ? tk[2] : text };
  }
  // A run of list lines becomes nested lists by indent (two spaces a level, at most four levels).
  function buildList(items) {
    const root = { t: 'list', ordered: items[0].ordered, start: items[0].start, items: [] };
    const stack = [{ level: items[0].level, list: root }];
    for (const it of items) {
      while (stack.length > 1 && it.level < stack[stack.length - 1].level) stack.pop();
      let top = stack[stack.length - 1];
      if (it.level > top.level && top.list.items.length) {
        const parent = top.list.items[top.list.items.length - 1];
        const sub = { t: 'list', ordered: it.ordered, start: it.start, items: [] };
        parent.sub = sub; stack.push({ level: it.level, list: sub }); top = stack[stack.length - 1];
      }
      top.list.items.push({ task: it.task, c: inline(it.text, 0), sub: null });
    }
    return root;
  }
  function blocks(text, depth) {
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n'), out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      const f = RE_FENCE.exec(line);
      if (f) {
        const fence = f[1], body = [];
        i++;
        const closes = (l) => { const t = l.trim(); let k = 0; while (t[k] === fence[0]) k++; return k >= fence.length && k === t.length; };
        while (i < lines.length && !closes(lines[i])) { body.push(lines[i]); i++; }
        i++;
        out.push({ t: 'code', v: body.join('\n') });
        continue;
      }
      const hm = heading(line);
      if (hm) { out.push({ t: 'h', level: hm.level, c: inline(hm.text, 0) }); i++; continue; }
      if (RE_HR.test(line)) { out.push({ t: 'hr' }); i++; continue; }
      if (/^ {0,3}>/.test(line)) {
        const q = [];
        while (i < lines.length && /^ {0,3}>/.test(lines[i])) { q.push(lines[i].replace(/^ {0,3}> ?/, '')); i++; }
        out.push({ t: 'quote', c: depth < 2 ? blocks(q.join('\n'), depth + 1) : [{ t: 'p', c: inline(q.join('\n'), 0) }] });
        continue;
      }
      if (RE_UL.test(line) || RE_OL.test(line)) {
        const items = [];
        while (i < lines.length) {
          const u = RE_UL.exec(lines[i]), o = u ? null : RE_OL.exec(lines[i]);
          if (u) items.push(listItem(u, false)); else if (o) items.push(listItem(o, true));
          else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length) items[items.length - 1].text += '\n' + lines[i].trim();
          else break;
          i++;
        }
        out.push(buildList(items));
        continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && !RE_FENCE.test(lines[i]) && !heading(lines[i]) && !RE_HR.test(lines[i]) && !/^ {0,3}>/.test(lines[i]) && !RE_UL.test(lines[i]) && !RE_OL.test(lines[i])) { para.push(lines[i]); i++; }
      out.push({ t: 'p', c: inline(para.join('\n'), 0) });
    }
    return out;
  }
  const parseMarkdown = (text) => blocks(typeof text === 'string' ? text.slice(0, BODY_MAX) : '', 0);

  L.notes = {
    startOver, TYPES, TYPE_LABELS, TITLE_MAX, BODY_MAX, TAGS_MAX, NOTES_MAX, VERSIONS_MAX, VERSION_GAP_MS, STORE_MAX, TOMB_DAYS, KEYS_MAX, PRIV_NOTES_MAX, PRIV_CHARS_MAX, REC,
    cleanNote, cleanData, cleanPrivate, cleanKeys, mergeKeys, cleanFolder, cleanTags, splitCapture, readBackupPart,
    load, reloadKeys, drop, isReady, status: () => status, errorCode: () => errCode,
    list, get, find, folders, tags, counts, publicCount, create, capture, update, remove, restoreVersion, makePrivate, makePublic,
    forBackup, replaceAll, mergeFile, sync, replaceRemote, syncLine, parseMarkdown, safeUrl,
    _merge: merge, _fp: fpOf, _parseRecord: parseRecord, _openRecord: openRecord, _importKeys: importKeys, _seal: seal, _kidOf: kidOf, _newKey: newKeyB64,
    // Tests only: whether any notes key or notes data is held in this module (nothing may be after a lock).
    _held: () => keys !== null || data !== null || local !== null,
  };
})();
