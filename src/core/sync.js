(function () {
  'use strict';
  const L = (globalThis.LifeOS = globalThis.LifeOS || {});
  const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
  const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
  const API = 'https://www.googleapis.com';
  const FILE_NAME = 'lifeos-vault.json';
  const MAX_REMOTE = 64 * 1024 * 1024, TIMEOUT_MS = 30000;
  const NONCE_KEY = 'lifeos.oauth.state', CID_KEY = 'lifeos.oauth.client', SILENT_KEY = 'lifeos.oauth.silent';
  const ID_RE = /^[A-Za-z0-9_-]{5,200}$/;
  // v2.6.0: each vault made from 2.6.0 on has a copy of its own (settings.syncSlot): lifeos-vault-<slot>.json, lifeos-notes-<slot>.json and
  // lifeos-archive-<slot>-<year>.json. A vault from before keeps the names it already uses. A vault never reads or writes another's files.
  const VAULT_NAME_RE = /^lifeos-vault(-[a-z0-9]{12})?\.json$/;
  const slotOf = () => { const s = L.store.getState().settings.syncSlot; return typeof s === 'string' && /^[a-z0-9]{12}$/.test(s) ? s : ''; };
  const vaultName = () => { const s = slotOf(); return s ? 'lifeos-vault-' + s + '.json' : FILE_NAME; };
  const notesName = () => { const s = slotOf(); return s ? 'lifeos-notes-' + s + '.json' : NOTES_FILE; };
  const archiveFile = (name) => { const s = slotOf(); return s ? name.replace(/^lifeos-archive-/, 'lifeos-archive-' + s + '-') : name; };
  let token = null, tokenExp = 0, fetchImpl = null, returned = null;

  // Errors carry a stable code and a fixed message. Nothing from a response, URL or header is ever copied in.
  // Only errors made here (tracked in OWN) pass through api() with their message; any other error is replaced.
  const OWN = new WeakSet();
  function err(code, message) { const e = new Error(message); e.code = code; OWN.add(e); return e; }
  const getFetch = () => {
    const f = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!f) throw err('NO_FETCH', 'This browser cannot reach Google Drive.');
    return f;
  };
  function _setFetch(f) { fetchImpl = typeof f === 'function' ? f : null; }
  function _setToken(t, ttlSec) { token = t || null; tokenExp = t ? Date.now() + (ttlSec || 3600) * 1000 : 0; }
  const isConnected = () => !!token && Date.now() < tokenExp;
  function disconnect() { token = null; tokenExp = 0; }
  const expiresAt = () => (isConnected() ? tokenExp : 0);

  // ---- OAuth (implicit token flow, full-page redirect) ----
  function isAvailable(loc) {
    if (!loc) return false;
    if (loc.protocol === 'https:') return true;
    // Test-only exception: a local dev server on http://localhost or http://127.0.0.1.
    return loc.protocol === 'http:' && (loc.hostname === 'localhost' || loc.hostname === '127.0.0.1');
  }
  function validateClientId(id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9._-]{1,150}\.apps\.googleusercontent\.com$/.test(id.trim())) {
      throw err('BAD_CLIENT_ID', 'That does not look like a Google OAuth client ID (it ends with .apps.googleusercontent.com).');
    }
    return id.trim();
  }
  function newNonce() {
    const b = L._webcrypto.getRandomValues(new Uint8Array(16));
    return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  }
  function buildAuthUrl(clientId, redirectUri, nonce, silent) {
    const u = new URL(AUTH_URL);
    u.searchParams.set('client_id', validateClientId(clientId));
    u.searchParams.set('redirect_uri', redirectUri);
    u.searchParams.set('response_type', 'token');
    u.searchParams.set('scope', SCOPE);
    u.searchParams.set('state', nonce);
    u.searchParams.set('include_granted_scopes', 'false');
    // v2.6.3: the automatic reconnect at start asks Google not to show anything; when a sign-in or consent would be needed it comes
    // back with an error, which is dropped quietly (Connect in Settings still works as before).
    if (silent === true) u.searchParams.set('prompt', 'none');
    return u.toString();
  }
  function begin(clientId, env) {
    if (!isAvailable(env.loc)) throw err('NOT_HTTPS', 'Google Drive sync needs this page to be served over https.');
    const nonce = newNonce();
    const url = buildAuthUrl(clientId, env.loc.origin + env.loc.pathname, nonce, env.silent === true);
    env.storage.setItem(NONCE_KEY, nonce);
    if (env.silent === true) env.storage.setItem(SILENT_KEY, '1'); else env.storage.removeItem(SILENT_KEY);
    // v1.4.0: on the lock screen there is no vault to hold the client ID across the redirect; the tab's session storage carries it (never the token).
    if (env.keepClientId === true) env.storage.setItem(CID_KEY, validateClientId(clientId));
    return url;
  }
  function takeClientId(storage) {
    try { const v = storage.getItem(CID_KEY); storage.removeItem(CID_KEY); return typeof v === 'string' && /^[A-Za-z0-9._-]{1,150}\.apps\.googleusercontent\.com$/.test(v) ? v : ''; } catch (e) { return ''; }
  }
  // Returns null when the fragment is not an OAuth response. Throws a coded error when it is one but cannot be trusted.
  function parseFragment(hash, expectedNonce) {
    const raw = typeof hash === 'string' ? hash.replace(/^#/, '') : '';
    if (!raw) return null;
    const p = new URLSearchParams(raw);
    if (!p.has('access_token') && !p.has('error')) return null;
    const st = p.get('state');
    if (!expectedNonce || !st || st.length !== expectedNonce.length) throw err('STATE', 'The Google sign-in response could not be verified. Try connecting again.');
    let diff = 0;
    for (let i = 0; i < st.length; i++) diff |= st.charCodeAt(i) ^ expectedNonce.charCodeAt(i);
    if (diff) throw err('STATE', 'The Google sign-in response could not be verified. Try connecting again.');
    if (p.has('error')) throw err('DENIED', 'Google sign-in was cancelled or refused.');
    const t = p.get('access_token') || '';
    if (!/^[A-Za-z0-9._~+/=-]{20,2048}$/.test(t) || String(p.get('token_type') || '').toLowerCase() !== 'bearer') {
      throw err('BAD_TOKEN', 'Google returned an unexpected sign-in response.');
    }
    const sc = p.get('scope');
    if (sc && sc.split(/\s+/).indexOf(SCOPE) < 0) throw err('BAD_SCOPE', 'Google did not grant the Drive app-data permission.');
    const ttl = Math.min(86400, Math.max(60, parseInt(p.get('expires_in'), 10) || 3600));
    return { token: t, expiresIn: ttl };
  }
  // Runs at load, before anything else: take the token, then strip the fragment from the address bar.
  function consumeReturn(loc, storage, hist) {
    const hash = loc && loc.hash;
    if (!hash || !/(^#|&)(access_token|error)=/.test(hash)) return;
    let nonce = null, silent = false;
    try { hist.replaceState(null, '', loc.pathname + loc.search); } catch (e) { /* ignore */ }
    try { if (storage) { nonce = storage.getItem(NONCE_KEY); storage.removeItem(NONCE_KEY); silent = storage.getItem(SILENT_KEY) === '1'; storage.removeItem(SILENT_KEY); } } catch (e) { /* ignore */ }
    try {
      const r = parseFragment(hash, nonce);
      if (r) { _setToken(r.token, r.expiresIn); returned = silent ? { connected: true, silent: true } : { connected: true }; }
    } catch (e) { returned = silent ? { silentFailed: true } : { error: e.message }; }
  }
  function takeReturn() { const r = returned; returned = null; return r; }
  if (typeof location !== 'undefined' && typeof history !== 'undefined') {
    let ss = null;
    try { ss = sessionStorage; } catch (e) { /* unavailable */ }
    // Always run, even without sessionStorage, so a token fragment is stripped (and then rejected for lack of a nonce).
    consumeReturn(location, ss, history);
  }

  // ---- Drive REST ----
  // Read the body with a hard cap, even when Content-Length is missing (chunked); abort beyond it.
  async function readCapped(res, ctl) {
    if (!res.body || typeof res.body.getReader !== 'function') {
      const t = await res.text();
      if (t.length > MAX_REMOTE) throw err('TOO_LARGE', 'The Drive copy is larger than 64 MB, so it was rejected.');
      return t;
    }
    const rd = res.body.getReader(), parts = [];
    let n = 0;
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      n += value.byteLength;
      if (n > MAX_REMOTE) { try { ctl.abort(); rd.cancel(); } catch (e) { /* ignore */ } throw err('TOO_LARGE', 'The Drive copy is larger than 64 MB, so it was rejected.'); }
      parts.push(value);
    }
    const all = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { all.set(p, o); o += p.byteLength; }
    return new TextDecoder().decode(all);
  }
  async function api(url, o) {
    o = o || {};
    if (!isConnected()) { token = null; throw err('RECONNECT', 'Google sign-in has expired. Reconnect to continue.'); }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    let res, text = '';
    try {
      res = await getFetch()(url, {
        method: o.method || 'GET', body: o.body, signal: ctl.signal,
        headers: Object.assign({ Authorization: 'Bearer ' + token }, o.headers || {}),
        credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
      });
      const len = res.headers && res.headers.get && Number(res.headers.get('content-length'));
      if (len > MAX_REMOTE) throw err('TOO_LARGE', 'The Drive copy is larger than 64 MB, so it was rejected.');
      if (res.status !== 401 && res.status !== 412 && res.status !== 404) text = await readCapped(res, ctl);
    } catch (e) {
      if (OWN.has(e)) throw e;
      throw err(ctl.signal.aborted ? 'TIMEOUT' : 'NETWORK', ctl.signal.aborted ? 'Google Drive did not answer in time.' : 'Could not reach Google Drive.');
    } finally { clearTimeout(timer); }
    if (text.length > MAX_REMOTE) throw err('TOO_LARGE', 'The Drive copy is larger than 64 MB, so it was rejected.');
    if (res.status === 401) { token = null; tokenExp = 0; throw err('RECONNECT', 'Google sign-in has expired. Reconnect to continue.'); }
    if (res.status === 412) throw err('REMOTE_CHANGED', 'The Drive copy changed while syncing. Nothing was overwritten. Run sync again.');
    if (res.status === 404) return { status: 404, text: '', etag: '' };
    if (!res.ok) throw err('HTTP', 'Google Drive returned an error (HTTP ' + (Number(res.status) || 0) + ').');
    return { status: res.status, text, etag: (res.headers && res.headers.get && res.headers.get('etag')) || '' };
  }
  function json(text) {
    try { const v = JSON.parse(text); if (v && typeof v === 'object') return v; } catch (e) { /* fall through */ }
    throw err('REMOTE_INVALID', 'Google Drive sent an unexpected reply.');
  }
  // CR-5: the file this device synced with last (settings.sync.fileId) wins when Drive lists it; otherwise the newest. `copies` tells
  // the caller when Drive holds more than one LifeOS file.
  async function findFile(preferId) {
    const q = encodeURIComponent("name='" + vaultName() + "' and trashed=false");
    const r = await api(API + '/drive/v3/files?spaces=appDataFolder&q=' + q + '&orderBy=modifiedTime%20desc&pageSize=10&fields=' + encodeURIComponent('files(id,size,version)'));
    const files = json(r.text).files;
    if (!Array.isArray(files) || !files.length) return null;
    for (const x of files) if (!x || typeof x.id !== 'string' || !ID_RE.test(x.id)) throw err('REMOTE_INVALID', 'Google Drive sent an unexpected reply.');
    const f = (preferId && files.find((x) => x.id === preferId)) || files[0];
    const size = f.size === undefined ? 0 : Number(f.size);
    if (!isFinite(size) || size < 0) throw err('REMOTE_INVALID', 'Google Drive sent an unexpected reply.');
    if (size > MAX_REMOTE) throw err('TOO_LARGE', 'The Drive copy is larger than 64 MB, so it was rejected.');
    return { id: f.id, version: f.version === undefined ? '' : String(f.version).slice(0, 40), copies: files.length };
  }
  async function download(file) {
    const r = await api(API + '/drive/v3/files/' + file.id + '?alt=media');
    if (r.status === 404) throw err('REMOTE_CHANGED', 'The Drive copy changed while syncing. Nothing was overwritten. Run sync again.');
    return r;
  }
  async function upload(file, text, etag) {
    if (text.length > MAX_REMOTE) throw err('TOO_LARGE', 'The vault is larger than 64 MB, so nothing was uploaded. Your data on this device is unchanged. Delete old entries, study sessions, takeaways, activities, logged contacts, facts or long notes, then sync again.');
    if (!file) {
      // CR-5: another device may have created the file since this sync listed Drive; never create a second one.
      if (await findFile()) throw err('REMOTE_CHANGED', 'The Drive copy changed while syncing. Nothing was overwritten. Run sync again.');
      const b = 'lifeos' + newNonce();
      const body = '--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
        JSON.stringify({ name: vaultName(), parents: ['appDataFolder'] }) + '\r\n--' + b +
        '\r\nContent-Type: application/json\r\n\r\n' + text + '\r\n--' + b + '--';
      const r = await api(API + '/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', body, headers: { 'Content-Type': 'multipart/related; boundary=' + b } });
      const id = json(r.text).id;
      if (typeof id !== 'string' || !ID_RE.test(id)) throw err('REMOTE_INVALID', 'Google Drive sent an unexpected reply.');
      return id;
    }
    // Re-read the file version right before writing, and also send the etag when Drive gave us one.
    const cur = await api(API + '/drive/v3/files/' + file.id + '?fields=id,version');
    if (cur.status === 404 || String(json(cur.text).version === undefined ? '' : json(cur.text).version) !== file.version) {
      throw err('REMOTE_CHANGED', 'The Drive copy changed while syncing. Nothing was overwritten. Run sync again.');
    }
    const headers = { 'Content-Type': 'application/json' };
    if (etag) headers['If-Match'] = etag;
    const r = await api(API + '/upload/drive/v3/files/' + file.id + '?uploadType=media&fields=id', { method: 'PATCH', body: text, headers });
    if (r.status === 404) throw err('REMOTE_CHANGED', 'The Drive copy changed while syncing. Nothing was overwritten. Run sync again.');
    return file.id;
  }

  // ---- archive files (v1.2.0 part B): one named file per year in the same appDataFolder; the vault file is never touched ----
  const ARCHIVE_RE = /^lifeos-archive-\d{4}\.json$/;
  async function findNamed(name) {
    if (!ARCHIVE_RE.test(name)) throw err('BAD_NAME', 'That is not an archive file name.');
    const q = encodeURIComponent("name='" + archiveFile(name) + "' and trashed=false");
    const r = await api(API + '/drive/v3/files?spaces=appDataFolder&q=' + q + '&orderBy=modifiedTime%20desc&pageSize=10&fields=' + encodeURIComponent('files(id,size,version)'));
    const files = json(r.text).files;
    if (!Array.isArray(files) || !files.length) return null;
    const f = files[0];
    if (!f || typeof f.id !== 'string' || !ID_RE.test(f.id)) throw err('REMOTE_INVALID', 'Google Drive sent an unexpected reply.');
    if (f.size !== undefined && (!isFinite(Number(f.size)) || Number(f.size) > MAX_REMOTE)) throw err('TOO_LARGE', 'The Drive copy is larger than 64 MB, so it was rejected.');
    return { id: f.id, version: f.version === undefined ? '' : String(f.version).slice(0, 40) };
  }
  async function putNamed(name, text) {
    const file = await findNamed(name);
    if (text.length > MAX_REMOTE) throw err('TOO_LARGE', 'The archive is larger than 64 MB, so nothing was uploaded.');
    if (!file) {
      const b = 'lifeos' + newNonce();
      const body = '--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify({ name: archiveFile(name), parents: ['appDataFolder'] }) + '\r\n--' + b +
        '\r\nContent-Type: application/json\r\n\r\n' + text + '\r\n--' + b + '--';
      const r = await api(API + '/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', body, headers: { 'Content-Type': 'multipart/related; boundary=' + b } });
      const id = json(r.text).id;
      if (typeof id !== 'string' || !ID_RE.test(id)) throw err('REMOTE_INVALID', 'Google Drive sent an unexpected reply.');
      return id;
    }
    const r = await api(API + '/upload/drive/v3/files/' + file.id + '?uploadType=media&fields=id', { method: 'PATCH', body: text, headers: { 'Content-Type': 'application/json' } });
    if (r.status === 404) throw err('REMOTE_CHANGED', 'The Drive copy changed while syncing. Nothing was overwritten. Run sync again.');
    return file.id;
  }
  async function getNamed(name) {
    const file = await findNamed(name);
    if (!file) throw err('NOT_FOUND', 'That archive is not on Drive.');
    const r = await download(file);
    return r.text;
  }

  // ---- v2.9.0: the hub (src/core/hub.js) reads the feed files Live, Work and Ppl write to this same appDataFolder ----
  // Reads only: a GET of the file list or of one file's content. Dashboard never writes or deletes another app's file.
  const HUB_PATH_RE = /^\/drive\/v3\/files(\?spaces=appDataFolder&[A-Za-z0-9%=&._'()-]{1,400}|\/[A-Za-z0-9_-]{5,200}\?alt=media)$/;
  function hubGet(path, o) {
    if ((o && o.method && o.method !== 'GET') || typeof path !== 'string' || !HUB_PATH_RE.test(path)) return Promise.reject(err('BAD_NAME', 'Dashboard only reads the other apps\' feed files.'));
    return api(API + path, { method: 'GET' });
  }

  // ---- v2.5.0: the notes file, a second file next to the vault in the same appDataFolder ----
  // A notes sync target for L.notes.sync: get() reads the newest notes file with its version and etag; put() writes it only when the
  // file is still the one just read (the version is read again first, and the etag is sent as If-Match), and never makes a second file.
  const NOTES_FILE = 'lifeos-notes.json';
  const changedNotes = () => err('REMOTE_CHANGED', 'The Drive notes copy changed while syncing. Nothing was overwritten. Run sync again.');
  async function findNotes() {
    const q = encodeURIComponent("name='" + notesName() + "' and trashed=false");
    const r = await api(API + '/drive/v3/files?spaces=appDataFolder&q=' + q + '&orderBy=modifiedTime%20desc&pageSize=10&fields=' + encodeURIComponent('files(id,size,version)'));
    const files = json(r.text).files;
    if (!Array.isArray(files) || !files.length) return null;
    for (const x of files) if (!x || typeof x.id !== 'string' || !ID_RE.test(x.id)) throw err('REMOTE_INVALID', 'Google Drive sent an unexpected reply.');
    const f = files[0];
    const size = f.size === undefined ? 0 : Number(f.size);
    if (!isFinite(size) || size < 0) throw err('REMOTE_INVALID', 'Google Drive sent an unexpected reply.');
    if (size > MAX_REMOTE) throw err('TOO_LARGE', 'The Drive notes copy is larger than 64 MB, so it was rejected.');
    return { id: f.id, version: f.version === undefined ? '' : String(f.version).slice(0, 40) };
  }
  async function getNotesCopy() {
    const f = await findNotes();
    if (!f) return null;
    const r = await api(API + '/drive/v3/files/' + f.id + '?alt=media');
    if (r.status === 404) throw changedNotes();
    return { text: r.text, tag: { id: f.id, version: f.version, etag: r.etag } };
  }
  async function putNotesCopy(text, tag) {
    if (typeof text !== 'string' || text.length > MAX_REMOTE) throw err('TOO_LARGE', 'The notes are larger than 64 MB, so nothing was uploaded.');
    if (!tag) {
      if (await findNotes()) throw changedNotes();
      const b = 'lifeos' + newNonce();
      const body = '--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify({ name: notesName(), parents: ['appDataFolder'] }) + '\r\n--' + b +
        '\r\nContent-Type: application/json\r\n\r\n' + text + '\r\n--' + b + '--';
      const r = await api(API + '/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', body, headers: { 'Content-Type': 'multipart/related; boundary=' + b } });
      const id = json(r.text).id;
      if (typeof id !== 'string' || !ID_RE.test(id)) throw err('REMOTE_INVALID', 'Google Drive sent an unexpected reply.');
      return { id, version: '', etag: '' };
    }
    if (typeof tag.id !== 'string' || !ID_RE.test(tag.id)) throw err('BAD_DECISION', 'Nothing to apply.');
    const cur = await api(API + '/drive/v3/files/' + tag.id + '?fields=id,version');
    if (cur.status === 404) throw changedNotes();
    const cj = json(cur.text);
    if (String(cj.version === undefined ? '' : cj.version).slice(0, 40) !== tag.version) throw changedNotes();
    const headers = { 'Content-Type': 'application/json' };
    if (tag.etag) headers['If-Match'] = tag.etag;
    const r = await api(API + '/upload/drive/v3/files/' + tag.id + '?uploadType=media&fields=id', { method: 'PATCH', body: text, headers });
    if (r.status === 404) throw changedNotes();
    return { id: tag.id, version: '', etag: '' };
  }
  const notesTarget = () => ({ name: 'drive', get: getNotesCopy, put: putNotesCopy });

  // ---- change detection ----
  function stable(v) {
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
    return JSON.stringify(v);
  }
  // Fingerprint of the content that counts as "changed": everything except the audit log and sync bookkeeping.
  async function fingerprint(state, legacy) {
    const s = JSON.parse(JSON.stringify(state));
    delete s.audit; delete s.ops;
    if (s.settings) { delete s.settings.sync; delete s.settings.setup; }
    // v2.0.0: the NAS token and bookkeeping describe this device, not the content.
    if (s.settings) delete s.settings.nas;
    // v2.6.3: so does the AI provider and key, which never leave this device in a sync copy.
    if (s.settings && !legacy) delete s.settings.provider;
    const d = await L._webcrypto.subtle.digest('SHA-256', new TextEncoder().encode(stable(s)));
    return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, '0')).join('');
  }
  const count = (a) => (Array.isArray(a) ? a.length : 0);
  const summary = (meta, state, schema) => ({ rev: meta.rev, updatedAt: meta.updatedAt, entries: count(state.entries), projects: count(state.projects), pipeline: count(state.pipeline), goals: count(state.goals), maintenance: count(state.maintenance), renewals: count(state.renewals), activities: count(state.activities), habits: count(state.habits), cycle: !!state.cycle, priv: !!state.priv, schema });

  async function inspect(text, passphrase) {
    let envObj;
    try { envObj = JSON.parse(text); } catch (e) { throw err('REMOTE_INVALID', 'The Drive file is not a valid Dashboard vault.'); }
    try { return await L.store.inspectEnvelope(envObj, passphrase); }
    catch (e) {
      if (e && (e.code === 'NEED_PASSPHRASE' || e.code === 'WRONG_PASSPHRASE')) throw e;
      const m = String((e && e.message) || '');
      if (m.indexOf('Vault revision check') === 0) throw err('TAMPER', 'The Drive copy failed its revision check (the outer and inner revision numbers disagree). It was rejected.');
      throw err('REMOTE_INVALID', 'The Drive file is not a valid Dashboard vault.');
    }
  }

  // CR-1: fp and keySalt describe the state that was uploaded or adopted, captured when the envelope was exported (inside the store's
  // serial queue) or before the adopt. An edit saved while the upload was on the wire is therefore still seen as a local change.
  async function bookkeeping(clientId, remoteRev, fileId, action, fp, keySalt) {
    const S = L.store;
    await S.commit((x) => {
      x.settings.sync = { clientId, remoteRev, fp, fileId, keySalt };
      if (L.ops && x.ops) L.ops.markSync(x, L.metrics.todayISO(), L.store.getMeta().rev);
      if (!Array.isArray(x.audit)) x.audit = [];
      x.audit.push({ ts: new Date().toISOString(), action });
      while (x.audit.length > 200) x.audit.shift();
    }, { quiet: true });
  }
  // v2.6.3: every upload is a sync copy (no AI provider or key, no NAS token) and returns its state (the base of the next merge).
  const exportSnap = (minRev) => L.store.exportForSync(minRev, (st) => fingerprint(st));
  // A fingerprint recorded before 2.6.3 counted the AI provider: an unchanged vault still matches it, so the update alone is no change.
  const sameAsSynced = async (st, recorded) => (await fingerprint(st)) === recorded || (await fingerprint(st, true)) === recorded;
  const b64 = (u8) => btoa(String.fromCharCode.apply(null, u8));
  const hide = (o, ctx) => { Object.defineProperty(o, '_ctx', { value: ctx, enumerable: false }); return o; };

  // Compare local and Drive. Uploads when safe; otherwise returns a decision request and writes nothing.
  // v2.6.3: opts.merge: when Drive changed, take it (only Drive changed) or merge it with this device's changes (both changed) through
  // L.merge.resolve; only what cannot be merged safely still comes back as a decision. A Drive copy that changes while this runs is read
  // again (up to three tries).
  async function run(opts) {
    opts = opts || {};
    if (!opts.merge) return runOnce(opts);
    for (let i = 0; ; i++) {
      try { return await runOnce(opts); }
      catch (e) { if (!e || e.code !== 'REMOTE_CHANGED' || i >= 2) throw e; }
    }
  }
  async function runOnce(opts) {
    const S = L.store;
    const cur = S.getState();
    const sy = cur.settings.sync;
    const clientId = sy.clientId;
    const file = await findFile(sy.fileId);
    const fp = await fingerprint(cur), saltId = S.saltId();
    if (!file) {
      const ex = await exportSnap();
      const id = await upload(null, JSON.stringify(ex.env), '');
      await bookkeeping(clientId, ex.env.rev, id, 'sync: uploaded to Drive', ex.snap, ex.saltId);
      await S.saveSyncBase('drive', ex.env.rev, ex.state);
      return { kind: 'uploaded', rev: ex.env.rev, outgoing: L.merge.changes(S.defaultState(), ex.state) };
    }
    const copies = file.copies > 1 ? { copies: file.copies } : {};
    const dl = await download(file);
    const info = await inspect(dl.text, opts.passphrase);
    const rr = info.meta.rev;
    if (rr < sy.remoteRev) throw err('ROLLBACK', 'The Drive copy is older than the last sync. It was rejected as a possible rollback and nothing changed.');
    // A different passphrase on Drive (salt differs) counts as a local change: after a passphrase change the Drive copy
    // must be re-uploaded under the new key, and a newer Drive copy under the old key must never be adopted silently.
    // keySalt records the key in use at the last sync, which tells "this device changed its passphrase" apart from
    // "another device did". Without a record, an unchanged Drive copy under another key can only mean a local change.
    const keyDiffers = !info.sameKey, remoteChanged = rr > sy.remoteRev;
    const localKeyChanged = keyDiffers && (!remoteChanged || (!!sy.keySalt && sy.keySalt !== S.saltId()));
    const unchanged = sy.fp ? await sameAsSynced(cur, sy.fp) : fp === (await fingerprint(S.validateState(S.defaultState())));
    const localChanged = !unchanged || localKeyChanged;
    if (!remoteChanged && !localChanged) {
      await S.commit(async (x) => {
        if (L.ops && x.ops) L.ops.markSync(x, L.metrics.todayISO(), S.getMeta().rev);
        // v2.6.3: a fingerprint recorded before 2.6.3 is brought up to date, so the automatic sync does not keep finding a change.
        if (x.settings.sync.fp !== fp && (await fingerprint(x)) === fp) x.settings.sync.fp = fp;
      }, { quiet: true });
      if (opts.merge && !keyDiffers && !(await S.loadSyncBase('drive', rr))) await S.saveSyncBase('drive', rr, info.state);
      return Object.assign({ kind: 'in-sync', rev: rr }, copies);
    }
    if (!remoteChanged) {
      const ex = await exportSnap(Math.max(rr, sy.remoteRev) + 1);
      const id = await upload(file, JSON.stringify(ex.env), dl.etag);
      await bookkeeping(clientId, ex.env.rev, id, 'sync: uploaded to Drive', ex.snap, ex.saltId);
      await S.saveSyncBase('drive', ex.env.rev, ex.state);
      return Object.assign({ kind: 'uploaded', rev: ex.env.rev, outgoing: L.merge.changes(info.state, ex.state) }, copies);
    }
    if (opts.merge && L.merge) {
      const m = await L.merge.resolve({
        target: 'drive', where: 'Drive', info, remoteText: dl.text, lastRev: sy.remoteRev, localChanged, keyDiffers, fp,
        write: (text) => upload(file, text, dl.etag), remoteTag: file.id,
        book: (rev, id, action, f, salt) => bookkeeping(clientId, rev, id, action, f, salt),
      });
      if (m) return Object.assign(m, copies);
    }
    const lm = S.getMeta();
    // An older-format Drive copy has no projects, pipeline (before schema 3), cycle, daily checks, workout types, body targets (before schema 4) or goals (before schema 5): using it would drop this device's data.
    const dropped = S.droppedData(cur, Object.defineProperty(Object.assign({}, info.state), 'sourceSchema', { value: info.sourceSchema, enumerable: false })), dropsWork = dropped.length > 0;
    return hide(Object.assign({
      kind: localChanged ? 'conflict' : 'download-offer',
      local: summary(lm, cur, cur.schema), remote: summary(info.meta, info.state, info.sourceSchema), passphraseDiffers: keyDiffers, dropsWork, dropped,
    }, copies), { file, dl, info, clientId, fp, saltId, dropsWork, dropped });
  }

  // choice: 'download' (offer), or 'remote' | 'local' | 'cancel' (conflict). Conflict resolutions first save the losing copy via saveBackup(text, name).
  async function apply(decision, choice, opts) {
    opts = opts || {};
    const ctx = decision && decision._ctx;
    if (!ctx) throw err('BAD_DECISION', 'Nothing to apply.');
    const S = L.store;
    const stamp = L.metrics.todayISO();
    if (choice === 'cancel' || choice === 'skip') return { kind: 'cancelled' };
    const wantsRemote = (decision.kind === 'download-offer' && choice === 'download') || (decision.kind === 'conflict' && choice === 'remote');
    const wantsLocal = decision.kind === 'conflict' && choice === 'local';
    if (!wantsRemote && !wantsLocal) throw err('BAD_CHOICE', 'Unknown choice.');
    if (wantsRemote && ctx.dropsWork && opts.allowWorkLoss !== true) {
      throw err('OLDER_FORMAT', S.lossWhy(ctx.dropped || [], ctx.info.sourceSchema < 14, 'The Drive copy') + 'Using it would remove this device\'s ' + S.lossText(S.getState(), null, ctx.dropped || []) + '. Nothing was replaced. Tick the box to go ahead.');
    }
    // CR-6: a passphrase change on this device since the check would be undone by adopting (the fingerprint ignores the key).
    if (S.saltId() !== ctx.saltId) throw err('LOCAL_CHANGED', 'This device changed after the Drive copy was checked. Nothing was replaced. Run sync again.');
    // The offer was made because this device had no changes. If it changed since, do not replace it.
    if (decision.kind === 'download-offer' && (await fingerprint(S.getState())) !== ctx.fp) {
      throw err('LOCAL_CHANGED', 'This device changed after the Drive copy was checked. Nothing was replaced. Run sync again.');
    }
    if (decision.kind === 'conflict') {
      if (typeof opts.saveBackup !== 'function') throw err('NEED_BACKUP', 'A backup of the losing copy is required first.');
      if (wantsRemote) await opts.saveBackup(JSON.stringify(await S.exportEnvelope()), 'lifeos-local-copy-' + stamp + '.json');
      else await opts.saveBackup(ctx.dl.text, 'lifeos-drive-copy-' + stamp + '.json');
    }
    if (wantsRemote) {
      const afp = await fingerprint(ctx.info.state);
      await S.adoptEnvelope(ctx.info);
      await bookkeeping(ctx.clientId, ctx.info.meta.rev, ctx.file.id, 'sync: downloaded from Drive', afp, S.saltId());
      await S.saveSyncBase('drive', ctx.info.meta.rev, ctx.info.state);
      return { kind: 'downloaded', rev: ctx.info.meta.rev };
    }
    await S.keepNotesKeysOf(ctx.info.state);
    const ex = await exportSnap(ctx.info.meta.rev + 1);
    const id = await upload(ctx.file, JSON.stringify(ex.env), ctx.dl.etag);
    await bookkeeping(ctx.clientId, ex.env.rev, id, 'sync: uploaded to Drive', ex.snap, ex.saltId);
    await S.saveSyncBase('drive', ex.env.rev, ex.state);
    return { kind: 'uploaded', rev: ex.env.rev };
  }

  // ---- v1.4.0: use the Drive copy as the first vault on a new device (lock screen, no vault yet) ----
  // fetchCopy lists and downloads with the same caps and checks as a sync download. installCopy opens it with the passphrase through
  // store.installEnvelope (the same revision check and validation as sync.inspect), then records the sync bookkeeping.
  // v2.6.0: Drive may hold the copies of more than one vault (each vault made from 2.6.0 on has its own file). The newest few are tried,
  // newest first, and the one the passphrase opens is used. Nothing on Drive is changed.
  const MAX_TRY = 5;
  async function listCopies() {
    const q = encodeURIComponent("name contains 'lifeos-vault' and trashed=false");
    const r = await api(API + '/drive/v3/files?spaces=appDataFolder&q=' + q + '&orderBy=modifiedTime%20desc&pageSize=100&fields=' + encodeURIComponent('files(id,name,size,version)'));
    const files = json(r.text).files;
    if (!Array.isArray(files)) throw err('REMOTE_INVALID', 'Google Drive sent an unexpected reply.');
    const out = [];
    for (const x of files) {
      if (!x || typeof x.id !== 'string' || !ID_RE.test(x.id)) throw err('REMOTE_INVALID', 'Google Drive sent an unexpected reply.');
      if (typeof x.name !== 'string' || !VAULT_NAME_RE.test(x.name)) continue;
      const size = x.size === undefined ? 0 : Number(x.size);
      if (!isFinite(size) || size < 0) throw err('REMOTE_INVALID', 'Google Drive sent an unexpected reply.');
      out.push({ id: x.id, version: x.version === undefined ? '' : String(x.version).slice(0, 40), size });
    }
    return out;
  }
  async function readCopy(file) {
    if (file.size > MAX_REMOTE) throw err('TOO_LARGE', 'The Drive copy is larger than 64 MB, so it was rejected.');
    const dl = await download(file);
    let env;
    try { env = JSON.parse(dl.text); L.vault.parseEnvelope(env); } catch (e) { throw err('REMOTE_INVALID', 'The Drive file is not a valid Dashboard vault.'); }
    return env;
  }
  async function fetchCopy() {
    const list = await listCopies();
    if (!list.length) throw err('NOT_FOUND', 'No Dashboard copy was found in this Google Drive.');
    const files = list.slice(0, MAX_TRY);
    const env = await readCopy(files[0]);
    return hide({ copies: list.length }, { files, first: env });
  }
  async function installCopy(copy, passphrase, clientId) {
    const ctx = copy && copy._ctx;
    if (!ctx) throw err('BAD_DECISION', 'Nothing to install.');
    let info = null, file = null, wrong = null;
    for (let i = 0; i < ctx.files.length && !info; i++) {
      // An older copy that cannot be read is passed over; the newest one was checked when it was found.
      let env;
      if (i === 0) env = ctx.first;
      else { try { env = await readCopy(ctx.files[i]); } catch (e) { if (e && (e.code === 'REMOTE_INVALID' || e.code === 'TOO_LARGE' || e.code === 'REMOTE_CHANGED')) continue; throw e; } }
      try { info = await L.store.installEnvelope(env, passphrase); file = ctx.files[i]; }
      catch (e) {
        if (e && e.code === 'WRONG_PASSPHRASE') { wrong = e; continue; }
        if (e && e.code === 'NEED_PASSPHRASE') throw e;
        if (e && e.message === 'VAULT_EXISTS') throw err('VAULT_EXISTS', 'This device already has a vault. Nothing was replaced.');
        if (String((e && e.message) || '').indexOf('Vault revision check') === 0) throw err('TAMPER', 'The Drive copy failed its revision check (the outer and inner revision numbers disagree). It was rejected.');
        throw err('REMOTE_INVALID', 'The Drive file is not a valid Dashboard vault.');
      }
    }
    if (!info && wrong && ctx.files.length > 1) { const e = new Error('None of the newest ' + ctx.files.length + ' Dashboard copies on Drive opens with that passphrase.'); e.code = 'WRONG_PASSPHRASE'; throw e; }
    if (!info) throw wrong || err('REMOTE_INVALID', 'The Drive file is not a valid Dashboard vault.');
    const id = typeof clientId === 'string' && clientId ? validateClientId(clientId) : '';
    if (id) { await bookkeeping(id, info.meta.rev, file.id, 'sync: downloaded from Drive', await fingerprint(info.state), L.store.saltId()); await L.store.saveSyncBase('drive', info.meta.rev, info.state); }
    return { kind: 'downloaded', rev: info.meta.rev };
  }

  L.sync = {
    fetchCopy, installCopy, takeClientId,
    SCOPE, FILE_NAME, MAX_REMOTE, isAvailable, validateClientId, buildAuthUrl, begin, parseFragment, consumeReturn, takeReturn,
    isConnected, expiresAt, disconnect, run, apply, fingerprint, putNamed, getNamed, hubGet, notesTarget, NOTES_FILE, vaultName, notesName, _setFetch, _setToken,
    // shared with the NAS target (src/core/nas.js): the same summary, fingerprint and snapshot export
    _shared: { summary, hide, exportSnap, fingerprint, sameAsSynced, OWN, err },
  };
})();
