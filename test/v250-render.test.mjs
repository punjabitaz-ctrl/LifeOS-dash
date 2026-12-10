// v2.5.0: the Notes screen and the Quick capture card (src/ui/notes-ui.js), drawn in a minimal stand-in DOM from real notes (no
// browser here). Checks what the owner sees and taps: the list, the reading view (crafted Markdown never becomes markup or an unsafe
// link), the editor (unsaved changes are kept and asked about), private notes, capture, history, delete and the recovery card.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { L, PASS, memAdapter } from './_load.mjs';
import { fastKeys, realKeys, clone, PRIV } from './_archive.mjs';

const live = (k) => new Proxy({}, { get: (_, p) => L[k][p] });
const S = live('store'), O = live('ops'), N = live('notes'), P = live('priv');
const src = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const NOSTORE = { get: async () => { throw new Error('NO_STORAGE'); }, set: async () => { throw new Error('NO_STORAGE'); }, del: async () => { throw new Error('NO_STORAGE'); } };
const MARK = 'NOTEUI5521';

// ---- a stand-in DOM: elements with attributes, children, listeners and values ----
class El {
  constructor(tag) { this.tagName = tag; this.children = []; this.attrs = {}; this.own = ''; this.on = {}; this.props = {}; this.value = ''; }
  appendChild(c) { this.children.push(c); return c; }
  replaceChildren(...cs) { this.children = cs; }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  addEventListener(k, f) { (this.on[k] = this.on[k] || []).push(f); }
  fire(k, e) { for (const f of this.on[k] || []) f(Object.assign({ preventDefault() {}, target: this }, e || {})); }
  focus() {}
  set textContent(t) { this.own = String(t); this.children = []; }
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

// A context like app.js's notesCtx(), recording what the screen asks for.
function ctx(o = {}) {
  const c = { notices: [], dialogs: [], downloads: [], went: [], renders: 0, priv: !!o.priv };
  Object.assign(c, {
    h, field: (label, input, hint) => h('label', { class: 'field' }, h('span', { text: label }), input, hint ? h('span', { text: hint }) : null),
    btn: (text, onclick, cls, extra) => h('button', Object.assign({ type: 'button', class: 'btn' + (cls ? ' ' + cls : ''), onclick, text }, extra || {})),
    openDialog: (d) => { c.dialogs.push(d); }, closeDialog: () => {}, setNotice: (k, t) => c.notices.push([k, t]),
    render: () => { c.renders++; }, go: (name) => c.went.push(name), friendly: (e) => e.message,
    act: (fn, ok) => { const p = Promise.resolve().then(fn).then(() => { if (ok) c.notices.push(['ok', ok]); }, (e) => c.notices.push(['err', e.message])); pending.push(p); return p; },
    download: (name, text, type) => c.downloads.push({ name, text, type }),
    lockIcon: (label) => h('span', { class: 'lockmark', 'aria-label': label }), lockMark: () => null, newPriv: () => c.priv,
    readFile: (f, max) => { c.readMax = max; return f ? Promise.resolve(f.text) : Promise.reject(new Error('Choose a file first.')); },
  });
  return c;
}
const draw = (c) => { lastRoot = U.screen(c); return lastRoot; };
const byId = (root, id) => root.all().find((n) => n.id === id) || null;
const tap = (root, id) => { const b = byId(root, id); assert.ok(b, 'button ' + id); b.fire('click'); };
// Waits for every action the screen started (and anything chained on them), then one more turn, so a busy machine cannot race it.
const pending = [];
async function settle() {
  for (let i = 0; i < 5; i++) { while (pending.length) await Promise.allSettled(pending.splice(0)); await new Promise((r) => setTimeout(r, 10)); }
}
const test = (name, fn) => nodeTest(name, async (t) => { fastKeys(); O._reset(); U.reset(); try { return await fn(t); } finally { U.reset(); O._reset(); try { P.close(); } catch (e) { /* closed */ } try { S.lock(); } catch (e) { /* locked */ } S._setAdapter(NOSTORE); realKeys(); } });
async function vault() { const ad = memAdapter(); S._setAdapter(ad); S.lock(); await S.init(PASS); return ad; }

test('the list: pinned first, archived only when asked, a lock mark on a private note, chips and the empty text', async () => {
  await vault();
  const c = ctx();
  let root = draw(c);
  assert.match(root.textContent, /No notes yet\. Use New note, or capture a thought from the Overview\./);
  const a = await N.create({ title: 'Older plan', tags: 'work', folder: 'Work/Dashboard' });
  const b = await N.create({ title: 'Pinned idea', pinned: true });
  const d = await N.create({ title: 'Old archive' });
  await N.update(d, { archived: true });
  await N.capture('Buy filters\nfor the HVAC');
  await P.setUp(PRIV);
  await N.create({ title: 'Private ' + MARK }, { priv: true });
  root = draw(c);
  const rows = root.all().filter((n) => n.attrs['data-note']).map((n) => n.attrs['data-note']);
  assert.equal(rows[0], b, 'pinned first');
  assert.ok(!rows.includes(d), 'archived hidden');
  assert.ok(rows.includes(a));
  const privRow = root.all().find((n) => n.attrs['data-note'] && n.textContent.includes('Private ' + MARK));
  assert.ok(privRow.all().some((n) => n.attrs['aria-label'] === 'Private note'), 'lock mark on the private note');
  assert.match(byId(root, 'notes-count').textContent, /^4 notes/);
  assert.match(byId(root, 'notes-inbox').textContent, /Inbox \(1\)/);
  // Show archived
  byId(root, 'notes-archived').fire('change', { target: { checked: true } });
  root = draw(c);
  assert.ok(root.all().some((n) => n.attrs['data-note'] === d));
  // Inbox chip
  byId(root, 'notes-chips').children.find((x) => x.attrs['data-chip'] === 'inbox').fire('click');
  root = draw(c);
  assert.deepEqual(root.all().filter((n) => n.attrs['data-note']).map((n) => n.textContent.split('Capture')[0].trim()), ['Buy filters']);
  // the folder picker lists the folder and its parent
  const opts = byId(root, 'notes-folder').children.map((o) => o.value);
  assert.deepEqual(opts, ['', 'Work', 'Work/Dashboard']);
  // closing the private vault hides the private note
  P.close(); U.reset();
  root = draw(c);
  assert.ok(!root.textContent.includes(MARK));
});

test('reading view: crafted Markdown never becomes markup, a script or an unsafe link; safe links open apart and show their address', async () => {
  await vault();
  const body = [
    '# Head ' + MARK, '',
    '<script>alert(1)</script> and <img src=x onerror=alert(2)> and <a href="javascript:alert(3)">x</a>', '',
    '[bad](javascript:alert(4)) [data](data:text/html,hi) [vb](vbscript:x) [rel](/etc/passwd) [ok](https://example.com/a?b=1) [mail](mailto:me@example.com)', '',
    'See https://example.org/page, then **bold** and *it* and `code`', '',
    '- [x] done', '- [ ] open', '  - nested', '', '> quote', '', '```', '<b>not bold</b>', '```', '---',
  ].join('\n');
  const id = await N.create({ title: 'Doc', body, tags: 'x y' });
  const c = ctx();
  U.arrive(id);
  const root = draw(c);
  const tags = new Set(root.all().map((n) => n.tagName));
  for (const t of ['script', 'img', 'iframe', 'object', 'embed', 'svg', 'style']) assert.ok(!tags.has(t), 'no ' + t);
  assert.ok(root.textContent.includes('<script>alert(1)</script>'), 'shown as text');
  const links = root.all().filter((n) => n.tagName === 'a');
  assert.deepEqual(links.map((a) => a.attrs.href), ['https://example.com/a?b=1', 'mailto:me@example.com', 'https://example.org/page']);
  for (const a of links) { assert.equal(a.attrs.target, '_blank'); assert.equal(a.attrs.rel, 'noopener noreferrer'); assert.equal(a.attrs.referrerpolicy, 'no-referrer'); }
  assert.ok(root.textContent.includes('ok (https://example.com/a?b=1)'), 'the address is shown beside the words');
  assert.ok(!root.all().some((n) => Object.keys(n.attrs).some((k) => /^on/i.test(k))), 'no event attributes');
  assert.ok(root.all().some((n) => n.tagName === 'h3' && n.textContent === 'Head ' + MARK));
  assert.ok(root.all().some((n) => n.tagName === 'strong' && n.textContent === 'bold'));
  const boxes = root.all().filter((n) => n.tagName === 'input');
  assert.equal(boxes.length, 2); assert.ok(boxes.every((x) => x.props.disabled)); assert.equal(boxes[0].props.checked, true);
  assert.ok(root.all().some((n) => n.tagName === 'pre' && n.textContent === '<b>not bold</b>'));
  assert.ok(root.all().some((n) => n.tagName === 'blockquote'));
  assert.ok(root.all().some((n) => n.tagName === 'hr'));
  assert.deepEqual(root.all().filter((n) => n.attrs.class === 'chip').map((n) => n.textContent), ['#x', '#y']);
});

test('the editor: a new note is added (private when New items are private is on), Cancel with changes asks, and nothing is lost on the way', async () => {
  await vault();
  await P.setUp(PRIV);
  const c = ctx();
  let root = draw(c);
  tap(root, 'notes-new');
  root = draw(c);
  assert.equal(byId(root, 'nedit-save').textContent, 'Add note', 'the add form shows the private note marker');
  byId(root, 'nedit-title').fire('input', { target: { value: 'Draft ' + MARK } });
  byId(root, 'nedit-body').fire('input', { target: { value: 'line one' } });
  assert.equal(U.isDirty(), true);
  // a redraw (a sync finishing, a notice) keeps what was typed
  root = draw(c);
  assert.equal(byId(root, 'nedit-title').value, 'Draft ' + MARK);
  // Cancel asks
  tap(root, 'nedit-cancel');
  assert.equal(c.dialogs.length, 1); assert.equal(c.dialogs[0].title, 'Discard your changes?'); assert.equal(c.dialogs[0].danger, true);
  // the owner keeps editing; leaving the screen keeps the draft for the next visit
  U.left(); U.arrive();
  root = draw(c);
  assert.ok(byId(root, 'nedit-kept'), 'the editor comes back with its changes');
  // save it with New items are private on
  c.priv = true;
  byId(root, 'note-form').fire('submit');
  await settle();
  const n = N.list().find((x) => x.title === 'Draft ' + MARK);
  assert.ok(n && n.priv && n.body === 'line one', 'saved in the private vault');
  assert.equal(U.isDirty(), false);
  assert.equal(U._ui().mode, 'read');
  assert.ok(c.notices.some((x) => x[1] === 'Saved in the private vault.'));
  // edit: change the type, then Discard from the dialog
  root = draw(c);
  tap(root, 'note-edit');
  root = draw(c);
  byId(root, 'nedit-type').fire('change', { target: { value: 'project' } });
  tap(root, 'nedit-cancel');
  await c.dialogs.at(-1).onYes();
  assert.equal(U.isDirty(), false); assert.equal(N.get(n.id).type, 'note', 'nothing saved');
  // an invalid save shows the reason and keeps the draft
  tap(draw(c), 'note-edit');
  root = draw(c);
  byId(root, 'nedit-title').fire('input', { target: { value: '   ' } });
  byId(root, 'note-form').fire('submit');
  await settle();
  assert.ok(c.notices.at(-1)[0] === 'err' && /a title is needed/.test(c.notices.at(-1)[1]));
  assert.equal(U._ui().mode, 'edit'); assert.equal(U.isDirty(), true);
  // locking or closing the private vault drops the draft
  U.reset();
  assert.equal(U.isDirty(), false); assert.equal(U._ui().draft, null);
});

test('one note: pin, archive, file a capture, history and restore, make public, and delete ask or act as they say', async () => {
  await vault();
  await P.setUp(PRIV);
  const c = ctx();
  const id = await N.capture('Call the plumber\nabout the leak');
  U.arrive(id);
  let root = draw(c);
  assert.ok(byId(root, 'note-file'), 'a capture can be filed');
  root.all().find((x) => x.attrs['data-file'] === 'project').fire('click');
  await settle();
  assert.equal(N.get(id).type, 'project');
  root = draw(c);
  assert.equal(byId(root, 'note-file'), null);
  tap(root, 'note-pin'); await settle();
  assert.equal(N.get(id).pinned, true);
  root = draw(c); assert.equal(byId(root, 'note-pin').textContent, 'Unpin');
  tap(root, 'note-archive'); await settle();
  assert.equal(N.get(id).archived, true);
  await N.update(id, { title: 'Call the plumber today' });
  root = draw(c);
  assert.equal(byId(root, 'note-history').textContent, 'History (1)');
  tap(root, 'note-history');
  root = draw(c);
  assert.match(root.textContent, /History of Call the plumber today/);
  root.all().find((x) => x.attrs['data-restore'] === '0').fire('click');
  await settle();
  assert.equal(N.get(id).title, 'Call the plumber');
  assert.equal(N.get(id).versions[0].title, 'Call the plumber today', 'the replaced text is kept first');
  // make private, then public (asks)
  root = draw(c);
  tap(root, 'note-private'); await settle();
  assert.equal(N.get(id).priv, true);
  root = draw(c);
  assert.equal(byId(root, 'note-private'), null);
  tap(root, 'note-public');
  assert.equal(c.dialogs.at(-1).title, 'Make this note public?');
  await c.dialogs.at(-1).onYes();
  assert.equal(N.get(id).priv, false);
  // delete asks first
  root = draw(c);
  tap(root, 'note-delete');
  const dd = c.dialogs.at(-1);
  assert.equal(dd.title, 'Delete this note?'); assert.equal(dd.danger, true);
  assert.ok(N.get(id), 'nothing removed before the yes');
  await dd.onYes();
  assert.equal(N.get(id), null); assert.equal(U._ui().mode, 'list');
  // a note that went away (another device) goes back to the list with a line
  const g = await N.create({ title: 'gone soon' });
  U.arrive(g); await N.remove(g);
  root = draw(c);
  assert.ok(byId(root, 'notes-list-wrap'));
  assert.ok(c.notices.some((x) => x[1] === 'That note is no longer here.'));
});

test('Quick capture: Add to inbox saves a capture, private when asked; the text survives a redraw; the Inbox button opens Notes', async () => {
  await vault();
  await P.setUp(PRIV);
  const c = ctx();
  let card = U.captureCard(c);
  assert.equal(card.id, 'capture-card'); assert.equal(card.tagName, 'form');
  const save = card.all().find((n) => n.id === 'cap-save');
  assert.equal(save.textContent, 'Add to inbox', 'an add form, so the New items are private marker shows on it');
  card.all().find((n) => n.id === 'cap-text').fire('input', { target: { value: 'Idea ' + MARK + '\nmore' } });
  card = U.captureCard(c);
  assert.equal(card.all().find((n) => n.id === 'cap-text').value, 'Idea ' + MARK + '\nmore');
  card.fire('submit'); await settle();
  const n = N.list()[0];
  assert.equal(n.title, 'Idea ' + MARK); assert.equal(n.body, 'more'); assert.equal(n.type, 'capture'); assert.equal(n.priv, false);
  card = U.captureCard(c);
  assert.equal(card.all().find((x) => x.id === 'cap-text').value, '', 'cleared once saved');
  assert.equal(card.all().find((x) => x.id === 'cap-inbox').textContent, 'Inbox (1)');
  c.priv = true;
  card.all().find((x) => x.id === 'cap-text').fire('input', { target: { value: 'secret thought' } });
  card.fire('submit'); await settle();
  assert.equal(N.list().find((x) => x.title === 'secret thought').priv, true);
  // empty is refused with a reason and nothing saved
  card = U.captureCard(c);
  card.fire('submit'); await settle();
  assert.equal(c.notices.at(-1)[0], 'err'); assert.equal(N.list().length, 2);
  card.all().find((x) => x.id === 'cap-inbox').fire('click');
  assert.deepEqual(c.went, ['notes']);
  assert.equal(U._ui().f.type, 'inbox');
});

test('notes that do not open show why and a way back; start again saves the copy to a file first', async () => {
  const ad = await vault();
  await N.create({ title: 'kept ' + MARK });
  const good = clone(ad._m.get('notes'));
  ad._m.set('notes', Object.assign(clone(good), { kid: '0123456789abcdef' }));
  S.lock(); await S.unlock(PASS);
  const c = ctx();
  let root = draw(c);
  assert.ok(byId(root, 'notes-error'));
  assert.match(root.textContent, /notes key this vault does not hold yet/);
  assert.ok(!root.textContent.includes(MARK));
  // the capture card still draws, and a save explains where to look
  const card = U.captureCard(c);
  card.all().find((x) => x.id === 'cap-text').fire('input', { target: { value: 'x' } });
  card.fire('submit'); await settle();
  assert.match(c.notices.at(-1)[1], /Open Notes for the ways to bring them back/);
  tap(root, 'notes-startover');
  const d = c.dialogs.at(-1);
  assert.equal(d.danger, true);
  assert.equal(await d.onYes(), false);
  assert.equal(c.downloads.length, 1);
  assert.match(c.downloads[0].name, /^lifeos-notes-unreadable-\d{4}-\d{2}-\d{2}\.json$/);
  assert.ok(!c.downloads[0].text.includes(MARK));
  assert.equal(N.status(), 'ready');
  root = draw(c);
  assert.equal(byId(root, 'notes-error'), null);
  assert.ok(c.notices.at(-1)[1].startsWith('Notes work again on this device.'));
});

test('arriving: a search hit opens its note; the tab shows the list; unsaved changes are never dropped by a move', async () => {
  await vault();
  const c = ctx();
  const id = await N.create({ title: 'One' });
  U.arrive(id); let root = draw(c);
  assert.ok(byId(root, 'note-read'));
  U.arrive(); root = draw(c);
  assert.ok(byId(root, 'notes-list-wrap'));
  U.arrive(id); root = draw(c);
  tap(root, 'note-edit'); root = draw(c);
  byId(root, 'nedit-body').fire('input', { target: { value: 'changed' } });
  U.left(); U.arrive('someone-else');
  root = draw(c);
  assert.ok(byId(root, 'nedit-kept')); assert.equal(byId(root, 'nedit-body').value, 'changed');
  // an untouched editor is simply closed on the way out
  U.reset(); U.arrive(id); root = draw(c); tap(root, 'note-edit');
  U.left(); assert.equal(U._ui().draft, null); assert.equal(U._ui().mode, 'read');
});

test('wiring: Notes tab after Overview, Notes in More, routes, search hits, the leave guard, lock and private close, restore line, layout', () => {
  const app = src('src/ui/app.js'), nav = L.nav, build = src('build.mjs');
  assert.deepEqual(nav.TABS.slice(0, 2).map((x) => x.label), ['Overview', 'Notes']);
  assert.deepEqual(nav.BAR.map((x) => x.label), ['Overview', 'Live', 'Work', 'People'], 'v2.6.0: the bottom bar is Overview and the three groups');
  assert.equal(nav.MORE[0].key, 'notes');
  assert.ok(nav.KEYS.has('notes')); assert.deepEqual(nav.viewOf('notes'), { name: 'notes' }); assert.equal(nav.keyOf({ name: 'notes', open: 'x' }), 'notes');
  assert.ok(app.includes(": view.name === 'notes' && L.notesUI ? L.notesUI.screen(notesCtx())"));
  assert.ok(/notes: 'notes'/.test(app), 'diagnostics area');
  assert.ok(app.includes("if (g.area === 'notes') { go('notes', { open: x.id, openPriv: !!x.priv }); return; }"), 'a search hit opens its note (the copy it found, SEC-150)');
  assert.ok(/L\.notesUI\.isDirty\(\) && \(name !== 'notes' \|\| \(extra && extra\.open\)\)\) \{\n\s+L\.notesUI\.leave\(notesCtx\(\), function \(\) \{ go\(name, extra\); \}\);/.test(app), 'leaving unsaved changes asks');
  assert.ok(/var openNote = e2\.open, openPriv = e2\.openPriv; delete e2\.open; delete e2\.openPriv;/.test(app), 'the note id (and its side) never goes into the history entry');
  assert.ok(/privNew = false; goalMemo = new Map\(\); searchQ = ''; eatDay = '';\n\s+if \(L\.notesUI\) L\.notesUI\.reset\(\);/.test(app), 'lock drops drafts');
  assert.ok(/searchQ = '';\n\s+if \(L\.notesUI\) L\.notesUI\.reset\(\);/.test(app), 'closing the private vault drops drafts');
  assert.ok(app.includes("built.capture = L.notesUI ? L.notesUI.captureCard(notesCtx()) : null;"));
  assert.ok(app.includes("id: 'bk-notes'"), 'the restore summary says what happens to the notes');
  assert.ok(build.includes("...optional('src/ui/notes-ui.js')"));
  const ui = src('src/ui/notes-ui.js');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|localStorage|sessionStorage|eval\(|new Function|fetch\(|XMLHttpRequest/.test(ui), 'no markup strings, storage or network');
  assert.ok(!/[—–]/.test(ui), 'no dashes in the copy');
  assert.ok(!/console\./.test(ui));
});

test('bring back notes from a file: a fold on the Notes screen reads the chosen file, says what came back in numbers, and removes nothing', async () => {
  await vault();
  const c = ctx();
  await N.create({ title: 'Here ' + MARK, body: 'stays' });
  const rec = await N._seal((await N._importKeys(S.getState().notesKeys))[0], { schema: 1, notes: [N.cleanNote({ id: 'n-from-file', title: 'From the file', body: 'back again', type: 'note', folder: '', tags: [], pinned: false, archived: false, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', versions: [] })], tomb: [] }, { rev: 3, updatedAt: '2026-11-01T00:00:00.000Z', deviceId: 'dev-x' });
  let root = draw(c);
  const card = byId(root, 'notes-file-card');
  assert.ok(card && card.tagName === 'details', 'folded away');
  assert.match(card.textContent, /nothing here is removed/);
  // no file chosen: the reason, and nothing changes
  tap(root, 'notes-file-go');
  await settle();
  assert.equal(c.notices.at(-1)[0], 'err');
  byId(root, 'notes-file').files = [{ text: JSON.stringify(rec) }];
  tap(root, 'notes-file-go');
  await settle();
  assert.equal(c.readMax, 64 * 1024 * 1024);
  assert.deepEqual(c.notices.at(-1), ['ok', 'Notes brought back from the file.']);
  root = draw(c);
  assert.equal(byId(root, 'notes-file-done').textContent, 'From the file: 1 added.');
  assert.ok(N.list().some((n) => n.title === 'From the file') && N.list().some((n) => n.title === 'Here ' + MARK));
  // the message holds numbers only, and goes when the screen is left
  assert.ok(!byId(root, 'notes-file-done').textContent.includes(MARK));
  U.arrive(); root = draw(c);
  assert.equal(byId(root, 'notes-file-done'), null);
});
