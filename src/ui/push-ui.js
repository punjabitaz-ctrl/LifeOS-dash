(function () {
  'use strict';
  // v2.7.0: phone alerts (SPEC.md "v2.7.0 addendum", Release B). While LifeOS is unlocked, the next week's alerts (at most 20, at most 3 a
  // day, never in quiet hours) are worked out on this device. Their times go to the LifeOS push Worker on this site's own address
  // (deploy/push), which sends a push with no text at each time. The lines the phone shows are kept on this device only, in a small
  // store outside the vault (IndexedDB "lifeos-nudge"), so the service worker can show them while LifeOS is locked. What the phone
  // shows follows the nudge settings: a general line at levels 1 and 2, the kind or nickname at 3, the name at 4 only if allowed.
  // Taps on an alert (Start, Tomorrow, or a timer run on the lock-free Start screen) wait in the same store and are applied, as ids,
  // dates and minutes only, the next time LifeOS is unlocked. Erase on this device removes the store and turns alerts off here.
  var L = (globalThis.LifeOS = globalThis.LifeOS || {});
  var DB = 'lifeos-nudge', STORE = 'kv', ID_RE = /^[a-z0-9]{4,24}$/, DEV_RE = /^[0-9a-f]{32}$/;
  var dev = null, perm = '', chain = Promise.resolve(), nextAt = 0, startState = null, tick = null, lastSig = null, deb = null;

  // ---- the small store (shared with sw.js) ----
  function db() {
    return new Promise(function (res, rej) {
      if (typeof indexedDB === 'undefined') { rej(new Error('NO_STORAGE')); return; }
      var r = indexedDB.open(DB, 1);
      r.onupgradeneeded = function () { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error || new Error('NO_STORAGE')); };
    });
  }
  function tx(mode, fn) {
    return db().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction(STORE, mode), s = t.objectStore(STORE), out;
        out = fn(s);
        t.oncomplete = function () { d.close(); res(out && out.result !== undefined ? out.result : out); };
        t.onerror = t.onabort = function () { d.close(); rej(t.error || new Error('NO_STORAGE')); };
      });
    });
  }
  function kvGet(k) { return tx('readonly', function (s) { return s.get(k); }).then(function (v) { return v === undefined ? null : v; }); }
  function kvSet(k, v) { return tx('readwrite', function (s) { s.put(v, k); }); }
  function kvDel(k) { return tx('readwrite', function (s) { s.delete(k); }); }
  function addInbox(ev) { return kvGet('inbox').then(function (xs) { xs = Array.isArray(xs) ? xs : []; xs.push(ev); return kvSet('inbox', xs.slice(-200)); }); }

  function supported() {
    try { return location.protocol === 'https:' && 'serviceWorker' in navigator && typeof PushManager !== 'undefined' && typeof Notification !== 'undefined'; } catch (e) { return false; }
  }
  function permission() { try { return typeof Notification === 'undefined' ? 'default' : Notification.permission; } catch (e) { return 'default'; } }
  function bytes(b64u) {
    var t = String(b64u).replace(/-/g, '+').replace(/_/g, '/'), s = atob(t + '===='.slice(0, (4 - (t.length % 4)) % 4)), out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  // Calls the push Worker on this site's own address. A redirect means Cloudflare Access wants a fresh sign-in.
  function api(method, path, body) {
    return fetch(path, { method: method, credentials: 'same-origin', redirect: 'manual', cache: 'no-store', headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) {
        if (r.type === 'opaqueredirect' || (r.status >= 300 && r.status < 400)) throw new Error('Your sign-in to the site has expired. Reload Dashboard, then try again.');
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) { var e = new Error(j && typeof j.error === 'string' ? j.error.slice(0, 200) : 'The phone alert server did not answer. Try again later.'); e.status = r.status; throw e; }
          return j;
        });
      }, function () { throw new Error('The phone alert server could not be reached. Check the connection and try again.'); });
  }
  function load() {
    perm = permission();
    return kvGet('device').then(function (d) { dev = d && DEV_RE.test(d.id) ? d : null; return kvGet('outbox'); }).then(function (box) {
      var n = Date.now(), up = (Array.isArray(box) ? box : []).filter(function (e) { return e && e.at > n; });
      nextAt = up.length ? up[0].at : 0;
    }).catch(function () { dev = null; });
  }
  function fmt(ms) { var d = new Date(ms); return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) + ' at ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); }

  // Works out the next week's alerts, saves their lines on this device and sends only their times. Quiet on failure (the next unlock
  // or nudge action tries again); returns the number scheduled.
  function refresh(c, loud) {
    chain = chain.then(function () {
      if (!dev || !L.store.isUnlocked()) return 0;
      lastSig = sigOf();
      var st = L.nudges.settingsOf(c.mainState()), box = st.phone && st.phone.on === false ? [] : L.nudges.outbox(c.mainState(), L.nudges.nowLocal());
      box = box.map(function (e, i) { return Object.assign({ id: (e.at.toString(36) + i.toString(36)).slice(0, 24) }, e); });
      // Two lines due at the same minute share one push (the phone shows the latest due line), and the server takes each time once.
      var times = box.map(function (e) { return e.at; }).filter(function (t, i, a) { return a.indexOf(t) === i; });
      return kvSet('outbox', box).then(function () { return api('POST', '/push/schedule', { id: dev.id, times: times }); })
        .then(function () { nextAt = box.length ? box[0].at : 0; return box.length; })
        .catch(function (e) {
          if (e && (e.status === 404 || e.status === 410)) { dev = null; kvDel('device').catch(function () {}); }
          try { L.ops.recordError(e); } catch (x) { /* diagnostics never block */ }
          if (loud) throw e;
          return 0;
        });
    });
    return chain;
  }
  function turnOn(c) {
    return c.act(function () {
      if (!supported()) throw new Error('This browser cannot show phone alerts. On Android, open Dashboard from Chrome and add it to the home screen.');
      return Notification.requestPermission().then(function (p) {
        perm = p;
        if (p !== 'granted') throw new Error('Alerts stay off: notifications are not allowed for this site. You can allow them in the browser settings.');
        return Promise.all([navigator.serviceWorker.ready, api('GET', '/push/key')]);
      }).then(function (r) {
        var reg = r[0], key = r[1] && r[1].key;
        if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{80,100}$/.test(key)) throw new Error('The phone alert server is not set up yet.');
        return reg.pushManager.getSubscription().then(function (old) { return old || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) }); });
      }).then(function (sub) { return api('POST', '/push/subscribe', { endpoint: sub.endpoint }); })
        .then(function (j) {
          if (!j || !DEV_RE.test(j.id)) throw new Error('The phone alert server did not answer. Try again later.');
          dev = { id: j.id };
          return kvSet('device', dev);
        })
        .then(function () { return c.commit(function (x) { L.nudges.setSettings(x, { phone: { on: true } }); }, 'phone alerts on'); })
        .then(function () { return refresh(c, true); })
        .then(function (n) { c.setNotice('ok', 'Phone alerts are on for this device. ' + (n ? n + (n === 1 ? ' alert is' : ' alerts are') + ' set for the next week.' : 'Nothing is due in the next week.')); c.render(); });
    });
  }
  // Turns alerts off on this device: the server forgets it, the browser drops the push address, and the stored lines are removed.
  function forget(callServer) {
    var id = dev && dev.id;
    dev = null; nextAt = 0;
    var p = callServer && id ? api('DELETE', '/push/device', { id: id }).catch(function () { return null; }) : Promise.resolve();
    return p.then(function () {
      try { return navigator.serviceWorker && navigator.serviceWorker.getRegistration ? navigator.serviceWorker.getRegistration().then(function (reg) { return reg && reg.pushManager ? reg.pushManager.getSubscription() : null; }).then(function (s) { return s ? s.unsubscribe() : null; }).catch(function () {}) : null; } catch (e) { return null; }
    });
  }
  function turnOff(c) {
    return c.act(function () {
      return forget(true).then(function () { return Promise.all([kvDel('device'), kvDel('outbox')]).catch(function () {}); })
        .then(function () { c.setNotice('ok', 'Phone alerts are off for this device.'); c.render(); });
    });
  }
  function test(c) {
    return c.act(function () {
      if (!dev) throw new Error('Turn phone alerts on first.');
      return kvGet('outbox').then(function (box) {
        box = (Array.isArray(box) ? box : []).filter(function (e) { return !e.test; });
        box.unshift({ id: 'test' + Date.now().toString(36).slice(-6), test: true, at: Date.now(), ref: '', level: 0, title: 'Dashboard', body: 'Phone alerts work on this device.', step: '', min: 0 });
        return kvSet('outbox', box);
      }).then(function () { return api('POST', '/push/test', { id: dev.id }); }).then(function () { c.setNotice('ok', 'Test alert sent. It should show on this device in a few seconds.'); });
    });
  }

  // The part of the nudge settings about this device.
  function card(c) {
    var h = c.h, out = [h('h3', { text: 'Phone alerts' }),
      h('p', { class: 'mut small', text: 'An alert at your nudge windows, even while Dashboard is locked, with Start and Tomorrow on it. The server gets only the times. The lines an alert shows are kept on this device, outside the encrypted vault, so the phone can show them; choose "Never the name" above to keep them general.' })];
    if (!supported()) out.push(h('p', { class: 'small', id: 'push-unsupported', text: 'This browser cannot show alerts here. On Android, open Dashboard in Chrome and add it to the home screen, then turn alerts on from there. The calendar file below can carry nudge reminders with an alarm instead.' }));
    else if (dev) out.push(h('p', { class: 'small', id: 'push-on' }, h('span', { class: 'chip ok', text: 'On for this device' }), nextAt ? ' Next alert: ' + fmt(nextAt) + '.' : ' Nothing is due in the next week.'),
      h('div', { class: 'row' }, c.btn('Send a test alert', function () { test(c); }, 'sm', { id: 'push-test' }), c.btn('Turn off on this device', function () { turnOff(c); }, 'sm', { id: 'push-off' })));
    else if (perm === 'denied') out.push(h('p', { class: 'small', id: 'push-blocked', text: 'Notifications are blocked for this site. Allow them in the browser settings for this site, then come back here.' }));
    else out.push(h('div', { class: 'row' }, c.btn('Turn on phone alerts on this device', function () { turnOn(c); }, 'pri sm', { id: 'push-on-btn' })));
    return h('div', { id: 'push-card' }, out);
  }

  function sigOf() { try { var m = L.store.getMeta(); return m.rev + '|' + m.updatedAt; } catch (e) { return null; } }
  // After unlock: apply the taps that waited on this device, carry a timer started on the lock-free screen over into LifeOS, then
  // send the new week's times.
  function afterUnlock(c) {
    stopTick(); startState = null;
    return load().then(function () { return Promise.all([kvGet('inbox'), kvGet('timer')]); }).then(function (r) {
      var evs = Array.isArray(r[0]) ? r[0] : [], t = r[1], N = L.nudges;
      var carry = t && typeof t.ref === 'string' && typeof t.at === 'number' && Number.isInteger(t.min) && !N.timerOf(c.mainState()) && t.at + t.min * 60000 + 4 * 3600000 > Date.now() ? t : null;
      if (carry) evs = evs.filter(function (e) { return !(e && e.type === 'start' && e.ref === carry.ref && e.at === carry.at); });
      if (!evs.length && !carry) return null;
      return c.commit(function (x) {
        N.ingest(x, evs, { today: c.today() });
        if (carry && N.recordOf(x, carry.ref) && !N.isPriv(carry.ref)) {
          var lv = (Array.isArray(r[0]) ? r[0] : []).slice().reverse().find(function (e) { return e && e.ref === carry.ref && Number.isInteger(e.level); });
          N.start(x, carry.ref, carry.min, { today: c.today(), at: carry.at, level: lv ? lv.level : 0, ch: 'phone' });
        }
      }, 'phone taps').then(function () { return kvDel('inbox'); });
    }).then(function () { return kvDel('timer'); }).catch(function (e) { try { L.ops.recordError(e); } catch (x) { /* diagnostics never block */ } })
      .then(function () { return refresh(c); }).then(function (n) { lastSig = sigOf(); return n; });
  }
  // After any saved change (a nudge tap, a project edited or moved), the week's alerts are worked out again a few seconds later.
  function afterRender(c) {
    if (!dev || !L.store.isUnlocked()) return;
    var sig = sigOf();
    if (sig === null || sig === lastSig) return;
    var first = lastSig === null;
    lastSig = sig;
    if (first) return;
    clearTimeout(deb);
    deb = setTimeout(function () { refresh(c); }, 3000);
    if (deb && deb.unref) deb.unref();
  }
  function onLock() { clearTimeout(deb); deb = null; lastSig = null; }
  // Erase on this device (also Start over on the lock screen, where alerts were never loaded): the server forgets this phone first.
  function onErase() {
    onLock(); stopTick(); startState = null;
    return load().then(function () { return forget(true); }).then(function () {
      dev = null; startState = null;
      return new Promise(function (res) { try { var r = indexedDB.deleteDatabase(DB); r.onsuccess = r.onerror = r.onblocked = function () { res(); }; } catch (e) { res(); } });
    });
  }

  // ---- the lock-free Start screen, opened from an alert (#nudge=<id>, with &go=1 for the Start button) ----
  // #alerts (a due-date alert) asks for the Alerts screen after unlock; it carries nothing else.
  function fromHash(hash) {
    if (String(hash || '') === '#alerts') return { alerts: true };
    var m = /^#nudge=([a-z0-9]{4,24})(&go=1)?$/.exec(String(hash || ''));
    return m ? { id: m[1], go: !!m[2] } : null;
  }
  function stopTick() { if (tick) { clearInterval(tick); tick = null; } }
  function startScreen(c, open, leave) {
    var h = c.h;
    if (!startState || startState.id !== open.id) {
      startState = { id: open.id, go: open.go, entry: undefined, timer: null };
      Promise.all([kvGet('outbox'), kvGet('timer')]).then(function (r) {
        var e = (Array.isArray(r[0]) ? r[0] : []).find(function (x) { return x && x.id === open.id; }) || null;
        startState.entry = e && !e.test && e.ref ? e : null;
        startState.timer = r[1] && startState.entry && r[1].id === open.id ? r[1] : null;
        if (startState.entry && startState.go && !startState.timer) return begin(c);
        c.render();
      }, function () { startState.entry = null; c.render(); });
    }
    var s = startState, e = s.entry, body;
    if (e === undefined) body = [h('p', { class: 'mut', text: 'Opening your next step.' })];
    else if (!e) body = [h('p', { class: 'mut', id: 'ns-gone', text: 'This alert is no longer on this device. Unlock Dashboard to see your next step.' })];
    else if (s.timer) {
      var left = Math.max(0, s.timer.at + s.timer.min * 60000 - Date.now());
      body = [h('p', { class: 'nd-line', text: e.body }), e.step ? h('p', null, h('strong', { text: 'First step: ' }), e.step) : null,
        h('p', { class: 'nd-tleft', id: 'ns-left', role: 'timer', text: left ? clock(left) + ' left' : 'Time is up. Keep going, or log it.' }),
        h('div', { class: 'row' }, c.btn('Done, log it', function () { finish(c, true); }, 'pri', { id: 'ns-done' }), c.btn('Cancel', function () { finish(c, false); }, '', { id: 'ns-cancel' }))];
      if (!tick) { tick = setInterval(function () { var el = document.getElementById('ns-left'); if (!el || !startState || !startState.timer) { stopTick(); return; } var l = Math.max(0, startState.timer.at + startState.timer.min * 60000 - Date.now()); el.textContent = l ? clock(l) + ' left' : 'Time is up. Keep going, or log it.'; }, 1000); if (tick.unref) tick.unref(); }
    } else {
      body = [h('p', { class: 'nd-line', text: e.body }), e.step ? h('p', null, h('strong', { text: 'First step: ' }), e.step) : null,
        h('div', { class: 'row' }, c.btn('Start ' + (e.min || 10) + ' minutes', function () { begin(c); }, 'pri', { id: 'ns-start' }),
          c.btn('Tomorrow', function () { addInbox({ type: 'snooze', ref: e.ref, at: Date.now(), level: e.level }).then(function () { c.setNotice('ok', 'Snoozed until tomorrow. Dashboard records it when you next unlock.'); done(leave); }); }, '', { id: 'ns-snooze' }))];
    }
    return h('div', { class: 'lockwrap', id: 'nudge-start' }, h('h1', { text: e && e.title ? e.title : 'Dashboard' }),
      h('p', { class: 'mut small', text: 'Dashboard is still locked. This screen shows only what the alert showed.' }), body,
      h('div', { class: 'row' }, c.btn('Open Dashboard', function () { done(leave); }, 'ghost', { id: 'ns-open' })));
  }
  function clock(ms) { var s = Math.round(ms / 1000), m = Math.floor(s / 60); return m + ':' + (s % 60 < 10 ? '0' : '') + (s % 60); }
  function begin(c) {
    var s = startState, e = s && s.entry;
    if (!e) return Promise.resolve();
    s.timer = { id: s.id, ref: e.ref, at: Date.now(), min: e.min || 10 };
    return Promise.all([kvSet('timer', s.timer), addInbox({ type: 'start', ref: e.ref, at: s.timer.at, level: e.level })]).catch(function () {}).then(function () { c.render(); });
  }
  function finish(c, log) {
    var s = startState, t = s && s.timer;
    stopTick();
    if (!t) return;
    var min = Math.max(1, Math.min(240, Math.round((Date.now() - t.at) / 60000)));
    s.timer = null;
    (log ? addInbox({ type: 'session', ref: t.ref, at: Date.now(), min: min }) : Promise.resolve()).then(function () { return kvDel('timer'); }).catch(function () {})
      .then(function () { c.setNotice('ok', log ? min + (min === 1 ? ' minute' : ' minutes') + ' saved on this device. Dashboard adds them when you next unlock.' : 'Timer cancelled.'); c.render(); });
  }
  function done(leave) {
    stopTick(); startState = null;
    try { history.replaceState(history.state, '', location.pathname + location.search); } catch (e) { /* the address stays */ }
    leave();
  }
  // A tap on an alert while LifeOS is open in a window: the service worker sends the entry id here instead of opening a new window.
  function listen(onOpen) {
    try {
      if (!navigator.serviceWorker || !navigator.serviceWorker.addEventListener) return;
      navigator.serviceWorker.addEventListener('message', function (ev) {
        var m = ev && ev.data;
        if (m && m.type === 'lifeos-alerts') { onOpen({ alerts: true }); return; }
        if (!m || m.type !== 'lifeos-nudge' || typeof m.id !== 'string' || !ID_RE.test(m.id)) return;
        onOpen({ id: m.id, go: m.go === true });
      });
    } catch (e) { /* no service worker here */ }
  }
  // While unlocked: the entry behind a tapped alert, so the app can start its timer or show its nudge.
  function entryOf(id) { return kvGet('outbox').then(function (box) { return (Array.isArray(box) ? box : []).find(function (x) { return x && x.id === id && !x.test && x.ref; }) || null; }); }

  L.pushUI = { card: card, refresh: refresh, afterUnlock: afterUnlock, afterRender: afterRender, onLock: onLock, onErase: onErase, fromHash: fromHash, startScreen: startScreen, listen: listen, entryOf: entryOf, supported: supported };
})();
