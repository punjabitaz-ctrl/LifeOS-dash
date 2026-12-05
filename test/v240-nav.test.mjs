// Fixes after v2.4.0 (final review, 25 Nov 2026): the phone bottom bar stays on screen, and a wide screen reaches every area.
// The browser smokes (test/smokes.mjs) cover clicks and layout; these check the rules and lists that caused both bugs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { L } from './_load.mjs';

const src = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const css = src('src/ui/styles.css');
const app = src('src/ui/app.js');
const N = L.nav;

test('nav fix: the progress bar rule no longer matches the phone bottom bar', () => {
  // `.bar` set height:8px on <nav class="nav bar"> as well as the progress bars, so the bottom bar's buttons sat below the screen.
  assert.ok(!/(^|[}\s,])\.bar\{/.test(css), 'no bare .bar rule');
  assert.ok(/svg\.bar\{display:block;width:100%;height:8px;margin-top:4px\}/.test(css), 'the progress bar rule is kept for the svg only');
  assert.ok(/h\('svg', \{ class: 'bar'/.test(app), 'progress bars are svg elements');
  for (const m of css.matchAll(/([^{}]*)\{[^}]*\bheight:\s*\d+px/g)) {
    const sels = m[1].split(',').map((x) => x.trim());
    assert.ok(!sels.some((x) => /^\.nav\.bar$|^\.bar$/.test(x)), 'nothing sets a fixed height on the bottom bar: ' + m[1].trim());
  }
});

test('nav fix: wide-screen tabs hold Overview, Notes, the three groups and the tools, and every area is reached once', () => {
  // v2.6.0 (owner decision, 5 Dec 2026): the areas sit in Live, Work and People. A group tab opens the row of its areas.
  assert.deepEqual(N.TABS.map((x) => x.label), ['Overview', 'Notes', 'Live', 'Work', 'People', 'Review', 'Memory', 'Settings']);
  const inGroups = N.GROUPS.flatMap((g) => g.items.map((x) => x.label));
  for (const w of ['By country', 'Job search', 'Learning', 'Goals', 'Admin', 'Podcasts']) assert.ok(inGroups.includes(w), w + ' sits in a group');
  const keys = N.TOP.concat(...N.GROUPS.map((g) => g.items), N.TOOLS).map((x) => x.key);
  assert.equal(new Set(keys).size, keys.length, 'no area twice');
  assert.deepEqual([...keys].sort(), [...N.all()].sort(), 'the tabs, the group rows and the header reach every area');
  for (const k of keys) assert.ok(N.KEYS.has(k), k);
  assert.ok(!/[–—]/.test(JSON.stringify([N.TABS, N.GROUPS, N.TOOLS])));
});

test('nav fix: both bars use the lists, groups open their areas, and the wide rows wrap instead of hiding tabs off the side', () => {
  const nav = app.slice(app.indexOf('function mainNav()'), app.indexOf('function moreSheet('));
  assert.ok(/narrow \? L\.nav\.BAR : L\.nav\.TABS/.test(nav), 'phone bar from L.nav.BAR, wide tabs from L.nav.TABS');
  assert.ok(/id: 'nav-more'/.test(nav) && /moreSheet\(L\.nav\.MORE\)/.test(nav), 'a More button on the phone bar');
  assert.ok(/groupSheet\(n\.group\)/.test(nav), 'on a phone a group opens a sheet of its areas');
  assert.ok(/lastInGroup\[n\.group\] \|\| L\.nav\.group\(n\.group\)\.items\[0\]\.key/.test(nav), 'on a wide screen a group opens its last or first area');
  assert.ok(/class: 'nav subnav', id: 'subnav'/.test(nav) && /g\.items\.map/.test(nav), 'the row under the tabs lists the current group');
  assert.ok(/id: 'nav-private'/.test(app), 'the Private vault stays in the header on a wide screen');
  const wide = css.slice(css.indexOf('/* navigation: text tabs under the top bar'));
  const rule = wide.slice(wide.indexOf('.nav{'), wide.indexOf('}', wide.indexOf('.nav{')));
  assert.ok(/flex-wrap:wrap/.test(rule), 'tabs wrap to a second row');
  assert.ok(!/overflow-x:auto/.test(rule) && !/scrollbar-width:none/.test(rule), 'no hidden sideways scroll');
});

test('nav fix: the tour describes the groups, both bars and where the key numbers are', () => {
  const g = src('src/ui/guide-ui.js');
  assert.ok(g.includes('near the top of the Overview'));
  assert.ok(g.includes('Every area sits in Live, Work or People.'));
  assert.ok(g.includes('On a wide screen, pick a group at the top, then an area in the row below it.'));
});
