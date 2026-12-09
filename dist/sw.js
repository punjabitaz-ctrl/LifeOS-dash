/* LifeOS service worker (v2.8.0). Built by build.mjs. It keeps only the app shell for offline use: the built page, the manifest and
   the icons. It never touches requests to other origins (the AI provider, Google), never caches a redirect, a non-200 answer or anything
   that does not carry this version's shell marker (so a Cloudflare Access sign-in page is never kept as the app), and it holds no user data. */
'use strict';
var VERSION = '2.8.0';
var PREFIX = 'lifeos-shell-';
var CACHE = PREFIX + VERSION;
var PAGE = 'lifeos';
var FILES = [{"path":"manifest.webmanifest","kind":"manifest"},{"path":"icons/icon-192.png","kind":"icon"},{"path":"icons/icon-512.png","kind":"icon"},{"path":"icons/icon-maskable-512.png","kind":"icon"}];
var BASE = new URL('./', self.location.href);
var ORIGIN = self.location.origin;
function abs(p) { return new URL(p, BASE).href; }
var KINDS = {};
KINDS[abs(PAGE)] = 'page';
KINDS[abs(PAGE + '.html')] = 'page';
FILES.forEach(function (f) { KINDS[abs(f.path)] = f.kind; });

function key(url) { var u = new URL(url); u.search = ''; u.hash = ''; return u.href; }
function contentOk(kind, ct) {
  ct = String(ct || '').toLowerCase();
  if (kind === 'page') return /^text\/html\b/.test(ct);
  if (kind === 'manifest') return /^application\/(manifest\+)?json\b/.test(ct);
  if (kind === 'icon') return /^image\/png\b/.test(ct);
  return false;
}
// True only for a plain 200 from this origin, of the right type, that carries this version's shell marker.
function proveShell(kind, res) {
  if (!res || res.status !== 200 || res.redirected || res.type !== 'basic') return Promise.resolve(false);
  if (!contentOk(kind, res.headers && res.headers.get && res.headers.get('content-type'))) return Promise.resolve(false);
  var c;
  try { c = res.clone(); } catch (e) { return Promise.resolve(false); }
  if (kind === 'icon') {
    return c.arrayBuffer().then(function (b) {
      var u = new Uint8Array(b), t = '';
      for (var i = 0; i < u.length && i < 4096; i++) t += String.fromCharCode(u[i]);
      return u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4e && u[3] === 0x47 && t.indexOf('lifeos-shell\0' + VERSION) >= 0;
    }).catch(function () { return false; });
  }
  return c.text().then(function (t) {
    if (kind === 'manifest') { try { return JSON.parse(t).lifeos_shell === VERSION; } catch (e) { return false; } }
    return t.indexOf('<meta name="lifeos-shell" content="' + VERSION + '">') >= 0;
  }).catch(function () { return false; });
}
function keep(k, kind, res) {
  return proveShell(kind, res).then(function (ok) {
    if (!ok) return false;
    return caches.open(CACHE).then(function (c) { return c.put(k, res.clone()); }).then(function () { return true; }, function () { return false; });
  });
}

self.addEventListener('install', function (e) {
  // With no older worker running there is nothing to interrupt: take over at once. An update waits for the owner's tap.
  if (!self.registration || !self.registration.active) { try { self.skipWaiting(); } catch (x) { /* ignore */ } }
  e.waitUntil(Promise.all([abs(PAGE)].concat(FILES.map(function (f) { return abs(f.path); })).map(function (k) {
    return fetch(k, { cache: 'reload', credentials: 'same-origin', redirect: 'manual' }).then(function (r) { return keep(k, KINDS[k], r); }).catch(function () { return false; });
  })));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (names) {
    return Promise.all(names.filter(function (n) { return n.indexOf(PREFIX) === 0 && n !== CACHE; }).map(function (n) { return caches.delete(n); }));
  }).then(function () { return self.clients && self.clients.claim ? self.clients.claim() : null; }));
});
self.addEventListener('message', function (e) {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});
self.addEventListener('fetch', function (e) {
  var req = e.request, u;
  if (!req || req.method !== 'GET') return;
  try { u = new URL(req.url); } catch (x) { return; }
  if (u.origin !== ORIGIN) return;               // never intercept anything off-origin
  var k = key(req.url), kind = KINDS[k];
  if (!kind) return;                             // only the shell
  e.respondWith(fetch(req).then(function (res) {
    return keep(k, kind, res).then(function () { return res; });
  }, function () {
    return caches.open(CACHE).then(function (c) { return c.match(kind === 'page' ? abs(PAGE) : k); }).then(function (hit) { return hit || Response.error(); });
  }));
});

/* v2.7.0 phone alerts. A push carries no text. The worker shows the line LifeOS saved on this device for the alert that is due (in the
   small store "lifeos-nudge", outside the vault), or a general line if none is. A tap on Start or on the alert opens the lock-free Start
   screen (or tells an open LifeOS window); Tomorrow only notes the tap. Taps wait in the store as ids, times and minutes until the next
   unlock. Nothing here reads the vault or sends anything. */
var NDB = 'lifeos-nudge', NST = 'kv', NID = /^[a-z0-9]{4,24}$/;
var ICON = (FILES.filter(function (f) { return f.kind === 'icon' && /192/.test(f.path); })[0] || {}).path;
function ndb() {
  return new Promise(function (res, rej) {
    var r = indexedDB.open(NDB, 1);
    r.onupgradeneeded = function () { if (!r.result.objectStoreNames.contains(NST)) r.result.createObjectStore(NST); };
    r.onsuccess = function () { res(r.result); };
    r.onerror = function () { rej(r.error); };
  });
}
function nget(k) {
  return ndb().then(function (d) { return new Promise(function (res) { var q = d.transaction(NST, 'readonly').objectStore(NST).get(k); q.onsuccess = function () { d.close(); res(q.result === undefined ? null : q.result); }; q.onerror = function () { d.close(); res(null); }; }); }).catch(function () { return null; });
}
function nset(k, v) {
  return ndb().then(function (d) { return new Promise(function (res) { var t = d.transaction(NST, 'readwrite'); t.objectStore(NST).put(v, k); t.oncomplete = t.onerror = t.onabort = function () { d.close(); res(); }; }); }).catch(function () {});
}
function shownEv(e, now) {
  var ev = { type: 'shown', ref: e.ref, at: now, level: e.level };
  if (typeof e.w === 'string' && e.w.length <= 20) ev.w = e.w;
  if (typeof e.slot === 'number' && e.slot % 1 === 0 && e.slot >= 0 && e.slot <= 1439) ev.slot = e.slot;
  return ev;
}
function ninbox(ev) { return nget('inbox').then(function (xs) { xs = Array.isArray(xs) ? xs : []; xs.push(ev); return nset('inbox', xs.slice(-200)); }); }
// The alert due now: the latest saved one whose time has come (in the last six hours) and that has not been shown. Older ones are
// marked shown too, so a phone that was off does not catch up with a burst.
function pickDue(box, shown, now) {
  var due = (Array.isArray(box) ? box : []).filter(function (e) { return e && typeof e.id === 'string' && NID.test(e.id) && e.at <= now + 60000 && e.at >= now - 6 * 3600000 && shown.indexOf(e.id) < 0; });
  due.sort(function (a, b) { return b.at - a.at; });
  return { e: due[0] || null, ids: due.map(function (x) { return x.id; }) };
}
self.addEventListener('push', function (ev) {
  ev.waitUntil(Promise.all([nget('outbox'), nget('shown')]).then(function (r) {
    var shown = Array.isArray(r[1]) ? r[1] : [], now = Date.now(), p = pickDue(r[0], shown, now), e = p.e;
    var title = e && typeof e.title === 'string' ? e.title.slice(0, 80) : 'LifeOS';
    var body = e && typeof e.body === 'string' ? e.body.slice(0, 160) : 'A next step is waiting in LifeOS.';
    if (e && e.step) body += '\nFirst step: ' + String(e.step).slice(0, 120);
    // A due-date alert (due: true) bundles the day's dates: no Start or Tomorrow buttons, its own tag, and a tap opens the Alerts screen.
    var dates = !!(e && e.due === true), real = !!(e && !e.test && e.ref && !dates);
    var opts = { body: body, tag: dates ? 'lifeos-dates' : 'lifeos-nudge', renotify: true, data: dates ? { id: e.id, ref: '', due: true } : { id: e ? e.id : '', ref: real ? e.ref : '' }, actions: real ? [{ action: 'start', title: 'Start ' + (e.min || 10) + ' min' }, { action: 'snooze', title: 'Tomorrow' }] : [] };
    if (ICON) opts.icon = abs(ICON);
    return nset('shown', shown.concat(p.ids).slice(-100))
      // The line and the planned time go back with it (v2.8.0), so LifeOS can learn which lines and times get answered.
      .then(function () { return real ? ninbox(shownEv(e, now)) : null; })
      .then(function () { return self.registration.showNotification(title, opts); });
  }));
});
self.addEventListener('notificationclick', function (ev) {
  var n = ev.notification, d = (n && n.data) || {}, id = typeof d.id === 'string' && NID.test(d.id) ? d.id : '', act = ev.action;
  if (n) n.close();
  if (act === 'snooze') {
    if (id && d.ref) ev.waitUntil(ninbox({ type: 'snooze', ref: d.ref, at: Date.now() }));
    return;
  }
  var go = act === 'start', dates = d.due === true;
  ev.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (cs) {
    var mine = cs.filter(function (c) { try { return new URL(c.url).origin === ORIGIN; } catch (x) { return false; } })[0];
    if (mine) { mine.postMessage(dates ? { type: 'lifeos-alerts' } : { type: 'lifeos-nudge', id: id, go: go }); return mine.focus(); }
    return self.clients.openWindow(abs(PAGE) + (dates ? '#alerts' : id ? '#nudge=' + id + (go ? '&go=1' : '') : ''));
  }));
});
