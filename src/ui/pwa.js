(function () {
  'use strict';
  // v1.4.0 B8: install as an app and keep the shell for offline use. Registers the service worker only on https origins; the file:// copy
  // and plain http never register one. A new version waits for the owner's tap: nothing here reloads the page by itself.
  var L = globalThis.LifeOS;
  function eligible(loc, nav) { return !!(loc && loc.protocol === 'https:' && nav && nav.serviceWorker && typeof nav.serviceWorker.register === 'function'); }
  // SEC-98: the browser fetches a manifest without cookies unless crossorigin="use-credentials", even from the same origin; behind the
  // Cloudflare Access sign-in that request would be sent to the sign-in page. (The iPhone home-screen icon is a data: link in the page.)
  function addLinks(doc) {
    [['manifest', 'manifest.webmanifest', 'use-credentials']].forEach(function (x) {
      if (doc.querySelector('link[rel="' + x[0] + '"]')) return;
      var l = doc.createElement('link'); l.setAttribute('rel', x[0]); l.setAttribute('href', x[1]);
      if (x[2]) l.setAttribute('crossorigin', x[2]);
      doc.head.appendChild(l);
    });
  }
  // env: { loc, navigator, document, onUpdate(apply) }. onUpdate runs when a newer version is installed and waiting; apply() asks it to
  // take over and reloads the page once it has. Resolves { registered:boolean }.
  function register(env) {
    var nav = env.navigator;
    if (!eligible(env.loc, nav)) return Promise.resolve({ registered: false });
    var asked = false;
    try { addLinks(env.document); } catch (e) { /* the manifest link is optional */ }
    nav.serviceWorker.addEventListener('controllerchange', function () { if (asked) env.loc.reload(); });
    return nav.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' }).then(function (reg) {
      function ready() {
        env.onUpdate(function () {
          asked = true;
          if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' }); else env.loc.reload();
        });
      }
      function watch(w) { if (!w) return; w.addEventListener('statechange', function () { if (w.state === 'installed' && nav.serviceWorker.controller) ready(); }); }
      if (reg.waiting && nav.serviceWorker.controller) ready();
      reg.addEventListener('updatefound', function () { watch(reg.installing); });
      return { registered: true, reg: reg };
    }, function () { return { registered: false }; });
  }

  // v2.6.1: install as a real app. Chrome on Android installs LifeOS as an app (it opens from the home screen with no address bar) when
  // it offers its install prompt; the page keeps that offer and shows its own Install button instead of waiting for the browser's banner.
  // Nothing is installed without the owner's tap and the browser's own dialog. state():
  //    'app'       this page is running as the installed app (standalone or fullscreen)
  //   'installed' installed from this tab just now; open it from the home screen
  //   'ready'     the browser offers to install; install() shows its dialog
  //   'menu'      no offer (not offered yet, dismissed, or not supported): install from the browser menu
  var offer = null, justInstalled = false, subs = [], watched = [];
  function changed() { subs.slice().forEach(function (f) { try { f(); } catch (e) { /* a listener never breaks another */ } }); }
  function isApp(win) {
    try {
      var mm = function (q) { return !!(win.matchMedia && win.matchMedia(q).matches); };
      return mm('(display-mode: standalone)') || mm('(display-mode: fullscreen)') || !!(win.navigator && win.navigator.standalone === true);
    } catch (e) { return false; }
  }
  // Attaches once per window. The offer can come before the app has drawn anything, so this runs as the script loads.
  function watchInstall(win) {
    if (!win || typeof win.addEventListener !== 'function' || watched.indexOf(win) >= 0) return false;
    watched.push(win);
    win.addEventListener('beforeinstallprompt', function (e) {
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      if (!e || typeof e.prompt !== 'function') return;
      offer = e; justInstalled = false; changed();
    });
    win.addEventListener('appinstalled', function () { offer = null; justInstalled = true; changed(); });
    return true;
  }
  function state(win) { return isApp(win) ? 'app' : justInstalled ? 'installed' : offer ? 'ready' : 'menu'; }
  // Shows the browser's own install dialog. Resolves 'accepted', 'dismissed' or 'menu' (no offer to show). An offer is used once.
  function install() {
    var o = offer;
    if (!o) return Promise.resolve('menu');
    offer = null;
    return Promise.resolve().then(function () { return o.prompt(); }).then(function () { return o.userChoice; }).then(function (c) {
      var ok = !!(c && c.outcome === 'accepted');
      if (ok) justInstalled = true;
      changed();
      return ok ? 'accepted' : 'dismissed';
    }, function () { changed(); return 'dismissed'; });
  }
  function onInstallChange(f) { if (typeof f === 'function') subs.push(f); }
  function _reset() { offer = null; justInstalled = false; subs = []; watched = []; }

  L.pwa = { eligible: eligible, register: register, addLinks: addLinks, watchInstall: watchInstall, state: state, install: install, onInstallChange: onInstallChange, isApp: isApp, _reset: _reset };
  // On the https copy, link the manifest and listen for the install offer as soon as the script runs, so Chrome sees an installable app
  // before the vault is even unlocked. The file:// copy and plain http get neither (SEC-98).
  try {
    if (typeof window !== 'undefined' && window.location && window.location.protocol === 'https:' && window.document && window.document.head) {
      addLinks(window.document);
      watchInstall(window);
    }
  } catch (e) { /* the page still works as a tab */ }
})();
