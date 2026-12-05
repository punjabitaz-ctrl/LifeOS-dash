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

test('nav fix: the wide bar shows Overview, Notes, every area under its group and the tools, each area once and one click away', () => {
  // v2.6.0 (owner decisions, 5 Dec 2026): Live, Work and People, shown on a wide screen as one labelled groups bar.
  assert.deepEqual(N.TABS.map((x) => x.key), N.TOP.concat(...N.GROUPS.map((g) => g.items), N.WIDE_TOOLS).map((x) => x.key));
  assert.deepEqual(N.WIDE_TOOLS.map((x) => x.label), ['Review', 'Memory', 'Settings']);
  for (const w of ['By country', 'Job search', 'Learning', 'Goals', 'Admin', 'Podcasts']) assert.ok(N.TABS.some((x) => x.label === w), w + ' has a tab');
  const keys = N.TABS.map((x) => x.key).concat(['private']);
  assert.equal(new Set(keys).size, keys.length, 'no area twice');
  assert.deepEqual([...keys].sort(), [...N.all()].sort(), 'the bar and the Private button in the header reach every area');
  for (const k of keys) assert.ok(N.KEYS.has(k), k);
  assert.ok(!/[–—]/.test(JSON.stringify([N.TABS, N.GROUPS, N.TOOLS])));
});

test('nav fix: both bars use the lists, groups carry their names, and the wide bar wraps instead of hiding tabs off the side', () => {
  const nav = app.slice(app.indexOf('function mainNav()'), app.indexOf('function sheetList('));
  assert.ok(/L\.nav\.BAR\.map/.test(nav) && /isNarrow\(\)/.test(nav), 'the phone bar from L.nav.BAR');
  assert.ok(/id: 'nav-more'/.test(nav) && /moreSheet\(L\.nav\.MORE\)/.test(nav), 'a More button on the phone bar');
  assert.ok(/groupSheet\(n\.group\)/.test(nav), 'on a phone a group opens a sheet of its areas');
  assert.ok(/class: 'nav groupsbar'/.test(nav) && /L\.nav\.TOP/.test(nav) && /L\.nav\.GROUPS\.map/.test(nav) && /L\.nav\.WIDE_TOOLS/.test(nav), 'the wide bar from TOP, GROUPS and WIDE_TOOLS');
  assert.ok(/class: 'navlabel', id: 'navlabel-' \+ g\.key, text: g\.label/.test(nav), 'each group shows its name');
  assert.ok(/role: 'group', 'aria-labelledby': 'navlabel-' \+ g\.key/.test(nav), 'and is named for screen readers');
  assert.ok(!/subnav|lastInGroup/.test(app), 'no second row and nothing remembered between clicks');
  assert.ok(/id: 'nav-private'/.test(app), 'the Private vault stays in the header on a wide screen');
  const wide = css.slice(css.indexOf('/* navigation: text tabs under the top bar'));
  const rule = wide.slice(wide.indexOf('.nav{'), wide.indexOf('}', wide.indexOf('.nav{')));
  assert.ok(/flex-wrap:wrap/.test(rule), 'the bar wraps to a second row');
  assert.ok(!/overflow-x:auto/.test(rule) && !/scrollbar-width:none/.test(rule), 'no hidden sideways scroll');
  const g = css.slice(css.indexOf('/* v2.6.0 Live, Work, People: on a wide screen one labelled groups bar'));
  assert.ok(/\.navitems\{display:flex;flex-wrap:wrap/.test(g), 'a long group wraps inside itself');
  assert.ok(/\.navlabel\{[^}]*text-transform:uppercase/.test(g) && /\.navgrp\{border-left:1px solid var\(--line\)/.test(g));
});

test('nav fix: the tour describes the groups, both bars and where the key numbers are', () => {
  const g = src('src/ui/guide-ui.js');
  assert.ok(g.includes('near the top of the Overview'));
  assert.ok(g.includes('Every area sits in Live, Work or People.'));
  assert.ok(g.includes('On a wide screen, every area shows at the top under its group name.'));
});
