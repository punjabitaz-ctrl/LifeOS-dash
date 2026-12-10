// v2.5.0 audit (docs/SECURITY.md "v2.5.0 audit", SEC-145 to SEC-152): one regression test for each finding fixed in the notes core.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { L, PASS, memAdapter } from './_load.mjs';
import { fastKeys, realKeys, clone, PRIV } from './_archive.mjs';

const live = (k) => new Proxy({}, { get: (_, p) => L[k][p] });
const S = live('store'), O = live('ops'), N = live('notes'), P = live('priv'), V = live('vault'), Q = live('search');
const src = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const NOSTORE = { get: async () => { throw new Error('NO_STORAGE'); }, set: async () => { throw new Error('NO_STORAGE'); }, del: async () => { throw new Error('NO_STORAGE'); } };
const MARK = 'AUDITNOTE4417';
const DAY = 86400000;

// ---- a stand-in DOM, as in v250-render.test.mjs, to draw the Notes screen ----
class El {
  constructor(tag) { this.tagName = tag; this.children = []; this.attrs = {}; this.own = ''; this.on = {}; this.props = {}; this.value = ''; }
  appendChild(c) { this.children.push(c); return c; }
  replaceChildren(...cs) { this.children = cs; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  addEventListener(k, f) { (this.on[k] = this.on[k] || []).push(f); }
  fire(k, e) { for (const f of this.on[k] || []) f(Object.assign({ preventDefault() {}, target: this }, e || {})); }
  focus() {}
  get textContent() { return this.own + this.children.map((c) => c.textContent).join(''); }
  all() { return [this].concat(...this.children.map((c) => c.all())); }
}
class Txt extends El { constructor(t) { super('#text'); this.own = String(t); } }
let lastRoot = null;
globalThis.document = { createTextNode: (t) => new Txt(t), getElementById: (id) => (lastRoot ? lastRoot.all().find((n) => n.id === id) || null : null) };
globalThis.window = globalThis.window || {};
globalThis.window.scrollTo = () => {};
const PROPS = { checked: 1, disabled: 1, selected: 1 };
function h(tag, props, ...kids) {
  const el = new El(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.own = String(v);
    else if (k === 'value') el.value = String(v);
    else if (PROPS[k]) el.props[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  const add = (list) => { for (const k of list) { if (k == null || k === false) continue; if (Array.isArray(k)) add(k); else el.appendChild(k instanceof El ? k : new Txt(k)); } };
  add(kids);
  return el;
}
vm.runInThisContext(src('src/ui/notes-ui.js'));
const U = live('notesUI');
const pending = [];
function ctx(o = {}) {
  const c = { notices: [], dialogs: [], downloads: [], priv: !!o.priv };
  Object.assign(c, {
    h, field: (label, input, hint) => h('label', { class: 'field' }, h('span', { text: label }), input, hint ? h('span', { text: hint }) : null),
    btn: (text, onclick, cls, extra) => h('button', Object.assign({ type: 'button', class: 'btn' + (cls ? ' ' + cls : ''), onclick, text }, extra || {})),
    openDialog: (d) => { c.dialogs.push(d); }, closeDialog: () => {}, setNotice: (k, t) => c.notices.push([k, t]),
    render: () => {}, go: () => {}, friendly: (e) => e.message,
    act: (fn, ok) => { const p = Promise.resolve().then(fn).then(() => { if (ok) c.notices.push(['ok', ok]); }, (e) => c.notices.push(['err', e.message])); pending.push(p); return p; },
    download: (name, text, type) => c.downloads.push({ name, text, type }),
    lockIcon: (label) => h('span', { class: 'lockmark', 'aria-label': label }), lockMark: () => null, newPriv: () => c.priv,
    readFile: (f) => (f ? Promise.resolve(f.text) : Promise.reject(new Error('Choose a file first.'))),
  });
  return c;
}
const draw = (c) => { lastRoot = U.screen(c); return lastRoot; };
const byId = (root, id) => root.all().find((n) => n.id === id) || null;
const tap = (root, id) => { const b = byId(root, id); assert.ok(b, 'button ' + id); b.fire('click'); };
async function settle() { for (let i = 0; i < 5; i++) { while (pending.length) await Promise.allSettled(pending.splice(0)); await new Promise((r) => setTimeout(r, 10)); } }

const test = (name, fn) => nodeTest(name, async (t) => { fastKeys(); O._reset(); U.reset(); try { return await fn(t); } finally { U.reset(); O._reset(); try { P.close(); } catch (e) { /* closed */ } try { S.lock(); } catch (e) { /* locked */ } S._setAdapter(NOSTORE); realKeys(); } });
async function vault() { const ad = memAdapter(); S._setAdapter(ad); S.lock(); await S.init(PASS); return ad; }
async function second(ad1) { const ad2 = memAdapter(); ad2._m.set('envelope', clone(ad1._m.get('envelope'))); S.lock(); S._setAdapter(ad2); await S.unlock(PASS); return ad2; }
async function use(ad) { S.lock(); S._setAdapter(ad); await S.unlock(PASS); }
function target(name) {
  const t = { name: name || 'nas', copy: null, tag: 0, before: null,
    get: async () => (t.copy === null ? null : { text: t.copy, tag: t.tag }),
    put: async (text, tag) => {
      if (t.before) { const f = t.before; t.before = null; await f(); }
      if ((t.copy === null ? null : t.tag) !== tag) { const e = new Error('changed'); e.code = 'REMOTE_CHANGED'; throw e; }
      t.copy = text; t.tag++; return t.tag;
    } };
  return t;
}
// Makes the notes record on this device unreadable (sealed under a key this vault does not hold), then unlocks again.
async function breakNotes(ad) {
  ad._m.set('notes', Object.assign(clone(ad._m.get('notes')), { kid: '0123456789abcdef' }));
  S.lock(); await S.unlock(PASS);
  assert.equal(N.status(), 'error');
}
// Locks LifeOS right after the next notes key id is worked out, so the key import that follows finishes after the lock.
function lockOnNextNotesKey() {
  const sub = L._webcrypto.subtle, own = Object.getOwnPropertyDescriptor(sub, 'digest'), orig = sub.digest;
  sub.digest = async function (alg, bytes) {
    const r = await orig.call(sub, alg, bytes);
    if (new TextDecoder().decode(bytes).startsWith('lifeos-notes-kid:')) {
      if (own) Object.defineProperty(sub, 'digest', own); else delete sub.digest;
      S.lock();
    }
    return r;
  };
  return () => { if (own) Object.defineProperty(sub, 'digest', own); else delete sub.digest; };
}
// Runs fn with Date.now moved `days` ahead (the delete markers are pruned against Date.now).
async function later(days, fn) {
  const real = Date.now;
  Date.now = () => real() + days * DAY;
  try { return await fn(); } finally { Date.now = real; }
}

// ---------------------------------------------------------------- SEC-145
test('SEC-145: a restore never writes over notes that did not open without saving them to a file first', async () => {
  const ad = await vault();
  await N.create({ title: 'in the backup' });
  const file = await V.exportBackup(PASS + ' backup', S.getState());
  await N.create({ title: 'only here ' + MARK });
  await breakNotes(ad);
  const rec = JSON.stringify(ad._m.get('notes')), env = JSON.stringify(ad._m.get('envelope'));
  const st = await V.importBackup(PASS + ' backup', file);
  // no way to save them: refused before anything is written
  await assert.rejects(S.replaceState(st, {}), (e) => e.code === 'NEED_BACKUP' && /saved to a file before/.test(e.message));
  assert.equal(JSON.stringify(ad._m.get('notes')), rec, 'the unreadable notes are untouched');
  assert.equal(JSON.stringify(ad._m.get('envelope')), env, 'the vault is untouched');
  await assert.rejects(N.replaceAll(st.notesData), (e) => e.code === 'NEED_BACKUP');
  assert.equal(JSON.stringify(ad._m.get('notes')), rec);
  // with a way to save them: the record is saved exactly as stored, then the backup's notes replace it
  const saved = [];
  await S.replaceState(st, { saveNotes: async (text, name) => { saved.push({ text, name }); } });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].text, rec);
  assert.match(saved[0].name, /^lifeos-notes-unreadable-\d{4}-\d{2}-\d{2}\.json$/);
  assert.ok(!saved[0].text.includes(MARK), 'the file holds the sealed record only');
  assert.equal(N.status(), 'ready');
  assert.deepEqual(N.list().map((n) => n.title), ['in the backup']);
  // a readable store needs no file: the backup simply replaces it
  const again = [];
  await S.replaceState(st, { saveNotes: async (text) => { again.push(text); } });
  assert.equal(again.length, 0);
  // a new device whose leftover notes record does not open: the restore saves it first too
  const ad2 = memAdapter();
  ad2._m.set('notes', clone(ad._m.get('notes')));
  ad2._m.set('notes', Object.assign(ad2._m.get('notes'), { kid: 'fedcba9876543210' }));
  const left = JSON.stringify(ad2._m.get('notes'));
  S.lock(); S._setAdapter(ad2);
  const saved2 = [];
  await S.createFromBackup(PASS + ' backup', await V.importBackup(PASS + ' backup', file), { saveNotes: async (text) => { saved2.push(text); } });
  assert.deepEqual(saved2, [left]);
  assert.deepEqual(N.list().map((n) => n.title), ['in the backup']);
  // the restore summary says so, and both restore paths pass the way to save the file
  const app = src('src/ui/app.js');
  assert.equal(app.split('saveNotes: saveNotesFile').length - 1, 2);
  assert.ok(app.includes("The notes on this device could not be opened: a copy of them is saved to a file first, then the backup\\'s notes replace them."));
});

// ---------------------------------------------------------------- SEC-146
test('SEC-146: bringing back a notes file while the private vault is closed cannot turn a private note public', async () => {
  await vault();
  const tg = target('nas');
  const p = await N.create({ title: 'Made private ' + MARK, body: 'secret' });
  await N.create({ title: 'Plain' });
  await N.sync(tg);
  const file = tg.copy;
  await P.setUp(PRIV);
  await N.makePrivate(p);
  // 181 days on, the public delete marker of the move is pruned at the next save
  await later(181, () => N.create({ title: 'later' }));
  assert.equal(N.list().filter((n) => !n.priv).length, 2);
  P.close();
  await assert.rejects(N.mergeFile(file), (e) => e.code === 'PRIV_CLOSED' && /Open the private vault first/.test(e.message));
  assert.ok(!N.list().some((n) => n.title.includes(MARK)), 'nothing came back on the public side');
  // with the private vault open the private note is recognised and left out
  await P.open(PRIV);
  const st = await N.mergeFile(file);
  assert.equal(st.left, 1);
  assert.deepEqual(N.list().filter((n) => n.title.includes(MARK)).map((n) => n.priv), [true]);
});

// ---------------------------------------------------------------- SEC-147
test('SEC-147: a sync does not bring back a note deleted or made private here once its marker has expired', async () => {
  const T0 = '2026-06-01T10:00:00.000Z', T1 = '2026-06-02T10:00:00.000Z', NOW = '2026-12-04T10:00:00.000Z';
  const a0 = N.cleanNote({ id: 'a', title: 'A', body: '', type: 'note', createdAt: T0, updatedAt: T0 });
  const b0 = N.cleanNote({ id: 'b', title: 'B', body: '', type: 'note', createdAt: T0, updatedAt: T0 });
  const b1 = N.cleanNote({ id: 'b', title: 'B edited there', body: '', type: 'note', createdAt: T0, updatedAt: T1 });
  const c0 = N.cleanNote({ id: 'c', title: 'C new there', body: '', type: 'note', createdAt: T1, updatedAt: T1 });
  const base = { a: await N._fp(a0), b: await N._fp(b0) };
  const m = await N._merge({ notes: [], tomb: [] }, { notes: [a0, b1, c0], tomb: [] }, base, NOW);
  assert.deepEqual(m.data.notes.map((n) => n.title).sort(), ['B edited there', 'C new there'], 'unchanged there stays gone; an edit there still wins');
  assert.deepEqual(m.data.tomb.map((t) => t.id), ['a'], 'the delete is marked again, so it reaches the other devices');
  // a base inherited from the object prototype is never taken for a synced note
  const proto = N.cleanNote({ id: 'toString', title: 'T', body: '', type: 'note', createdAt: T0, updatedAt: T0 });
  const m2 = await N._merge({ notes: [], tomb: [] }, { notes: [proto], tomb: [] }, {}, NOW);
  assert.deepEqual(m2.data.notes.map((n) => n.id), ['toString']);
  // end to end: a note made private here, its public marker expired, and the copy there unchanged
  await vault();
  const tg = target('drive');
  const p = await N.create({ title: 'Going private ' + MARK });
  await N.sync(tg);
  await P.setUp(PRIV);
  await N.makePrivate(p);
  await later(181, () => N.create({ title: 'later' }));
  P.close();
  await N.sync(tg);
  assert.ok(!N.list().some((n) => n.title.includes(MARK)), 'not back on the public side');
  await P.open(PRIV);
  assert.deepEqual(N.list().filter((n) => n.title.includes(MARK)).map((n) => n.priv), [true]);
});

// ---------------------------------------------------------------- SEC-148
test('SEC-148: a lock in the middle of a notes task keeps no notes key, and ends with the lock, not a raw error', async () => {
  // restoring the notes
  await vault();
  await N.create({ title: 'one' });
  let undo = lockOnNextNotesKey();
  try { await assert.rejects(N.replaceAll({ schema: 1, notes: [], tomb: [] }), /LOCKED/); } finally { undo(); }
  assert.equal(N.status(), 'closed'); assert.equal(N._held(), false, 'nothing held after the lock');
  // bringing back a file
  await S.unlock(PASS);
  const tg = target('nas');
  await N.sync(tg);
  undo = lockOnNextNotesKey();
  try { await assert.rejects(N.mergeFile(tg.copy), /LOCKED/); } finally { undo(); }
  assert.equal(N._held(), false);
  // the first note of a vault (its key is made then)
  await vault();
  undo = lockOnNextNotesKey();
  try { await assert.rejects(N.create({ title: 'first' }), /LOCKED/); } finally { undo(); }
  assert.equal(N._held(), false);
  // a lock while the first copy is being uploaded, or while a copy is being replaced
  await S.unlock(PASS);
  await N.create({ title: 'two' });
  const up = target('nas');
  up.before = async () => { S.lock(); };
  await assert.rejects(N.sync(up), (e) => e.message === 'LOCKED');
  assert.equal(N._held(), false);
  await S.unlock(PASS);
  const rb = target('drive');
  await N.sync(rb);
  const old = rb.copy, oldTag = rb.tag;
  await N.create({ title: 'three' });
  await N.sync(rb);
  rb.copy = old; rb.tag = oldTag;
  await assert.rejects(N.sync(rb), (e) => e.code === 'NOTES_ROLLBACK');
  rb.before = async () => { S.lock(); };
  await assert.rejects(N.replaceRemote(rb, { saveBackup: async () => {} }), (e) => e.message === 'LOCKED');
  assert.equal(N._held(), false);
});

// ---------------------------------------------------------------- SEC-149
test('SEC-149: Make private while a sync is bringing in an edit moves the edited note, so the edit is not lost', async () => {
  const ad1 = await vault();
  const tg = target('nas');
  const id = await N.create({ title: 'Shared', body: 'first text' });
  await N.sync(tg);
  await second(ad1);
  await N.sync(tg);
  await N.update(id, { body: 'edited on the other device ' + MARK });
  await N.sync(tg);
  await use(ad1);
  await P.setUp(PRIV);
  const syncing = N.sync(tg);
  const moving = N.makePrivate(id);
  assert.equal((await syncing).kind, 'downloaded');
  assert.equal(await moving, id);
  assert.equal(N.get(id, true).body, 'edited on the other device ' + MARK);
  assert.equal(N.get(id, false), null);
});

// ---------------------------------------------------------------- SEC-150
test('SEC-150: a note with a copy on each side: every change acts on the copy shown, and a move keeps both texts', async () => {
  await vault();
  await P.setUp(PRIV);
  const id = await N.create({ title: 'Twin', body: 'public text' });
  const twin = (body) => L.priv.commit((inner) => { inner.notes = inner.notes || []; const n = clone(N.get(id, false)); delete n.priv; n.body = body; inner.notes.push(n); });
  await twin('private text');
  assert.equal(N.get(id, true).body, 'private text'); assert.equal(N.get(id, false).body, 'public text');
  await N.update(id, { body: 'public edited' }, { priv: false });
  assert.equal(N.get(id, false).body, 'public edited'); assert.equal(N.get(id, true).body, 'private text');
  await N.update(id, { pinned: true }, { priv: true });
  assert.equal(N.get(id, true).pinned, true); assert.equal(N.get(id, false).pinned, false);
  await N.restoreVersion(id, N.get(id, false).versions[0].kept, { priv: false });
  assert.equal(N.get(id, false).body, 'public text'); assert.equal(N.get(id, true).body, 'private text');
  // Make public with a different public copy there: both texts stay, the moved one under a new id
  const pubId = await N.makePublic(id);
  assert.notEqual(pubId, id);
  assert.deepEqual(N.list().map((n) => [n.body, n.priv]).sort(), [['private text', false], ['public text', false]]);
  // Make private with a different private copy there: both texts stay
  await twin('other private text');
  const privId = await N.makePrivate(id);
  assert.notEqual(privId, id);
  assert.deepEqual(N.list().filter((n) => n.priv).map((n) => n.body).sort(), ['other private text', 'public text']);
  assert.equal(N.get(id, false), null);
  // the same text on both sides: the move simply removes the copy it moves
  const same = await N.create({ title: 'Same' });
  await L.priv.commit((inner) => { const n = clone(N.get(same, false)); delete n.priv; inner.notes.push(n); });
  assert.equal(await N.makePrivate(same), same);
  assert.equal(N.list().filter((n) => n.id === same).length, 1);
  // a change for the public copy never touches the private one with that id
  await N.remove(id, { priv: false });
  assert.equal(N.get(id, true).body, 'other private text');
  await assert.rejects(N.update(id, { body: 'x' }, { priv: false }), (e) => e.code === 'NOTES_GONE');
  assert.equal(N.get(id, true).body, 'other private text');
  // the screen: the private row opens the private copy, and Delete removes that one only
  const pid = await N.create({ title: 'Row twin', body: 'public row' });
  await L.priv.commit((inner) => { const n = clone(N.get(pid, false)); delete n.priv; n.body = 'private row ' + MARK; inner.notes.push(n); });
  const c = ctx();
  let root = draw(c);
  const rows = root.all().filter((n) => n.attrs['data-note'] === pid);
  assert.equal(rows.length, 2);
  rows.find((n) => n.all().some((x) => x.attrs['aria-label'] === 'Private note')).fire('click');
  root = draw(c);
  assert.ok(byId(root, 'note-read').textContent.includes('private row ' + MARK));
  tap(root, 'note-delete');
  await c.dialogs.at(-1).onYes();
  assert.equal(N.get(pid, true), null); assert.equal(N.get(pid, false).body, 'public row');
  // a search hit carries the side it found
  U.arrive(pid, false); root = draw(c);
  assert.ok(byId(root, 'note-read').textContent.includes('public row'));
});

// ---------------------------------------------------------------- SEC-151
test('SEC-151: the editor keeps what was typed when its note goes away, and a save never hides text changed elsewhere meanwhile', async () => {
  await vault();
  const id = await N.create({ title: 'Edited here', body: 'start' });
  // core: a save that started from older text keeps the newer stored text in the history, even within 10 minutes of the last version
  await N.update(id, { body: 'second' });
  await N.update(id, { body: 'from another device ' + MARK });
  await N.update(id, { body: 'mine' }, { base: { title: 'Edited here', body: 'second' } });
  assert.equal(N.get(id).versions[0].body, 'from another device ' + MARK);
  // the screen sends the text it started from
  const c = ctx();
  U.arrive(id); let root = draw(c);
  tap(root, 'note-edit'); root = draw(c);
  byId(root, 'nedit-body').fire('input', { target: { value: 'typed here' } });
  await N.update(id, { body: 'synced in ' + MARK });
  byId(root, 'note-form').fire('submit'); await settle();
  assert.equal(N.get(id).body, 'typed here');
  assert.equal(N.get(id).versions[0].body, 'synced in ' + MARK);
  // the note is deleted (on another device) while it is being edited: the draft stays, as a new note
  root = draw(c);
  tap(root, 'note-edit'); root = draw(c);
  byId(root, 'nedit-body').fire('input', { target: { value: 'keep me ' + MARK } });
  await N.remove(id);
  root = draw(c);
  assert.ok(byId(root, 'nedit-orphan'), 'the editor says what happened');
  assert.equal(byId(root, 'nedit-body').value, 'keep me ' + MARK);
  assert.equal(byId(root, 'nedit-save').textContent, 'Add note');
  byId(root, 'note-form').fire('submit'); await settle();
  const kept = N.list().find((n) => n.body === 'keep me ' + MARK);
  assert.ok(kept && kept.id !== id && kept.priv === false);
  // a private note deleted elsewhere while edited comes back on the private side, whatever New items are private says
  await P.setUp(PRIV);
  const pid = await N.create({ title: 'Private one' }, { priv: true });
  U.arrive(pid, true); root = draw(c);
  tap(root, 'note-edit'); root = draw(c);
  byId(root, 'nedit-body').fire('input', { target: { value: 'private draft ' + MARK } });
  await N.remove(pid, { priv: true });
  root = draw(c);
  byId(root, 'note-form').fire('submit'); await settle();
  assert.equal(N.list().find((n) => n.body === 'private draft ' + MARK).priv, true);
  // an untouched editor whose note went away simply closes, as before
  const g = await N.create({ title: 'gone' });
  U.arrive(g, false); root = draw(c); tap(root, 'note-edit');
  await N.remove(g);
  root = draw(c);
  assert.ok(byId(root, 'notes-list-wrap')); assert.equal(U._ui().draft, null);
});

// ---------------------------------------------------------------- SEC-152
test('SEC-152: search finds words that come after a long run of spaces in a note', async () => {
  await vault();
  await N.create({ title: 'Spaced', body: 'start ' + ' '.repeat(4500) + 'farword' + MARK.toLowerCase() });
  const r = Q.query('farword');
  assert.equal(r.total, 1);
  assert.equal(r.groups[0].area, 'notes');
});

// ---- the three findings first left for an owner decision, closed with the safer default (SEC-153 to SEC-155) ----
test('SEC-153: delete markers are kept for two years (default), so a device back after six months does not bring deleted notes back', async () => {
  assert.equal(N.TOMB_DAYS, 730);
  const at = (days) => new Date(Date.now() - days * DAY).toISOString();
  const d = N.cleanData({ schema: 1, notes: [], tomb: [{ id: 'm200', at: at(200) }, { id: 'm700', at: at(700) }, { id: 'm800', at: at(800) }] });
  assert.deepEqual(d.tomb.map((x) => x.id), ['m200', 'm700']);
  // a device that last synced 200 days ago still holds a note deleted elsewhere since: the copy's marker deletes it, nothing is uploaded again
  const ad1 = await vault();
  const tg = target('nas');
  const gone = await N.create({ title: 'Deleted elsewhere', body: MARK });
  await N.sync(tg);
  const ad2 = await second(ad1);
  await N.sync(tg);
  assert.ok(N.get(gone));
  await use(ad1);
  await N.remove(gone);
  await N.sync(tg);
  await use(ad2);
  await later(200, async () => {
    const r = await N.sync(tg);
    assert.equal(N.get(gone), null, 'deleted here too');
    assert.ok(!r.outgoing);
  });
  assert.ok(!tg.copy.includes(MARK));
});

test('SEC-154: a notes copy there that is damaged or altered can be replaced, after it is saved to a file; one that opens cannot', async () => {
  await vault();
  const tg = target('drive');
  await N.create({ title: 'Mine', body: 'kept' });
  await N.sync(tg);
  const good = tg.copy;
  for (const [label, bad, code] of [
    ['altered', (() => { const r = JSON.parse(good); r.rev += 1; return JSON.stringify(r); })(), 'NOTES_TAMPER'],
    ['damaged', (() => { const r = JSON.parse(good); r.ct = 'AAAA' + r.ct.slice(4); return JSON.stringify(r); })(), 'NOTES_INVALID'],
    ['not a record', 'garbage', 'NOTES_INVALID'],
  ]) {
    tg.copy = bad; tg.tag += 5;
    await assert.rejects(N.sync(tg), (e) => e.code === code, label);
    assert.equal(tg.copy, bad, label + ': nothing written by sync');
    const saved = [];
    const r = await N.replaceRemote(tg, { saveBackup: async (text, name) => { saved.push([text, name]); } });
    assert.equal(r.kind, 'uploaded', label);
    assert.equal(saved.length, 1, label + ': the copy there was saved first'); assert.equal(saved[0][0], bad);
    assert.equal((await N.sync(tg)).kind, 'in-sync', label);
  }
  // a copy that opens and is current is never replaced
  await assert.rejects(N.replaceRemote(tg, { saveBackup: async () => {} }), (e) => e.code === 'BAD_DECISION' && /opens and is not older/.test(e.message));
  // the Sync line offers the button for these codes, and the dialog says what kind of copy it is
  const ui = src('src/ui/sync-ui.js');
  assert.match(ui, /\['NOTES_ROLLBACK', 'NOTES_KEY', 'NOTES_TAMPER', 'NOTES_INVALID'\]\.indexOf\(e\.code\) >= 0/);
  assert.match(ui, /It could not be opened: it may be damaged or altered, or written by a newer Dashboard/);
  assert.match(ui, /The copy there is saved to a file first\./);
});

test('SEC-155: Make private says that backups and older NAS copies made before still hold the note', async () => {
  await vault();
  await P.setUp(PRIV);
  const c = ctx();
  const id = await N.create({ title: 'Moving ' + MARK, body: 'x' });
  U.arrive(id);
  tap(draw(c), 'note-private');
  await settle();
  assert.deepEqual(c.notices.at(-1), ['ok', 'Moved into the private vault. Backups and older NAS copies made before now still hold it, under their own passphrase.']);
  assert.ok(N.list().find((n) => n.title === 'Moving ' + MARK).priv);
});
