(function () {
  'use strict';
  var L = globalThis.LifeOS;

  function when(iso) { return iso ? String(iso).replace('T', ' ').slice(0, 16) + ' UTC' : 'unknown'; }
  function sumList(c, label, s) {
    return c.h('div', { class: 'small' },
      c.h('strong', { text: label }),
      c.h('div', { class: 'mut', text: 'Revision ' + s.rev + ', saved ' + when(s.updatedAt) + ', ' + s.entries + ' entries, ' + (s.schema < 3 ? 'older version (no projects, pipeline or health data)' : s.projects + ' projects, ' + s.pipeline + ' pipeline items' + (s.schema < 4 ? ', older version (no cycle, daily checks or workout types)' : ', ' + (s.habits || 0) + ' daily checks, ' + (s.cycle ? 'training cycle set' : 'no training cycle') + (s.schema < 5 ? ', older version (no goals)' : ', ' + (s.goals || 0) + ' goals') + (s.schema < 6 ? ', older version (no Home or Admin data)' : ', ' + (s.maintenance || 0) + ' maintenance items, ' + (s.renewals || 0) + ' renewals'))) }),
      c.h('div', { class: 'mut sync-priv', text: 'Private vault: ' + (s.priv ? 'yes' : 'no') }));
  }

  // v2.5.0: after the vault step, the notes copy on the same target is merged one note at a time. The vault goes first because it
  // carries the notes keys. A notes copy that cannot be used (older than the last sync, or under a key this vault does not hold) is never
  // used: the line says so, and a button lets the owner replace it with this device's notes, after the copy there is saved to a file.
  // Lines are written to the element with the given id when it is on screen (a download redraws the page), or shown as a notice.
  var NOTES_LABEL = { nas: 'the NAS', drive: 'Google Drive' };
  function notesTargetOf(which) { return which === 'nas' ? (L.nas && L.nas.notesTarget ? L.nas.notesTarget() : null) : (L.sync.notesTarget ? L.sync.notesTarget() : null); }
  function notesLine(c, which, text, offer, code) {
    var el = document.getElementById(which === 'nas' ? 'nas-notes-status' : 'sync-notes-status');
    if (!el) { if (text) c.setNotice('ok', text); return; }
    el.textContent = text;
    if (offer) {
      el.appendChild(document.createTextNode(' '));
      el.appendChild(c.btn('Replace the notes copy', function () { replaceNotes(c, which, code); }, 'bad', { id: (which === 'nas' ? 'nas' : 'sync') + '-notes-replace' }));
    }
  }
  function notesDiag(e) { try { if (L.ops && !L.ops.recordError(e, 'sync')) L.ops.record('SYNC_FAIL', 'sync'); } catch (x) { /* diagnostics never block */ } }
  function notesStep(c, which) {
    var target = notesTargetOf(which);
    if (!L.notes || !target) return Promise.resolve();
    var st = L.notes.status();
    if (st !== 'ready') { notesLine(c, which, st === 'error' ? 'Notes: not synced, because the notes on this device could not be opened.' : ''); return Promise.resolve(); }
    notesLine(c, which, 'Notes: syncing...');
    return L.notes.sync(target).then(function (r) { notesLine(c, which, L.notes.syncLine(r)); }, function (e) {
      notesDiag(e);
      // SEC-154: a copy there that is older, under another key, damaged or altered can be replaced (after it is saved to a file).
      if (e && ['NOTES_ROLLBACK', 'NOTES_KEY', 'NOTES_TAMPER', 'NOTES_INVALID'].indexOf(e.code) >= 0) { notesLine(c, which, 'Notes: ' + String(e.message).slice(0, 200), true, e.code); return; }
      notesLine(c, which, 'Notes: not synced. ' + (e && e.message ? String(e.message).slice(0, 200) : ''));
    });
  }
  function replaceNotes(c, which, code) {
    var h = c.h, label = NOTES_LABEL[which], broken = code === 'NOTES_TAMPER' || code === 'NOTES_INVALID';
    c.openDialog({
      title: 'Replace the notes copy on ' + label + '?', yes: 'Replace the notes copy', danger: true,
      body: [h('p', { class: 'mut', id: 'notes-replace-why', text: 'The notes copy on ' + label + ' was not used and nothing on this device changed. ' + (broken ? 'It could not be opened: it may be damaged or altered, or written by a newer Dashboard (update Dashboard on your other devices first if so).' : 'It is older than the last sync or was saved under a notes key this vault does not hold, for example after a restore there or from a separate vault.') + ' If you did not expect this, check ' + label + ' first. Replacing puts this device\'s notes there. The copy there is saved to a file first.' })],
      onYes: function () {
        return L.notes.replaceRemote(notesTargetOf(which), { saveBackup: function (text, name) { c.download(name, text, 'application/json'); return Promise.resolve(); } })
          .then(function (r) { notesLine(c, which, L.notes.syncLine(r)); });
      }
    });
  }

  // v2.6.0 (owner's rule, 5 Dec 2026): a copy this vault cannot open is never replaced. Besides entering that copy's passphrase, the owner
  // may leave it as it is and give this vault a copy of its own on the NAS and Drive; nothing from the other copy comes in.
  var OWN_WHY = 'If this copy belongs to another vault, for example one you erased with Start over, you can leave it exactly as it is and give this vault a copy of its own instead.';
  function ownCopyButton(c, label, then, id) {
    return c.h('div', { class: 'row' }, c.h('p', { class: 'small', id: id + '-own-why', text: OWN_WHY }),
      c.btn('Give this vault its own copy', function () { ownCopyDialog(c, label, then); }, '', { id: id + '-own' }));
  }
  function ownCopyDialog(c, label, then) {
    var h = c.h;
    c.openDialog({
      title: 'Give this vault its own copy?', yes: 'Give it its own copy',
      body: [h('p', { class: 'mut', id: 'own-copy-what', text: 'The copy on ' + label + ' stays exactly as it is: nothing there is replaced, changed or deleted, and nothing from it comes into this vault. This vault starts a copy of its own on the NAS and on Google Drive with this sync.' }),
        h('p', { class: 'mut small', id: 'own-copy-other', text: 'Your other devices keep the copy they use now. To use this vault\'s new copy on another device, set that device up from Google Drive on its lock screen, or from a backup file.' })],
      onYes: function () {
        return L.store.newSyncSlot().then(function () { return then(); }).then(function (opened) { return opened ? false : undefined; });
      }
    });
  }

  // v2.6.3: what a sync did, in one line. r.kind 'merged' counts the changes that came in and went out, and the fields changed on both.
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function resultLine(r, where) {
    if (r.kind === 'uploaded') return 'Sent this device\'s changes to ' + where + '.';
    if (r.kind === 'in-sync') return 'Already in sync with ' + where + '.';
    if (r.kind === 'downloaded') return 'Brought in the changes from ' + where + (r.incoming ? ' (' + plural(r.incoming, 'change', 'changes') + ')' : '') + '.';
    if (r.kind === 'merged') {
      var t = 'Merged this device with ' + where + ': ' + plural(r.incoming || 0, 'change', 'changes') + ' came in' + (r.uploaded ? ', ' + plural(r.outgoing || 0, 'change', 'changes') + ' went out' : '') + '.';
      if (r.conflicts && r.conflicts.length) {
        var n = r.conflicts.reduce(function (a, x) { return a + x.count; }, 0);
        t += ' ' + plural(n, 'item was', 'items were') + ' changed on both devices (' + r.conflicts.map(function (x) { return x.label; }).join(', ') + '); the newer change was kept. The copies from before the merge are kept on this device (Settings, Google Drive sync).';
      }
      if (r.firstMerge) t += ' This was the first merge on this device, so nothing deleted on one device was removed from the other this time.';
      return t;
    }
    return 'Nothing changed.';
  }
  // The private vault changed on both devices: its two copies can only be merged while it is open. Asks for its passphrase, opens it and
  // runs again. retry() resolves like start().
  function askPrivate(c, where, retry) {
    var h = c.h, p = h('input', { type: 'password', id: 'sync-priv-pass', autocomplete: 'off' });
    c.openDialog({
      title: 'Open the private vault to merge it', yes: 'Open and merge',
      body: [h('p', { class: 'mut', id: 'sync-priv-why', text: 'The private vault changed on this device and on ' + where + '. Its two copies are merged only while it is open, on this device. Nothing has changed yet.' }), c.field('Private passphrase', p)],
      onYes: function () { var v = p.value; p.value = ''; return L.priv.open(v).then(function () { return retry(); }); }
    });
  }
  // Save the two copies kept from before the last merge that settled a conflict, then forget them.
  function savePremerge(c, say) {
    return L.store.getPremerge().then(function (pm) {
      if (!pm) { say('No copies from before a merge are kept on this device.'); return; }
      var d = String(pm.at).slice(0, 10), where = pm.target === 'nas' ? 'nas' : 'drive';
      c.download('lifeos-before-merge-this-device-' + d + '.json', pm.local, 'application/json');
      c.download('lifeos-before-merge-' + where + '-' + d + '.json', pm.remote, 'application/json');
      return L.store.dropPremerge().then(function () { say('Saved both copies from before the last merge. Each opens with its own passphrase, like a sync copy.'); });
    });
  }

  // ---- v2.6.3: automatic sync with Google Drive ----
  // On this device, when the owner chose it: LifeOS reconnects to Google by itself on the lock screen (no prompt; at most every 10
  // minutes), syncs after unlock, a minute after a change, every 5 minutes for changes made elsewhere, and when the app is put away.
  // Anything that needs the owner (a copy that could not be merged, the private vault, another passphrase) stops the automatic sync until
  // Sync now is pressed in Settings. The token stays in memory only and is dropped on lock, as before.
  var AUTO_AT = 'lifeos.oauth.auto', AUTO_GAP = 10 * 60 * 1000, TICK = 60 * 1000, REMOTE_EVERY = 5 * 60 * 1000;
  var auto = { timer: null, busy: false, paused: false, lastRun: 0, ctx: null };
  function onLock() {
    stopAuto();
    try {
      if (!L.sync.isAvailable(window.location) || L.sync.isConnected() || (navigator && navigator.onLine === false)) return;
      var at = Number(window.sessionStorage.getItem(AUTO_AT) || 0);
      if (at && Date.now() - at < AUTO_GAP) return;
    } catch (e) { return; }
    L.store.getDriveAuto().then(function (cid) {
      if (!cid || L.store.isUnlocked() || document.hidden) return;
      var pass = document.getElementById('pass');
      if (pass && pass.value) return; // never pull the page away while the passphrase is being typed
      try {
        window.sessionStorage.setItem(AUTO_AT, String(Date.now()));
        window.location.assign(L.sync.begin(cid, { loc: window.location, storage: window.sessionStorage, silent: true }));
      } catch (e) { /* stays on the lock screen */ }
    }, function () {});
  }
  function stopAuto() { clearInterval(auto.timer); auto.timer = null; auto.busy = false; auto.paused = false; auto.ctx = null; }
  function editing() {
    var a = document.activeElement;
    return !!(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) || !!document.querySelector('.dialog');
  }
  function autoRun(c, force) {
    if (auto.busy || auto.paused || !L.store.isUnlocked() || !L.sync.isConnected() || !L.sync.isAvailable(window.location)) return Promise.resolve();
    var st = L.store.getState(), sy = st.settings.sync || {};
    if (!sy.clientId) return Promise.resolve();
    auto.busy = true;
    return L.sync.fingerprint(st).then(function (fp) {
      if (!force && fp === sy.fp && Date.now() - auto.lastRun < REMOTE_EVERY) return;
      auto.lastRun = Date.now();
      return L.sync.run({ merge: true }).then(function (r) {
        if (r.kind === 'conflict' || r.kind === 'download-offer' || r.kind === 'needs-private') {
          auto.paused = true;
          c.setNotice('ok', r.kind === 'needs-private' ? 'The private vault changed here and on Google Drive. Open Settings, Google Drive sync, and press Sync now to merge it.' : 'This device and Google Drive could not be merged by themselves. Open Settings, Google Drive sync, and press Sync now to choose.');
          return;
        }
        var came = r.kind === 'downloaded' || (r.kind === 'merged' && (r.incoming || 0) > 0);
        if (came || (r.conflicts && r.conflicts.length)) c.setNotice('ok', resultLine(r, 'Google Drive'));
        if (came && !editing()) c.render();
        // v2.9.0: after a sync that went through, read the other apps' feeds too (at most once a minute; never stops the sync).
        if (L.hubUI) L.hubUI.afterSync(c);
        if (L.notes && L.notes.status() === 'ready') return L.notes.sync(L.sync.notesTarget()).then(function () {}, function (e) { notesDiag(e); });
      });
    }).then(function () { auto.busy = false; }, function (e) {
      auto.busy = false;
      if (e && e.code === 'RECONNECT') return; // sign-in ran out: Settings shows it; the next lock screen reconnects
      auto.paused = true;
      notesDiag(e);
      c.setNotice('ok', e && e.code === 'NEED_PASSPHRASE' ? 'The Drive copy was made with another passphrase or by another vault. Open Settings and press Sync now to enter its passphrase, or to give this vault its own copy.' : 'Sync with Google Drive stopped: ' + String((e && e.message) || 'it failed').slice(0, 200) + ' Press Sync now in Settings to try again.');
    });
  }
  function startAuto(c) {
    stopAuto();
    auto.ctx = c;
    auto.timer = setInterval(function () { autoRun(c, false); }, TICK);
    return autoRun(c, true);
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', function () { if (document.hidden && auto.ctx && auto.timer) autoRun(auto.ctx, false); });
  }

  // c is the context app.js passes in: { h, field, btn, openDialog, commit, download, setNotice, render }
  function section(c) {
    var s = L.store.getState(), sy = s.settings.sync || { clientId: '', remoteRev: -1 };
    var h = c.h;
    var card = h('div', { class: 'card', id: 'sync-card' }, h('h2', { text: 'Google Drive sync (second copy)' }));
    if (!L.sync.isAvailable(window.location)) {
      card.appendChild(h('p', { class: 'mut', id: 'sync-na', text: 'Sync is only offered when this page is served over https. Only the encrypted vault is ever uploaded.' }));
      return card;
    }
    var status = h('p', { class: 'small', id: 'sync-status', role: 'status', text: '' });
    var cid = h('input', { type: 'text', id: 'sync-cid', value: sy.clientId || '', autocomplete: 'off', maxlength: '200', placeholder: 'xxxx.apps.googleusercontent.com' });
    var connState = h('p', { class: 'small mut', id: 'sync-conn' });
    var autoBox = h('input', { type: 'checkbox', id: 'sync-auto' });
    L.store.getDriveAuto().then(function (v) { autoBox.checked = !!v; paint(); }, function () {});
    autoBox.onchange = function () {
      var id = L.store.getState().settings.sync.clientId;
      if (autoBox.checked && !id) { autoBox.checked = false; say('Save your client ID first.'); return; }
      L.store.setDriveAuto(autoBox.checked ? id : '').then(function () {
        say(autoBox.checked ? 'This device will reconnect and sync by itself.' : 'Automatic sync is off on this device. Sync now still works.');
        if (autoBox.checked && L.sync.isConnected()) startAuto(c); else if (!autoBox.checked) stopAuto();
        paint();
      }, fail);
    };
    var syncBtn;
    function paint() {
      var on = L.sync.isConnected();
      connState.textContent = on ? 'Connected to Google until about ' + new Date(L.sync.expiresAt()).toLocaleTimeString() + '.' + (autoBox.checked ? ' Syncing by itself while connected.' : '')
        : 'Not connected. Sign-in lasts about an hour.' + (autoBox.checked ? ' This device reconnects by itself the next time Dashboard opens or locks.' : ' Connect each session.');
      if (syncBtn) syncBtn.disabled = !on;
    }
    function say(t) { status.textContent = t; }

    // Resolves once the notes step (v2.5.0) after a finished vault step is done.
    function finish(r) {
      if (r.kind === 'uploaded') say('Uploaded the encrypted vault to Drive (revision ' + r.rev + ').');
      else if (r.kind === 'in-sync') say('Already in sync (revision ' + r.rev + ').');
      else if (r.kind === 'downloaded') { c.setNotice('ok', 'Downloaded the Drive copy (revision ' + r.rev + ').'); c.render(); }
      else if (r.kind === 'merged') { c.setNotice('ok', resultLine(r, 'Google Drive')); c.render(); }
      else say('Nothing changed.');
      // CR-5: Drive holds more than one LifeOS copy (two devices made one each); this device keeps using the one it synced with.
      if (r.copies > 1) say(status.textContent + ' Google Drive holds ' + r.copies + ' Dashboard copies. This device uses the one it synced with last.');
      paint();
      // A manual sync that went through lets the automatic one run again.
      if (r.kind !== 'cancelled') auto.paused = false;
      if (L.hubUI && r.kind !== 'cancelled') L.hubUI.afterSync(c);
      return r.kind === 'uploaded' || r.kind === 'in-sync' || r.kind === 'downloaded' || r.kind === 'merged' ? notesStep(c, 'drive') : Promise.resolve();
    }
    // SEC-95: a failed sync leaves a fixed code in diagnostics (only a known code key maps; never the message).
    function diag(e) { try { if (L.ops && !L.ops.recordError(e, 'sync')) L.ops.record('SYNC_FAIL', 'sync'); } catch (x) { /* diagnostics never block */ } }
    function fail(e) {
      if (e && e.code === 'NEED_PASSPHRASE') { askPass(); return; }
      diag(e);
      say(e && e.message ? String(e.message).slice(0, 300) : 'Sync failed.');
      paint();
    }
    function askPass() {
      var p = h('input', { type: 'password', id: 'sync-pass', autocomplete: 'off' });
      c.openDialog({
        title: 'Passphrase of the Drive copy', yes: 'Continue',
        body: [h('p', { class: 'mut', text: 'The Drive copy was made with a different key. Enter the passphrase it was created with. It is used on this device only and is never sent anywhere.' }), c.field('Passphrase', p),
          ownCopyButton(c, 'Google Drive', function () { return start(''); }, 'sync')],
        onYes: function () { var v = p.value; p.value = ''; return start(v).then(function (opened) { return opened ? false : undefined; }); }
      });
    }
    function decide(d) {
      var conflict = d.kind === 'conflict';
      var pick = h('select', { id: 'sync-choice' },
        conflict ? [h('option', { value: 'local', text: 'Keep this device and replace the Drive copy' }), h('option', { value: 'remote', text: 'Use the Drive copy and replace this device' })]
          : [h('option', { value: 'download', text: 'Download the Drive copy' })]);
      var ack = d.dropsWork ? h('input', { type: 'checkbox', id: 'sync-workloss' }) : null;
      c.openDialog({
        title: conflict ? 'Both copies changed' : 'A newer copy is on Drive', yes: 'Continue',
        body: [
          h('p', { class: 'mut', id: 'sync-why-choose', text: conflict ? 'Dashboard merges the changes from both copies when it can. These two could not be merged safely (another passphrase, an older version of Dashboard, a year archived on one device only, or private vaults with different passphrases), so nothing is merged. Pick the copy to keep. The other copy is saved to a file first.' : 'This device has no changes since the last sync.' }),
          d.passphraseDiffers ? h('p', { class: 'small', id: 'sync-passdiff', text: 'The Drive copy uses a different passphrase from this device. Using the Drive copy switches this device to that passphrase. Keeping this device uploads it under this device\'s passphrase.' }) : null,
          sumList(c, 'This device', d.local), sumList(c, 'Google Drive', d.remote), c.field('Choice', pick),
          ack ? h('p', { class: 'small', id: 'sync-olderformat', text: L.store.lossWhy(d.dropped, d.remote.schema < 14, 'The Drive copy') + 'Using it removes this device\'s ' + L.store.lossText(L.store.getState(), null, d.dropped || []) + '.' }) : null,
          ack ? h('label', { class: 'row small' }, ack, h('span', { text: 'I understand. Remove this data if I use the Drive copy.' })) : null],
        onYes: function () {
          return L.sync.apply(d, pick.value, {
            allowWorkLoss: !!(ack && ack.checked),
            saveBackup: function (text, name) { c.download(name, text, 'application/json'); return Promise.resolve(); }
          }).then(finish, function (e) { fail(e); });
        }
      });
    }
    function start(pass) {
      say('Syncing...');
      return L.sync.run({ passphrase: pass, merge: true }).then(function (r) {
        if (r.kind === 'conflict' || r.kind === 'download-offer') { say('Choose how to continue.'); decide(r); return true; }
        if (r.kind === 'needs-private') { say('The private vault needs to be open to merge it.'); askPrivate(c, 'Google Drive', function () { return start(pass); }); return true; }
        return finish(r).then(function () { return false; });
      }, function (e) {
        if (e && e.code === 'WRONG_PASSPHRASE') { diag(e); say(e.message + ' Check the passphrase and try again.'); } else fail(e);
        paint();
        if (e && e.code === 'WRONG_PASSPHRASE') throw e;
      });
    }

    syncBtn = c.btn('Sync now', function () { start('').catch(function () {}); }, 'pri', { id: 'sync-now' });
    // v2.0.0: the NAS card's Sync now runs the NAS first and then this same Drive step.
    L.syncUI._driveStart = function (pass) { return start(pass || ''); };
    var form = h('form', {
      onsubmit: function (e) {
        e.preventDefault();
        var id;
        try { id = L.sync.validateClientId(cid.value); } catch (x) { say(x.message); return; }
        c.commit(function (x) { x.settings.sync = Object.assign({}, x.settings.sync, { clientId: id }); }, 'sync client id saved')
          .then(function () { say('Client ID saved.'); }, fail);
      }
    }, c.field('Google OAuth client ID', cid, 'From your own Google Cloud project. See docs/SYNC-SETUP.md.'),
      h('div', { class: 'row' }, h('button', { type: 'submit', class: 'btn', id: 'sync-save', text: 'Save client ID' })));
    card.appendChild(form);
    card.appendChild(connState);
    card.appendChild(h('div', { class: 'row' },
      c.btn('Connect Google Drive', function () {
        var id = L.store.getState().settings.sync.clientId;
        if (!id) { say('Save your client ID first.'); return; }
        var url;
        try { url = L.sync.begin(id, { loc: window.location, storage: window.sessionStorage }); } catch (e) { say(e.message); return; }
        (autoBox.checked ? L.store.setDriveAuto(id) : Promise.resolve()).then(function () { window.location.assign(url); }, fail);
      }, '', { id: 'sync-connect' }),
      syncBtn,
      c.btn('Disconnect', function () { L.sync.disconnect(); stopAuto(); say('Disconnected.' + (autoBox.checked ? ' This device still reconnects by itself the next time Dashboard opens or locks; untick the box below to stop that.' : '')); paint(); }, '', { id: 'sync-off' })));
    card.appendChild(h('label', { class: 'row small', id: 'sync-auto-row' }, autoBox, h('span', { text: 'Reconnect and sync by itself on this device' })));
    card.appendChild(status);
    card.appendChild(h('p', { class: 'small', id: 'sync-notes-status', role: 'status', text: '' }));
    var pmRow = h('div', { class: 'row', id: 'sync-premerge-row' });
    card.appendChild(pmRow);
    L.store.getPremerge().then(function (pm) {
      if (!pm) return;
      pmRow.appendChild(h('p', { class: 'small', id: 'sync-premerge-why', text: 'A merge on ' + String(pm.at).slice(0, 10) + ' kept the newer of two changes to the same item. The two copies from before it are kept on this device.' }));
      pmRow.appendChild(c.btn('Save the copies from before the merge', function () { savePremerge(c, say).then(function () { pmRow.replaceChildren(); }, fail); }, '', { id: 'sync-premerge' }));
    }, function () {});
    card.appendChild(h('p', { class: 'mut small', text: 'Only the encrypted vault and the encrypted notes are uploaded, to a hidden app folder in your Drive. Google never sees your data or passphrase. Your AI provider and key stay on this device. When this device and Drive both changed, the changes are merged one item at a time; when the same item changed on both, the newer change is kept. Notes are merged one note at a time; when both copies of a note changed, the other one is kept as a conflict copy.' }));
    paint();
    return card;
  }

  function afterUnlock(c) {
    var r = L.sync.takeReturn();
    if (r && r.error) {
      c.openDialog({ title: 'Google sign-in', yes: 'OK', body: [c.h('p', { text: r.error })], onYes: function () {} });
      return;
    }
    // v2.6.3: connected (by Connect, or by the automatic reconnect on the lock screen): sync now and keep syncing while unlocked.
    if (!L.sync.isConnected() || !L.sync.isAvailable(window.location)) return;
    L.store.getDriveAuto().then(function (on) { if (on) startAuto(c); else { stopAuto(); auto.ctx = c; autoRun(c, true); } }, function () {});
  }

  L.syncUI = { section: section, afterUnlock: afterUnlock, onLock: onLock, resultLine: resultLine, askPrivate: askPrivate, savePremerge: savePremerge, _sumList: sumList, _notesStep: notesStep, _ownCopyButton: ownCopyButton, _auto: auto };
})();
