/* Hub feed: how Live, Work and Ppl hand a summary of their data to Dashboard.

   The same file is kept in each app's repo (docs/HUB-FEED.md has the format).

   How it works
   - Each app writes one small file, hub-feed-<app>.json, into the hidden
     app-data folder of your Google Drive, next to its own sync file. All the
     apps use the same Google OAuth client, so they share that folder, and
     Dashboard can read the file. Nothing else can.
   - The file holds only what Dashboard needs (totals, statuses and dates,
     never free-text notes), locked with your hub code: AES-256-GCM with a key
     from PBKDF2-SHA256, 600,000 rounds. The app's name is bound into the
     lock, so one app's file can never be passed off as another's.
   - The hub code is made in Dashboard and typed once into each app. It is
     not your sync passphrase, so knowing one does not open the other.
   - An app writes its feed after each sync, and only when it changed.
     Dashboard only ever reads the feeds.

   No DOM code here. The apps call it. */
(function (root) {
  'use strict';

  const V = 1;
  const SOURCES = ['live', 'work', 'ppl', 'leads', 'channelvu', 'pardesi', 'thinkers'];
  const KDF_ITERATIONS = 600000;
  const MAX_FILE = 4 * 1024 * 1024;
  const FILE_ID_RE = /^[A-Za-z0-9_-]{5,200}$/;
  const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

  const cryptoObj = () => root.crypto;
  const subtle = () => root.crypto.subtle;

  function err(code, message) { const e = new Error(message); e.code = code; e.hub = true; return e; }
  function hex(bytes) { return Array.from(bytes, (x) => x.toString(16).padStart(2, '0')).join(''); }
  function b64(bytes) { let s = ''; const b = new Uint8Array(bytes); for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return root.btoa ? root.btoa(s) : Buffer.from(s, 'binary').toString('base64'); }
  function unb64(str) { const s = root.atob ? root.atob(str) : Buffer.from(str, 'base64').toString('binary'); const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out; }
  function checkSource(source) { if (!SOURCES.includes(source)) throw err('BAD_SOURCE', 'Unknown app for the hub feed.'); return source; }
  const fileName = (source) => `hub-feed-${checkSource(source)}.json`;
  const aad = (source) => new TextEncoder().encode(`hub-feed/v${V}/${source}`);

  // Same content, ignoring key order: used to skip a write that changes nothing.
  function canon(v) {
    if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
    if (v && typeof v === 'object') return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
    return JSON.stringify(v === undefined ? null : v);
  }
  // A short fingerprint (cyrb53, two seeds): enough to notice that the feed changed.
  function fingerprint(v) {
    const s = canon(v);
    const one = (seed) => {
      let h1 = 0xdeadbeef ^ seed; let h2 = 0x41c6ce57 ^ seed;
      for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
      h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
      h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
      return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
    };
    return one(1) + one(2);
  }

  // ---------- The hub code ----------
  // Dashboard offers a made-up code: 24 letters and digits in groups of 4 (about 120 bits). You may type your own instead.
  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  function newCode() {
    const r = cryptoObj().getRandomValues(new Uint8Array(24));
    let s = '';
    for (let i = 0; i < 24; i++) { s += CODE_CHARS[r[i] & 31]; if (i % 4 === 3 && i < 23) s += '-'; }
    return s;
  }
  // Spaces at either end are dropped, so a pasted code still works.
  const cleanCode = (c) => (typeof c === 'string' ? c.trim() : '');
  function codeProblem(c) {
    const s = cleanCode(c);
    if (!s) return 'Paste the hub code from Dashboard (Settings, Connected apps).';
    if (s.length < 12) return 'The hub code needs at least 12 characters. Copy it from Dashboard.';
    if (s.length > 200) return 'The hub code is too long. Copy it from Dashboard.';
    return '';
  }

  // ---------- Lock and unlock ----------
  const keyCache = new Map();
  async function keyFor(code, saltB64, iterations) {
    const id = `${iterations}:${saltB64}:${code}`;
    if (keyCache.has(id)) return keyCache.get(id);
    const base = await subtle().importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, ['deriveKey']);
    const key = await subtle().deriveKey({ name: 'PBKDF2', salt: unb64(saltB64), iterations, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    if (keyCache.size >= 8) keyCache.clear();
    keyCache.set(id, key);
    return key;
  }
  function forget() { keyCache.clear(); }
  // One salt per code for this session, so writing a feed again does not redo the slow key step.
  const salts = new Map();
  function saltFor(code) {
    if (!salts.has(code)) { if (salts.size >= 4) salts.clear(); salts.set(code, b64(cryptoObj().getRandomValues(new Uint8Array(16)))); }
    return salts.get(code);
  }
  async function seal(source, appVersion, data, code, writtenAt) {
    checkSource(source);
    if (codeProblem(code)) throw err('BAD_CODE', codeProblem(code));
    const pass = cleanCode(code);
    const salt = saltFor(pass);
    const iv = cryptoObj().getRandomValues(new Uint8Array(12));
    const key = await keyFor(pass, salt, KDF_ITERATIONS);
    const body = JSON.stringify({ app: 'hub-feed', kind: 'feed', v: V, source, appVersion: VERSION_RE.test(String(appVersion)) ? String(appVersion) : '0.0.0', written: new Date(writtenAt || Date.now()).toISOString(), data });
    const ct = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: aad(source) }, key, new TextEncoder().encode(body));
    const text = JSON.stringify({ app: 'hub-feed', kind: 'feed', v: V, source, sealed: true, kdf: 'PBKDF2-SHA256', iterations: KDF_ITERATIONS, salt, iv: b64(iv), ct: b64(ct) });
    if (text.length > MAX_FILE) throw err('TOO_LARGE', 'The feed for Dashboard is too large.');
    return text;
  }
  // Returns { source, appVersion, written (ms), data }. data is still untrusted: each reader cleans it.
  async function unseal(text, code, source) {
    checkSource(source);
    if (typeof text !== 'string' || text.length > MAX_FILE) throw err('INVALID', 'The feed file is not readable.');
    let file;
    try { file = JSON.parse(text); } catch (e) { throw err('INVALID', 'The feed file is damaged.'); }
    if (!file || file.app !== 'hub-feed' || file.kind !== 'feed' || file.v !== V || file.source !== source || !file.sealed ||
      typeof file.salt !== 'string' || typeof file.iv !== 'string' || typeof file.ct !== 'string' || file.salt.length > 64 || file.iv.length > 64) throw err('INVALID', 'The feed file is not a hub feed.');
    const iterations = Math.min(5000000, Math.max(100000, Number(file.iterations) || KDF_ITERATIONS));
    let body;
    try {
      const key = await keyFor(cleanCode(code), file.salt, iterations);
      const plain = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(file.iv), additionalData: aad(source) }, key, unb64(file.ct));
      body = JSON.parse(new TextDecoder().decode(plain));
    } catch (e) {
      throw err('BAD_CODE', 'The hub code does not open this feed. Use the same hub code in the app and in Dashboard.');
    }
    if (!body || body.app !== 'hub-feed' || body.kind !== 'feed' || body.v !== V || body.source !== source || !body.data || typeof body.data !== 'object') throw err('INVALID', 'The feed file is not a hub feed.');
    const written = Date.parse(body.written);
    return { source, appVersion: VERSION_RE.test(String(body.appVersion)) ? String(body.appVersion) : '', written: Number.isFinite(written) ? written : 0, data: body.data };
  }

  // ---------- Drive ----------
  // api(path, { method, body, headers }) is the app's own Drive call (signed in with the drive.appdata scope).
  // It takes a path under https://www.googleapis.com and returns { status, text }, with 404 as { status: 404 }.
  function parse(text) {
    try { const v = JSON.parse(text); if (v && typeof v === 'object') return v; } catch (e) { /* fall through */ }
    throw err('INVALID', 'Google Drive sent an unexpected answer.');
  }
  function drive(api) {
    async function find(source) {
      const q = encodeURIComponent(`name='${fileName(source)}' and trashed=false`);
      const r = await api(`/drive/v3/files?spaces=appDataFolder&q=${q}&orderBy=modifiedTime%20desc&pageSize=10&fields=${encodeURIComponent('files(id,size)')}`);
      const files = parse(r.text).files;
      if (!Array.isArray(files)) throw err('INVALID', 'Google Drive sent an unexpected answer.');
      const out = [];
      for (const f of files) {
        if (!f || typeof f.id !== 'string' || !FILE_ID_RE.test(f.id)) throw err('INVALID', 'Google Drive sent an unexpected answer.');
        out.push({ id: f.id, size: Number(f.size) || 0 });
      }
      return out;
    }
    // Writes the feed: replaces the newest copy, or makes the first one. Older copies are left alone.
    async function write(source, text) {
      if (typeof text !== 'string' || text.length > MAX_FILE) throw err('TOO_LARGE', 'The feed for Dashboard is too large.');
      const files = await find(source);
      if (files.length) {
        const r = await api(`/upload/drive/v3/files/${files[0].id}?uploadType=media&fields=id`, { method: 'PATCH', body: text, headers: { 'Content-Type': 'application/json' } });
        if (r.status !== 404) return files[0].id;
      }
      const b = `hubfeed${hex(cryptoObj().getRandomValues(new Uint8Array(8)))}`;
      const body = `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name: fileName(source), parents: ['appDataFolder'] })}\r\n--${b}\r\nContent-Type: application/json\r\n\r\n${text}\r\n--${b}--`;
      const r = await api('/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', body, headers: { 'Content-Type': `multipart/related; boundary=${b}` } });
      const id = parse(r.text).id;
      if (typeof id !== 'string' || !FILE_ID_RE.test(id)) throw err('INVALID', 'Google Drive sent an unexpected answer.');
      return id;
    }
    // The newest copy's text, or null when the app has not written a feed yet.
    async function read(source) {
      const files = await find(source);
      if (!files.length) return null;
      if (files[0].size > MAX_FILE) throw err('TOO_LARGE', 'The feed file is too large.');
      const r = await api(`/drive/v3/files/${files[0].id}?alt=media`);
      if (r.status === 404) return null;
      if (typeof r.text !== 'string' || r.text.length > MAX_FILE) throw err('TOO_LARGE', 'The feed file is too large.');
      return r.text;
    }
    async function remove(source) {
      let n = 0;
      for (const f of await find(source)) { await api(`/drive/v3/files/${f.id}`, { method: 'DELETE' }); n++; }
      return n;
    }
    return { find, write, read, remove };
  }

  // Seals the feed and writes it, unless it is the same as the last one written from this device.
  // last: the fingerprint saved after the previous write ('' for none). Returns { written, fp }.
  async function publish(api, source, appVersion, data, code, last) {
    const fp = fingerprint({ source, code: fingerprint(cleanCode(code)), data });
    if (fp === last) return { written: false, fp };
    const text = await seal(source, appVersion, data, code);
    await drive(api).write(source, text);
    return { written: true, fp };
  }

  const HubFeed = { V, SOURCES, KDF_ITERATIONS, MAX_FILE, fileName, canon, fingerprint, newCode, cleanCode, codeProblem, seal, unseal, drive, publish, forget };
  if (typeof module !== 'undefined' && module.exports) module.exports = HubFeed;
  root.HubFeed = HubFeed;
})(typeof globalThis !== 'undefined' ? globalThis : this);
