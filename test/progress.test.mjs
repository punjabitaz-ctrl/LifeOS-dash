// v2.6.0 (SPEC.md "v2.6.0 addendum: Project progress"): every app, website and other project the owner tracks sits on one of seven stages,
// from Idea to Launched, with a meter on the Progress screen and an Overview panel. A progress update (a short code or a .json file) is only a
// proposal: plan() lists what it would change and apply() writes only what the owner ticked. Schema 26 with clean migrations and a downgrade guard.
import nodeTest from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { L, PASS, memAdapter } from './_load.mjs';
import { fastKeys, realKeys, clone, PRIV } from './_archive.mjs';
import { buildAdversarial, ADV_MARK } from './_adversarial.mjs';

const view = (k) => new Proxy({}, { get: (_, p) => L[k][p] });
const S = view('store'), O = view('ops'), G = view('progress'), P = view('priv'), Q = view('search'), Ov = view('overview'), Lay = view('layout'), N = view('nav');
const NOSTORE = { get: async () => { throw new Error('NO_STORAGE'); }, set: async () => { throw new Error('NO_STORAGE'); }, del: async () => { throw new Error('NO_STORAGE'); } };
const test = (name, fn) => nodeTest(name, async (t) => { fastKeys(); O._reset(); try { return await fn(t); } finally { O._reset(); try { P.close(); } catch (e) { /* closed */ } try { S.lock(); } catch (e) { /* locked */ } S._setAdapter(NOSTORE); realKeys(); } });
const DAY = '2026-12-04';
const src = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
async function vault(state) { const ad = memAdapter(); S._setAdapter(ad); S.lock(); await S.init(PASS); if (state) await S.replaceState(state); return ad; }
const fresh = () => S.validateState(clone(S.defaultState()));
// A state with three projects: an app in Your test waiting on the owner, a website being built and an archived idea.
function world() {
  const s = fresh();
  G.add(s, { name: 'Channel tool', kind: 'app', stage: 'test', waitingOn: 'you', next: 'Run it on the PC', status: 'Built, waiting on a test' }, '2026-11-27');
  G.add(s, { name: 'Advisor site', kind: 'website', stage: 'building' }, '2026-11-20');
  const old = G.add(s, { name: 'Old idea', kind: 'other' }, '2026-10-01');
  G.setArchived(s, old.id, true);
  return S.validateState(s);
}
const byName = (s, n) => s.progress.find((x) => x.name === n);
const upd = (projects, on) => ({ v: 1, on: on || DAY, projects });

// ---------------------------------------------------------------- schema
test('schema 26: the default state has no projects and empty update choices; every older schema migrates to that', () => {
  assert.equal(S.SCHEMA, 28);
  assert.deepEqual(S.defaultState().progress, []);
  assert.deepEqual(S.defaultState().settings.progress, { declined: [], updateOn: '', appliedOn: '' });
  for (let n = 1; n <= 25; n++) {
    const o = clone(S.defaultState()); o.schema = n; delete o.progress; delete o.settings.progress;
    const v = S.validateState(o);
    assert.equal(v.schema, 28, 'schema ' + n); assert.deepEqual(v.progress, []); assert.deepEqual(v.settings.progress, G.defaultSettings());
  }
  // a copy that says it is schema 25 cannot carry projects in progress: they are dropped like any field a later schema added
  const o = clone(world()); o.schema = 25; o.settings.progress = { declined: ['x'], updateOn: DAY, appliedOn: DAY };
  const v = S.validateState(o);
  assert.deepEqual(v.progress, []); assert.deepEqual(v.settings.progress, G.defaultSettings());
  const newer = clone(S.defaultState()); newer.schema = 29;
  assert.throws(() => S.validateState(newer), /schema/);
});

test('downgrade guard: an older copy never silently replaces a vault with projects in progress or skipped update projects', () => {
  const cur = world(), older = Object.assign(clone(S.defaultState()), { sourceSchema: 25 });
  assert.deepEqual(S.droppedData(fresh(), older), [], 'an empty Progress screen loses nothing');
  assert.deepEqual(S.droppedData(cur, older), ['projects in progress']);
  assert.equal(S.lossText(cur, older), '3 projects in progress');
  const choices = fresh(); choices.settings.progress = { declined: ['abc'], updateOn: DAY, appliedOn: DAY };
  assert.deepEqual(S.droppedData(choices, older), ['progress update choices']);
  assert.deepEqual(S.droppedData(cur, Object.assign(clone(cur), { sourceSchema: 26 })), [], 'a copy at this schema keeps them');
});

test('a vault at the current schema (26) is written back; projects persist through lock and unlock', async () => {
  const ad = await vault(null);
  await S.commit((x) => { G.add(x, { name: 'Persisted', kind: 'website', stage: 'spec' }, DAY); });
  S.lock(); const st = await S.unlock(PASS);
  assert.equal(st.schema, 28); assert.equal(st.progress.length, 1); assert.equal(st.progress[0].stage, 'spec');
  assert.ok(ad);
});

// ---------------------------------------------------------------- stored records
test('stored records: bad stages, kinds, keys, dates and repeats are refused; a repeated key keeps the project and drops the key', () => {
  const base = () => ({ id: 'p1', name: 'A', kind: 'app', stage: 'idea', since: DAY, next: '', waitingOn: 'none', status: '', notes: '', archived: false, history: [], createdOn: DAY });
  assert.deepEqual(G.cleanItems([base()])[0], base());
  for (const [k, v] of [['stage', 'done'], ['kind', 'phone'], ['since', '2026-13-01'], ['waitingOn', 'boss'], ['createdOn', 'today'], ['name', ''], ['archived', 'yes']]) {
    assert.throws(() => G.cleanItems([Object.assign(base(), { [k]: v })]), /Invalid data/, k);
  }
  assert.throws(() => G.cleanItems([Object.assign(base(), { key: 'Has Spaces' })]), /Invalid data/);
  assert.throws(() => G.cleanItems([base(), base()]), /duplicate/);
  assert.throws(() => G.cleanItems([Object.assign(base(), { history: [{ stage: 'idea', on: DAY, by: 'robot' }] })]), /Invalid data/);
  assert.throws(() => G.cleanItems([Object.assign(base(), { held: { stage: 'nope', on: DAY } })]), /Invalid data/);
  const two = G.cleanItems([Object.assign(base(), { key: 'k1' }), Object.assign(base(), { id: 'p2', name: 'B', key: 'k1' })]);
  assert.equal(two[0].key, 'k1'); assert.ok(!('key' in two[1]), 'the second project stays, without the key');
  // caps
  const many = Array.from({ length: G.ITEM_CAP + 1 }, (_, i) => Object.assign(base(), { id: 'p' + i, name: 'P' + i }));
  assert.throws(() => G.cleanItems(many), /Invalid data/);
  assert.throws(() => G.cleanItems([Object.assign(base(), { history: Array.from({ length: G.HISTORY_CAP + 1 }, () => ({ stage: 'idea', on: DAY, by: 'you' })) })]), /Invalid data/);
  assert.throws(() => G.cleanSettings({ declined: ['ok', 'Not OK'] }), /Invalid data/);
  assert.deepEqual(G.cleanSettings({ declined: ['a', 'a', 'b'] }), { declined: ['a', 'b'], updateOn: '', appliedOn: '' });
});

// ---------------------------------------------------------------- the owner's writes
test('add, edit, step, archive and delete: stage history, the date it reached a stage, names unique, plain text only', () => {
  const s = fresh();
  const a = G.add(s, { name: '  My   app ', kind: 'app' }, '2026-11-01');
  assert.equal(a.name, 'My app'); assert.equal(a.stage, 'idea'); assert.equal(a.since, '2026-11-01'); assert.equal(a.waitingOn, 'none');
  assert.deepEqual(a.history, [{ stage: 'idea', on: '2026-11-01', by: 'you' }]);
  assert.throws(() => G.add(s, { name: 'my APP' }, DAY), /already here/);
  assert.throws(() => G.add(s, { name: '' }, DAY), /Enter the project name/);
  assert.throws(() => G.add(s, { name: 'x', stage: 'done' }, DAY), /from the list/);
  assert.throws(() => G.add(s, { name: 'x'.repeat(G.NAME_MAX + 1) }, DAY), /up to 100/);
  assert.throws(() => G.add(s, { name: 'Card', next: '4111 1111 1111 1111' }, DAY), /ID number or a card number/);
  G.step(s, a.id, 1, '2026-11-03'); G.step(s, a.id, 1, '2026-11-05');
  assert.equal(G.find(s, a.id).stage, 'building'); assert.equal(G.find(s, a.id).since, '2026-11-05');
  G.step(s, a.id, -1, '2026-11-06'); assert.equal(G.find(s, a.id).stage, 'spec');
  assert.deepEqual(G.find(s, a.id).history.map((h) => h.stage), ['idea', 'spec', 'building', 'spec']);
  // the ends do not move past the first or last stage
  G.setStage(s, a.id, 'launched', DAY); G.step(s, a.id, 1, DAY); assert.equal(G.find(s, a.id).stage, 'launched');
  G.setStage(s, a.id, 'idea', DAY); G.step(s, a.id, -1, DAY); assert.equal(G.find(s, a.id).stage, 'idea');
  // the same stage again changes nothing
  const n = G.find(s, a.id).history.length; G.setStage(s, a.id, 'idea', DAY); assert.equal(G.find(s, a.id).history.length, n);
  // edit keeps notes' lines and moves the stage only when it changed
  G.edit(s, a.id, { name: 'My app 2', kind: 'website', stage: 'built', next: 'Deploy', waitingOn: 'claude', status: 'Done', notes: 'line 1\nline 2' }, DAY);
  const e = G.find(s, a.id);
  assert.equal(e.name, 'My app 2'); assert.equal(e.kind, 'website'); assert.equal(e.stage, 'built'); assert.equal(e.notes, 'line 1\nline 2');
  assert.throws(() => G.edit(s, a.id, { name: 'x', kind: 'nope', waitingOn: 'none' }, DAY), /from the list/);
  // history is capped
  for (let i = 0; i < 60; i++) G.step(s, a.id, i % 2 ? 1 : -1, DAY);
  assert.equal(G.find(s, a.id).history.length, G.HISTORY_CAP);
  G.setArchived(s, a.id, true); assert.equal(G.active(s).length, 0); assert.equal(G.summary(s).total, 0);
  G.remove(s, a.id); assert.equal(s.progress.length, 0);
  assert.throws(() => G.remove(s, a.id), /not found/);
  S.validateState(s);
});

test('order and summary: waiting on you first, then the furthest along; archived projects are not counted', () => {
  const s = world();
  G.add(s, { name: 'Shipped', kind: 'website', stage: 'launched' }, DAY);
  G.add(s, { name: 'Brand new', kind: 'other' }, DAY);
  assert.deepEqual(G.sorted(G.active(s)).map((x) => x.name), ['Channel tool', 'Shipped', 'Advisor site', 'Brand new']);
  const m = G.summary(s);
  assert.equal(m.total, 4); assert.equal(m.launched, 1); assert.equal(m.needsYou, 1); assert.equal(m.inProgress, 2);
  assert.equal(m.byStage.test, 1); assert.equal(m.byStage.idea, 1);
});

// ---------------------------------------------------------------- codes
test('progress codes: a round trip through the short code and through plain JSON gives the same clean update', async () => {
  const u = upd([{ key: 'channel-tool', name: 'Channel tool', kind: 'app', stage: 'test', waitingOn: 'you', next: 'Run it on the PC', status: 'Built' }, { key: 'advisor-site', name: 'Advisor site', kind: 'website', stage: 'launched' }]);
  const code = await G.encode(u);
  assert.ok(code.startsWith(G.PREFIX)); assert.ok(/^LIFEOS-PROGRESS-1:[A-Za-z0-9_-]+$/.test(code));
  const back = await G.decode(code);
  assert.deepEqual(back, G.cleanUpdate(u));
  // optional fields the update leaves out stay out (an update never blanks what it does not send)
  assert.ok(!('waitingOn' in back.projects[1]) && !('next' in back.projects[1]) && !('status' in back.projects[1]));
  // the code may sit inside a longer message, and a .json file holds the same update as plain JSON
  assert.deepEqual(await G.decode('Daily progress for Friday\n\n' + code + '\n\nPaste this in LifeOS.'), back);
  assert.deepEqual(await G.decode(JSON.stringify(u)), back);
  // 200 projects with long text still fit in one line
  const big = upd(Array.from({ length: 200 }, (_, i) => ({ key: 'p' + i, name: 'Project number ' + i, kind: 'app', stage: G.STAGES[i % 7], next: 'Next step for project ' + i, status: 'Status of project ' + i })));
  const c2 = await G.encode(big); assert.ok(!/\s/.test(c2)); assert.equal((await G.decode(c2)).projects.length, 200);
});

test('progress codes: damaged, cut, empty, newer, oversized or unreadable updates are refused with a plain message, and nothing is read', async () => {
  const code = await G.encode(upd([{ key: 'a', name: 'A', kind: 'app', stage: 'idea' }]));
  await assert.rejects(G.decode(''), /Paste the progress code first/);
  await assert.rejects(G.decode('hello there'), /not a progress code/);
  await assert.rejects(G.decode(code.slice(0, code.length - 6)), /damaged|not complete/);
  await assert.rejects(G.decode(G.PREFIX + 'AAAA'), /damaged/);
  await assert.rejects(G.decode(G.PREFIX + 'ab$cd'), /not complete/);
  await assert.rejects(G.decode('{not json'), /could not be read/);
  await assert.rejects(G.decode(JSON.stringify({ v: 2, on: DAY, projects: [] })), /newer version/);
  await assert.rejects(G.decode(JSON.stringify({ v: 1, on: 'yesterday', projects: [] })), /no valid date/);
  await assert.rejects(G.decode(JSON.stringify({ v: 1, on: DAY })), /lists no projects/);
  await assert.rejects(G.decode(G.PREFIX + 'x'.repeat(200001)), /too large/);
  await assert.rejects(G.decode('{' + ' '.repeat(512001) + '}'), /too large/);
  // a small code that unpacks to more than 512 KB (a compression bomb) stops while it unpacks
  const bomb = await G.encode(upd([{ key: 'a', name: 'A', kind: 'app', stage: 'idea' }])).then(async () => {
    const bytes = new TextEncoder().encode('{"v":1,"on":"' + DAY + '","projects":[],"pad":"' + 'x'.repeat(600000) + '"}');
    const r = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const out = new Uint8Array(await new Response(r).arrayBuffer());
    let b = ''; for (const n of out) b += String.fromCharCode(n);
    return G.PREFIX + btoa(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  });
  assert.ok(bomb.length < 5000); await assert.rejects(G.decode(bomb), /too large/);
  // bad entries name the entry and stop the whole update
  const bad = (p) => G.cleanUpdate(upd([p]));
  assert.throws(() => bad({ key: 'Bad Key', name: 'A', kind: 'app', stage: 'idea' }), /Project 1 in the update has no valid key/);
  assert.throws(() => bad({ key: 'a', name: '', kind: 'app', stage: 'idea' }), /has no name/);
  assert.throws(() => bad({ key: 'a', name: 'A', kind: 'phone', stage: 'idea' }), /unknown kind/);
  assert.throws(() => bad({ key: 'a', name: 'A', kind: 'app', stage: 'shipped' }), /unknown stage/);
  assert.throws(() => bad({ key: 'a', name: 'A', kind: 'app', stage: 'idea', waitingOn: 'Bob' }), /cannot name/);
  assert.throws(() => bad({ key: 'a', name: 'A', kind: 'app', stage: 'idea', next: 7 }), /not text/);
  assert.throws(() => bad({ key: 'a', name: 'A', kind: 'app', stage: 'idea', status: 'SSN 123-45-6789' }), /ID number or a card number/);
  assert.throws(() => G.cleanUpdate(upd([{ key: 'a', name: 'A', kind: 'app', stage: 'idea' }, { key: 'a', name: 'B', kind: 'app', stage: 'idea' }])), /lists a twice/);
  assert.throws(() => G.cleanUpdate(upd(Array.from({ length: 201 }, (_, i) => ({ key: 'p' + i, name: 'P' + i, kind: 'app', stage: 'idea' })))), /more than 200/);
  // markup and control characters are text, never code
  const t = bad({ key: 'a', name: '<img src=x onerror=alert(1)>\u202E A', kind: 'app', stage: 'idea' });
  assert.ok(!t.projects[0].name.includes('\u202E'), 'direction marks are removed'); assert.ok(t.projects[0].name.includes('<img'));
});

// ---------------------------------------------------------------- plan and apply
test('plan: lists new projects, stage moves and changed notes; links a project without a key by its name; changes nothing', () => {
  const s = world(), before = JSON.stringify(s);
  const u = upd([
    { key: 'channel-tool', name: 'channel TOOL', kind: 'app', stage: 'fixes', waitingOn: 'claude', next: 'Fix the import' },
    { key: 'advisor-site', name: 'Advisor site', kind: 'website', stage: 'building' },
    { key: 'old-idea', name: 'Old idea', kind: 'other', stage: 'spec' },
    { key: 'podcast-tool', name: 'Podcast tool', kind: 'app', stage: 'built' },
  ]);
  const p = G.plan(s, u);
  assert.equal(JSON.stringify(s), before, 'planning changes nothing');
  assert.deepEqual(p.adds.map((x) => x.key), ['podcast-tool']);
  assert.deepEqual(p.moves.map((x) => [x.name, x.from, x.to]), [['Channel tool', 'test', 'fixes']]);
  // status is not in the update, so it is not proposed (it would have blanked the owner's text)
  assert.deepEqual(p.notes.map((x) => [x.name, x.fields]), [['Channel tool', ['next', 'waitingOn']]]);
  assert.deepEqual(p.notes[0].from, { next: 'Run it on the PC', waitingOn: 'you' }); assert.deepEqual(p.notes[0].to, { next: 'Fix the import', waitingOn: 'claude' });
  assert.equal(p.unchanged, 1); assert.equal(p.archived, 1, 'an archived project is never changed by an update');
  assert.equal(p.notInUpdate, 0); assert.equal(p.older, false); assert.equal(p.full, false);
});

test('apply: only what was ticked is written; an unticked move is held and an unticked new project is skipped until the skips are cleared', () => {
  const s = world();
  const u = upd([
    { key: 'channel-tool', name: 'Channel tool', kind: 'app', stage: 'fixes', waitingOn: 'claude', next: 'Fix the import', status: 'Two bugs found' },
    { key: 'advisor-site', name: 'Advisor site', kind: 'website', stage: 'built' },
    { key: 'podcast-tool', name: 'Podcast tool', kind: 'app', stage: 'built', status: 'Merged' },
    { key: 'lead-tool', name: 'Lead tool', kind: 'app', stage: 'building' },
  ], '2026-12-04');
  const ch = byName(s, 'Channel tool').id;
  const r = G.apply(s, u, { adds: ['podcast-tool'], moves: [ch], notes: false }, '2026-12-05');
  assert.deepEqual(r, { added: 1, moved: 1, refreshed: 0, skipped: 1, held: 1 });
  const c = byName(s, 'Channel tool'), a = byName(s, 'Advisor site'), pt = byName(s, 'Podcast tool');
  assert.equal(c.stage, 'fixes'); assert.equal(c.since, '2026-12-05'); assert.deepEqual(c.history.at(-1), { stage: 'fixes', on: '2026-12-05', by: 'update' });
  assert.equal(c.next, 'Run it on the PC', 'notes were not ticked'); assert.equal(c.waitingOn, 'you');
  assert.equal(c.key, 'channel-tool'); assert.equal(c.checkedOn, '2026-12-04', 'matched by name, then linked by key');
  assert.equal(a.stage, 'building'); assert.deepEqual(a.held, { stage: 'built', on: '2026-12-05' });
  assert.equal(pt.stage, 'built'); assert.equal(pt.key, 'podcast-tool'); assert.equal(pt.status, 'Merged'); assert.equal(pt.notes, '');
  assert.deepEqual(pt.history, [{ stage: 'built', on: '2026-12-05', by: 'update' }]);
  assert.ok(!byName(s, 'Lead tool'));
  assert.deepEqual(s.settings.progress, { declined: ['lead-tool'], updateOn: '2026-12-04', appliedOn: '2026-12-05' });
  S.validateState(s);
  // the same update again asks about nothing it already asked
  const again = G.plan(s, u);
  assert.deepEqual(again.adds, []); assert.deepEqual(again.moves, []);
  assert.deepEqual(again.held.map((x) => x.name), ['Advisor site']); assert.deepEqual(again.skipped.map((x) => x.key), ['lead-tool']);
  assert.deepEqual(again.notes.map((x) => x.name), ['Channel tool']);
  // the notes, when ticked, take the update's next step, waiting and status; the owner's own notes are never touched
  c.notes = 'mine'; G.apply(s, u, { notes: true }, DAY);
  assert.equal(c.next, 'Fix the import'); assert.equal(c.waitingOn, 'claude'); assert.equal(c.status, 'Two bugs found'); assert.equal(c.notes, 'mine');
  // a later update that suggests another stage asks again, and a hand move clears the hold
  const later = upd([{ key: 'advisor-site', name: 'Advisor site', kind: 'website', stage: 'test' }], '2026-12-06');
  assert.deepEqual(G.plan(s, later).moves.map((x) => x.to), ['test']);
  G.apply(s, later, { moves: [] }, '2026-12-06'); assert.deepEqual(a.held, { stage: 'test', on: '2026-12-06' });
  G.step(s, a.id, 1, '2026-12-07'); assert.ok(!('held' in a));
  // clearing the skips offers the skipped project again
  G.clearSkips(s); assert.deepEqual(s.settings.progress.declined, []);
  assert.deepEqual(G.plan(s, u).adds.map((x) => x.key), ['lead-tool']);
  // an older update is flagged, and never moves the last update date back
  const old = upd([{ key: 'advisor-site', name: 'Advisor site', kind: 'website', stage: 'idea' }], '2026-12-01');
  assert.equal(G.plan(s, old).older, true);
  G.apply(s, old, {}, '2026-12-08'); assert.equal(s.settings.progress.updateOn, '2026-12-06');
});

test('apply: projects the update leaves out stay as they are, nothing is ever removed, and the cap holds', () => {
  const s = world(), before = clone(s.progress);
  const r = G.apply(s, upd([]), {}, DAY);
  assert.deepEqual(r, { added: 0, moved: 0, refreshed: 0, skipped: 0, held: 0 });
  assert.deepEqual(s.progress, before); assert.equal(G.plan(s, upd([])).notInUpdate, 2);
  // a full Progress screen refuses ticked new projects with a plain message
  const f = fresh();
  for (let i = 0; i < G.ITEM_CAP; i++) f.progress.push({ id: 'p' + i, name: 'P' + i, kind: 'app', stage: 'idea', since: DAY, next: '', waitingOn: 'none', status: '', notes: '', archived: false, history: [], createdOn: DAY });
  const u = upd([{ key: 'one-more', name: 'One more', kind: 'app', stage: 'idea' }]);
  assert.equal(G.plan(f, u).full, true);
  assert.throws(() => G.apply(f, u, { adds: ['one-more'] }, DAY), /up to 200 projects/);
  assert.throws(() => G.add(f, { name: 'One more' }, DAY), /up to 200 projects/);
  assert.equal(f.progress.length, G.ITEM_CAP);
});

// ---------------------------------------------------------------- through the vault
test('through the vault: an update is applied in one commit, and a private project is moved to the private vault and back with its key', async () => {
  await vault(world());
  const u = upd([{ key: 'channel-tool', name: 'Channel tool', kind: 'app', stage: 'fixes' }]);
  await S.commit((x) => { G.apply(x, u, { moves: [byName(x, 'Channel tool').id] }, DAY); });
  assert.equal(byName(S.getState(), 'Channel tool').stage, 'fixes');
  await P.setUp(PRIV);
  const id = byName(S.getState(), 'Channel tool').id;
  await P.moveIn('progress', id);
  assert.ok(!byName(S.getState(), 'Channel tool'), 'gone from the main state');
  assert.ok(S.getState().priv.marks.includes('progress'));
  const v = P.view(S.getState());
  assert.equal(byName(v, 'Channel tool').key, 'channel-tool');
  // the main state alone holds no trace of the private project's name, notes or key
  assert.ok(!JSON.stringify(S.getState().progress).includes('Channel tool'));
  await P.moveOut('progress', id);
  assert.equal(byName(S.getState(), 'Channel tool').key, 'channel-tool');
});

test('search, Overview and nav: a Progress area, a Projects key number, a Project progress module and a screen under Work', async () => {
  const s = world();
  await vault(s);
  const r = Q.query('channel tool');
  assert.deepEqual(r.groups.map((g) => [g.area, g.key]), [['progress', 'progress']]);
  assert.equal(r.groups[0].items[0].coll, 'progress');
  assert.equal(Q.query('run it on the pc').total, 1, 'the next step is searchable');
  assert.ok(Q.ORDER.includes('progress'));
  const v = Ov.value(s, 'progress', DAY);
  assert.equal(v.display, '0 of 2'); assert.equal(v.sub, '1 waiting on you, 2 on the way'); assert.equal(v.key, 'progress');
  assert.ok(Lay.MODULES.some((m) => m.id === 'progress'));
  assert.equal(Lay.isEmpty(fresh(), 'progress'), true); assert.equal(Lay.isEmpty(s, 'progress'), false);
  assert.equal(N.groupOf('progress'), 'work'); assert.equal(N.labelOf('progress'), 'Progress');
});

test('adversarial text: every marker in a project is typed text that search finds and the update never invents', () => {
  const { state } = buildAdversarial(L);
  const pg = state.progress.find((x) => x.id === 'pg1');
  for (const f of ['name', 'next', 'status', 'notes']) assert.ok(pg[f].includes(ADV_MARK), f);
  // an update never copies the owner's notes, history or the held move into the code
  const u = G.cleanUpdate(upd([{ key: 'adv-project', name: 'x', kind: 'app', stage: 'idea' }]));
  assert.ok(!JSON.stringify(u).includes(ADV_MARK));
});

test('wiring: the build, the private vault list, the tour step and plain words without dashes in the new copy', () => {
  const ui = src('src/ui/app.js'), core = src('src/core/progress.js'), build = src('build.mjs'), tour = src('src/ui/guide-ui.js');
  assert.match(build, /'overview', 'progress', 'nudges', 'follow', 'reminders', 'goals'/);
  assert.ok(P.COLLECTIONS.includes('progress'));
  assert.ok(/name: 'nav', key: 'dashboard'/.test(tour) && /Live, Work or People/.test(tour), 'the tour shows where Progress is (Work) without a step of its own');
  // nothing is fetched: the update arrives only by paste or file
  assert.ok(!/fetch\(|XMLHttpRequest|WebSocket|EventSource/.test(core));
  const block = ui.slice(ui.indexOf('// ---------- v2.6.0 Progress'), ui.indexOf('function boot()'));
  assert.ok(block.length > 1000);
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(block + core));
  const strings = (block + core).match(/'[^'\n]*'/g) || [];
  for (const t of strings) assert.ok(!/—|–/.test(t), 'no dash in ' + t);
  assert.ok(/Apply selected/.test(block) && /pg-plan/.test(block));
});

test('scripts/progress-code.mjs prints a code Dashboard reads, and refuses an invalid update with the reason', async () => {
  const { spawnSync } = await import('node:child_process');
  const script = new URL('../scripts/progress-code.mjs', import.meta.url).pathname;
  const u = upd([{ key: 'channel-tool', name: 'Channel tool', kind: 'app', stage: 'test', waitingOn: 'you', next: 'Run it on the PC' }]);
  const ok = spawnSync(process.execPath, [script], { input: JSON.stringify(u), encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  const line = ok.stdout.trim();
  assert.ok(line.startsWith(G.PREFIX) && !/\s/.test(line));
  assert.deepEqual(await G.decode(line), G.cleanUpdate(u));
  const bad = spawnSync(process.execPath, [script], { input: JSON.stringify(upd([{ key: 'x', name: 'X', kind: 'app', stage: 'shipped' }])), encoding: 'utf8' });
  assert.equal(bad.status, 1); assert.equal(bad.stdout, ''); assert.match(bad.stderr, /unknown stage/);
});

test('audit fixes: left-out fields stay, "" clears, a taken name is left out, edit keeps a clashing name, control characters go', () => {
  const s = world(), ch = byName(s, 'Channel tool');
  // an update that sends only the stage leaves next, waiting on and status as the owner typed them
  G.apply(s, upd([{ key: 'channel-tool', name: 'Channel tool', kind: 'app', stage: 'test' }]), { notes: true }, DAY);
  assert.equal(ch.next, 'Run it on the PC'); assert.equal(ch.waitingOn, 'you'); assert.equal(ch.status, 'Built, waiting on a test');
  // an empty text clears it on purpose, and an empty waitingOn means nobody
  G.apply(s, upd([{ key: 'channel-tool', name: 'Channel tool', kind: 'app', stage: 'test', next: '', waitingOn: '' }]), { notes: true }, DAY);
  assert.equal(ch.next, ''); assert.equal(ch.waitingOn, 'none'); assert.equal(ch.status, 'Built, waiting on a test');
  // a changed key for a project already here, or two entries with one name, never make two projects of the same name
  const u = upd([{ key: 'channel-tool-v2', name: 'Channel Tool', kind: 'app', stage: 'fixes' }, { key: 'new-a', name: 'Twin', kind: 'app', stage: 'idea' }, { key: 'new-b', name: 'twin', kind: 'app', stage: 'spec' }]);
  const p = G.plan(s, u);
  assert.deepEqual(p.adds.map((x) => x.key), ['new-a']); assert.deepEqual(p.clashes.map((x) => x.key), ['channel-tool-v2', 'new-b']);
  const r = G.apply(s, u, { adds: ['new-a', 'new-b', 'channel-tool-v2'] }, DAY);
  assert.equal(r.added, 1); assert.equal(s.progress.filter((x) => x.name.toLowerCase() === 'twin').length, 1);
  assert.equal(s.progress.filter((x) => x.name.toLowerCase() === 'channel tool').length, 1);
  assert.ok(!G.settingsOf(s).declined.includes('new-b'), 'a name clash is not a skip');
  // two projects that already share a name (an older vault) can still be saved when the name is unchanged
  s.progress.push(Object.assign(clone(byName(s, 'Advisor site')), { id: 'dup1', key: undefined, name: 'advisor SITE' }));
  G.edit(s, 'dup1', { name: 'advisor SITE', kind: 'website', waitingOn: 'none', next: 'x' }, DAY);
  assert.throws(() => G.edit(s, byName(s, 'Twin').id, { name: 'Advisor site', kind: 'app', waitingOn: 'none' }, DAY), /already here/);
  // control characters from an update or typed text become spaces
  const c = G.cleanUpdate(upd([{ key: 'k', name: 'Bell\u0007name', kind: 'app', stage: 'idea', next: 'a\u0000b', status: 'x\u001by\u007fz' }]));
  assert.equal(c.projects[0].name, 'Bell name'); assert.equal(c.projects[0].next, 'a b'); assert.equal(c.projects[0].status, 'x y z');
  const added = G.add(s, { name: 'Ctl\u0000test', notes: 'line one\nline\u0007two' }, DAY);
  assert.equal(added.name, 'Ctl test'); assert.equal(added.notes, 'line one\nline two');
});

test('audit fixes: an update dated after tomorrow is refused; an older one never moves dates back', () => {
  const s = world();
  assert.throws(() => G.plan(s, upd([], '2099-01-01'), DAY), /after today/);
  assert.throws(() => G.apply(s, upd([], '2026-12-06'), {}, DAY), /after today/);
  assert.doesNotThrow(() => G.plan(s, upd([], '2026-12-05'), DAY), 'tomorrow is fine (time zones)');
  G.apply(s, upd([{ key: 'channel-tool', name: 'Channel tool', kind: 'app', stage: 'test' }], '2026-12-05'), {}, DAY);
  G.apply(s, upd([{ key: 'channel-tool', name: 'Channel tool', kind: 'app', stage: 'test' }], '2026-11-01'), {}, DAY);
  assert.equal(byName(s, 'Channel tool').checkedOn, '2026-12-05'); assert.equal(G.settingsOf(s).updateOn, '2026-12-05');
  assert.equal(G.plan(s, upd([], '2026-11-01'), DAY).older, true);
});

test('audit fixes: codes with padding, a prefix in words before the code, the size the script prints, a browser without deflate-raw', async () => {
  const u = upd([{ key: 'a', name: 'A', kind: 'app', stage: 'idea' }]), code = await G.encode(u), back = await G.decode(code);
  const body = code.slice(G.PREFIX.length), padded = G.PREFIX + body + '==='.slice(0, (4 - body.length % 4) % 4);
  assert.deepEqual(await G.decode(padded), back);
  assert.deepEqual(await G.decode('Paste the line that starts with ' + G.PREFIX + ' into Dashboard:\n' + code), back);
  assert.deepEqual(await G.decode('Paste the line that starts with ' + G.PREFIX + ', then press Read.\n\n' + code + '\n'), back);
  await assert.rejects(G.decode('the line ' + G.PREFIX + ' was cut'), /damaged|not complete/);
  // what encode prints is never longer than decode reads
  const noisy = () => Array.from({ length: 40 }, () => String.fromCharCode(0x4e00 + Math.floor(Math.random() * 20000))).join('');
  const big = upd(Array.from({ length: 200 }, (_, i) => ({ key: 'p' + i, name: noisy().slice(0, 30) + noisy() + noisy().slice(0, 20), kind: 'app', stage: 'idea', next: noisy() + noisy() + noisy() + noisy(), status: noisy() + noisy() + noisy() + noisy() + noisy() + noisy() + noisy() })));
  await assert.rejects(G.encode(big), /too large for one code/);
  const D = globalThis.DecompressionStream;
  try {
    globalThis.DecompressionStream = class { constructor(f) { if (f === 'deflate-raw') throw new TypeError('Unsupported format'); } };
    await assert.rejects(G.decode(code), /cannot read progress codes/);
  } finally { globalThis.DecompressionStream = D; }
});

test('audit fixes: new projects from an update stay out of the private vault when the update also lists a private project', async () => {
  await vault(world());
  await P.setUp(PRIV);
  await P.moveIn('progress', byName(S.getState(), 'Channel tool').id);
  const u = upd([{ key: 'channel-tool', name: 'Channel tool', kind: 'app', stage: 'fixes' }, { key: 'public-site', name: 'Public site', kind: 'website', stage: 'building' }]);
  let moveId = null;
  await P.write((x) => { moveId = byName(x, 'Channel tool').id; G.apply(x, u, { adds: ['public-site'], moves: [moveId] }, DAY); }, { noInherit: ['progress'] });
  assert.ok(byName(S.getState(), 'Public site'), 'the new project is in the main state');
  assert.ok(!byName(S.getState(), 'Channel tool'), 'the private project stays private');
  assert.equal(byName(P.view(S.getState()), 'Channel tool').stage, 'fixes');
  P.close();
  assert.ok(byName(S.getState(), 'Public site'), 'still there with the vault closed');
  // without noInherit the old rule (SEC-62) still makes new records private when the write changes a private record
  await P.open(PRIV);
  await P.write((x) => { G.apply(x, upd([{ key: 'channel-tool', name: 'Channel tool', kind: 'app', stage: 'launched' }, { key: 'other', name: 'Other site', kind: 'website', stage: 'idea' }]), { adds: ['other'], moves: [byName(x, 'Channel tool').id] }, DAY); });
  assert.ok(!byName(S.getState(), 'Other site'));
  // the UI passes noInherit for an update
  assert.match(src('src/ui/app.js'), /'progress update', null, \{ noInherit: \['progress'\] \}/);
  // and a backup check counts the projects
  assert.ok(O.COUNT_KEYS.some((x) => x[0] === 'progress'));
});

test('with v2.5.0 notes: a note and a project live side by side in search, the private vault, the Overview list and the tour', async () => {
  const N = L.notes, Y = L.layout;
  await vault(null);
  const nid = await N.create({ title: 'Launch checklist', body: 'Steps before launch' });
  await S.commit((x) => { G.add(x, { name: 'Launch site', kind: 'website', stage: 'built' }, DAY); });
  const areas = Q.query('launch').groups.map((g) => g.area).sort();
  assert.deepEqual(areas, ['notes', 'progress']);
  // a project moved into the private vault and back leaves the note alone
  await P.setUp(PRIV);
  const pid = byName(S.getState(), 'Launch site').id;
  await P.moveIn('progress', pid);
  assert.equal(N.get(nid).title, 'Launch checklist');
  P.close();
  assert.deepEqual(Q.query('launch').groups.map((g) => g.area), ['notes'], 'the private project is hidden, the note is not');
  await P.open(PRIV); await P.moveOut('progress', pid);
  assert.ok(byName(S.getState(), 'Launch site'));
  // Quick capture leads the Overview, Project progress closes it; the tour has Quick capture and Notes (v2.7.1: eight steps, no area steps)
  assert.equal(Y.MODULES[0].id, 'capture'); assert.equal(Y.MODULES[Y.MODULES.length - 1].id, 'progress');
  const g = src('src/ui/guide-ui.js');
  assert.ok(g.indexOf("name: 'notes'") >= 0 && g.indexOf("name: 'capture'") >= 0);
  assert.equal(S.SCHEMA, 28); assert.equal(JSON.parse(src('package.json')).version, '2.10.0');
});
