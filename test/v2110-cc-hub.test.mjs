// v2.11.0: the Pardesi Connections and Thinkers Dilemma command centers feed Dashboard (github.com/punjabitaz-ctrl/command-centers).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { L, memAdapter, PASS } from './_load.mjs';

const HF = globalThis.HubFeed;
const TOKEN = 'ya29.SECRETTOKENVALUE_1234567890abcdef';
const CODE = 'ABCD-EFGH-JKLM-NPQR-STUV-WXYZ';
const TODAY = '2026-12-11';
const src = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

function drive() {
  const d = { files: new Map(), calls: [] };
  const res = (status, body) => ({ status, ok: status >= 200 && status < 300, headers: { get: () => null }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  d.fetch = async (url, o) => {
    d.calls.push({ url, method: o.method });
    const u = new URL(url);
    if (o.method !== 'GET') return res(500, 'no writes expected');
    if (u.pathname === '/drive/v3/files') {
      const name = /name='([^']+)'/.exec(u.searchParams.get('q'))[1];
      return res(200, { files: [...d.files.entries()].filter(([, f]) => f.name === name).map(([id, f]) => ({ id, size: String(f.text.length) })) });
    }
    const m = /^\/drive\/v3\/files\/([A-Za-z0-9_-]+)$/.exec(u.pathname);
    if (m && u.searchParams.get('alt') === 'media') { const f = d.files.get(m[1]); return f ? res(200, f.text) : res(404, ''); }
    return res(500, 'x');
  };
  d.put = async (source, data, code) => {
    const text = await HF.seal(source, '1.1.0', data, code || CODE);
    d.files.set('feed' + source + '0001', { name: 'hub-feed-' + source + '.json', text });
    return text;
  };
  return d;
}
async function setup(code) {
  L.store._setAdapter(memAdapter());
  L.store.lock();
  L.hub.clear();
  await L.store.init(PASS);
  if (code !== undefined) await L.store.commit((s) => { s.settings.hub = { code }; });
  const d = drive();
  L.sync._setFetch(d.fetch);
  L.sync._setToken(TOKEN, 3600);
  return d;
}
const PARDESI = {
  board: 'Pardesi Connections', areas: ['Guests', 'Episodes', 'Editing', 'Publishing', 'Promotion', 'Engine'],
  tasks: [
    { id: 'p1', title: 'Ep 0 publish', type: 'Task', status: 'todo', due: '2026-12-15', area: 'Publishing', updated: '2026-12-10', notes: 'private' },
    { id: 'p2', title: 'Guest G-03 intake', type: 'Task', status: 'blocked', due: '2026-12-08', area: 'Guests', updated: '2026-12-09' },
    { id: 'p3', title: 'Engine PC test', type: 'Open item', status: 'doing', area: 'Engine', updated: '2026-12-05' },
    { id: 'p4', title: 'Trailer cut', type: 'Task', status: 'done', due: '2026-12-01', area: 'Editing', updated: '2026-12-07' },
    { id: 'p5', title: 'Old done', type: 'Task', status: 'done', area: 'Editing', updated: '2026-11-01' },
    { id: 'p6', title: 'Loose end', type: 'Task', status: 'todo', due: '2026-12-18' },
  ],
};

test('the shared feed file knows the two command centers', () => {
  assert.ok(HF.SOURCES.includes('pardesi') && HF.SOURCES.includes('thinkers'));
  assert.equal(HF.fileName('thinkers'), 'hub-feed-thinkers.json');
  assert.deepEqual(L.hub.APPS.map((a) => a.id), ['live', 'work', 'ppl', 'pardesi', 'thinkers']);
});

test('refresh reads both command center feeds and keeps only known fields', async () => {
  const d = await setup(CODE);
  await d.put('pardesi', PARDESI);
  await d.put('thinkers', { board: 'Thinkers Dilemma', areas: ['Article', 'Podcast', 'Clips', 'Admin'], tasks: [{ id: 't1', title: 'P-02 article', type: 'Task', status: 'todo', due: '2027-01-05', area: 'Article' }] });
  assert.equal(await L.hub.refresh(true), true);
  const p = L.hub.feed('pardesi');
  assert.equal(p.appVersion, '1.1.0');
  assert.equal(p.data.board, 'Pardesi Connections');
  assert.equal(p.data.tasks.length, 6);
  assert.ok(!JSON.stringify(p.data).includes('private'), 'unknown fields such as notes are dropped');
  assert.equal(L.hub.feed('thinkers').data.tasks[0].title, 'P-02 article');
  assert.ok(d.calls.every((c) => c.method === 'GET'), 'Dashboard never writes to Drive');
  assert.ok(!JSON.stringify(L.store.getState()).includes('Ep 0 publish'), 'nothing from a feed goes into the vault');
});

test('a board file relabelled as the other board does not open', async () => {
  const d = await setup(CODE);
  const text = await HF.seal('thinkers', '1.1.0', PARDESI, CODE);
  d.files.set('feedpardesi0001', { name: 'hub-feed-pardesi.json', text });
  await L.hub.refresh(true);
  assert.equal(L.hub.feed('pardesi'), null);
  assert.equal(L.hub.status('pardesi').state, 'invalid');
});

test('cleanCC: statuses, types, real dates, text caps, duplicate ids, list caps', () => {
  const c = L.hub.cleanCC({
    board: 'B'.repeat(200), areas: ['Guests', 7, '', 'x'.repeat(100)],
    tasks: [
      { id: 'a', title: '‮evil‬ ' + 'y'.repeat(300), type: 'Hacked', status: 'todo', due: '2026-02-30', area: 'Guests', updated: 'yesterday' },
      { id: 'a', title: 'dup', status: 'todo' },
      { id: 'b', status: 'lost' },
      { status: 'todo' },
      null,
    ].concat(Array.from({ length: 1200 }, (_, i) => ({ id: 'n' + i, title: 'T', status: 'done' }))),
  });
  assert.equal(c.board.length, 80);
  assert.deepEqual(c.areas, ['Guests', 'x'.repeat(60)]);
  const a = c.tasks[0];
  assert.equal(a.title.length, 160); assert.ok(!a.title.includes('‮'));
  assert.equal(a.type, 'Task'); assert.equal(a.due, null); assert.equal(a.updated, null);
  assert.equal(c.tasks.filter((x) => x.id === 'a').length, 1);
  assert.ok(c.tasks.length <= 1000);
});

test('ccCounts: open, overdue, due in 7 days, blocked, done this week, open by area', () => {
  const k = L.hub.ccCounts(L.hub.cleanCC(PARDESI), TODAY);
  assert.equal(k.open, 4);
  assert.deepEqual(k.overdue.map((x) => x.id), ['p2']);
  assert.deepEqual(k.dueSoon.map((x) => x.id), ['p1', 'p6']);
  assert.deepEqual(k.blocked.map((x) => x.id), ['p2']);
  assert.equal(k.doneWeek, 1);
  assert.deepEqual(k.byArea, [{ area: 'Guests', open: 1 }, { area: 'Publishing', open: 1 }, { area: 'Engine', open: 1 }, { area: 'No area', open: 1 }]);
});

// The Podcasts card, drawn with a tiny stand-in for the app's helpers.
function ctx() {
  const h = (tag, attrs, ...kids) => ({ tag, attrs: attrs || {}, kids: kids.flat(Infinity).filter((k) => k !== null && k !== undefined) });
  const text = (n) => (n == null ? '' : typeof n === 'string' ? n : (n.attrs && n.attrs.text ? n.attrs.text : '') + (n.kids || []).map(text).join(' '));
  return { c: { h, stat: (l, v, id, cls) => h('div', { class: 'stat' + (cls ? ' ' + cls : ''), id }, h('span', { text: l }), h('span', { text: v })), chipEl: (t) => h('span', { text: t }), btn: () => null }, text };
}
test('Podcasts shows From Pardesi Connections and From Thinkers Dilemma; read only, nothing when there is no hub code', async () => {
  globalThis.document = globalThis.document || { activeElement: null };
  await import('../src/ui/hub-ui.js');
  const d = await setup(CODE);
  await d.put('pardesi', PARDESI);
  await L.hub.refresh(true);
  const { c, text } = ctx();
  const s = L.store.getState();
  const card = L.hubUI.pardesiCard(c, s, TODAY);
  const t = text(card);
  assert.equal(card.attrs.id, 'pc-from-pardesi');
  assert.match(t, /From Pardesi Connections/);
  assert.match(t, /Read only/);
  assert.match(t, /Open 4/); assert.match(t, /Overdue 1/); assert.match(t, /Blocked 1/);
  assert.match(t, /Guest G-03 intake\s+Blocked, due 2026-12-08, Guests/);
  assert.match(t, /Open by area: Guests 1, Publishing 1, Engine 1, No area 1\./);
  const th = text(L.hubUI.thinkersCard(c, s, TODAY));
  assert.match(th, /No feed yet\. On the Thinkers Dilemma command center, press Dashboard feed/);
  await setup('');
  assert.equal(L.hubUI.pardesiCard(c, L.store.getState(), TODAY), null);
});

test('the Podcasts screen draws both cards, and the build includes them', () => {
  assert.ok(src('src/ui/app.js').includes("hubCard('pardesiCard', s, t), hubCard('thinkersCard', s, t)"));
  const html = src('dist/lifeos.html');
  assert.ok(html.includes("'pardesi', 'thinkers'") && html.includes('pardesiCard'));
});
