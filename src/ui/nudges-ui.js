(function () {
  'use strict';
  // v2.7.0: the nudge screens (SPEC.md "v2.7.0 addendum"). One nudge at a time at the top of the Overview, the timer bar on every
  // screen, the plan fields on a project, the Finish line and close-out on a Progress card, the trophy shelf, the nudge settings, the
  // weekly review step and the number on the app icon. Nudges are read from the main state only, so a private item never shows as a
  // nudge. Every write goes through the app's commit. No network in this file; phone alerts are in push-ui.js.
  // v2.8.0 (SPEC.md "v2.8.0 addendum: Release C"): the focus room, the lock screen clock, and what learning found (Settings, review).
  var L = (globalThis.LifeOS = globalThis.LifeOS || {});
  var N = function () { return L.nudges; };
  var idx = 0, tick = null, lastBadge = null, pickMin = 10;
  // The focus room is a screen state, never saved. roomEnd and roomMin are plain numbers, kept so the lock screen can show the clock
  // after the vault (and the timer in it) is locked away. lockAt holds those numbers while locked; ltick redraws them.
  var focus = false, wake = null, wakeHooked = false, roomEnd = 0, roomMin = 0, lockAt = null, ltick = null;

  function nowL() { return N().nowLocal(); }
  function list(c) { try { return N().candidates(c.mainState(), nowL()); } catch (e) { return []; } }
  function gameOn(c) { return N().settingsOf(c.mainState()).game !== false; }
  function pts(n, c) { return gameOn(c) && n ? ' +' + n + ' points.' : ''; }
  function nameOf(c, ref) { var x = N().recordOf(c.mainState(), ref); return x ? (x.name || x.title || 'this item') : 'this item'; }
  function fmtAt(v) { return v ? v.slice(0, 10) + ' at ' + v.slice(11, 16) : ''; }
  function clock(ms) { var s = Math.max(0, Math.round(ms / 1000)), m = Math.floor(s / 60); return m + ':' + (s % 60 < 10 ? '0' : '') + (s % 60); }
  function isPrivItem(coll, id) { return !!(L.priv && L.priv.isOpen() && L.priv.isPrivate(coll, id)); }

  // One write, then a notice and a fresh screen.
  function run(c, fn, msg) {
    return c.act(function () {
      var out = null;
      return c.commit(function (x) { out = fn(x); }, 'nudge').then(function () { idx = 0; c.setNotice('ok', typeof msg === 'function' ? msg(out) : msg); c.render(); });
    });
  }
  // w: the line the owner saw on this card, so the action can count toward the lines that get answered (v2.8.0).
  function opts(c, cand) { return { today: c.today(), level: cand ? cand.level : 0, ch: 'app', w: cand && cand.w ? cand.w : undefined }; }

  // ---- the small dialogs ----
  function dateDialog(c, cand, title, def, help) {
    var t = c.today(), d = c.h('input', { type: 'date', id: 'nd-date', min: t, value: def });
    c.openDialog({ title: title, yes: 'Save date', body: [c.h('p', { class: 'mut', text: cand.name }), c.field('Date', d, help || 'You get a nudge on this day.')],
      onYes: function () {
        if (!d.value) throw new Error('Pick a date.');
        return c.commit(function (x) { N().setDate(x, cand.ref, d.value, opts(c, cand)); }, 'nudge').then(function () { idx = 0; c.setNotice('ok', 'Date set: ' + d.value + '.'); c.render(); });
      } });
  }
  function parkDialog(c, cand) {
    var t = c.today(), d = c.h('input', { type: 'date', id: 'nd-park', min: c.addDays(t, 1), value: c.addDays(t, N().PARK_DAYS) });
    c.openDialog({ title: 'Park it', yes: 'Park', body: [c.h('p', { class: 'mut', text: cand.name }), c.field('Back on', d, 'No nudges until then. It waits on the Park list in your weekly review.')],
      onYes: function () {
        return c.commit(function (x) { N().park(x, cand.ref, d.value, opts(c, cand)); }, 'nudge').then(function () { idx = 0; c.setNotice('ok', 'Parked until ' + d.value + '.'); c.render(); });
      } });
  }
  function shrinkDialog(c, cand) {
    var s = c.h('input', { id: 'nd-shrink', maxlength: String(N().FIRST_STEP_MAX), value: cand.step && cand.step !== 'pick a follow-up date' ? cand.step : '' });
    c.openDialog({ title: 'Make it smaller', yes: 'Save step', body: [c.h('p', { class: 'mut', text: cand.name }),
      c.field('A first step you can do in 10 minutes', s, 'For example: open the file and write the first heading.')],
      onYes: function () {
        var got = 0;
        return c.commit(function (x) { var before = N().stateOf(x).game.points; N().shrink(x, cand.ref, s.value, opts(c, cand)); got = N().stateOf(x).game.points - before; }, 'nudge')
          .then(function () { idx = 0; c.setNotice('ok', 'First step saved.' + pts(got, c)); c.render(); });
      } });
  }
  function dropDialog(c, cand) {
    var proj = cand.src === 'project';
    c.openDialog({ title: proj ? 'Pause this project?' : 'Archive this project?', yes: proj ? 'Pause' : 'Archive', danger: true,
      body: [c.h('p', { class: 'mut', text: cand.name }), c.h('p', { class: 'small', text: proj ? 'It stays in Work as paused. Nothing is deleted.' : 'It moves to Archived on the Progress screen. Nothing is deleted, and Show again brings it back.' })],
      onYes: function () { return c.commit(function (x) { N().drop(x, cand.ref, opts(c, cand)); }, 'nudge').then(function () { idx = 0; c.setNotice('ok', proj ? 'Project paused.' : 'Project archived.'); c.render(); }); } });
  }
  function copyLine(c, cand) {
    var line = N().followUpLine(cand);
    var p = navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(line) : Promise.reject(new Error('no clipboard'));
    p.then(function () { c.setNotice('ok', 'Copied. Paste it into your own message. LifeOS sends nothing.'); }, function () { c.setNotice('ok', 'Copy this line: ' + line); });
  }

  // ---- the buttons for one nudge ----
  function actions(c, cand, where) {
    var b = c.btn, out = [], pre = where + '-', ref = cand.ref;
    var startable = (cand.src === 'progress' || cand.src === 'project') && !cand.ask && cand.phase !== 'followup';
    if (startable) {
      var m = c.h('select', { id: pre + 'min', 'aria-label': 'Minutes', onchange: function (e) { pickMin = Number(e.target.value) || 10; } },
        N().MINUTES.map(function (n) { return c.h('option', { value: String(n), text: n + ' min', selected: n === pickMin }); }));
      out.push(b('Start', function () {
        var min = Number(m.value) || N().DEFAULT_MIN;
        run(c, function (x) { N().start(x, ref, min, opts(c, cand)); }, 'Timer started: ' + min + ' minutes. Stop it when you are done.');
      }, 'pri sm', { id: pre + 'start', 'aria-label': 'Start a timer on ' + cand.name }), m);
      out.push(b('Make it smaller', function () { shrinkDialog(c, cand); }, 'sm', { id: pre + 'shrink' }));
    }
    if (cand.ask) out.push(b('Pick a follow-up date', function () { dateDialog(c, cand, 'When do you follow up?', N().addWorkdays(c.today(), 3), 'Three working days is a good default.'); }, 'pri sm', { id: pre + 'ask' }));
    else if (cand.phase === 'followup' || cand.phase === 'social') {
      out.push(b(cand.src === 'person' ? 'Copy a hello' : 'Copy follow-up line', function () { copyLine(c, cand); }, 'sm', { id: pre + 'copy' }));
      out.push(b(cand.src === 'person' ? 'Reached out' : 'I followed up', function () {
        run(c, function (x) { return cand.src === 'progress' ? N().followedUp(x, ref, undefined, opts(c, cand)) : N().done(x, ref, opts(c, cand)); },
          function (got) { return (cand.src === 'person' ? 'Logged today.' : 'Logged.') + pts(got, c); });
      }, 'pri sm', { id: pre + 'done' }));
    }
    if (!cand.ask && cand.src !== 'person') out.push(b('Pick a date', function () { dateDialog(c, cand, 'Pick a new date', c.addDays(c.today(), 2)); }, 'sm', { id: pre + 'date' }));
    if (!cand.ask) out.push(b('Park it', function () { parkDialog(c, cand); }, 'sm', { id: pre + 'park' }));
    out.push(b(cand.level >= N().MAX_LEVEL ? 'Not today' : 'Snooze to tomorrow', function () { run(c, function (x) { N().snooze(x, ref, opts(c, cand)); }, 'Snoozed until tomorrow.'); }, 'sm', { id: pre + 'snooze' }));
    if (cand.level >= N().MAX_LEVEL && (cand.src === 'progress' || cand.src === 'project')) out.push(b(cand.src === 'project' ? 'Pause it' : 'Archive it', function () { dropDialog(c, cand); }, 'sm bad', { id: pre + 'drop' }));
    return out;
  }
  var HEAD = { cue: 'Your plan', ask: 'Pick a follow-up date', social: 'Check-in' };
  var LEVEL_HEAD = {
    start: ['', 'Quick win', 'Next step', 'Waiting on you'], finish: ['', 'Quick win', 'Next step', 'Waiting on you'],
    comeback: ['', 'Pick it back up', 'Back to it', 'Keep it or park it'], followup: ['', 'Quick follow-up', 'Follow-up due', 'Follow-up waiting'],
  };
  function headOf(cand) {
    if (cand.phase === 'cue') return HEAD.cue;
    if (cand.ask) return HEAD.ask;
    if (cand.level >= N().MAX_LEVEL) return 'Decision for today';
    if (cand.phase === 'social') return HEAD.social;
    return (LEVEL_HEAD[cand.phase] || LEVEL_HEAD.start)[cand.level] || 'Next step';
  }
  function openSource(c, cand) {
    if (cand.src === 'progress') c.go('progress');
    else if (cand.src === 'project') c.go('domain', { domain: 'work' });
    else if (cand.src === 'job') c.go('domain', { domain: 'work', jobs: true });
    else c.go('domain', { domain: 'social' });
  }
  function finishLine(c, f) {
    if (!f || !f.total) return null;
    return c.h('p', { class: 'small nd-finish' }, c.h('strong', { text: 'Finish line: ' }), f.done + ' of ' + f.total + ' done' + (f.next ? '. Next: ' + f.next + '.' : '.'),
      f.lastMile ? c.h('span', { class: 'chip ok', text: 'Last mile' }) : null);
  }

  // The card at the top of the Overview: the most pressing nudge, with "Next" to see the others. Hidden while a timer runs or when
  // nothing is due.
  function card(c) {
    var ms = c.mainState();
    if (!N() || N().timerOf(ms)) return null;
    var cs = list(c);
    if (!cs.length) return null;
    if (idx >= cs.length) idx = 0;
    var cand = cs[idx], g = N().gameOf(ms, c.today()), h = c.h;
    return h('section', { class: 'card nudge-card', id: 'nudge-card', 'data-level': String(cand.level), 'data-phase': cand.phase, 'aria-label': 'Next step' },
      h('div', { class: 'row sp' }, h('h2', { text: headOf(cand) }),
        h('span', { class: 'row' }, g.on ? h('span', { class: 'chip', id: 'nd-points', text: g.points + ' points' }) : null,
          g.on && g.streak ? h('span', { class: 'chip ok', id: 'nd-streak', text: g.streak + '-week streak' }) : null)),
      h('p', { class: 'nd-line', id: 'nd-line', text: cand.line }),
      cand.leftOff ? h('p', { class: 'small mut nd-left' }, h('strong', { text: 'Where you left off: ' }), cand.leftOff) : null,
      finishLine(c, cand.finish),
      h('div', { class: 'row nd-actions' }, actions(c, cand, 'nd')),
      h('div', { class: 'row small' },
        c.btn('Open', function () { openSource(c, cand); }, 'sm ghost', { id: 'nd-open', 'aria-label': 'Open ' + cand.name }),
        cs.length > 1 ? c.btn('Next nudge (' + (cs.length - 1) + ' more)', function () { idx = (idx + 1) % cs.length; c.render(); }, 'sm ghost', { id: 'nd-next' }) : null));
  }

  // ---- the timer ----
  function timerText(tm) { return tm.done ? 'Time is up. Keep going, or stop and save.' : clock(tm.leftMs) + ' left'; }
  function stopDialog(c) {
    var ms = c.mainState(), tm = N().timerOf(ms);
    if (!tm) { c.render(); return; }
    var x = N().recordOf(ms, tm.ref) || {}, el = Math.max(1, Math.min(N().SESSION_MAX, Math.round(tm.elapsedMs / 60000)));
    var plan = tm.ref.indexOf('progress:') === 0 || tm.ref.indexOf('project:') === 0;
    var min = c.h('input', { type: 'number', id: 'nd-stop-min', min: '1', max: String(N().SESSION_MAX), step: '1', value: String(el) });
    var left = c.h('textarea', { id: 'nd-stop-left', rows: '3', maxlength: String(N().LEFT_OFF_MAX), value: x.leftOff || '' });
    var step = c.h('input', { id: 'nd-stop-step', maxlength: String(N().FIRST_STEP_MAX), value: x.firstStep || '' });
    c.openDialog({ title: 'Stop and save', yes: 'Save session',
      body: [c.h('p', { class: 'mut', text: nameOf(c, tm.ref) }), c.field('Minutes', min),
        plan ? c.field('Where you left off', left, 'One or two lines for next time. The comeback nudge shows it.') : null,
        plan ? c.field('Next first step', step, 'The smallest next action, so the next start is easy.') : null],
      onYes: function () {
        var n = Number(min.value), got = 0;
        if (!Number.isInteger(n) || n < 1 || n > N().SESSION_MAX) throw new Error('Minutes must be a whole number from 1 to ' + N().SESSION_MAX + '.');
        var input = plan ? { minutes: n, leftOff: left.value, firstStep: step.value } : { minutes: n };
        return c.commit(function (y) { got = N().stop(y, input, { today: c.today() }); }, 'nudge').then(function () { c.setNotice('ok', 'Session saved: ' + n + (n === 1 ? ' minute.' : ' minutes.') + pts(got, c)); c.render(); });
      } });
  }
  function timerBar(c) {
    var ms = c.mainState(), tm = N() ? N().timerOf(ms) : null;
    if (!tm) return null;
    return c.h('div', { class: 'nudge-timer', id: 'nudge-timer' },
      c.h('span', { class: 'nd-tname' }, c.h('strong', { text: 'Working on: ' }), nameOf(c, tm.ref)),
      c.h('span', { class: 'nd-tleft', id: 'nudge-left', role: 'timer', text: timerText(tm) }),
      c.h('span', { class: 'row' }, c.btn('Stop and save', function () { stopDialog(c); }, 'sm pri', { id: 'nudge-stop' }),
        c.btn('Focus room', function () { focus = true; wakeOn(); c.render(); }, 'sm', { id: 'nudge-focus', 'aria-label': 'Open the focus room for ' + nameOf(c, tm.ref) }),
        c.btn('Cancel', function () { run(c, function (x) { N().cancelTimer(x); }, 'Timer cancelled. Nothing was logged.'); }, 'sm', { id: 'nudge-cancel' })));
  }
  function stopTick() { if (tick) { clearInterval(tick); tick = null; } }
  function startTick(c) {
    if (tick) return;
    tick = setInterval(function () {
      var el = document.getElementById('nudge-left'), fl = document.getElementById('focus-left');
      var tm = L.store.isUnlocked() && N() ? N().timerOf(c.mainState()) : null;
      if ((!el && !fl) || !tm) { stopTick(); return; }
      if (el) { el.textContent = timerText(tm); if (tm.done) el.setAttribute('data-done', 'true'); }
      if (fl) roomTick(tm, fl);
    }, 1000);
    if (tick && tick.unref) tick.unref();
  }

  // ---- the focus room (v2.8.0): one item, a big clock and a calm line, full screen; the screen stays on where the browser allows ----
  var CALM = ['One thing on the screen, and you are on it.', 'Stay with the first step. Everything else can wait.', 'If your thoughts drift, read the step again and pick it back up.',
    'Small, steady work counts. Keep going.', 'You only need the next few minutes.', 'No need to get it perfect. Get it moving.'];
  function presence(tm) {
    var total = tm.min * 60000, half = total / 2;
    if (tm.done) return 'Time is up. Keep going, or stop and save.';
    if (tm.leftMs <= Math.min(5, Math.max(1, Math.round(tm.min / 5))) * 60000) return 'Last stretch. Finish the piece you are on.';
    if (tm.elapsedMs >= half && tm.elapsedMs - half < 60000) return 'Halfway there. Same pace.';
    return CALM[Math.floor(tm.elapsedMs / 300000) % CALM.length];
  }
  function roomClock(tm) { return tm.done ? 'Time is up' : clock(tm.leftMs); }
  function roomTick(tm, fl) {
    fl.textContent = roomClock(tm);
    if (tm.done) fl.setAttribute('data-done', 'true');
    var b = document.getElementById('focus-bar'), ln = document.getElementById('focus-line'), t = presence(tm);
    if (b) b.value = Math.min(tm.min * 60, Math.round(tm.elapsedMs / 1000));
    if (ln && ln.textContent !== t) ln.textContent = t;
  }
  function hm(ms) { var d = new Date(ms); return (d.getHours() < 10 ? '0' : '') + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes(); }
  // A line the owner can paste into a co-working chat. It never names the item, and LifeOS sends it nowhere.
  function startLine(tm) { var left = Math.max(1, Math.ceil(tm.leftMs / 60000)); return 'Focusing for ' + left + (left === 1 ? ' minute' : ' minutes') + ' now. Back at ' + hm(tm.at + tm.min * 60000) + '.'; }
  function copyStart(c) {
    var tm = N().timerOf(c.mainState());
    if (!tm) return;
    var line = startLine(tm);
    var p = navigator.clipboard && navigator.clipboard.writeText ? navigator.clipboard.writeText(line) : Promise.reject(new Error('no clipboard'));
    p.then(function () { c.setNotice('ok', 'Copied. Paste it where you co-work. LifeOS sends nothing.'); }, function () { c.setNotice('ok', 'Copy this line: ' + line); });
  }
  function wakeOn() {
    try {
      if (!wake && typeof navigator !== 'undefined' && navigator.wakeLock && navigator.wakeLock.request) {
        navigator.wakeLock.request('screen').then(function (w) {
          if (!focus || wake) { w.release().catch(function () {}); return; }
          wake = w;
          w.addEventListener('release', function () { if (wake === w) wake = null; });
        }, function () { /* not allowed now: the room works without it */ });
      }
      // The browser drops the wake lock when the page is hidden; ask again when it comes back, while the room is open.
      if (!wakeHooked && typeof document !== 'undefined' && document.addEventListener) {
        wakeHooked = true;
        document.addEventListener('visibilitychange', function () { if (focus && document.visibilityState === 'visible' && L.store.isUnlocked()) wakeOn(); });
      }
    } catch (e) { /* optional */ }
  }
  function wakeOff() { var w = wake; wake = null; if (w) { try { w.release().catch(function () {}); } catch (e) { /* optional */ } } }
  function focusOpen(c) { return focus && !!(L.store.isUnlocked() && N() && N().timerOf(c.mainState())); }
  function leaveRoom(c) { focus = false; wakeOff(); c.render(); }
  function focusRoom(c) {
    var h = c.h, M = N(), ms = c.mainState(), tm = M ? M.timerOf(ms) : null;
    if (!tm) return null;
    var x = M.recordOf(ms, tm.ref) || {}, link = M.settingsOf(ms).focusLink || '';
    return h('section', { class: 'focus-room', id: 'focus-room', 'aria-label': 'Focus room' },
      h('p', { class: 'mut small focus-kicker', text: 'Focus room' }),
      h('h1', { id: 'focus-name', text: nameOf(c, tm.ref) }),
      x.firstStep ? h('p', { class: 'focus-step', id: 'focus-step' }, h('strong', { text: 'First step: ' }), x.firstStep) : null,
      x.leftOff ? h('p', { class: 'small mut', id: 'focus-leftoff' }, h('strong', { text: 'Where you left off: ' }), x.leftOff) : null,
      h('p', { class: 'focus-clock', id: 'focus-left', role: 'timer', 'aria-label': 'Time left', 'data-done': tm.done ? 'true' : null, text: roomClock(tm) }),
      h('progress', { class: 'focus-bar', id: 'focus-bar', max: String(tm.min * 60), value: String(Math.min(tm.min * 60, Math.round(tm.elapsedMs / 1000))), 'aria-label': 'Time used' }),
      h('p', { class: 'focus-line', id: 'focus-line', 'aria-live': 'polite', text: presence(tm) }),
      h('div', { class: 'row focus-actions' },
        c.btn('Stop and save', function () { stopDialog(c); }, 'pri', { id: 'focus-stop' }),
        c.btn('Leave the room', function () { leaveRoom(c); }, '', { id: 'focus-leave' }),
        tm.done ? null : c.btn('Copy a starting line', function () { copyStart(c); }, '', { id: 'focus-copy' }),
        link ? h('a', { class: 'btn', id: 'focus-cowork', href: link, target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer', text: 'Open my co-working room' }) : null),
      h('p', { class: 'mut small', id: 'focus-note', text: 'The screen stays on while this room is open, where the browser allows it. Leaving the room keeps the timer running.' }));
  }
  // On the lock screen: the session clock as numbers only, never the item's name.
  function lockText() { var left = lockAt ? lockAt.end - Date.now() : 0; return left > 0 ? 'Focus session: ' + clock(left) + ' left. Unlock to stop and save.' : 'Focus session: time is up. Unlock to stop and save.'; }
  function lockClock(c) { return lockAt ? c.h('p', { class: 'card focus-lock', id: 'focus-lock', role: 'timer', text: lockText() }) : null; }
  function stopLockTick() { if (ltick) { clearInterval(ltick); ltick = null; } }
  function startLockTick() {
    stopLockTick();
    if (!lockAt) return;
    ltick = setInterval(function () {
      if (!lockAt || L.store.isUnlocked()) { stopLockTick(); return; }
      var el = document.getElementById('focus-lock');
      if (el) el.textContent = lockText();
    }, 1000);
    if (ltick && ltick.unref) ltick.unref();
  }

  // ---- the app badge: a number only ----
  function badge(c) {
    try {
      if (!navigator.setAppBadge) return;
      var st = N().settingsOf(c.mainState()), n = st.badge !== false ? (st.on !== false ? list(c).length : 0) + (L.alertsUI ? L.alertsUI.urgent(c) : 0) : 0;
      if (n === lastBadge) return;
      lastBadge = n;
      (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(function () {});
    } catch (e) { /* optional */ }
  }
  function clearBadge() { lastBadge = null; try { if (navigator.clearAppBadge) navigator.clearAppBadge().catch(function () {}); } catch (e) { /* optional */ } }

  function afterRender(c) {
    if (!L.store.isUnlocked() || !N()) { stopTick(); return; }
    var tm = N().timerOf(c.mainState());
    if (focus && !tm) { focus = false; wakeOff(); }
    if (focus) { roomEnd = tm.at + tm.min * 60000; roomMin = tm.min; }
    if (tm) startTick(c); else stopTick();
    badge(c);
    if (L.pushUI) L.pushUI.afterRender(c);
  }
  // After unlock: record the day nudges began (once), drop records of items that are gone or private, and take in phone taps.
  function afterUnlock(c) {
    try {
      var ms = c.mainState(), n = N().stateOf(ms), back = lockAt;
      lockAt = null; stopLockTick();
      // v2.8.0: the top nudge's line counts as shown once a day (only while learning is on).
      var p = (!n.startedOn || N().needsTidy(ms) || N().needsSeen(ms, nowL())) ? c.commit(function (x) { N().startOnce(x, c.today()); N().tidy(x); N().seen(x, nowL()); }) : Promise.resolve();
      return p.then(function () { return L.pushUI ? L.pushUI.afterUnlock(c) : null; }).then(function () {
        if (!L.store.isUnlocked()) return;
        // A focus session that was open when LifeOS locked comes back to its room.
        if (back && N().timerOf(c.mainState())) { focus = true; wakeOn(); }
        c.render();
      }, function (e) { try { L.ops.recordError(e); } catch (x) { /* diagnostics never block */ } });
    } catch (e) { return Promise.resolve(); }
  }
  function onLock() {
    stopTick(); idx = 0;
    lockAt = focus && roomEnd ? { end: roomEnd, min: roomMin } : null;
    focus = false; wakeOff(); roomEnd = 0; roomMin = 0;
    startLockTick();
    if (L.pushUI) L.pushUI.onLock();
  }

  // ---- plan fields on a project (the Progress add form and edit dialog) ----
  function planFields(c, x, pre) {
    var h = c.h, M = N();
    var step = h('input', { id: pre + 'first', maxlength: String(M.FIRST_STEP_MAX), value: x && x.firstStep ? x.firstStep : '' });
    var cue = h('input', { id: pre + 'cue', maxlength: String(M.CUE_MAX), value: x && x.cue ? x.cue : '', placeholder: 'After my morning coffee' });
    var at = h('input', { type: 'datetime-local', id: pre + 'at', value: x && x.planAt ? x.planAt : '' });
    var nick = h('input', { id: pre + 'nick', maxlength: String(M.NICK_MAX), value: x && x.nickname ? x.nickname : '' });
    return {
      nodes: [h('fieldset', { class: 'nudge-plan', id: pre + 'plan' }, h('legend', { text: 'Nudges' }),
        c.field('First step (10 minutes or less)', step, 'The smallest next action. The nudge and the timer start from it.'),
        c.field('If-then cue', cue, 'When this happens, you start. For example: after lunch.'),
        c.field('Plan time', at, 'A nudge at this time on this day. Needs a first step.'),
        c.field('Nickname for phone alerts', nick, 'Shown on the phone instead of the name, if you allow names there.'))],
      read: function () { return { firstStep: step.value, cue: cue.value, planAt: (at.value || '').slice(0, 16), nickname: nick.value }; }
    };
  }
  // Saves the plan fields in the same write as the add or edit. A new item with nothing typed gets nothing.
  function savePlan(x, ref, plan, today, isNew, newPrivate) {
    if (!plan) return;
    if (isNew && !plan.firstStep && !plan.cue && !plan.planAt && !plan.nickname) return;
    N().setPlan(x, ref, plan, { today: today, private: !!newPrivate });
  }

  // ---- the extras on a Progress card: first step, plan, leave-off note, Start, the Finish line and close-out ----
  function editChecks(c, x) {
    var ta = c.h('textarea', { id: 'nd-checks', rows: '8', value: N().checksOf(x).map(function (k) { return k.label; }).join('\n') });
    c.openDialog({ title: 'Edit the Finish line', yes: 'Save steps',
      body: [c.h('p', { class: 'mut', text: x.name }), c.field('One step a line, up to ' + N().CHECKS_CAP, ta, 'A step whose wording stays the same keeps its tick.'),
        x.finish && x.finish.checks ? c.btn('Back to the default steps', function () {
          c.act(function () { return c.commit(function (y) { N().resetChecks(y, x.id); }, 'nudge').then(function () { c.closeDialog(); c.setNotice('ok', 'Finish line reset.'); c.render(); }); });
        }, 'sm', { id: 'nd-checks-reset' }) : null],
      onYes: function () { var labels = ta.value.split('\n'); return c.commit(function (y) { N().setChecks(y, x.id, labels); }, 'nudge').then(function () { c.setNotice('ok', 'Finish line saved.'); c.render(); }); } });
  }
  function closeOutDialog(c, x) {
    var note = c.h('textarea', { id: 'nd-close', rows: '3', maxlength: String(N().CLOSE_MAX) });
    var later = c.h('textarea', { id: 'nd-later', rows: '3', maxlength: String(N().LATER_MAX) });
    c.openDialog({ title: 'Close out ' + x.name, yes: 'Close out',
      body: [c.h('p', { class: 'small', text: 'It moves to Launched, goes on the trophy shelf and is archived. Nothing is deleted.' }),
        c.field('Close-out note', note, 'What shipped, and anything to remember.'), c.field('Later list', later, 'Ideas and leftovers for another time, one a line. They wait on the trophy shelf.')],
      onYes: function () {
        var got = 0;
        return c.commit(function (y) { got = N().closeOut(y, x.id, { close: note.value, later: later.value }, { today: c.today() }); }, 'nudge')
          .then(function () { c.setNotice('ok', x.name + ' is closed out and on the trophy shelf.' + pts(got, c)); c.render(); });
      } });
  }
  function pgExtras(c, s, x) {
    var h = c.h, out = [], M = N(), priv = isPrivItem('progress', x.id), ref = 'progress:' + x.id;
    if (x.firstStep) out.push(h('p', { class: 'small pg-first' }, h('strong', { text: 'First step: ' }), x.firstStep));
    if (x.cue || x.planAt) out.push(h('p', { class: 'small pg-cue' }, h('strong', { text: 'Plan: ' }), [x.cue, fmtAt(x.planAt)].filter(Boolean).join(', ')));
    if (x.leftOff) out.push(h('p', { class: 'small mut pg-left' }, h('strong', { text: 'Where you left off: ' }), x.leftOff));
    if (x.archived) return out;
    var fin = M.FINISH_STAGES.indexOf(x.stage) >= 0, f = fin ? M.finishOf(x) : null;
    if (f) {
      out.push(c.details('pgf-' + x.id, 'Finish line: ' + f.done + ' of ' + f.total + ' done', [
        h('ul', { class: 'nd-checks', id: 'pgf-list-' + x.id }, f.checks.map(function (k, i) {
          return h('li', null, h('label', { class: 'pick' }, h('input', { type: 'checkbox', checked: k.done, 'data-check': String(i), onchange: function (e) {
            var on = !!e.target.checked;
            c.act(function () { return c.commit(function (y) { M.toggleCheck(y, x.id, i, on); }, 'nudge').then(function () { c.render(); }); });
          } }), h('span', { text: k.label })));
        })),
        f.lastMile ? h('p', { class: 'small' }, h('span', { class: 'chip ok', text: 'Last mile' }), ' Almost there. Finish the last step, then close it out.') : null,
        h('div', { class: 'row' }, c.btn('Edit steps', function () { editChecks(c, x); }, 'sm', { id: 'pgf-edit-' + x.id }),
          c.btn('Close out', function () { closeOutDialog(c, x); }, 'sm' + (f.done === f.total ? ' pri' : ''), { id: 'pgf-close-' + x.id }))
      ], x.stage === 'fixes' || f.lastMile));
    } else if (x.stage === 'launched' && !(x.finish && x.finish.closedOn)) {
      out.push(h('div', { class: 'row' }, c.btn('Close out', function () { closeOutDialog(c, x); }, 'sm pri', { id: 'pgf-close-' + x.id })));
    }
    if (x.stage !== 'launched' && !priv && !M.timerOf(c.mainState())) {
      out.push(h('div', { class: 'row' }, c.btn('Start ' + M.DEFAULT_MIN + ' minutes', function () {
        run(c, function (y) { M.start(y, ref, M.DEFAULT_MIN, { today: c.today(), level: 0, ch: 'app' }); }, 'Timer started: ' + M.DEFAULT_MIN + ' minutes on ' + x.name + '.');
      }, 'sm', { id: 'pg-start-' + x.id, 'aria-label': 'Start a ' + M.DEFAULT_MIN + ' minute timer on ' + x.name })));
    }
    return out;
  }
  // The trophy shelf on the Progress screen: closed-out projects with their notes and Later lists.
  function trophies(c, s) {
    var ts = N().trophies(s);
    if (!ts.length) return null;
    var h = c.h;
    return c.details('pg-trophies', 'Trophy shelf (' + ts.length + ')', [
      h('p', { class: 'mut small', text: 'Projects you closed out, newest first. The Later list under each is what you set aside for another time.' }),
      h('ul', { class: 'nd-trophies' }, ts.map(function (t) {
        return h('li', { class: 'nd-trophy' }, h('strong', { text: t.name }), h('span', { class: 'small mut', text: ' closed ' + t.on }),
          t.close ? h('p', { class: 'small', text: t.close }) : null,
          t.later ? h('p', { class: 'small nd-later' }, h('strong', { text: 'Later: ' }), t.later) : null);
      }))
    ], false);
  }

  // ---- settings ----
  var TEXT_OPTS = [['generic', 'Never the name: a general line only, no first step'], ['kind', 'At most the kind of item, or its nickname'], ['name', 'The name at the decision level']];
  function settingsCard(c) {
    var h = c.h, M = N(), st = M.settingsOf(c.mainState());
    var boxes = {};
    function tick(id, on, label) { boxes[id] = h('input', { type: 'checkbox', id: id, checked: on }); return h('label', { class: 'field check' }, boxes[id], ' ' + label); }
    var on = tick('nds-on', st.on !== false, 'Nudges on'), game = tick('nds-game', st.game !== false, 'Points and the weekly streak'), badgeT = tick('nds-badge', st.badge !== false, 'Number of nudges on the app icon');
    var qf = h('input', { type: 'time', id: 'nds-qfrom', value: st.quietFrom }), qt = h('input', { type: 'time', id: 'nds-qto', value: st.quietTo });
    var wins = {};
    M.DAYS.forEach(function (d) { wins[d] = h('input', { id: 'nds-w-' + d, value: (st.windows[d] || []).join(', '), placeholder: 'none', 'aria-label': M.DAY_NAME[d] + ' windows' }); });
    var per = c.sel('nds-per', [1, 2, 3].map(function (n) { return { v: String(n), t: n + (n === 1 ? ' a day' : ' a day at most') }; }), String(st.phone.perDay));
    var txt = c.sel('nds-text', TEXT_OPTS.map(function (o) { return { v: o[0], t: o[1] }; }), st.phone.text);
    var step = tick('nds-step', st.phone.step !== false, 'Show the first step on the phone');
    var learnT = tick('nds-learn', st.learn !== false, 'Learn from what I answer');
    var flink = h('input', { type: 'url', id: 'nds-flink', value: st.focusLink || '', maxlength: String(M.FOCUS_LINK_MAX), placeholder: 'https://', inputmode: 'url' });
    return h('form', { class: 'card', id: 'nudge-settings', onsubmit: function (e) {
      e.preventDefault();
      c.act(function () {
        var w = {};
        M.DAYS.forEach(function (d) { w[d] = wins[d].value; });
        var input = { on: boxes['nds-on'].checked, game: boxes['nds-game'].checked, badge: boxes['nds-badge'].checked, quietFrom: qf.value, quietTo: qt.value, windows: w,
          phone: { perDay: Number(per.value), text: txt.value, step: boxes['nds-step'].checked }, learn: boxes['nds-learn'].checked, focusLink: flink.value.trim() };
        return c.commit(function (x) { M.setSettings(x, input); }, 'nudge settings').then(function () { return L.pushUI ? L.pushUI.refresh(c) : null; })
          .then(function () { c.setNotice('ok', 'Nudge settings saved.'); c.render(); });
      });
    } },
      h('h2', { text: 'Nudges' }),
      h('p', { class: 'mut small', text: 'One small next step at a time. A nudge starts friendly and gets firmer every two days until you start, pick a date, park it or decide. Follow-ups cover projects waiting on someone, job applications and people you keep in touch with.' }),
      on, game, badgeT,
      h('h3', { text: 'Quiet hours' }), h('div', { class: 'row' }, c.field('From', qf), c.field('To', qt)),
      h('h3', { text: 'Nudge windows' }),
      h('p', { class: 'mut small', text: 'Up to three times a day, as HH:MM with commas. Phone alerts and calendar reminders use these times. Leave a day empty for none.' }),
      h('div', { class: 'nd-wins' }, M.DAYS.map(function (d) { return c.field(M.DAY_NAME[d], wins[d]); })),
      h('h3', { text: 'On the phone' }),
      c.field('Alerts a day', per), c.field('How much the alert shows', txt, 'Levels 1 and 2 are always a general line. Level 3 shows the kind of item or its nickname. Level 4 shows the name if you allow it.'), step,
      h('h3', { text: 'Learning' }), learnT,
      h('p', { class: 'mut small', id: 'nds-learn-help', text: 'An alert counts as answered when you start, pick a date, park, shrink, drop or finish that item within three hours. Alert times that keep going unanswered rest for a week, and the best times go first. Lines you keep passing over rest for three weeks, and at least five lines always stay in turn. Only counts are kept for this. Turn it off to keep your set times and a fixed order of lines.' }),
      h('h3', { text: 'Focus room' }),
      c.field('Co-working room link', flink, 'Optional. A video room or co-working page you already use. The focus room shows a button that opens it in a new tab; LifeOS never opens it by itself. https only.'),
      h('div', { class: 'row' }, h('button', { type: 'submit', class: 'btn pri', id: 'nds-save', text: 'Save nudge settings' })),
      learnedCard(c),
      L.pushUI ? L.pushUI.card(c) : h('p', { class: 'mut small', text: 'Phone alerts are not part of this copy of LifeOS. The calendar file can carry nudge reminders with an alarm instead.' }));
  }

  // What learning has found so far, and a way to start it over.
  function learnedCard(c) {
    var h = c.h, M = N(), r = M.learning(c.mainState(), nowL());
    var head = h('h3', { text: 'What LifeOS has learned' });
    if (!r.on) return h('div', { id: 'nds-learned' }, head, h('p', { class: 'mut small', id: 'nds-learn-off', text: 'Learning is off. Phone alerts keep your set times, and the lines take turns in a fixed order.' }));
    var times = r.times.length ? h('ul', { id: 'nds-times' }, r.times.map(function (t) {
      return h('li', { class: 'small', text: t.time + ': ' + t.answered + ' of ' + t.sent + (t.sent === 1 ? ' alert' : ' alerts') + ' answered' + (t.restUntil ? ', resting until ' + t.restUntil : '') + '.' });
    })) : h('p', { class: 'mut small', id: 'nds-times-none', text: 'No phone alerts in the last four weeks yet.' });
    var best = r.best.length ? h('ul', { id: 'nds-best' }, r.best.map(function (b) {
      return h('li', { class: 'small', text: '"' + b.text + '" (answered ' + b.answered + ' of ' + b.shown + ')' });
    })) : h('p', { class: 'mut small', id: 'nds-best-none', text: 'No line has been answered yet.' });
    return h('div', { id: 'nds-learned' }, head,
      h('p', { class: 'small', text: 'Phone alert times' + (r.since ? ' since ' + r.since : '') + ':' }), times,
      h('p', { class: 'small', text: 'Lines you answer most (shown here with sample words):' }), best,
      h('p', { class: 'small mut', id: 'nds-resting', text: r.resting ? r.resting + (r.resting === 1 ? ' line is' : ' lines are') + ' resting for now.' : 'No lines are resting.' }),
      h('div', { class: 'row' }, c.btn('Start learning over', function () {
        c.openDialog({ title: 'Start learning over?', yes: 'Start over',
          body: [h('p', { class: 'mut', id: 'nds-reset-what', text: 'LifeOS forgets which lines and alert times you answer, and counts again from today. Your nudges, sessions, points and settings stay.' })],
          onYes: function () {
            return c.commit(function (x) { M.resetLearning(x, c.today()); }, 'nudge settings').then(function () { return L.pushUI ? L.pushUI.refresh(c) : null; })
              .then(function () { c.setNotice('ok', 'Learning starts over from today.'); c.render(); });
          } });
      }, 'sm', { id: 'nds-learn-reset' })));
  }

  // ---- the weekly review step: today's decisions and the Park list, until each is resolved ----
  function reviewStep(c, num) {
    var h = c.h, M = N(), ms = c.mainState(), now = nowL(), ds = M.decisions(ms, now), pk = M.parked(ms, now), k = M.counts(ms, now), g = M.gameOf(ms, now.date);
    var lr = M.learning(ms, now), bt = lr.on ? lr.times.filter(function (t) { return t.sent >= 3 && t.answered > 0; })
      .sort(function (a, b) { return b.answered / b.sent - a.answered / a.sent || b.sent - a.sent || (a.time < b.time ? -1 : 1); })[0] : null;
    return h('div', { id: 'rv-nudges' }, h('h2', { text: num + '. Decisions and parked items' }),
      h('div', { class: 'card' },
        h('p', { class: 'small', id: 'rv-nd-week', text: 'This week: ' + k.sessionsWeek + (k.sessionsWeek === 1 ? ' work session, ' : ' work sessions, ') + k.minutesWeek + ' minutes.' + (g.on ? ' Streak: ' + g.streak + (g.streak === 1 ? ' week.' : ' weeks.') : '') }),
        bt ? h('p', { class: 'small', id: 'rv-nd-best', text: 'Best alert time lately: ' + bt.time + ' (' + bt.answered + ' of ' + bt.sent + ' answered).' }) : null,
        ds.length ? h('ul', { class: 'nd-decisions', id: 'rv-nd-decisions' }, ds.map(function (d, i) {
          return h('li', { class: 'nd-decision' }, h('p', null, h('strong', { text: d.name }), h('span', { class: 'small mut', text: ' ' + d.line })), h('div', { class: 'row' }, actions(c, d, 'rvd' + i)));
        })) : h('p', { class: 'mut small', id: 'rv-nd-none', text: 'Nothing waits for a decision.' }),
        pk.length ? h('div', { id: 'rv-nd-parked' }, h('h3', { text: 'Parked' }), h('ul', null, pk.map(function (p, i) {
          return h('li', { class: 'row sp' }, h('span', null, h('strong', { text: p.name }), h('span', { class: 'small mut', text: ' until ' + p.until })),
            c.btn('Bring back now', function () { run(c, function (x) { M.unpark(x, p.ref, { today: c.today() }); }, p.name + ' is back.'); }, 'sm', { id: 'rv-unpark-' + i }));
        }))) : null));
  }

  L.nudgesUI = { card: card, timerBar: timerBar, afterRender: afterRender, afterUnlock: afterUnlock, onLock: onLock, clearBadge: clearBadge, planFields: planFields, savePlan: savePlan,
    pgExtras: pgExtras, trophies: trophies, settingsCard: settingsCard, reviewStep: reviewStep, actions: actions, headOf: headOf,
    focusOpen: focusOpen, focusRoom: focusRoom, lockClock: lockClock, presence: presence, startLine: startLine };
})();
