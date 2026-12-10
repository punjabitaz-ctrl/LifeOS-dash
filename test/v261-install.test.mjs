// v2.6.1: install as an app on Android (owner request, 8 Dec 2026: "make it full screen and make it an installable app"). The page keeps
// Chrome's install offer and shows its own Install app button (lock screen while offered, Settings always on https); the manifest link
// and the listeners are added as the script loads on https only; the installed app never reloads on a pull down. The browser does the rest.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { L } from './_load.mjs';
import { buildAll } from '../build.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const src = (f) => readFileSync(join(ROOT, f), 'utf8');
const P = new Proxy({}, { get: (_, p) => L.pwa[p] });
const test = (name, fn) => nodeTest(name, async (t) => { P._reset(); try { return await fn(t); } finally { P._reset(); } });
const all = buildAll(ROOT);

function fakeWin(opts = {}) {
  const ls = {};
  return {
    ls, addEventListener(t, f) { (ls[t] = ls[t] || []).push(f); },
    fire(t, e) { (ls[t] || []).forEach((f) => f(e)); },
    matchMedia: (q) => ({ matches: (opts.modes || []).some((m) => q.includes(m)) }),
    navigator: opts.navigator || {}, location: { protocol: opts.protocol || 'https:' }
  };
}
function offer(outcome, opts = {}) {
  const e = { prevented: 0, prompts: 0, preventDefault() { this.prevented++; }, prompt() { this.prompts++; if (opts.fail) return Promise.reject(new Error('no')); return Promise.resolve(); }, userChoice: Promise.resolve({ outcome }) };
  return e;
}

test('install offer: kept (no browser banner), shown once by Install app, and the state follows it', async () => {
  const w = fakeWin(); let calls = 0; P.onInstallChange(() => { calls++; });
  assert.equal(P.watchInstall(w), true); assert.equal(P.watchInstall(w), false, 'listens once per window');
  assert.equal(P.state(w), 'menu', 'no offer yet: install from the browser menu');
  assert.equal(await P.install(), 'menu', 'no offer: nothing to show');
  const e = offer('accepted'); w.fire('beforeinstallprompt', e);
  assert.equal(e.prevented, 1, 'the browser banner is replaced by the app button'); assert.equal(P.state(w), 'ready'); assert.equal(calls, 1);
  assert.equal(await P.install(), 'accepted'); assert.equal(e.prompts, 1, 'the browser dialog is shown once');
  assert.equal(P.state(w), 'installed'); assert.equal(await P.install(), 'menu', 'an offer is used once');
  w.fire('appinstalled', {}); assert.equal(P.state(w), 'installed'); assert.ok(calls >= 3);
});
test('install offer: a dismissed or failed dialog leaves the menu route; an event with no prompt is ignored', async () => {
  const w = fakeWin(); P.watchInstall(w);
  w.fire('beforeinstallprompt', { preventDefault() {} }); assert.equal(P.state(w), 'menu');
  w.fire('beforeinstallprompt', offer('dismissed')); assert.equal(P.state(w), 'ready');
  assert.equal(await P.install(), 'dismissed'); assert.equal(P.state(w), 'menu');
  w.fire('beforeinstallprompt', offer('accepted', { fail: true })); assert.equal(await P.install(), 'dismissed'); assert.equal(P.state(w), 'menu');
  w.fire('beforeinstallprompt', offer('accepted')); assert.equal(P.state(w), 'ready', 'Chrome may offer again later');
});
test('install state: running as the installed app (standalone, fullscreen or iPhone home screen) wins over everything', () => {
  for (const o of [{ modes: ['standalone'] }, { modes: ['fullscreen'] }, { navigator: { standalone: true } }]) assert.equal(P.state(fakeWin(o)), 'app');
  assert.equal(P.isApp({}), false); assert.equal(P.isApp({ matchMedia() { throw new Error('x'); } }), false);
  assert.equal(P.watchInstall(null), false); assert.equal(P.watchInstall({}), false);
});

function loadPwa(protocol) {
  const links = [], w = fakeWin({ protocol });
  const doc = { head: { appendChild: (l) => links.push(l) }, querySelector: () => null, createElement: () => ({ attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } }) };
  w.document = doc;
  const ctx = vm.createContext({ globalThis: null, window: w, Promise });
  ctx.globalThis = ctx; ctx.LifeOS = {};
  vm.runInContext(src('src/ui/pwa.js'), ctx);
  return { links, w, P: ctx.LifeOS.pwa };
}
test('as the script loads: https links the manifest with credentials and listens for the offer; file and http get neither (SEC-98)', () => {
  const h = loadPwa('https:');
  assert.deepEqual(h.links.map((l) => l.attrs), [{ rel: 'manifest', href: 'manifest.webmanifest', crossorigin: 'use-credentials' }]);
  assert.ok(h.w.ls.beforeinstallprompt && h.w.ls.appinstalled, 'listening before the app draws anything');
  h.w.fire('beforeinstallprompt', offer('accepted')); assert.equal(h.P.state(h.w), 'ready');
  for (const proto of ['file:', 'http:']) { const x = loadPwa(proto); assert.equal(x.links.length, 0); assert.deepEqual(x.w.ls, {}); }
});

// ---- the cards, in a minimal stand-in DOM (as in test/v260-reset.test.mjs) ----
class FakeNode {
  constructor(tag) { this.tagName = tag; this.children = []; this.attrs = {}; this.own = ''; this.value = ''; this.classList = { add() {}, remove() {}, contains: () => false, toggle() {} }; this.style = {}; this.listeners = {}; }
  appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
  replaceChild(n, o) { const i = this.children.indexOf(o); this.children[i] = n; n.parentNode = this; return o; }
  append(...cs) { for (const c of cs) this.appendChild(typeof c === 'string' ? new FakeText(c) : c); }
  replaceChildren(...cs) { this.children = []; this.append(...cs); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener(t, f) { this.listeners[t] = f; } removeEventListener() {} focus() {} remove() {}
  querySelector() { return null; } querySelectorAll() { return []; }
  set textContent(t) { this.own = t; this.children = []; }
  get textContent() { return this.own + this.children.map((c) => c.textContent).join(''); }
  find(pred) { if (pred(this)) return this; for (const c of this.children) { const f = c.find && c.find(pred); if (f) return f; } return null; }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.own = t; } }
let UI = null, WIN = null, ROOTEL = null;
function loadUI() {
  if (UI) return UI;
  ROOTEL = new FakeNode('div');
  const doc = {
    createElement: (t) => new FakeNode(t), createElementNS: (ns, t) => new FakeNode(t), createTextNode: (t) => new FakeText(t),
    getElementById: (id) => ROOTEL.find((n) => n.id === id), querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, body: new FakeNode('body'), documentElement: new FakeNode('html'),
  };
  globalThis.document = doc; globalThis.Node = FakeNode;
  WIN = Object.assign(fakeWin(), { location: { hash: '', href: 'https://x/', protocol: 'https:' }, history: { pushState() {}, replaceState() {}, state: null }, scrollTo() {}, top: null, self: null });
  WIN.top = WIN; WIN.self = WIN; globalThis.window = WIN;
  const code = src('src/ui/app.js');
  const at = code.lastIndexOf('  boot();');
  const realSI = globalThis.setInterval;
  globalThis.setInterval = (f, ms) => { const id = realSI(f, ms); if (id && id.unref) id.unref(); return id; };
  try {
    vm.runInThisContext(code.slice(0, at) + '  globalThis.__lifeosInstallUI = { lockScreen: lockScreen, installCard: installCard, repaint: repaintInstall, setExists: function (b) { vaultExists = b; } };\n})();');
  } finally { globalThis.setInterval = realSI; }
  UI = globalThis.__lifeosInstallUI;
  return UI;
}
const byId = (root, id) => root.find((n) => n.id === id);

test('lock screen: the Install as an app card shows only while the browser offers the install, and its button opens that offer', async () => {
  const U = loadUI(); P.watchInstall(WIN); U.setExists(true);
  let card = byId(U.lockScreen(), 'install-lock');
  assert.ok(card && card.hasAttribute('hidden') && !card.children.length, 'no offer: an empty hidden place holder');
  const e = offer('accepted'); WIN.fire('beforeinstallprompt', e);
  const lock = U.lockScreen(); card = byId(lock, 'install-lock');
  assert.ok(!card.hasAttribute('hidden')); assert.match(card.textContent, /Install as an app/); assert.match(card.textContent, /full screen, with no address bar/);
  const b = byId(card, 'install-lock-btn'); assert.equal(b.textContent, 'Install app');
  b.listeners.click(); await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
  assert.equal(e.prompts, 1); assert.equal(P.state(WIN), 'installed');
  assert.ok(byId(U.lockScreen(), 'install-lock').hasAttribute('hidden'), 'after the install the lock card goes away');
});
test('Settings card: says where things stand in each state; a state change redraws only the cards, in place', () => {
  const U = loadUI(); P.watchInstall(WIN);
  assert.match(U.installCard('settings').textContent, /three-dot menu, then Add to home screen, then Install/);
  WIN.fire('beforeinstallprompt', offer('accepted'));
  ROOTEL.replaceChildren(U.installCard('settings'));
  const pass = new FakeNode('input'); ROOTEL.appendChild(pass); pass.value = 'typed so far';
  WIN.fire('appinstalled', {}); U.repaint();
  assert.match(byId(ROOTEL, 'install-settings').textContent, /Installed\. Open Dashboard from your home screen/);
  assert.equal(ROOTEL.children[1], pass, 'the rest of the screen is untouched'); assert.equal(pass.value, 'typed so far');
  const app = Object.assign(fakeWin({ modes: ['standalone'] }), { location: WIN.location });
  const keep = globalThis.window; globalThis.window = app;
  try { assert.match(U.installCard('settings').textContent, /open as an installed app/); } finally { globalThis.window = keep; }
  const fileWin = keep.location; keep.location = { protocol: 'file:' };
  try { assert.ok(U.installCard('settings').hasAttribute('hidden'), 'the file copy cannot be installed'); } finally { keep.location = fileWin; }
});

test('wiring: boot listens before it registers; Settings and the lock screen carry the card; manifest and display unchanged', () => {
  const app = src('src/ui/app.js');
  assert.ok(app.indexOf('L.pwa.onInstallChange(repaintInstall)') > 0 && app.indexOf('L.pwa.onInstallChange(repaintInstall)') < app.indexOf('L.pwa.register({'));
  assert.match(app, /put\('start', installCard\('settings'\)\);/); assert.match(app, /updateBanner\(\), installCard\('lock'\)/);
  const m = JSON.parse(all.manifest);
  assert.equal(m.display, 'standalone'); assert.equal(m.start_url, './lifeos'); assert.equal(m.scope, './');
  for (const f of ['src/ui/pwa.js', 'src/ui/app.js', 'docs/CHANGELOG.md']) assert.ok(!/—/.test(src(f)), f);
});
test('installed app: no pull-down reload (it would lock Dashboard) and no tap flash; a plain shortcut also opens without the address bar', () => {
  assert.ok(all.html.includes('@media (display-mode:standalone),(display-mode:fullscreen){html,body{overscroll-behavior-y:none}body{-webkit-tap-highlight-color:transparent}}'));
  const head = all.html.slice(0, all.html.indexOf('<style>'));
  assert.ok(head.includes('<meta name="mobile-web-app-capable" content="yes">'));
  assert.ok(!/<link rel="manifest"/.test(head), 'the manifest link is still added on https only, by the script (SEC-98)');
});
test('SEC-156: the page policy lets Chrome load the same-origin manifest icons (img-src data: and self, nothing else)', () => {
  const img = all.csp.split('; ').find((d) => d.startsWith('img-src'));
  assert.equal(img, "img-src data: 'self'");
  assert.ok(all.headers.includes("img-src data: 'self'"), 'the header policy matches the page');
  for (const i of JSON.parse(all.manifest).icons) assert.ok(!/^[a-z]+:|^\/\//i.test(i.src), i.src + ' is same-origin');
});
