// v2.6.0 Live, Work, People (owner decision, 5 Dec 2026): every area sits in one of three groups. Personal money, Learning and Goals
// are under Live; the LLC's Business is under Work; People covers podcast guests and work contacts too. The phone bar is Overview,
// Live, Work, People and More. These check the lists, the routes for the two new People views and the people each view lists.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { L } from './_load.mjs';

const src = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const N = L.nav, So = L.social;
const labels = (list) => list.map((x) => x.label);

test('groups: each area sits where the owner placed it, in this order', () => {
  assert.deepEqual(N.GROUPS.map((g) => [g.key, g.label]), [['live', 'Live'], ['work', 'Work'], ['people', 'People']]);
  assert.deepEqual(labels(N.group('live').items), ['Money', 'Assets', 'By country', 'Health', 'Wellbeing', 'Home and property', 'Admin', 'Learning', 'Goals', 'Activities']);
  assert.deepEqual(labels(N.group('work').items), ['Projects and pipeline', 'Command center', 'Job search', 'Business', 'AYiN and clients', 'Podcasts', 'Websites', 'Progress', 'Follow-through']);
  assert.deepEqual(labels(N.group('people').items), ['All people', 'Podcast guests', 'Work contacts']);
  assert.equal(N.groupOf('v:money'), 'live', 'personal money is Live');
  assert.equal(N.groupOf('business'), 'work', 'the LLC business is Work');
  for (const k of ['v:learning', 'v:goals']) assert.equal(N.groupOf(k), 'live', k);
  for (const k of ['dashboard', 'notes', 'review', 'memory', 'private', 'settings']) assert.equal(N.groupOf(k), null, k + ' is outside the groups');
  assert.equal(N.group('nope'), null);
});

test('groups: the bars and More reach every area exactly once, and every key is a known screen', () => {
  assert.deepEqual(labels(N.BAR), ['Overview', 'Live', 'Work', 'People']);
  assert.deepEqual(N.BAR.slice(1).map((x) => x.group), ['live', 'work', 'people']);
  // wide: one labelled groups bar (owner answer, 5 Dec 2026: "1 yes 2 five button bottom bar 3 keep")
  assert.deepEqual(labels(N.TABS), ['Overview', 'Notes', 'Money', 'Assets', 'By country', 'Health', 'Wellbeing', 'Home and property', 'Admin', 'Learning', 'Goals', 'Activities',
    'Projects and pipeline', 'Command center', 'Job search', 'Business', 'AYiN and clients', 'Podcasts', 'Websites', 'Progress', 'Follow-through', 'All people', 'Podcast guests', 'Work contacts', 'Review', 'Memory', 'Settings']);
  assert.deepEqual(labels(N.MORE), ['Notes', 'Review', 'Memory', 'Private vault', 'Settings']);
  const keys = N.ALL.map((x) => x.key);
  assert.equal(new Set(keys).size, keys.length, 'no area twice');
  assert.deepEqual(N.all(), keys);
  const phone = ['dashboard'].concat(N.MORE.map((x) => x.key), ...N.GROUPS.map((g) => g.items.map((x) => x.key)));
  assert.deepEqual([...phone].sort(), [...keys].sort(), 'the phone reaches every area from the bar, a group sheet or More');
  for (const k of keys) assert.ok(N.KEYS.has(k), k);
  for (const x of N.ALL) assert.equal(N.labelOf(x.key), x.label);
  assert.ok(!/[–—]/.test(JSON.stringify([N.ALL, N.BAR, N.GROUPS])), 'no dashes in labels');
});

test('groups: older names still find their area, and the People views route both ways', () => {
  assert.equal(N.find('Work'), 'v:work'); assert.equal(N.find('Social'), 'v:social'); assert.equal(N.find('People'), 'v:social');
  assert.equal(N.find('Podcast guests'), 'v:guests'); assert.equal(N.find('nothing here'), null);
  for (const kind of ['guests', 'contacts']) {
    const key = 'v:' + kind;
    assert.deepEqual(N.viewOf(key), { name: 'domain', domain: 'social', people: kind });
    assert.equal(N.keyOf({ name: 'domain', domain: 'social', people: kind }), key);
    assert.equal(N.keyOf({ name: 'domain', domain: 'social', people: kind, person: 'p1' }), key, 'a person opened from the list keeps its place');
    assert.equal(N.groupOf(key), 'people');
    assert.ok(N.entryOk(key));
  }
  assert.equal(N.keyOf({ name: 'domain', domain: 'social', people: 'other' }), 'v:social', 'an unknown list falls back to All people');
  assert.equal(N.keyOf({ name: 'domain', domain: 'social' }), 'v:social');
});

const person = (id, name, o = {}) => Object.assign({ id, name, pipelineIds: [], projectIds: [] }, o);
const world = () => ({
  people: [person('a', 'Zara Guest'), person('b', 'Ann Client'), person('c', 'Ben Pipeline', { pipelineIds: ['x1', 'x2'] }), person('d', 'Cal Project', { projectIds: ['p1'] }),
    person('e', 'Dee Friend'), person('f', 'Old Guest', { archived: true }), person('g', 'Ava Both', { projectIds: ['p2'] })],
  episodes: [{ id: 'e1', guestIds: ['a', 'g'] }, { id: 'e2', guestIds: ['a', 'f'] }],
  clients: [{ id: 'c1', name: 'Acme', personIds: ['b', 'g'] }, { id: 'c2', name: 'Beta Co', personIds: ['b'] }],
});

test('People views: guests are people on an episode, work contacts are linked to a client, pipeline item or project', () => {
  const s = world();
  const g = So.peopleIn(s, 'guests');
  assert.deepEqual(g.map((r) => [r.person.name, r.episodes]), [['Ava Both', 1], ['Zara Guest', 2]], 'sorted by name; archived left out');
  const c = So.peopleIn(s, 'contacts');
  assert.deepEqual(c.map((r) => [r.person.name, r.clients, r.pipeline, r.projects]), [
    ['Ann Client', ['Acme', 'Beta Co'], 0, 0], ['Ava Both', ['Acme'], 0, 1], ['Ben Pipeline', [], 2, 0], ['Cal Project', [], 0, 1]]);
  assert.ok(!c.concat(g).some((r) => r.person.name === 'Dee Friend'), 'a person with no work or podcast link stays in All people only');
  assert.deepEqual(So.peopleIn({}, 'guests'), []); assert.deepEqual(So.peopleIn({ people: [person('z', 'Zed')] }, 'contacts'), []);
  assert.throws(() => So.peopleIn(s, 'everyone'), /Unknown list/);
  // a client or episode that is not in the state (for example private while the vault is closed) links nobody
  const closed = world(); closed.clients = []; closed.episodes = [];
  assert.deepEqual(So.peopleIn(closed, 'guests'), []);
  assert.deepEqual(So.peopleIn(closed, 'contacts').map((r) => r.person.name), ['Ava Both', 'Ben Pipeline', 'Cal Project']);
});

test('wiring: the People screen draws the two lists, Details keeps the list, and the tour and labels say People', () => {
  const app = src('src/ui/app.js');
  assert.ok(/if \(view\.people === 'guests' \|\| view\.people === 'contacts'\) return peopleView\(s, view\.people\);/.test(app));
  const block = app.slice(app.indexOf('function peopleView(s, kind)'), app.indexOf('function addPersonForm('));
  assert.ok(/L\.social\.peopleIn\(s, kind\)/.test(block), 'the screen uses the core list');
  assert.ok(/id: 'ppl-' \+ kind/.test(block) && /id: 'ppl-all'/.test(block));
  assert.ok(/go\('domain', \{ domain: 'social', people: kind, person: r\.p\.id \}\)/.test(block), 'Details opens the person inside the list');
  assert.ok(/ROW\(\{ class: 'item ppl-row'/.test(block), 'rows carry the private marker like other people rows');
  assert.ok(/'Back to Podcast guests'/.test(app) && /'Back to Work contacts'/.test(app));
  assert.ok(!/[–—]/.test(block), 'no dashes');
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(block));
  assert.ok(/\['social', 'People'\]/.test(src('src/core/layout.js')));
  assert.ok(/m\('social', 'People', 'v:social'\)/.test(src('src/core/overview.js')));
  assert.ok(/social: \['People', 'v:social'\]/.test(src('src/core/search.js')));
  const g = src('src/ui/guide-ui.js');
  assert.ok(g.includes("at: ['#nav-live', 'nav.nav']"), 'the tour points at Live on a phone and on a wide screen');
  assert.ok(g.includes('Every area sits in Live, Work or People.'));
});
