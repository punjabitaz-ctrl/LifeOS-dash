(function () {
  'use strict';
  // v2.5.0: the Notes screen and the Quick capture card (SPEC.md "v2.5.0 addendum: Notes core"). app.js passes a context:
  // { h, field, btn, openDialog, closeDialog, setNotice, render, go, act, friendly, download, lockIcon, lockMark, newPriv }. app.js calls
  // arrive() each time the Notes screen is navigated to (never on a redraw), and reset() when LifeOS locks or the private vault closes.
  // A note's text is drawn only with h() (text nodes and attributes); nothing is ever parsed as HTML. What is typed and not saved stays
  // in this module's memory (never in storage) until it is saved, discarded, or LifeOS locks or the private vault closes.
  var L = globalThis.LifeOS;
  var LIST_MAX = 200, PREVIEW = 140;
  var CHIPS = [['', 'All'], ['inbox', 'Inbox'], ['pinned', 'Pinned'], ['note', 'Notes'], ['project', 'Projects'], ['area', 'Areas'], ['resource', 'Resources']];

  // The screen's state. mode: 'list' | 'read' | 'edit' | 'history'. draft: the editor's fields while open (id null for a new note).
  // openPriv: which copy of the open note is shown (true private, false public, null either): a note can have a copy on each side with
  // the same id, and every button acts on the copy shown (SEC-150). orphan: the note being edited went away, and the draft is kept as a
  // new note (SEC-151).
  var ui = fresh(), capText = '', fileMsg = '';
  function fresh() { return { f: { q: '', type: '', folder: '', tag: '', archived: false }, mode: 'list', open: null, openPriv: null, draft: null, kept: false, orphan: false }; }
  function reset() { if (ui.draft) wipeDraft(); ui = fresh(); capText = ''; fileMsg = ''; }
  function wipeDraft() { ui.draft.title = ''; ui.draft.body = ''; ui.draft.base = null; ui.draft = null; }

  function when(iso) { return whenLong(iso).slice(0, 10); }
  function whenLong(iso) {
    var d = new Date(iso);
    if (!isFinite(d.getTime())) return '';
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function typeLabel(t) { return L.notes.TYPE_LABELS[t] || t; }
  function preview(s) { var t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > PREVIEW ? t.slice(0, PREVIEW - 1) + '…' : t; }
  function current() { return ui.open ? L.notes.get(ui.open, ui.openPriv) : null; }
  var sideOf = function (n) { return { priv: !!n.priv }; };
  function isDirty() {
    var d = ui.draft;
    if (!d || !d.base) return false;
    return d.title !== d.base.title || d.body !== d.base.body || d.type !== d.base.type || d.folder !== d.base.folder || d.tags !== d.base.tags || d.pinned !== d.base.pinned;
  }

  // ---------------------------------------------------------------- the reading view: parsed Markdown drawn with h() only
  function inlineEls(c, list) {
    var h = c.h;
    return (list || []).map(function (x) {
      if (x.t === 'text') return document.createTextNode(x.v);
      if (x.t === 'br') return h('br');
      if (x.t === 'code') return h('code', { class: 'ncode', text: x.v });
      if (x.t === 'b') return h('strong', null, inlineEls(c, x.c));
      if (x.t === 'i') return h('em', null, inlineEls(c, x.c));
      if (x.t === 'a') {
        var href = L.notes.safeUrl(x.href);
        var label = inlineEls(c, x.c);
        if (!href) return h('span', null, label);
        var shown = (x.c.length === 1 && x.c[0].t === 'text' && x.c[0].v === x.href);
        // A new tab with no opener and no referrer; the address is shown beside the words, so where a link goes is never hidden.
        return h('span', { class: 'nlink' }, h('a', { href: href, target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer' }, label),
          shown ? null : h('span', { class: 'small mut naddr', text: ' (' + href + ')' }));
      }
      return null;
    });
  }
  function listEl(c, b) {
    var h = c.h;
    return h(b.ordered ? 'ol' : 'ul', { class: 'nlist', start: b.ordered && b.start !== 1 ? String(b.start) : null }, b.items.map(function (it) {
      var box = it.task === null ? null : h('input', { type: 'checkbox', disabled: true, checked: !!it.task, class: 'ntask', 'aria-label': it.task ? 'Done' : 'Not done' });
      return h('li', { class: it.task === null ? null : 'ntaskrow' }, box, box ? ' ' : null, inlineEls(c, it.c), it.sub ? listEl(c, it.sub) : null);
    }));
  }
  function blockEls(c, list) {
    var h = c.h;
    return (list || []).map(function (b) {
      if (b.t === 'h') return h(b.level === 1 ? 'h3' : b.level === 2 ? 'h4' : 'h5', { class: 'nh nh' + Math.min(b.level, 3) }, inlineEls(c, b.c));
      if (b.t === 'p') return h('p', { class: 'np' }, inlineEls(c, b.c));
      if (b.t === 'hr') return h('hr', { class: 'nhr' });
      if (b.t === 'code') return h('pre', { class: 'npre' }, h('code', { text: b.v }));
      if (b.t === 'quote') return h('blockquote', { class: 'nquote' }, blockEls(c, b.c));
      if (b.t === 'list') return listEl(c, b);
      return null;
    });
  }
  function bodyEl(c, text) {
    var blocks = L.notes.parseMarkdown(text || '');
    if (!blocks.length) return c.h('p', { class: 'mut', text: 'No text yet.' });
    return c.h('div', { class: 'nbody', id: 'note-body' }, blockEls(c, blocks));
  }

  // ---------------------------------------------------------------- when the notes on this device did not open
  function errorCard(c) {
    var h = c.h, code = L.notes.errorCode();
    var why = code === 'NOTES_KEY' ? 'They were saved under a notes key this vault does not hold yet. If you use Dashboard on another device, sync the vault from there first (Settings, then Sync): the key comes with it and your notes open again.'
      : code === 'NOTES_TAMPER' ? 'They failed their revision check, so they may have been changed outside Dashboard.'
        : 'They may be damaged.';
    return h('div', { class: 'card warn', id: 'notes-error', role: 'status' },
      h('h2', { text: 'Your notes on this device could not be opened' }),
      h('p', { text: why }),
      h('p', { text: 'Nothing was written over them. Restoring a backup in Settings brings back the notes that backup holds.' }),
      h('p', { class: 'small', text: 'Or start notes again on this device. A copy of the unreadable notes is saved to a file first, so nothing is thrown away. Notes kept on your NAS or Drive come back with the next sync.' }),
      h('div', { class: 'row' }, c.btn('Start notes again', function () { startOverDialog(c); }, 'bad sm', { id: 'notes-startover' })));
  }
  function startOverDialog(c) {
    c.openDialog({
      title: 'Start notes again on this device?', yes: 'Save the copy and start again', danger: true,
      body: [c.h('p', { text: 'A copy of the notes that did not open is saved to a file first. This device then has no notes until a sync brings back the ones kept on your NAS or Drive. Notes that were only on this device stay in that file, sealed as they were.' })],
      onYes: function () {
        return L.notes.startOver({ saveBackup: function (text, name) { c.download(name, text, 'application/json'); } }).then(function () {
          ui = fresh(); c.closeDialog(); c.render(); c.setNotice('ok', 'Notes work again on this device. The unreadable copy was saved as a file. Sync to bring back the notes kept on your NAS or Drive.');
          return false;
        });
      }
    });
  }

  // ---------------------------------------------------------------- the list
  function chipsEl(c) {
    var h = c.h;
    return h('div', { class: 'chips', id: 'notes-chips', role: 'group', 'aria-label': 'Show some notes' }, CHIPS.map(function (x) {
      return h('button', { type: 'button', class: 'chipbtn', 'data-chip': x[0] || 'all', 'aria-pressed': ui.f.type === x[0] ? 'true' : 'false', text: x[1], onclick: function () { ui.f.type = x[0]; c.render(); } });
    }));
  }
  function pickers(c) {
    var h = c.h, fs = L.notes.folders(), ts = L.notes.tags();
    if (ui.f.folder && !fs.some(function (x) { return x.path === ui.f.folder; })) ui.f.folder = '';
    if (ui.f.tag && !ts.some(function (x) { return x.tag === ui.f.tag; })) ui.f.tag = '';
    var fsel = h('select', { id: 'notes-folder', 'aria-label': 'Folder', onchange: function (e) { ui.f.folder = e.target.value; c.render(); } },
      [h('option', { value: '', text: 'All folders', selected: !ui.f.folder })].concat(fs.map(function (x) { return h('option', { value: x.path, text: x.path, selected: ui.f.folder === x.path }); })));
    var tsel = h('select', { id: 'notes-tag', 'aria-label': 'Tag', onchange: function (e) { ui.f.tag = e.target.value; c.render(); } },
      [h('option', { value: '', text: 'All tags', selected: !ui.f.tag })].concat(ts.map(function (x) { return h('option', { value: x.tag, text: '#' + x.tag, selected: ui.f.tag === x.tag }); })));
    var arch = h('input', { type: 'checkbox', id: 'notes-archived', checked: ui.f.archived, onchange: function (e) { ui.f.archived = !!e.target.checked; c.render(); } });
    return h('div', { class: 'row wrap notepick' }, fsel, tsel, h('label', { class: 'row small' }, arch, h('span', { text: 'Show archived' })));
  }
  function rowEl(c, n) {
    var h = c.h, meta = [typeLabel(n.type)];
    if (n.folder) meta.push(n.folder);
    if (n.tags.length) meta.push(n.tags.map(function (t) { return '#' + t; }).join(' '));
    meta.push('changed ' + when(n.updatedAt));
    if (n.archived) meta.push('archived');
    return h('li', { class: 'noterow' }, h('button', { type: 'button', class: 'notebtn', 'data-note': n.id, onclick: function () { openNote(c, n.id, n.priv); } },
      h('span', { class: 'notetitle' }, n.priv ? c.lockIcon('Private note', 'lockmark privbadge') : null, n.priv ? ' ' : null, n.pinned ? h('span', { class: 'chip', text: 'Pinned' }) : null, h('span', { text: n.title })),
      h('span', { class: 'small mut', text: meta.join(' · ') }),
      n.body ? h('span', { class: 'small notepre', text: preview(n.body) }) : null));
  }
  function listView(c) {
    var h = c.h;
    var q = h('input', { type: 'search', id: 'notes-q', maxlength: '100', placeholder: 'Search notes', 'aria-label': 'Search notes', value: ui.f.q });
    var res = h('div', { id: 'notes-list-wrap' });
    function paint() {
      var all = L.notes.find(ui.f), shown = all.slice(0, LIST_MAX);
      res.replaceChildren();
      if (!all.length) {
        var anyNotes = L.notes.list().length > 0;
        res.appendChild(h('p', { class: 'mut', id: 'notes-empty', text: anyNotes ? 'No notes match.' : 'No notes yet. Use New note, or capture a thought from the Overview.' }));
        return;
      }
      res.appendChild(h('p', { class: 'small mut', id: 'notes-count', text: all.length + (all.length === 1 ? ' note' : ' notes') + (all.length > LIST_MAX ? ', the first ' + LIST_MAX + ' shown. Search or pick a folder to see the rest.' : '') }));
      res.appendChild(h('ul', { class: 'notelist', id: 'notes-list' }, shown.map(function (n) { return rowEl(c, n); })));
    }
    q.addEventListener('input', function () { ui.f.q = q.value; paint(); });
    paint();
    var cnt = L.notes.counts();
    return [
      h('div', { class: 'row wrap' }, c.btn('New note', function () { startEdit(c, null); }, 'pri', { id: 'notes-new' }),
        cnt.inbox ? c.btn('Inbox (' + cnt.inbox + ')', function () { ui.f.type = 'inbox'; c.render(); }, 'sm', { id: 'notes-inbox' }) : null),
      h('div', { class: 'card' }, q, chipsEl(c), pickers(c), res),
      fileCard(c)
    ];
  }

  // A notes file LifeOS saved (when it replaced a notes copy, or when you started over) can be brought back: nothing here is removed.
  var FILE_MAX = 64 * 1024 * 1024;
  function fileCard(c) {
    var h = c.h, out = h('p', { class: 'small', id: 'notes-file-out', role: 'status' });
    var inp = h('input', { type: 'file', id: 'notes-file', accept: '.json,application/json', 'aria-label': 'Notes file' });
    return h('details', { class: 'fold card', id: 'notes-file-card' }, h('summary', { text: 'Bring back notes from a file' }),
      h('p', { class: 'small mut', text: 'Use a notes file Dashboard saved, when it replaced a notes copy or when you started over. Notes not here are added, a note here with other text comes in as a copy, and nothing here is removed.' }),
      inp,
      h('div', { class: 'row' }, c.btn('Bring back', function () {
        var f = inp.files && inp.files[0];
        c.act(function () {
          return c.readFile(f, FILE_MAX).then(function (text) { return L.notes.mergeFile(text); }).then(function (st) {
            var parts = [st.added + ' added'];
            if (st.copies) parts.push(st.copies + ' as copies');
            if (st.same) parts.push(st.same + ' already here');
            if (st.left) parts.push(st.left + ' left out (deleted or made private here since)');
            fileMsg = 'From the file: ' + parts.join(', ') + '.';
            inp.value = '';
          });
        }, 'Notes brought back from the file.').then(function () { c.render(); });
      }, 'sm', { id: 'notes-file-go' })),
      fileMsg ? h('p', { class: 'small', id: 'notes-file-done', text: fileMsg }) : out);
  }

  // ---------------------------------------------------------------- one note
  function openNote(c, id, priv) { ui.open = id; ui.openPriv = typeof priv === 'boolean' ? priv : null; ui.mode = 'read'; c.render(); window.scrollTo(0, 0); }
  function toList(c) { ui.open = null; ui.openPriv = null; ui.mode = 'list'; c.render(); }
  function gone(c) { ui.open = null; ui.openPriv = null; ui.mode = 'list'; c.setNotice('err', 'That note is no longer here.'); }
  function saveThen(c, p, msg, after) {
    return c.act(function () { return p(); }, msg).then(function () { if (after) after(); c.render(); });
  }
  function readView(c, n) {
    var h = c.h, privOpen = L.priv.isOpen();
    var meta = [typeLabel(n.type)];
    if (n.folder) meta.push('in ' + n.folder);
    meta.push('changed ' + whenLong(n.updatedAt));
    if (n.archived) meta.push('archived');
    var acts = [
      c.btn('Edit', function () { startEdit(c, n.id, n.priv); }, 'pri sm', { id: 'note-edit' }),
      c.btn(n.pinned ? 'Unpin' : 'Pin', function () { saveThen(c, function () { return L.notes.update(n.id, { pinned: !n.pinned }, sideOf(n)); }, n.pinned ? 'Unpinned.' : 'Pinned.'); }, 'sm', { id: 'note-pin' }),
      c.btn(n.archived ? 'Unarchive' : 'Archive', function () { saveThen(c, function () { return L.notes.update(n.id, { archived: !n.archived }, sideOf(n)); }, n.archived ? 'Back with your notes.' : 'Archived. Show archived brings it back into view.'); }, 'sm', { id: 'note-archive' }),
      privOpen && !n.priv ? c.btn('Make private', function () { saveThen(c, function () { return L.notes.makePrivate(n.id).then(function (id) { ui.open = id; ui.openPriv = true; }); }, 'Moved into the private vault. Backups and older NAS copies made before now still hold it, under their own passphrase.'); }, 'sm', { id: 'note-private' }) : null,
      privOpen && n.priv ? c.btn('Make public', function () { publicDialog(c, n); }, 'sm', { id: 'note-public' }) : null,
      c.btn('History' + (n.versions.length ? ' (' + n.versions.length + ')' : ''), function () { ui.mode = 'history'; c.render(); }, 'sm', { id: 'note-history' }),
      c.btn('Delete', function () { deleteDialog(c, n); }, 'bad sm', { id: 'note-delete' })
    ];
    var file = n.type === 'capture' ? h('div', { class: 'row wrap small', id: 'note-file' }, h('span', { class: 'mut', text: 'File it as:' }),
      ['note', 'project', 'area', 'resource'].map(function (t) { return c.btn(typeLabel(t), function () { saveThen(c, function () { return L.notes.update(n.id, { type: t }, sideOf(n)); }, 'Filed as ' + typeLabel(t).toLowerCase() + '.'); }, 'sm', { 'data-file': t }); })) : null;
    return [
      h('div', { class: 'row' }, c.btn('Back to notes', function () { toList(c); }, 'sm', { id: 'note-back' })),
      h('article', { class: 'card note', id: 'note-read', 'data-note': n.id },
        h('h2', { class: 'notehead' }, n.priv ? c.lockIcon('Private note', 'lockmark privbadge') : null, n.priv ? ' ' : null, n.title),
        h('p', { class: 'small mut', text: meta.join(' · ') }),
        n.tags.length ? h('p', { class: 'chips notetags' }, n.tags.map(function (t) { return h('span', { class: 'chip', text: '#' + t }); })) : null,
        file,
        bodyEl(c, n.body),
        h('div', { class: 'row wrap noteacts' }, acts))
    ];
  }
  function deleteDialog(c, n) {
    c.openDialog({
      title: 'Delete this note?', yes: 'Delete', danger: true,
      body: [c.h('p', { text: n.priv ? 'It is removed from the private vault, with its history.' : 'It is removed from this device with its history, and from your other devices at their next sync.' })],
      onYes: function () { return L.notes.remove(n.id, sideOf(n)).then(function () { ui.open = null; ui.openPriv = null; ui.mode = 'list'; c.closeDialog(); c.render(); c.setNotice('ok', 'Note deleted.'); return false; }); }
    });
  }
  function publicDialog(c, n) {
    c.openDialog({
      title: 'Make this note public?', yes: 'Make public',
      body: [c.h('p', { text: 'It moves out of the private vault into your notes: it shows while the private vault is closed and syncs with your other notes (encrypted, like them).' })],
      onYes: function () { return L.notes.makePublic(n.id).then(function (id) { ui.open = id; ui.openPriv = false; c.closeDialog(); c.render(); c.setNotice('ok', 'The note is public now.'); return false; }); }
    });
  }
  function historyView(c, n) {
    var h = c.h;
    var rows = n.versions.map(function (v, i) {
      return h('li', { class: 'noterow', 'data-version': String(i) },
        h('span', { class: 'small mut', text: 'Saved ' + whenLong(v.at) + (v.kept !== v.at ? ', kept ' + whenLong(v.kept) : '') }),
        h('strong', { text: v.title }),
        v.body ? h('span', { class: 'small notepre', text: preview(v.body) }) : h('span', { class: 'small mut', text: 'No text.' }),
        h('div', { class: 'row' }, c.btn('Restore', function () {
          saveThen(c, function () { return L.notes.restoreVersion(n.id, v.kept, sideOf(n)); }, 'Restored. The text it replaced is the newest version in the history.', function () { ui.mode = 'read'; });
        }, 'sm', { 'data-restore': String(i) })));
    });
    return [
      h('div', { class: 'row' }, c.btn('Back to the note', function () { ui.mode = 'read'; c.render(); }, 'sm', { id: 'note-hist-back' })),
      h('div', { class: 'card', id: 'note-hist' }, h('h2', { text: 'History of ' + n.title }),
        h('p', { class: 'small mut', text: 'One version is kept for each 10 minutes of editing, the newest ' + L.notes.VERSIONS_MAX + '. Restore puts the current text into the history first.' }),
        rows.length ? h('ul', { class: 'notelist' }, rows) : h('p', { class: 'mut', text: 'No earlier versions yet.' }))
    ];
  }

  // ---------------------------------------------------------------- the editor
  function startEdit(c, id, priv) {
    var n = id ? L.notes.get(id, priv) : null;
    if (id && !n) { gone(c); c.render(); return; }
    var base = n ? { title: n.title, body: n.body, type: n.type, folder: n.folder, tags: n.tags.join(' '), pinned: n.pinned }
      : { title: '', body: '', type: 'note', folder: ui.f.folder || '', tags: ui.f.tag || '', pinned: false };
    if (ui.draft) wipeDraft();
    ui.draft = Object.assign({ id: id || null, priv: n ? !!n.priv : null, base: Object.assign({}, base) }, base);
    ui.open = id || null; ui.openPriv = n ? !!n.priv : null; ui.mode = 'edit'; ui.kept = false; ui.orphan = false;
    c.render();
    var t = document.getElementById(id ? 'nedit-body' : 'nedit-title');
    if (t) t.focus();
  }
  function leave(c, then) {
    if (!isDirty()) { if (ui.draft) wipeDraft(); then(); return; }
    c.openDialog({
      title: 'Discard your changes?', yes: 'Discard', no: 'Keep editing', danger: true,
      body: [c.h('p', { text: 'What you typed in this note has not been saved.' })],
      onYes: function () { wipeDraft(); c.closeDialog(); then(); return false; }
    });
  }
  function editView(c) {
    var h = c.h, d = ui.draft;
    var n = d.id ? L.notes.get(d.id, d.priv) : null;
    if (d.id && !n) {
      if (!isDirty()) { wipeDraft(); gone(c); return listView(c); }
      // SEC-151: the note went away while it was being edited (deleted, or moved, on another device). What was typed is kept as a new
      // note on the same side (Add note saves it), never dropped.
      d.id = null; ui.open = null; ui.openPriv = null; ui.orphan = true;
    }
    var isNew = !d.id;
    var fs = L.notes.folders();
    var title = h('input', { type: 'text', id: 'nedit-title', maxlength: String(L.notes.TITLE_MAX), required: true, value: d.title, oninput: function (e) { d.title = e.target.value; } });
    var body = h('textarea', { id: 'nedit-body', rows: '14', class: 'notetext', maxlength: String(L.notes.BODY_MAX), value: d.body, oninput: function (e) { d.body = e.target.value; } });
    var type = h('select', { id: 'nedit-type', onchange: function (e) { d.type = e.target.value; } }, L.notes.TYPES.map(function (t) { return h('option', { value: t, text: t === 'capture' ? 'Capture (Inbox)' : typeLabel(t), selected: d.type === t }); }));
    var folder = h('input', { type: 'text', id: 'nedit-folder', maxlength: '200', list: 'nedit-folders', placeholder: 'For example Work/Dashboard', value: d.folder, oninput: function (e) { d.folder = e.target.value; } });
    var dl = h('datalist', { id: 'nedit-folders' }, fs.map(function (x) { return h('option', { value: x.path }); }));
    var tags = h('input', { type: 'text', id: 'nedit-tags', maxlength: '400', placeholder: 'ideas, reading', value: d.tags, oninput: function (e) { d.tags = e.target.value; } });
    var pin = h('input', { type: 'checkbox', id: 'nedit-pinned', checked: d.pinned, onchange: function (e) { d.pinned = !!e.target.checked; } });
    var form = h('form', { class: 'card', id: 'note-form', novalidate: true, onsubmit: function (e) {
      e.preventDefault();
      var patch = { title: d.title, body: d.body, type: d.type, folder: d.folder, tags: d.tags, pinned: d.pinned };
      var priv = isNew && (d.priv === true || c.newPriv());
      // SEC-151: the text the editor started from goes with the save, so text changed elsewhere meanwhile is kept in the history.
      var side = { priv: d.priv === true, base: { title: d.base.title, body: d.base.body } };
      c.act(function () {
        return (isNew ? L.notes.create(patch, { priv: priv }) : L.notes.update(d.id, patch, side)).then(function (newId) {
          var id = isNew ? newId : d.id;
          wipeDraft(); ui.open = id; ui.openPriv = isNew ? !!priv : side.priv; ui.mode = 'read'; ui.orphan = false;
        });
      }, isNew ? (priv ? 'Saved in the private vault.' : 'Note saved.') : 'Saved.').then(function () { c.render(); });
    } },
      h('h2', { text: isNew ? 'New note' : 'Edit note' }),
      ui.kept ? h('p', { class: 'small warn', id: 'nedit-kept', text: 'Your unsaved changes to this note are still here.' }) : null,
      ui.orphan ? h('p', { class: 'small warn', id: 'nedit-orphan', role: 'status', text: 'This note is no longer here. It may have been deleted on another device. What you typed is kept here as a new note: Add note saves it.' }) : null,
      c.field('Title', title),
      c.field('Text', body, 'Markdown works: # heading, **bold**, *italic*, - list, - [ ] task, > quote, `code`, [words](https://address).'),
      h('div', { class: 'row wrap' }, c.field('Type', type), c.field('Folder', folder, 'Up to three levels, split with /.'), dl),
      c.field('Tags', tags, 'Split with spaces or commas. Letters a to z, digits, - and _.'),
      h('label', { class: 'row small' }, pin, h('span', { text: 'Pinned' })),
      h('div', { class: 'row' }, h('button', { type: 'submit', class: 'btn pri', id: 'nedit-save', text: isNew ? 'Add note' : 'Save' }),
        c.btn('Cancel', function () { leave(c, function () { ui.mode = d.id ? 'read' : 'list'; ui.open = d.id; c.render(); }); }, '', { id: 'nedit-cancel' })));
    return [form];
  }

  // ---------------------------------------------------------------- the screen
  function screen(c) {
    var h = c.h;
    var head = h('div', { class: 'row pagehead' }, h('h1', null, 'Notes ', c.lockMark(['notes'])));
    var st = L.notes.status();
    if (st === 'error') return h('section', { id: 'notes-screen' }, head, errorCard(c));
    if (st !== 'ready') return h('section', { id: 'notes-screen' }, head, h('p', { class: 'mut', text: 'Your notes are opening.' }));
    var body;
    if (ui.mode === 'edit' && ui.draft) body = editView(c);
    else if ((ui.mode === 'read' || ui.mode === 'history') && ui.open) {
      var n = current();
      if (!n) { gone(c); body = listView(c); }
      else body = ui.mode === 'history' ? historyView(c, n) : readView(c, n);
    } else { ui.mode = 'list'; body = listView(c); }
    return h('section', { id: 'notes-screen' }, head, body);
  }
  // Navigated to Notes (a tab, More, a search hit, the back button). open: a note to show. Unsaved changes are never dropped here: the
  // editor comes back with them (app.js asks before any in-app move away from them; the back button cannot be asked, so they wait).
  function arrive(open, priv) {
    fileMsg = '';
    if (isDirty()) { ui.mode = 'edit'; ui.kept = true; return; }
    if (ui.draft) wipeDraft();
    ui.kept = false; ui.orphan = false;
    if (open && typeof open === 'string') { ui.open = open; ui.openPriv = typeof priv === 'boolean' ? priv : null; ui.mode = 'read'; } else { ui.open = null; ui.openPriv = null; ui.mode = 'list'; }
  }
  // Leaving the Notes screen: a draft with nothing changed is dropped; one with changes waits for the next visit.
  function left() { if (ui.draft && !isDirty()) { wipeDraft(); ui.mode = ui.open ? 'read' : 'list'; } }

  // ---------------------------------------------------------------- the Quick capture card (Overview)
  function captureCard(c) {
    var h = c.h, cnt = L.notes.isReady() ? L.notes.counts() : { inbox: 0 };
    var ta = h('textarea', { id: 'cap-text', rows: '3', maxlength: '20000', 'aria-label': 'Capture a thought', placeholder: 'A thought, a task, a link. The first line becomes the title.', value: capText, oninput: function (e) { capText = e.target.value; } });
    var form = h('form', { class: 'card capture', id: 'capture-card', novalidate: true, onsubmit: function (e) {
      e.preventDefault();
      var text = capText, priv = c.newPriv();
      c.act(function () { return L.notes.capture(text, { priv: priv }).then(function () { capText = ''; }); }, priv ? 'Captured in the private vault.' : 'Captured. It waits in your Notes inbox.').then(function () { c.render(); });
    } },
      h('div', { class: 'row ov-cardhead' }, h('h2', { text: 'Quick capture' }), c.lockMark(['notes'])),
      ta,
      h('div', { class: 'row wrap' }, h('button', { type: 'submit', class: 'btn pri', id: 'cap-save', text: 'Add to inbox' }),
        c.btn(cnt.inbox ? 'Inbox (' + cnt.inbox + ')' : 'Open Notes', function () { if (cnt.inbox && !isDirty()) ui.f.type = 'inbox'; c.go('notes'); }, 'sm', { id: 'cap-inbox' })));
    return form;
  }

  L.notesUI = { screen: screen, captureCard: captureCard, reset: reset, isDirty: isDirty, leave: leave, arrive: arrive, left: left, _ui: function () { return ui; } };
})();
