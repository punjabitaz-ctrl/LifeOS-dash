// v2.6.0: the Progress screen and the Overview card render from real state in a minimal stand-in DOM (no browser here). It catches a
// missing helper or a wrong field name, and checks what the owner reads: the meter, the stage, who it waits on, the filters, and a pending
// progress update shown as ticked proposals with nothing saved. The browser smoke (test/smoke-progress.mjs) covers clicks and layout.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { L, PASS, memAdapter } from './_load.mjs';
import { fastKeys, realKeys, PRIV } from './_archive.mjs';

const view = (k) => new Proxy({}, { get: (_, p) => L[k][p] });
const S = view('store'), O = view('ops'), G = view('progress'), P = view('priv');
const NOSTORE = { get: async () => { throw new Error('NO_STORAGE'); }, set: async () => { throw new Error('NO_STORAGE'); }, del: async () => { throw new Error('NO_STORAGE'); } };

// ---- a stand-in DOM: just enough for h(), add() and the screens' own calls ----
class FakeNode {
  constructor(tag) { this.tagName = tag; this.children = []; this.attrs = {}; this.own = ''; this.value = ''; this.classList = { add() {}, remove() {}, contains: () => false, toggle() {} }; this.style = {}; }
  appendChild(c) { this.children.push(c); return c; }
  append(...cs) { for (const c of cs) this.children.push(typeof c === 'string' ? new FakeText(c) : c); }
  replaceChildren(...cs) { this.children = []; this.append(...cs); }
  setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); }
  getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
  hasAttribute(k) { return k in this.attrs; }
  removeAttribute(k) { delete this.attrs[k]; }
  addEventListener() {} removeEventListener() {} focus() {} remove() {}
  querySelector() { return null; } querySelectorAll() { return []; }
  set textContent(t) { this.own = t; this.children = []; }
  get textContent() { return this.own + this.children.map((c) => c.textContent).join(''); }
  find(pred) { if (pred(this)) return this; for (const c of this.children) { const f = c.find && c.find(pred); if (f) return f; } return null; }
}
class FakeText extends FakeNode { constructor(t) { super('#text'); this.own = t; } }
const doc = {
  createElement: (t) => new FakeNode(t), createElementNS: (ns, t) => new FakeNode(t), createTextNode: (t) => new FakeText(t),
  getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, body: new FakeNode('body'), documentElement: new FakeNode('html'),
};
let UI = null;
function loadUI() {
  if (UI) return UI;
  globalThis.document = doc; globalThis.Node = FakeNode;
  globalThis.window = { addEventListener() {}, location: { hash: '', href: 'https://x/', protocol: 'https:' }, history: { pushState() {}, replaceState() {}, state: null }, matchMedia: () => ({ matches: false }), scrollTo() {}, top: null, self: null };
  globalThis.window.top = globalThis.window; globalThis.window.self = globalThis.window;
  const code = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  const tail = '  boot();\n})();';
  assert.ok(code.trimEnd().endsWith(tail.trim()), 'app.js ends with boot()');
  const at = code.lastIndexOf('  boot();');
  // app.js starts an idle check with setInterval; unref it so the test process can end.
  const realSI = globalThis.setInterval;
  globalThis.setInterval = (f, ms) => { const id = realSI(f, ms); if (id && id.unref) id.unref(); return id; };
  try {
    vm.runInThisContext(code.slice(0, at) + '  globalThis.__lifeosUI = { progressScreen: progressScreen, progressMod: progressMod, setView: function (v) { view = v; }, setUpd: function (u) { pgUpd = u; }, getUpd: function () { return pgUpd; }, setFilter: function (f, a) { pgFilter = f; pgArchived = !!a; } };\n})();');
  } finally { globalThis.setInterval = realSI; }
  UI = globalThis.__lifeosUI;
  return UI;
}
const test = (name, fn) => nodeTest(name, async (t) => { fastKeys(); O._reset(); try { return await fn(t); } finally { O._reset(); if (UI) { UI.setUpd(null); UI.setFilter('all', false); } try { P.close(); } catch (e) { /* closed */ } try { S.lock(); } catch (e) { /* locked */ } S._setAdapter(NOSTORE); realKeys(); } });
async function vault(state) { S._setAdapter(memAdapter()); S.lock(); await S.init(PASS); if (state) await S.replaceState(state); }
const d = new Date(), TODAY = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
function world() {
  const s = S.validateState(S.defaultState());
  G.add(s, { name: 'Channel tool', kind: 'app', stage: 'test', waitingOn: 'you', next: 'Run it on the PC', status: 'Built, waiting on a test', notes: 'My own note' }, TODAY);
  G.add(s, { name: 'Advisor site', kind: 'website', stage: 'launched' }, TODAY);
  G.add(s, { name: 'Lead tool', kind: 'app', stage: 'building', waitingOn: 'claude' }, TODAY);
  const old = G.add(s, { name: 'Old idea', kind: 'other' }, TODAY); G.setArchived(s, old.id, true);
  return S.validateState(s);
}
const text = (n) => n.textContent;
const all = (n, pred, out = []) => { if (pred(n)) out.push(n); for (const c of n.children || []) all(c, pred, out); return out; };
const byId = (n, id) => n.find((x) => x.id === id);

test('Progress screen: a meter per project from Idea to Launched, the stage, who it waits on, and the next step; archived ones hidden', async () => {
  const ui = loadUI(); await vault(world());
  ui.setView({ name: 'progress' });
  const out = ui.progressScreen(S.getState()), t = text(out);
  assert.match(t, /Idea, Spec, Building, Built, Your test, Fixes, Launched/);
  assert.match(t, /3 projects/); assert.match(t, /1 launched/); assert.match(t, /2 on the way/); assert.match(t, /1 waiting on you/);
  const meters = all(out, (n) => n.attrs && n.attrs.class && /\bpg-meter\b/.test(n.attrs.class));
  assert.equal(meters.length, 3);
  assert.deepEqual(meters.map((m) => m.getAttribute('data-at')), ['test', 'launched', 'building'], 'waiting on you first, then the furthest along');
  assert.equal(meters[0].getAttribute('aria-label'), 'Stage 5 of 7: Your test');
  const segs = meters[0].children.map((c) => c.getAttribute('class'));
  assert.deepEqual(segs, ['pg-seg done', 'pg-seg done', 'pg-seg done', 'pg-seg done', 'pg-seg cur', 'pg-seg', 'pg-seg']);
  assert.match(t, /Your test stage 5 of 7, since/); assert.match(t, /Waiting on you/); assert.match(t, /Next: Run it on the PC/); assert.match(t, /My own note/);
  assert.match(t, /Back to Built/); assert.match(t, /Forward to Fixes/);
  assert.ok(!/Forward to/.test(text(out.find((n) => n.attrs && n.attrs['data-stage'] === 'launched' && /pg-card/.test(n.attrs.class || '')))), 'Launched has no forward step');
  assert.ok(!t.includes('Old idea'), 'archived projects are hidden'); assert.match(t, /Archived \(1\)/);
  ui.setFilter('all', true);
  assert.match(text(ui.progressScreen(S.getState())), /Old idea/);
  ui.setFilter('website', false);
  const w = text(ui.progressScreen(S.getState())); assert.match(w, /Advisor site/); assert.ok(!w.includes('Channel tool'));
  ui.setFilter('you', false);
  const y = text(ui.progressScreen(S.getState())); assert.match(y, /Channel tool/); assert.ok(!y.includes('Lead tool'));
});

test('Progress screen when empty: the add form and the update box are open, and the meter has nothing to show', async () => {
  const ui = loadUI(); await vault(null);
  const out = ui.progressScreen(S.getState()), t = text(out);
  assert.match(t, /No projects yet\. Add one below, or read a progress update\./);
  assert.ok(byId(out, 'pga-add') && byId(out, 'pg-code') && byId(out, 'pg-read') && byId(out, 'pg-file'));
  assert.match(t, /LIFEOS-PROGRESS-1:/);
  assert.match(text(ui.progressMod(S.getState())), /No projects yet\./);
});

test('a pending progress update shows ticked proposals, what stays as it is, and Apply selected; nothing is saved by showing it', async () => {
  const ui = loadUI(); await vault(world());
  const u = G.cleanUpdate({ v: 1, on: TODAY, projects: [
    { key: 'channel-tool', name: 'Channel tool', kind: 'app', stage: 'fixes', next: 'Fix two bugs', waitingOn: 'claude' },
    { key: 'podcast-tool', name: 'Podcast tool', kind: 'app', stage: 'built' },
    { key: 'advisor-site', name: 'Advisor site', kind: 'website', stage: 'launched' },
  ] });
  const before = JSON.stringify(S.getState());
  ui.setUpd({ u, adds: { 'podcast-tool': true }, moves: {}, notes: true });
  const out = ui.progressScreen(S.getState()), plan = byId(out, 'pg-plan'), t = text(plan);
  assert.ok(plan, 'the plan card shows');
  assert.match(t, new RegExp('Progress update of ' + TODAY));
  assert.match(t, /New projects/); assert.match(t, /Podcast tool \(App, Built\)/);
  assert.match(t, /Stage moves/); assert.match(t, /Channel tool: Your test to Fixes/);
  assert.match(t, /Take the new text for 1 project \(your notes are never changed\)/);
  assert.match(t, /Channel tool: Next step becomes "Fix two bugs", was "Run it on the PC"\. Waiting on becomes claude, was you\./);
  assert.match(t, /1 project already matches\./); assert.match(t, /1 project is not in this update and stays as it is\./);
  const boxes = all(plan, (n) => n.tagName === 'input' && n.getAttribute('type') === 'checkbox');
  assert.equal(boxes.length, 3);
  assert.ok(boxes.every((b) => b.checked === true || b.getAttribute('checked') !== null), 'every proposal starts ticked');
  assert.equal(text(byId(plan, 'pg-apply')), 'Apply selected'); assert.ok(byId(plan, 'pg-discard'));
  assert.equal(JSON.stringify(S.getState()), before, 'showing the update saved nothing');
  // an update that changes nothing offers Mark as checked
  ui.setUpd({ u: G.cleanUpdate({ v: 1, on: TODAY, projects: [{ key: 'advisor-site', name: 'Advisor site', kind: 'website', stage: 'launched' }] }), adds: {}, moves: {}, notes: true });
  const same = byId(ui.progressScreen(S.getState()), 'pg-plan');
  assert.match(text(same), /Everything already matches this update\./); assert.equal(text(byId(same, 'pg-apply')), 'Mark as checked');
});

test('Overview card: waiting on you first with a small meter each, the launched count, and six at most', async () => {
  const ui = loadUI(); const s = world();
  for (let i = 0; i < 6; i++) G.add(s, { name: 'Extra ' + i, kind: 'website', stage: 'spec' }, TODAY);
  await vault(S.validateState(s));
  const out = ui.progressMod(S.getState()), t = text(out);
  assert.equal(out.id, 'ov-progress');
  assert.match(t, /Project progress/); assert.match(t, /1 of 9 launched, 1 waiting on you\./);
  const rows = all(out, (n) => n.tagName === 'li');
  assert.equal(rows.length, 6);
  assert.match(text(rows[0]), /Channel tool Your test, waiting on you/);
  assert.ok(all(out, (n) => /pg-meter sm/.test((n.attrs && n.attrs.class) || '')).length === 6);
  assert.equal(text(byId(out, 'ov-progress-open')), 'See all 9');
});

test('a private project shows a lock marker on the Progress screen and on the Overview card, and stays hidden when the vault is closed', async () => {
  const ui = loadUI(); await vault(world());
  await P.setUp(PRIV);
  await P.moveIn('progress', S.getState().progress.find((x) => x.name === 'Lead tool').id);
  P.close();
  const out = ui.progressScreen(S.getState()), t = text(out);
  assert.ok(!t.includes('Lead tool'));
  assert.match(t, /2 projects/);
  const mark = (n) => all(n, (x) => x.attrs && x.attrs.class === 'lockmark' && x.attrs['aria-label'] === 'Some private items are hidden').length;
  assert.equal(mark(out), 1); assert.equal(mark(ui.progressMod(S.getState())), 1);
});

test('audit fixes: the Archived view never gets stuck, hidden private projects are named up front, and the notices read right', async () => {
  const ui = loadUI(); await vault(world());
  const s0 = S.getState(), old = s0.progress.find((x) => x.archived);
  await S.commit((x) => { G.setArchived(x, old.id, false); });
  ui.setFilter('all', true);
  const t1 = text(ui.progressScreen(S.getState()));
  assert.match(t1, /Channel tool/); assert.doesNotMatch(t1, /Nothing to show with this filter/);
  ui.setFilter('all', false);
  // every project private and the vault closed: the screen and the card say so before an update is read
  await P.setUp(PRIV);
  for (const x of S.getState().progress.slice()) await P.moveIn('progress', x.id);
  P.close();
  const out = ui.progressScreen(S.getState()), t2 = text(out);
  assert.ok(byId(out, 'pg-hidden')); assert.match(t2, /Your projects are in the private vault\. Open it to see them\./);
  assert.match(text(ui.progressMod(S.getState())), /Your projects are in the private vault\./);
  const app = readFileSync(new URL('../src/ui/app.js', import.meta.url), 'utf8');
  assert.match(app, /var was = !!x\.archived;[\s\S]{0,300}setNotice\('ok', was \? 'Project shown again\.' : 'Project archived\.'\)/, 'the notice uses the state before the change');
  assert.match(app, /var p = P\.plan\(st\(\), u, today\(\)\), on = !p\.older;/, 'an older update starts with nothing ticked');
  assert.doesNotMatch(app, /id: 'pg-code', rows: '3', maxlength/, 'a long paste is never cut silently');
});
