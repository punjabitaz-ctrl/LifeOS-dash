// v2.5.0 (SPEC.md "v2.5.0 addendum: Notes core"): notes in their own encrypted store, private notes in the private vault, version history,
// quick capture, backups, search, a per-note merge sync with rollback and key checks, and a safe Markdown reading view.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { L, PASS, memAdapter } from './_load.mjs';
import { fastKeys, realKeys, clone, PRIV } from './_archive.mjs';

const view = (k) => new Proxy({}, { get: (_, p) => L[k][p] });
const S = view('store'), O = view('ops'), N = view('notes'), P = view('priv'), V = view('vault'), Q = view('search');
const NOSTORE = { get: async () => { throw new Error('NO_STORAGE'); }, set: async () => { throw new Error('NO_STORAGE'); }, del: async () => { throw new Error('NO_STORAGE'); } };
const test = (name, fn) => nodeTest(name, async (t) => { fastKeys(); O._reset(); try { return await fn(t); } finally { O._reset(); try { P.close(); } catch (e) { /* closed */ } try { S.lock(); } catch (e) { /* locked */ } S._setAdapter(NOSTORE); realKeys(); } });
const MARK = 'NOTELEAK7731';
const src = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
async function vault() { const ad = memAdapter(); S._setAdapter(ad); S.lock(); await S.init(PASS); return ad; }
const rawNotes = (ad) => JSON.stringify(ad._m.get('notes') || null);
// A fake sync target: one stored copy, a compare-and-swap tag, and a hook to change the copy between a read and a write.
function target(name) {
  const t = { name: name || 'nas', copy: null, tag: 0, puts: 0, before: null,
    get: async () => (t.copy === null ? null : { text: t.copy, tag: t.tag }),
    put: async (text, tag) => {
      if (t.before) { const f = t.before; t.before = null; await f(); }
      if ((t.copy === null ? null : t.tag) !== tag) { const e = new Error('changed'); e.code = 'REMOTE_CHANGED'; throw e; }
      t.copy = text; t.tag++; t.puts++; return t.tag;
    } };
  return t;
}
// Two devices sharing one vault (the second unlocks a copy of the first's envelope with the same keys list).
async function second(ad1) {
  const ad2 = memAdapter();
  ad2._m.set('envelope', clone(ad1._m.get('envelope')));
  S.lock(); S._setAdapter(ad2); await S.unlock(PASS);
  return ad2;
}
async function use(ad) { S.lock(); S._setAdapter(ad); await S.unlock(PASS); }
// A backup file made the way an older version (or a hand-made file) would be: real key derivation, as the import uses.
async function backupOf(pass, obj) { realKeys(); try { const salt = V.newSalt(), key = await V.deriveKey(pass, salt); return JSON.stringify(await V.makeEnvelope(key, salt, obj)); } finally { fastKeys(); } }

// ---------------------------------------------------------------- the store
test('schema 25 adds the notes keys; older schemas migrate with none; bad keys are refused; an older app refuses schema 25', async () => {
  assert.equal(S.SCHEMA, 28);
  assert.equal(S.defaultState().notesKeys, undefined);
  for (const n of [1, 10, 20, 24]) { const got = S.validateState(Object.assign(S.defaultState(), { schema: n })); assert.equal(got.notesKeys, undefined); assert.equal(got.sourceSchema, n); }
  const k = N._newKey();
  assert.deepEqual(S.validateState(Object.assign(S.defaultState(), { notesKeys: [k, k] })).notesKeys, [k], 'repeats dropped');
  for (const bad of [[], 'x', [k.slice(1)], ['A'.repeat(44)], [k, N._newKey(), N._newKey(), N._newKey(), N._newKey(), N._newKey(), N._newKey(), N._newKey(), N._newKey()], [{}]]) {
    assert.throws(() => S.validateState(Object.assign(S.defaultState(), { notesKeys: bad })), /notes keys/);
  }
  // A schema 24 copy that carries notesKeys anyway: the field is ignored (an older format never had it).
  assert.equal(S.validateState(Object.assign(S.defaultState(), { schema: 24, notesKeys: [k] })).notesKeys, undefined);
  assert.ok(/22, 23, 24, 25, 26, 27, SCHEMA\]/.test(src('src/core/store.js')));
});

test('notes live in their own sealed record: nothing in plaintext, the key is in the vault, the main envelope does not change on a note save', async () => {
  const ad = await vault();
  assert.equal(N.status(), 'ready'); assert.equal(ad._m.get('notes'), undefined, 'nothing written before the first note');
  const id = await N.create({ title: 'Plan ' + MARK, body: 'Body ' + MARK + '\n\nMore text', tags: ['Work', '#ideas'], folder: ' Projects / Dashboard ' });
  const rec = ad._m.get('notes');
  assert.ok(rec && rec.v === 1 && rec.kind === 'lifeos-notes' && /^[0-9a-f]{16}$/.test(rec.kid));
  assert.deepEqual(Object.keys(rec).sort(), ['ct', 'deviceId', 'iv', 'kid', 'kind', 'rev', 'updatedAt', 'v']);
  assert.ok(!rawNotes(ad).includes(MARK) && !rawNotes(ad).includes('Plan'));
  assert.ok(!JSON.stringify(ad._m.get('envelope')).includes(MARK));
  assert.equal(S.getState().notesKeys.length, 1);
  const env1 = JSON.stringify(ad._m.get('envelope'));
  await N.update(id, { body: 'Edited ' + MARK });
  assert.equal(JSON.stringify(ad._m.get('envelope')), env1, 'a note save leaves the main vault alone');
  const n = N.get(id);
  assert.equal(n.folder, 'Projects/Dashboard'); assert.deepEqual(n.tags, ['work', 'ideas']); assert.equal(n.type, 'note'); assert.equal(n.priv, false);
  // Lock drops the notes; unlock opens them again.
  S.lock();
  assert.equal(N.status(), 'closed'); assert.deepEqual(N.list(), []);
  await S.unlock(PASS);
  assert.equal(N.get(id).body, 'Edited ' + MARK);
  // Wipe removes the notes record too.
  await S.wipe();
  assert.equal(ad._m.get('notes'), undefined); assert.equal(ad._m.get('envelope'), undefined);
});

test('validation: titles, text, types, folders and tags are checked; caps hold; unknown fields are dropped', async () => {
  await vault();
  await assert.rejects(N.create({ title: '   ' }), /a title is needed/);
  await assert.rejects(N.create({ title: 'x'.repeat(201) }), /at most 200/);
  await assert.rejects(N.create({ title: 'ok', body: 'x'.repeat(200001) }), /at most 200,000/);
  await assert.rejects(N.create({ title: 'ok', type: 'secret' }), /type must be/);
  await assert.rejects(N.create({ title: 'ok', folder: 'a/b/c/d' }), /3 levels/);
  await assert.rejects(N.create({ title: 'ok', folder: 'x'.repeat(61) }), /60 characters/);
  await assert.rejects(N.create({ title: 'ok', tags: ['bad tag!'] }), /a tag can have/);
  await assert.rejects(N.create({ title: 'ok', tags: Array.from({ length: 21 }, (_, i) => 't' + i) }), /at most 20 tags/);
  const id = await N.create({ title: 'Bidi‮title\u0007', body: 'a\r\nb‮' });
  assert.equal(N.get(id).title, 'Bidititle'); assert.equal(N.get(id).body, 'a\nb');
  assert.throws(() => N.cleanNote({ id: '__proto__', title: 't', type: 'note', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }), /id is not valid/);
  const extra = N.cleanNote({ id: 'a1', title: 't', type: 'note', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', evil: 1, priv: true });
  assert.ok(!('evil' in extra) && !('priv' in extra));
  assert.throws(() => N.cleanData({ schema: 1, notes: [extra, extra] }), /share an id/);
  assert.throws(() => N.cleanData({ schema: 2, notes: [] }), /unknown notes format/);
});

test('version history: one version per 10 minutes of editing, the newest 20 kept, and a restore keeps the current text first', async (t) => {
  await vault();
  let clock = Date.parse('2026-12-01T10:00:00.000Z');
  const RealDate = Date;
  globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [clock])); } static now() { return clock; } };
  try {
    const id = await N.create({ title: 'v0', body: 'b0' });
    clock += 60000; await N.update(id, { body: 'b1' });
    assert.equal(N.get(id).versions.length, 1); assert.equal(N.get(id).versions[0].body, 'b0');
    clock += 60000; await N.update(id, { body: 'b2' });
    assert.equal(N.get(id).versions.length, 1, 'within 10 minutes of the last kept version: no new version');
    clock += 11 * 60000; await N.update(id, { body: 'b3' });
    assert.equal(N.get(id).versions.length, 2); assert.equal(N.get(id).versions[0].body, 'b2');
    clock += 60000; await N.update(id, { tags: ['x'] });
    assert.equal(N.get(id).versions.length, 2, 'a tag change keeps no version');
    for (let i = 0; i < 30; i++) { clock += 11 * 60000; await N.update(id, { body: 'loop' + i }); }
    assert.equal(N.get(id).versions.length, 20);
    const kept = N.get(id).versions[5];
    clock += 60000; await N.restoreVersion(id, kept.kept);
    const now = N.get(id);
    assert.equal(now.body, kept.body); assert.equal(now.versions[0].body, 'loop29', 'the text before the restore is kept first');
    await assert.rejects(N.restoreVersion(id, '1999-01-01T00:00:00.000Z'), /no longer in the history/);
  } finally { globalThis.Date = RealDate; }
});

test('quick capture: first line is the title, the rest the text; a long first line is split; empty is refused; captures form the inbox', async () => {
  await vault();
  assert.deepEqual(N.splitCapture('  Call the bank \nabout the card\nthen file it  '), { title: 'Call the bank', body: 'about the card\nthen file it' });
  const long = 'word '.repeat(60).trim();
  const sp = N.splitCapture(long);
  assert.ok(sp.title.length <= 200 && sp.title.length > 40 && (sp.title + ' ' + sp.body).replace(/\s+/g, ' ') === long);
  assert.throws(() => N.splitCapture('   \n  '), /type something/);
  const a = await N.capture('Idea one\ndetails');
  await N.create({ title: 'Regular' });
  assert.deepEqual(N.find({ type: 'inbox' }).map((n) => n.id), [a]);
  await N.update(a, { type: 'project', folder: 'Work' });
  assert.equal(N.find({ type: 'inbox' }).length, 0);
  assert.equal(N.counts().inbox, 0);
});

test('find, folders and tags: filters by type, pin, folder (with sub-folders), tag and text; archived only when asked; pinned first', async () => {
  await vault();
  const a = await N.create({ title: 'Alpha', body: 'the Café plan', folder: 'Work/Clients', tags: ['acme'] });
  const b = await N.create({ title: 'Beta', folder: 'Work', tags: ['acme', 'ops'], pinned: true });
  const c = await N.create({ title: 'Gamma', type: 'resource', folder: 'Home' });
  await N.update(c, { archived: true });
  assert.deepEqual(N.find({}).map((n) => n.id), [b, a]);
  assert.deepEqual(N.find({ archived: true }).map((n) => n.id).sort(), [a, b, c].sort());
  assert.deepEqual(N.find({ folder: 'Work' }).map((n) => n.id), [b, a]);
  assert.deepEqual(N.find({ folder: 'Work/Clients' }).map((n) => n.id), [a]);
  assert.deepEqual(N.find({ tag: 'ops' }).map((n) => n.id), [b]);
  assert.deepEqual(N.find({ q: 'cafe' }).map((n) => n.id), [a], 'accents and case are folded');
  assert.deepEqual(N.find({ type: 'pinned' }).map((n) => n.id), [b]);
  assert.deepEqual(N.find({ type: 'resource', archived: true }).map((n) => n.id), [c]);
  assert.deepEqual(N.folders(), [{ path: 'Home', count: 1 }, { path: 'Work', count: 1 }, { path: 'Work/Clients', count: 1 }]);
  assert.deepEqual(N.tags(), [{ tag: 'acme', count: 2 }, { tag: 'ops', count: 1 }]);
});

test('delete leaves a marker; the markers are pruned after two years and never kept for a note that exists', async () => {
  await vault();
  const id = await N.create({ title: 'gone' });
  await N.remove(id);
  assert.equal(N.get(id), null);
  const d = N.forBackup();
  assert.equal(d.notes.length, 0); assert.equal(d.tomb.length, 1); assert.equal(d.tomb[0].id, id);
  const old = N.cleanData({ schema: 1, notes: [], tomb: [{ id: 'x1', at: '2020-01-01T00:00:00.000Z' }, { id: 'x2', at: new Date().toISOString() }] });
  assert.deepEqual(old.tomb.map((t) => t.id), ['x2']);
  const n = N.cleanNote({ id: 'x2', title: 't', type: 'note', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' });
  assert.deepEqual(N.cleanData({ schema: 1, notes: [n], tomb: [{ id: 'x2', at: new Date().toISOString() }] }).tomb, []);
});

test('a damaged or altered notes record leaves the notes unavailable, untouched, and every save refused; a restore brings them back', async () => {
  const ad = await vault();
  await N.create({ title: 'keep ' + MARK });
  const good = clone(ad._m.get('notes'));
  // outer revision changed: the revision check fails
  ad._m.set('notes', Object.assign(clone(good), { rev: good.rev + 5 }));
  S.lock(); await S.unlock(PASS);
  assert.equal(N.status(), 'error'); assert.equal(N.errorCode(), 'NOTES_TAMPER');
  await assert.rejects(N.create({ title: 'x' }), (e) => e.code === 'NOTES_UNAVAILABLE');
  assert.deepEqual(ad._m.get('notes'), Object.assign(clone(good), { rev: good.rev + 5 }), 'nothing written over it');
  // damaged ciphertext
  ad._m.set('notes', Object.assign(clone(good), { ct: good.ct.slice(0, -8) + 'AAAAAAA=' }));
  S.lock(); await S.unlock(PASS);
  assert.equal(N.errorCode(), 'NOTES_INVALID');
  // an unknown field
  ad._m.set('notes', Object.assign(clone(good), { extra: 1 }));
  S.lock(); await S.unlock(PASS);
  assert.equal(N.errorCode(), 'NOTES_INVALID');
  // a key this vault does not hold
  ad._m.set('notes', Object.assign(clone(good), { kid: '0123456789abcdef' }));
  S.lock(); await S.unlock(PASS);
  assert.equal(N.errorCode(), 'NOTES_KEY');
  // the diagnostics carry codes only
  assert.ok(O._pending().some((d) => d.code === 'NOTES_KEY' && d.area === 'notes'));
  assert.ok(!JSON.stringify(O._pending()).includes(MARK));
  // back to the good record
  ad._m.set('notes', good);
  S.lock(); await S.unlock(PASS);
  assert.equal(N.status(), 'ready'); assert.equal(N.list()[0].title, 'keep ' + MARK);
});

// ---------------------------------------------------------------- private notes
test('private notes: kept in the private vault, hidden while it is closed, moved both ways with a delete marker on the public side', async () => {
  const ad = await vault();
  await P.setUp(PRIV);
  const pid = await N.create({ title: 'Private ' + MARK, body: 'secret ' + MARK }, { priv: true });
  assert.ok(!rawNotes(ad).includes(MARK));
  assert.equal(N.get(pid).priv, true);
  assert.ok(S.getState().priv.marks.includes('notes'));
  assert.ok(!JSON.stringify(S.getState()).includes(MARK), 'only ciphertext in the main state');
  P.close();
  assert.equal(N.get(pid), null); assert.equal(N.list().length, 0);
  await assert.rejects(N.create({ title: 'x' }, { priv: true }), /closed/);
  await P.open(PRIV);
  const id = await N.create({ title: 'Public one' });
  await N.makePrivate(id);
  assert.equal(N.get(id).priv, true); assert.ok(N.forBackup().tomb.some((t) => t.id === id));
  await N.makePublic(pid);
  assert.equal(N.get(pid).priv, false); assert.ok(!N.forBackup().tomb.some((t) => t.id === pid));
  // A record write in the private vault keeps the private notes.
  await P.write((st) => { st.accounts.push({ id: 'acc-n', name: 'n', kind: 'cash', liability: false, archived: false }); });
  assert.equal(N.get(id).priv, true);
  // Edit and history work on the private side too.
  await N.update(id, { body: 'changed' });
  assert.equal(N.get(id).body, 'changed'); assert.equal(N.get(id).versions.length, 1);
  await N.remove(id);
  assert.equal(N.get(id), null);
  // A passphrase change of the private vault keeps the notes.
  await N.create({ title: 'stays' }, { priv: true });
  await P.changePassphrase(PRIV, PRIV + 'x');
  await P.open(PRIV + 'x');
  assert.ok(N.list().some((n) => n.title === 'stays' && n.priv));
});

test('private notes are checked like the store, with their own caps', async () => {
  const n = (i) => ({ id: 'p' + i, title: 't', type: 'note', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' });
  assert.equal(N.cleanPrivate([n(1)]).length, 1);
  assert.throws(() => N.cleanPrivate(Array.from({ length: 1001 }, (_, i) => n(i))), /at most 1,000/);
  assert.throws(() => N.cleanPrivate([Object.assign(n(1), { body: 'x'.repeat(200000) }), ...Array.from({ length: 20 }, (_, i) => Object.assign(n(i + 2), { body: 'x'.repeat(200000) }))]), (e) => e.code === 'NOTES_FULL');
});

// ---------------------------------------------------------------- backups
test('backups carry the public notes inside the sealed file; a restore replaces them; an older backup leaves them alone', async () => {
  const ad = await vault();
  const a = await N.create({ title: 'In backup ' + MARK, body: 'text' });
  const file = await V.exportBackup('backup passphrase 1', S.getState());
  assert.ok(!file.includes(MARK));
  await N.create({ title: 'after backup' });
  await N.remove(a);
  const imp = await V.importBackup('backup passphrase 1', file);
  assert.ok(imp.notesData && imp.notesData.notes.length === 1);
  assert.ok(!Object.keys(imp).includes('notesData') && !JSON.stringify(imp).includes(MARK), 'the notes part is not enumerable');
  const v = await O.verifyBackup('backup passphrase 1', file, S.getState());
  assert.deepEqual(v.rows.find((r) => r.key === 'notes'), { key: 'notes', label: 'Notes', backup: 1, live: 1 });
  await S.replaceState(L.memory.demoteApproved(imp));
  assert.deepEqual(N.list().map((n) => n.title), ['In backup ' + MARK]);
  assert.ok(!rawNotes(ad).includes(MARK));
  // An older backup (no notes part) leaves the notes as they are.
  const st = clone(S.getState()); delete st.notesKeys; st.schema = 24;
  const old = await backupOf('backup passphrase 2', st);
  const impOld = await V.importBackup('backup passphrase 2', old);
  assert.equal(impOld.notesData, undefined);
  await S.replaceState(impOld);
  assert.deepEqual(N.list().map((n) => n.title), ['In backup ' + MARK]);
  assert.ok(S.getState().notesKeys.length >= 1, 'the keys stay after an older restore');
  // A damaged notes part refuses the whole file.
  const badFile = await backupOf('backup passphrase 3', Object.assign(clone(S.getState()), { notesData: { schema: 1, notes: [{ id: 'x' }] } }));
  await assert.rejects(V.importBackup('backup passphrase 3', badFile), /notes in this backup are not valid/);
  assert.equal((await O.verifyBackup('backup passphrase 3', badFile, S.getState())).reason, 'INVALID');
});

test('a backup restored on a new device brings the notes with it, under the backup\'s keys', async () => {
  await vault();
  await N.create({ title: 'travels ' + MARK });
  const file = await V.exportBackup('backup passphrase 1', S.getState());
  S.lock();
  const ad2 = memAdapter(); S._setAdapter(ad2);
  const imp = await V.importBackup('backup passphrase 1', file);
  await S.createFromBackup('a new device passphrase', imp);
  assert.deepEqual(N.list().map((n) => n.title), ['travels ' + MARK]);
  assert.ok(ad2._m.get('notes') && !rawNotes(ad2).includes(MARK));
  S.lock(); await S.unlock('a new device passphrase');
  assert.deepEqual(N.list().map((n) => n.title), ['travels ' + MARK]);
});

test('passphrase change and the recovery key keep the notes open (the notes keys live in the vault)', async () => {
  const ad = await vault();
  await N.create({ title: 'survives' });
  await S.changePassphrase(PASS, PASS + ' two');
  S.lock(); await S.unlock(PASS + ' two');
  assert.equal(N.list()[0].title, 'survives');
  const h = await S.beginRecovery(PASS + ' two');
  await h.finish(h.key);
  S.lock();
  const r = await S.openWithRecovery(h.key);
  const p = await r.prepare('a brand new passphrase');
  await p.finish(p.key);
  assert.equal(N.list()[0].title, 'survives'); void ad;
});

// ---------------------------------------------------------------- keys across devices
test('a downloaded or restored copy keeps every notes key this device knew, sealed into the stored vault at once', async () => {
  const ad1 = await vault();
  await N.create({ title: 'on device one' });
  const k1 = S.getState().notesKeys[0];
  // Device two starts from device one's vault before any note existed? No: from a vault with no key, then makes its own key.
  const ad2 = memAdapter(); S.lock(); S._setAdapter(ad2); await S.init(PASS);
  await N.create({ title: 'on device two' });
  const k2 = S.getState().notesKeys[0];
  assert.notEqual(k1, k2);
  // Device two downloads device one's vault (same passphrase): its own key stays, after the copy's.
  const info = await S.inspectEnvelope(clone(ad1._m.get('envelope')), PASS);
  await S.adoptEnvelope(info);
  assert.deepEqual(S.getState().notesKeys, [k1, k2]);
  assert.deepEqual(N.list().map((n) => n.title), ['on device two'], 'its own notes still open');
  // The stored envelope already holds both keys (no window where a stop loses the key).
  S.lock(); await S.unlock(PASS);
  assert.deepEqual(S.getState().notesKeys, [k1, k2]);
  assert.equal(N.status(), 'ready');
  // The record was sealed again under the current (first) key.
  const kid1 = await N._kidOf(k1);
  assert.equal(ad2._m.get('notes').kid, kid1);
  void ad1;
});

// ---------------------------------------------------------------- merge and sync
const note = (id, title, at, extra) => N.cleanNote(Object.assign({ id, title, body: '', type: 'note', createdAt: at, updatedAt: at }, extra || {}));
test('merge: one side changed takes it; both changed keeps a conflict copy; an edit beats a delete; a delete beats unchanged; no marker keeps', async () => {
  await vault();
  const T0 = '2026-12-01T10:00:00.000Z', T1 = '2026-12-01T11:00:00.000Z', T2 = '2026-12-01T12:00:00.000Z', T3 = '2026-12-01T13:00:00.000Z';
  const [a0, b0, c0, d0, e0, h0] = ['a', 'b', 'c', 'd', 'e', 'h'].map((id) => note(id, id.toUpperCase(), T0));
  const base = {};
  for (const n of [a0, b0, c0, d0, e0, h0]) base[n.id] = await N._fp(n);
  const a1 = note('a', 'A1', T1), b1 = note('b', 'B1', T1), c1 = note('c', 'C1', T2), d1 = note('d', 'D1', T1), d2 = note('d', 'D2', T2), f = note('f', 'F', T1), g = note('g', 'G', T1);
  const local = { notes: [a1, b0, d1, e0, f, h0], tomb: [{ id: 'c', at: T1 }] };
  const remote = { notes: [a0, b1, c1, d2, g], tomb: [{ id: 'e', at: T1 }] };
  const m = await N._merge(local, remote, base, T3);
  const by = Object.fromEntries(m.data.notes.map((n) => [n.title, n]));
  assert.deepEqual(Object.keys(by).sort(), ['A1', 'B1', 'C1', 'D1 (conflict copy)', 'D2', 'F', 'G', 'H']);
  assert.equal(by.D2.id, 'd'); assert.notEqual(by['D1 (conflict copy)'].id, 'd'); assert.equal(by['D1 (conflict copy)'].createdAt, T3);
  assert.deepEqual(m.data.tomb.map((t) => t.id), ['e'], 'the delete of c lost to the edit; e stays deleted');
  assert.equal(m.stats.conflicts, 1);
  // identical sides with no base: kept once, no conflict
  const same = await N._merge({ notes: [a0], tomb: [] }, { notes: [a0], tomb: [] }, {}, T3);
  assert.deepEqual(same.data.notes.map((n) => n.id), ['a']); assert.equal(same.stats.conflicts, 0);
  // a delete here of a note unchanged there stays deleted
  const del = await N._merge({ notes: [], tomb: [{ id: 'a', at: T1 }] }, { notes: [a0], tomb: [] }, { a: base.a }, T3);
  assert.deepEqual(del.data.notes, []); assert.deepEqual(del.data.tomb.map((t) => t.id), ['a']);
});

test('sync: first upload, a second device merges, edits flow both ways, and a both-sides edit keeps a conflict copy', async () => {
  const ad1 = await vault();
  const tg = target('nas');
  assert.deepEqual(await N.sync(tg), { kind: 'none', incoming: 0, outgoing: 0, conflicts: 0 });
  const a = await N.create({ title: 'A', body: 'one ' + MARK });
  const b = await N.create({ title: 'B' });
  const r1 = await N.sync(tg);
  assert.equal(r1.kind, 'uploaded'); assert.ok(!tg.copy.includes(MARK));
  assert.equal((await N.sync(tg)).kind, 'in-sync');
  // device two (same vault, same keys) merges the copy in
  const ad2 = await second(ad1);
  const c = await N.create({ title: 'C on two' });
  const r2 = await N.sync(tg);
  assert.equal(r2.kind, 'merged'); assert.equal(r2.incoming, 2);
  assert.deepEqual(N.list().map((n) => n.title).sort(), ['A', 'B', 'C on two']);
  // device one gets C
  await use(ad1);
  assert.equal((await N.sync(tg)).kind, 'downloaded');
  assert.ok(N.get(c));
  // both edit A: newer wins, the other becomes a conflict copy; B deleted on one while unchanged on two is deleted
  await N.update(a, { body: 'from one' });
  await N.remove(b);
  await N.sync(tg);
  await use(ad2);
  await new Promise((r) => setTimeout(r, 5));
  await N.update(a, { body: 'from two, later' });
  const r3 = await N.sync(tg);
  assert.equal(r3.conflicts, 1);
  const titles = N.list().map((n) => n.title).sort();
  assert.deepEqual(titles, ['A', 'A (conflict copy)', 'C on two']);
  assert.equal(N.get(a).body, 'from two, later');
  assert.equal(N.list().find((n) => n.title === 'A (conflict copy)').body, 'from one');
  // an edit beats a delete: one deletes C, two edits C
  await use(ad1); await N.sync(tg);
  await N.remove(c); await N.sync(tg);
  await use(ad2);
  await N.update(c, { body: 'still wanted' });
  await N.sync(tg);
  assert.equal(N.get(c).body, 'still wanted');
  await use(ad1); await N.sync(tg);
  assert.equal(N.get(c).body, 'still wanted', 'the edited note came back');
});

test('sync refuses an older copy (rollback) and a copy under an unknown key; replace saves the copy there to a file first', async () => {
  const ad1 = await vault();
  const tg = target('drive');
  await N.create({ title: 'one' });
  await N.sync(tg);
  const oldCopy = tg.copy, oldTag = tg.tag;
  await N.create({ title: 'two' });
  await N.sync(tg);
  // roll the copy back
  tg.copy = oldCopy; tg.tag = oldTag + 10;
  await assert.rejects(N.sync(tg), (e) => e.code === 'NOTES_ROLLBACK');
  assert.equal(tg.copy, oldCopy, 'nothing written');
  await assert.rejects(N.replaceRemote(tg, {}), (e) => e.code === 'NEED_BACKUP');
  const saved = [];
  const r = await N.replaceRemote(tg, { saveBackup: async (text, name) => { saved.push([text, name]); } });
  assert.equal(r.kind, 'uploaded'); assert.equal(saved[0][0], oldCopy); assert.match(saved[0][1], /^lifeos-notes-drive-copy-\d{4}-\d{2}-\d{2}\.json$/);
  assert.equal((await N.sync(tg)).kind, 'in-sync');
  // replace refuses when the copy is not older
  await assert.rejects(N.replaceRemote(tg, { saveBackup: async () => {} }), (e) => e.code === 'BAD_DECISION');
  // a copy under a key this vault does not hold
  const other = memAdapter(); S.lock(); S._setAdapter(other); await S.init(PASS);
  await N.create({ title: 'stranger ' + MARK });
  const t2 = target('nas');
  await N.sync(t2);
  await use(ad1);
  await assert.rejects(N.sync(t2), (e) => e.code === 'NOTES_KEY');
  // a tampered copy
  const rec = JSON.parse(tg.copy); rec.rev += 1; tg.copy = JSON.stringify(rec);
  await assert.rejects(N.sync(tg), (e) => e.code === 'NOTES_TAMPER');
  tg.copy = 'not json';
  await assert.rejects(N.sync(tg), (e) => e.code === 'NOTES_INVALID');
});

test('sync retries when the copy changes between the read and the write, and never overwrites', async () => {
  const ad1 = await vault();
  const tg = target('nas');
  await N.create({ title: 'one' });
  await N.sync(tg);
  // device two writes its own copy (with "two") through another path to the same place
  await second(ad1);
  await N.create({ title: 'two' });
  const t2 = target('nas'); t2.copy = tg.copy; t2.tag = tg.tag;
  await N.sync(t2);
  await use(ad1);
  await N.create({ title: 'three' });
  // device two's copy lands while device one is between its read and its write
  tg.before = async () => { tg.copy = t2.copy; tg.tag += 1; };
  const r = await N.sync(tg);
  assert.equal(r.kind, 'merged');
  assert.deepEqual(N.list().map((n) => n.title).sort(), ['one', 'three', 'two']);
  // the copy there holds all three: device two downloads them
  const ad2b = await second(ad1);
  void ad2b;
  // a copy that keeps changing: refused after three tries, nothing overwritten
  await use(ad1);
  await N.create({ title: 'four' });
  let n = 0;
  const keep = async () => { n++; tg.tag += 1; tg.before = keep; };
  tg.before = keep;
  const before = tg.copy;
  await assert.rejects(N.sync(tg), (e) => e.code === 'REMOTE_CHANGED');
  assert.equal(n, 3); assert.equal(tg.copy, before);
  tg.before = null;
});

// ---------------------------------------------------------------- search
test('search finds note titles, tags, folders and text (each part of a long text); private notes only while the vault is open', async () => {
  await vault();
  const long = 'start '.repeat(500) + '\n\n' + 'middle '.repeat(500) + '\n\nNEEDLE' + MARK + ' at the end';
  const id = await N.create({ title: 'Searchable', body: long, tags: ['zebra'], folder: 'Deep/Folder' });
  for (const q of ['searchable', 'zebra', 'deep/folder', 'needle' + MARK.toLowerCase()]) {
    const r = Q.query(q);
    assert.equal(r.groups[0].area, 'notes', q); assert.equal(r.groups[0].items[0].id, id);
  }
  assert.match(Q.query('needle' + MARK).groups[0].items[0].match, /^\.\.\..*NEEDLE/);
  await P.setUp(PRIV);
  await N.create({ title: 'Hidden ' + MARK }, { priv: true });
  assert.ok(Q.query('hidden').groups.some((g) => g.items.some((i) => i.priv)));
  P.close();
  assert.equal(Q.query('hidden').total, 0);
});

// ---------------------------------------------------------------- reading view
test('Markdown: headings, lists, tasks, quotes, code and rules parse to plain objects; HTML and images stay text; only safe links', () => {
  const md = N.parseMarkdown;
  const b = md('# Title\n\nSome **bold** and *it* and `code`.\n\n- a\n  - b\n- [x] done\n\n1. one\n2. two\n\n> quote\n\n---\n\n```\n<script>x</script>\n```');
  assert.deepEqual(b.map((x) => x.t), ['h', 'p', 'list', 'list', 'quote', 'hr', 'code']);
  assert.equal(b[0].level, 1);
  assert.deepEqual(b[1].c.map((x) => x.t), ['text', 'b', 'text', 'i', 'text', 'code', 'text']);
  assert.equal(b[2].items[0].sub.items[0].c[0].v, 'b'); assert.equal(b[2].items[1].task, true);
  assert.equal(b[3].ordered, true); assert.equal(b[6].v, '<script>x</script>');
  const html = md('<img src=x onerror=alert(1)> ![pic](https://e.x/a.png) <a href="javascript:alert(1)">x</a>');
  assert.ok(html[0].c.every((x) => x.t === 'text' || x.t === 'a'));
  assert.ok(JSON.stringify(html).includes('<img src=x onerror=alert(1)>'));
  const hrefs = (blocks) => { const out = []; const walk = (x) => { if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === 'object') { if (x.href) out.push(x.href); Object.values(x).forEach(walk); } }; walk(blocks); return out; };
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:x', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', 'https://user:pw@e.x/', '//e.x', 'https://e.x/a b', 'mailto:a@b.c?x=<y>']) {
    assert.equal(N.safeUrl(bad), null, bad);
    for (const h of hrefs(md('[x](' + bad + ') ' + bad))) assert.ok(/^(https?:\/\/|mailto:)/.test(h) && N.safeUrl(h) === h && h !== bad, bad + ' gave ' + h);
  }
  assert.equal(N.safeUrl('https://example.com/a?b=c#d'), 'https://example.com/a?b=c#d');
  assert.equal(N.safeUrl('mailto:me@example.com'), 'mailto:me@example.com');
  const auto = md('see https://example.com/page). and more');
  assert.deepEqual(auto[0].c.filter((x) => x.t === 'a').map((x) => x.href), ['https://example.com/page']);
  assert.equal(md('snake_case_word and _it_')[0].c.filter((x) => x.t === 'i').length, 1, 'underscores inside words are not marks');
});

test('Markdown stays fast on hostile input', () => {
  const t0 = Date.now();
  N.parseMarkdown('*'.repeat(100000));
  N.parseMarkdown('['.repeat(50000) + ']('.repeat(50000));
  N.parseMarkdown('_a'.repeat(50000));
  N.parseMarkdown('`'.repeat(100000));
  N.parseMarkdown('- '.repeat(1) + '  - x\n'.repeat(20000));
  N.parseMarkdown('> '.repeat(5000) + 'deep');
  N.parseMarkdown(('**a ' + 'b '.repeat(200)) .repeat(400));
  assert.ok(Date.now() - t0 < 4000, 'parsed in ' + (Date.now() - t0) + ' ms');
});

// ---------------------------------------------------------------- never leaves
test('notes never reach the digest, a prompt, the audit log, diagnostics or the main envelope', async () => {
  const ad = await vault();
  await N.create({ title: 'Secret plan ' + MARK, body: MARK + ' body', tags: ['leak'] });
  await P.setUp(PRIV);
  await N.create({ title: 'Private ' + MARK }, { priv: true });
  const st = S.getState();
  for (const [lv, per] of [[1, { from: '2026-11-24', to: '2026-11-30' }], [2, { from: '2026-11-01', to: '2026-11-30' }], [3, { from: '2026-10-01', to: '2026-12-31' }]]) {
    assert.ok(!JSON.stringify(L.memory.buildPrompt(st, lv, per)).includes(MARK));
  }
  assert.ok(!JSON.stringify(L.metrics.weeklyDigest(st, '2026-11-30')).includes(MARK));
  assert.ok(!JSON.stringify(st.audit || []).includes(MARK));
  assert.ok(!O.format(st, { version: '2.5.0', userAgent: 'x' }).includes(MARK));
  assert.ok(!JSON.stringify(ad._m.get('envelope')).includes(MARK));
  assert.ok(!rawNotes(ad).includes(MARK));
  const core = src('src/core/notes.js');
  assert.ok(!/console\.|localStorage|sessionStorage|fetch\(|XMLHttpRequest|innerHTML|insertAdjacentHTML|eval\(|new Function/.test(core));
  assert.ok(!/new RegExp/.test(core), 'no RegExp built from text');
});

test('reading view: crafted text never makes drawing slow (headings, marks, links, lists and quotes are read in linear time)', () => {
  const cases = [
    '# a' + ' '.repeat(150000) + 'x', '# a' + ' #'.repeat(90000) + 'x', '['.repeat(19000), '`'.repeat(19000) + 'a', '[a](' + '('.repeat(18000),
    '*a '.repeat(6600), '_a '.repeat(6600), ' http://a' + '.'.repeat(1990) + ' http://b' + '.'.repeat(1990), (' http://' + 'a'.repeat(1999) + ')').repeat(9),
    '-' + ' -'.repeat(50000) + ' '.repeat(50000) + 'x', '>'.repeat(50000), ('  '.repeat(40) + '- x\n').repeat(4000), '```\n' + 'a\n'.repeat(99000), 'a\n' + ' \n'.repeat(90000) + 'b',
  ];
  const t0 = Date.now();
  for (const c of cases) N.parseMarkdown(c);
  N.splitCapture('a' + ' '.repeat(150000) + 'x');
  assert.ok(Date.now() - t0 < 3000, 'took ' + (Date.now() - t0) + ' ms');
  // Headings keep their meaning after the change from a pattern to a hand-written reader.
  const hd = (t) => N.parseMarkdown(t)[0];
  assert.deepEqual(hd('## Title ##'), { t: 'h', level: 2, c: [{ t: 'text', v: 'Title' }] });
  assert.deepEqual(hd('### C# notes'), { t: 'h', level: 3, c: [{ t: 'text', v: 'C# notes' }] });
  assert.deepEqual(hd('# #'), { t: 'h', level: 1, c: [] });
  assert.equal(hd('####### seven').t, 'p');
  assert.equal(hd('#no space').t, 'p');
});

test('start over: an unreadable notes record is saved to a file first, then notes work again and a sync brings the kept notes back', async () => {
  const ad = await vault();
  const t = target('nas');
  await N.create({ title: 'kept on the NAS ' + MARK });
  assert.equal((await N.sync(t)).kind, 'uploaded');
  const good = clone(ad._m.get('notes'));
  // Not while the notes open, and never without a place to save the copy.
  await assert.rejects(N.startOver({ saveBackup: async () => {} }), (e) => e.code === 'BAD_DECISION');
  await assert.rejects(N.startOver({}), (e) => e.code === 'NEED_BACKUP');
  const bad = Object.assign(clone(good), { ct: good.ct.slice(0, -8) + 'AAAAAAA=' });
  ad._m.set('notes', bad);
  S.lock(); await S.unlock(PASS);
  assert.equal(N.status(), 'error');
  // A failed save of the copy leaves everything as it was.
  await assert.rejects(N.startOver({ saveBackup: async () => { throw new Error('DOWNLOAD_FAILED'); } }), /DOWNLOAD_FAILED/);
  assert.equal(N.status(), 'error'); assert.deepEqual(ad._m.get('notes'), bad);
  const saved = [];
  assert.deepEqual(await N.startOver({ saveBackup: async (text, name) => { saved.push({ text, name }); } }), { kind: 'started' });
  assert.equal(saved.length, 1);
  assert.match(saved[0].name, /^lifeos-notes-unreadable-\d{4}-\d{2}-\d{2}\.json$/);
  assert.deepEqual(JSON.parse(saved[0].text), bad, 'the exact record is saved');
  assert.ok(!saved[0].text.includes(MARK), 'the saved copy is still sealed');
  assert.equal(N.status(), 'ready'); assert.deepEqual(N.list(), []); assert.equal(ad._m.get('notes'), undefined);
  // The keys stay, so the copy on the NAS opens and merges back in.
  const r = await N.sync(t);
  assert.ok(['downloaded', 'merged'].includes(r.kind), r.kind);
  assert.equal(N.list()[0].title, 'kept on the NAS ' + MARK);
  await N.create({ title: 'new after' });
  S.lock(); await S.unlock(PASS);
  assert.equal(N.status(), 'ready'); assert.equal(N.list().length, 2);
});

test('start over leaves a record alone when it opens after all', async () => {
  const ad = await vault();
  await N.create({ title: 'fine' });
  const good = clone(ad._m.get('notes'));
  ad._m.set('notes', Object.assign(clone(good), { kid: '0123456789abcdef' }));
  S.lock(); await S.unlock(PASS);
  assert.equal(N.errorCode(), 'NOTES_KEY');
  ad._m.set('notes', good); // the record became readable before the owner chose (for example a storage error passed)
  let calls = 0;
  await assert.rejects(N.startOver({ saveBackup: async () => { calls++; } }), (e) => e.code === 'BAD_DECISION');
  assert.equal(calls, 0); assert.deepEqual(ad._m.get('notes'), good);
  assert.equal(N.status(), 'ready'); assert.equal(N.list()[0].title, 'fine');
});

test('layout: Quick capture leads a new Overview; a layout saved before schema 25 gets it at the top once, and a moved or hidden one stays put', () => {
  const Y = L.layout;
  assert.equal(Y.MODULES[0].id, 'capture'); assert.equal(Y.label('capture'), 'Quick capture');
  assert.deepEqual(Y.MODULES[0].sizes, ['wide', 'small']);
  const old = [{ id: 'kpis', size: 'wide', hidden: false }, { id: 'priorities', size: 'wide', hidden: false }];
  assert.deepEqual(Y.cleanLayouts({ narrow: old, wide: [] }, 24).narrow.map((x) => x.id), ['capture', 'follow', 'kpis', 'priorities']);
  assert.deepEqual(Y.cleanLayouts({ narrow: old, wide: [] }, 24).wide, [], 'an unsaved width stays unsaved');
  const mine = [{ id: 'kpis', size: 'wide', hidden: false }, { id: 'capture', size: 'small', hidden: true }];
  assert.deepEqual(Y.cleanLayouts({ narrow: mine, wide: [] }, 24).narrow, [{ id: 'kpis', size: 'wide', hidden: false }, { id: 'capture', size: 'small', hidden: true }, { id: 'follow', size: 'wide', hidden: false }], 'Client mode (v2.10.0) lands right after it');
  assert.deepEqual(Y.cleanLayouts({ narrow: old, wide: [] }, 28).narrow.map((x) => x.id), ['kpis', 'priorities'], 'the current format is never moved');
});

test('bring back a saved notes file: adds what is missing, keeps both texts of a changed note, removes nothing, never adds twice', async () => {
  await vault();
  const tg = target('drive');
  const a = await N.create({ title: 'Kept plan', body: 'first text' });
  const b = await N.create({ title: 'Will go', body: 'goes later' });
  const c = await N.create({ title: 'Edited later', body: 'old words' });
  await N.sync(tg);
  const saved = tg.copy; // the copy "Replace the notes copy" would have saved to a file
  await N.update(c, { body: 'new words' });
  await N.remove(b);
  await N.remove(a);
  await N.create({ title: 'Made after', body: 'x' });
  const before = N.list().length;
  const st = await N.mergeFile(saved);
  assert.deepEqual(st, { added: 0, copies: 1, same: 0, left: 2 }, 'deleted here since: left out; changed here: a copy');
  const titles = N.list().map((n) => n.title).sort();
  assert.deepEqual(titles, ['Edited later', 'Edited later (from file)', 'Made after']);
  assert.equal(N.get(c).body, 'new words', 'the note here keeps its text');
  assert.equal(N.list().find((n) => n.title === 'Edited later (from file)').body, 'old words');
  assert.equal(N.list().length, before + 1);
  // a second time adds nothing
  assert.deepEqual(await N.mergeFile(saved), { added: 0, copies: 0, same: 1, left: 2 });
  assert.equal(N.list().length, before + 1);
  // after starting over (no notes, no markers) everything in the file comes back
  const ad2 = await vault();
  void ad2;
  // a different vault holds none of the file's keys
  await assert.rejects(N.mergeFile(saved), (e) => e.code === 'NOTES_KEY' && /Restore the backup or vault copy/.test(e.message));
  assert.equal(N.list().length, 0, 'nothing changed');
  for (const bad of ['', 'not json', '{}', JSON.stringify({ v: 1, kind: 'lifeos-vault' }), 42]) {
    await assert.rejects(N.mergeFile(bad), (e) => e.code === 'NOTES_INVALID' && /Nothing changed/.test(e.message), String(bad).slice(0, 20));
  }
  // an altered file is refused as altered
  const rec = JSON.parse(saved); rec.rev += 1;
  await assert.rejects(N.mergeFile(JSON.stringify(rec)), (e) => e.code === 'NOTES_KEY' || e.code === 'NOTES_TAMPER');
});

test('bring back a saved notes file on the vault that made it, after starting over: every note returns, a private one is left out', async () => {
  const ad = await vault();
  const tg = target('nas');
  await N.create({ title: 'One', body: 'a' });
  await N.create({ title: 'Two', body: 'b', tags: 'x', folder: 'F/G' });
  const p = await N.create({ title: 'Soon private', body: 'c' });
  await N.sync(tg);
  const saved = tg.copy;
  // the store on this device becomes unreadable; start over (saving that copy to a file), then bring the synced file back
  ad._m.set('notes', Object.assign({}, ad._m.get('notes'), { ct: ad._m.get('notes').ct.replace(/^.{8}/, 'AAAAAAAA') }));
  await use(ad);
  assert.equal(N.status(), 'error');
  await N.startOver({ saveBackup: async () => {} });
  assert.equal(N.list().length, 0);
  let st = await N.mergeFile(saved);
  assert.deepEqual(st, { added: 3, copies: 0, same: 0, left: 0 });
  assert.equal(N.find({ folder: 'F' }).length, 1);
  // a note made private here since is left out, so its text does not come back on the public side
  await N.update(p, { body: 'c' });
  await P.setUp(PRIV);
  await N.makePrivate(p);
  st = await N.mergeFile(saved);
  assert.deepEqual(st, { added: 0, copies: 0, same: 2, left: 1 });
  assert.equal(N.list().filter((n) => n.title === 'Soon private').length, 1, 'only the private one');
  assert.ok(N.list().find((n) => n.title === 'Soon private').priv);
  // with the private vault closed (it holds notes), a file is refused and nothing changes (SEC-146: once the public marker has expired,
  // only the open private vault can tell which notes were made private here)
  P.close();
  const before = N.list().map((n) => n.id).sort();
  await assert.rejects(N.mergeFile(saved), (e) => e.code === 'PRIV_CLOSED' && /Open the private vault first/.test(e.message));
  assert.deepEqual(N.list().map((n) => n.id).sort(), before);
  assert.equal(N.list().filter((n) => n.title === 'Soon private').length, 0);
});
