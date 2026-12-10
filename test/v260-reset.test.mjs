// v2.6.0: Start over. An owner who forgot the passphrase (and has no recovery key) can erase LifeOS on this device from the lock screen
// and begin again from zero. store.eraseAll needs no passphrase and reads nothing; the lock screen offers it behind a typed word and says
// what it erases and what it cannot reach. Settings > Wipe all data uses the same erase. The browser smoke covers the clicks.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { L, PASS, memAdapter } from './_load.mjs';
import { fastKeys, realKeys, PRIV } from './_archive.mjs';

const view = (k) => new Proxy({}, { get: (_, p) => L[k][p] });
const S = view('store'), O = view('ops'), N = view('notes'), P = view('priv'), G = view('progress');
const NOSTORE = { get: async () => { throw new Error('NO_STORAGE'); }, set: async () => { throw new Error('NO_STORAGE'); }, del: async () => { throw new Error('NO_STORAGE'); } };
const test = (name, fn) => nodeTest(name, async (t) => { fastKeys(); O._reset(); try { return await fn(t); } finally { O._reset(); try { P.close(); } catch (e) { /* closed */ } try { S.lock(); } catch (e) { /* locked */ } S._setAdapter(NOSTORE); realKeys(); } });
const MARK = 'ResetMark7731';
// A vault with something in every place: the main vault (a progress project), the private vault inside it, and the notes record.
async function fullVault(withDrop) {
  const ad = memAdapter();
  if (withDrop) { ad.drops = 0; ad.drop = async () => { ad.drops++; ad._m.clear(); return withDrop === 'blocked' ? false : true; }; }
  S._setAdapter(ad); S.lock(); await S.init(PASS);
  await S.commit((x) => { G.add(x, { name: 'Project ' + MARK, kind: 'app', stage: 'idea' }, '2026-12-05'); });
  await N.create({ title: 'Note ' + MARK, body: 'Body ' + MARK });
  await P.setUp(PRIV);
  return ad;
}

test('eraseAll: with no passphrase, removes the vault, the private vault and the notes, locks, and leaves nothing to open', async () => {
  const ad = await fullVault();
  assert.ok(ad._m.get('envelope') && ad._m.get('notes'), 'both records exist first');
  S.lock(); // the owner is locked out: no passphrase is given to the erase
  const r = await S.eraseAll();
  assert.deepEqual(r, { dropped: false }, 'a store with no drop() reports the database as not dropped');
  assert.equal(ad._m.size, 0, 'no Dashboard record is left');
  assert.equal(await S.exists(), false, 'the lock screen now shows the first run');
  assert.equal(S.isUnlocked(), false);
  await assert.rejects(S.unlock(PASS), 'the old passphrase opens nothing');
  // A new vault starts empty: none of the old projects or notes come back.
  await S.init('a brand new passphrase');
  const st = S.getState();
  assert.equal((st.progress || []).length, 0); assert.deepEqual(N.list(), []);
  assert.ok(!JSON.stringify(st).includes(MARK));
  assert.equal(P.isSetUp(), false, 'no private vault');
});

test('eraseAll: while unlocked it locks first, then also drops the whole browser database when the store can', async () => {
  const ad = await fullVault(true);
  assert.ok(S.isUnlocked());
  const r = await S.eraseAll();
  assert.equal(r.dropped, true); assert.equal(ad.drops, 1);
  assert.equal(ad._m.size, 0); assert.equal(S.isUnlocked(), false); assert.equal(N.status(), 'closed');
  assert.throws(() => S.getState(), /LOCKED/, 'no plaintext stays reachable');
});

test('eraseAll: another open tab blocking the database delete still leaves no records, and says it was not dropped', async () => {
  const ad = await fullVault('blocked');
  const r = await S.eraseAll();
  assert.equal(r.dropped, false); assert.equal(ad._m.size, 0); assert.equal(await S.exists(), false);
});

test('eraseAll: the browser store deletes its records before it drops the database, and a failed drop is not an error', () => {
  const src = readFileSync(new URL('../src/core/store.js', import.meta.url), 'utf8');
  const fn = src.slice(src.indexOf('async function eraseAll()'), src.indexOf('// Validation helpers shared'));
  assert.ok(fn.indexOf('a.del(KEY)') < fn.indexOf('a.drop()') && fn.indexOf('a.del(NOTES_KEY)') < fn.indexOf('a.drop()'), 'records first');
  assert.match(src, /deleteDatabase\('lifeos'\)/);
  assert.match(src, /r\.onblocked = \(\) => res\(false\)/, 'a blocked delete resolves instead of hanging');
  assert.match(src, /r\.onerror = \(\) => res\(false\)/);
});

// ---- the lock screen, in a minimal stand-in DOM ----
class FakeNode {
  constructor(tag) { this.tagName = tag; this.children = []; this.attrs = {}; this.own = ''; this.value = ''; this.classList = { add() {}, remove() {}, contains: () => false, toggle() {} }; this.style = {}; }
  appendChild(c) { this.children.push(c); return c; }
  append(...cs) { for (const c of cs) this.children.push(typeof c === 'string' ? new FakeText(c) : c); }
  replaceChildren(...cs) { this.children = []; this.append(...cs); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener() {} removeEventListener() {} focus() {} remove() {}
  querySelector() { return null; } querySelectorAll() { return []; }
  set textContent(t) { this.own = t; this.children = []; }
  get textContent() { return this.own + this.children.map((c) => c.textContent).join(''); }
  find(pred) { if (pred(this)) return this; for (const c of this.children) { const f = c.find && c.find(pred); if (f) return f; } return null; }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.own = t; } }
function fakeStorage(init) {
  const m = new Map(Object.entries(init));
  return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m };
}
let UI = null;
function loadUI() {
  if (UI) return UI;
  const doc = {
    createElement: (t) => new FakeNode(t), createElementNS: (ns, t) => new FakeNode(t), createTextNode: (t) => new FakeText(t),
    getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, body: new FakeNode('body'), documentElement: new FakeNode('html'),
  };
  globalThis.document = doc; globalThis.Node = FakeNode;
  globalThis.window = { addEventListener() {}, location: { hash: '', href: 'https://x/', protocol: 'https:' }, history: { pushState() {}, replaceState() {}, state: null }, matchMedia: () => ({ matches: false }), scrollTo() {}, top: null, self: null };
  globalThis.window.top = globalThis.window; globalThis.window.self = globalThis.window;
  const code = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const at = code.lastIndexOf('  boot();');
  const realSI = globalThis.setInterval;
  globalThis.setInterval = (f, ms) => { const id = realSI(f, ms); if (id && id.unref) id.unref(); return id; };
  try {
    vm.runInThisContext(code.slice(0, at) + '  globalThis.__lifeosUI = { lockScreen: lockScreen, startOver: startOver, setExists: function (b) { vaultExists = b; }, exists: function () { return vaultExists; }, view: function () { return view; }, notice: function () { return notice; }, setRecover: function (b) { lockRecover = b; } };\n})();');
  } finally { globalThis.setInterval = realSI; }
  UI = globalThis.__lifeosUI;
  return UI;
}
const byId = (root, id) => root.find((n) => n.id === id);

test('lock screen: with a vault on this device it offers Start over below the unlock form, and the first-run screen does not', () => {
  const U = loadUI();
  U.setExists(true); U.setRecover(false);
  const locked = U.lockScreen();
  const card = byId(locked, 'lock-reset');
  assert.ok(card, 'the Start over card is there');
  assert.match(card.textContent, /Forgot your passphrase\?/);
  assert.match(card.textContent, /recovery key/); assert.match(card.textContent, /backup file/);
  assert.ok(byId(card, 'reset-btn'), 'the button');
  assert.ok(!/—/.test(card.textContent), 'no em dashes');
  U.setRecover(true);
  assert.equal(byId(U.lockScreen(), 'lock-reset'), null, 'not while the recovery key form is open');
  U.setRecover(false); U.setExists(false);
  assert.equal(byId(U.lockScreen(), 'lock-reset'), null, 'the first-run screen has nothing to erase');
});

test('Start over: the wrong word erases nothing; RESET erases every record and Dashboard browser setting, keeps other sites\' settings, and shows the first run', async () => {
  const U = loadUI();
  const ad = await fullVault();
  S.lock();
  U.setExists(true);
  window.localStorage = fakeStorage({ 'lifeos-theme': 'dark', 'other-app': 'keep' });
  window.sessionStorage = fakeStorage({ 'lifeos.oauth.state': 'n', 'lifeos.oauth.client': 'c', 'unrelated': 'keep' });
  try {
    assert.throws(() => U.startOver('reset'), /Type RESET exactly/);
    assert.throws(() => U.startOver(''), /Type RESET exactly/);
    assert.ok(ad._m.get('envelope') && ad._m.get('notes'), 'nothing erased yet');
    // The page redraw that follows needs a real page; skip just that one call here.
    const realST = globalThis.setTimeout;
    globalThis.setTimeout = (f, ms, ...a) => (f && f.name === 'render' ? 0 : realST(f, ms, ...a));
    try { await U.startOver('RESET'); } finally { globalThis.setTimeout = realST; }
    assert.equal(ad._m.size, 0);
    assert.deepEqual([...window.localStorage._m.keys()], ['other-app']);
    assert.deepEqual([...window.sessionStorage._m.keys()], ['unrelated']);
    assert.equal(U.exists(), false); assert.equal(U.view().name, 'lock');
    assert.match(U.notice().text, /erased on this device/);
    assert.ok(!byId(U.lockScreen(), 'lock-reset'), 'the first-run screen follows');
  } finally { delete window.localStorage; delete window.sessionStorage; }
});

test('Start over: the dialog says what is erased, that it cannot be undone, and what it does not touch; Settings wipe shares the erase', () => {
  const src = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const dlg = src.slice(src.indexOf('function startOverDialog()'), src.indexOf('function startOver(word)'));
  assert.match(dlg, /danger: true/);
  assert.match(dlg, /cannot be undone/); assert.match(dlg, /private vault, notes, projects, settings and history/);
  assert.match(dlg, /NAS or Google Drive, are not touched/);
  assert.ok(!/—/.test(dlg), 'no em dashes');
  const wipe = src.slice(src.indexOf("btn('Wipe all data'"), src.indexOf("}, 'bad', { id: 'wipe-btn' })"));
  assert.match(wipe, /return eraseHere\('All data wiped\.'\);/);
  assert.ok(!/There is no reset/.test(src.slice(src.indexOf('function passNote()'), src.indexOf('function passNote()') + 400)), 'the first-run note no longer says there is no reset');
});
