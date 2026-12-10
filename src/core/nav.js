(function () {
  'use strict';
  // v1.4.0 B5: in-app history. An entry holds one string: a view name ('v:money') or the marker 'dialog' or 'lock'. Never data, ids or names.
  // The browser's back button then moves between views, closes the open dialog, and never reaches a view while the app is locked.
  const L = (globalThis.LifeOS = globalThis.LifeOS || {});
  const DOMAINS = ['money', 'assets', 'work', 'health', 'goals', 'home', 'admin', 'learning', 'activities', 'social', 'wellbeing'];
  const NAMES = ['dashboard', 'notes', 'review', 'memory', 'settings', 'private', 'archive', 'business', 'clients', 'podcasts', 'websites', 'countries', 'progress', 'alerts', 'follow'];
  // v2.6.0 (owner request, 5 Dec 2026): the areas sit in three groups, Live, Work and People. Overview and Notes come first, the tools last.
  // The owner placed personal Money, Learning and Goals under Live and the LLC's Business under Work; People covers relationships, podcast
  // guests and work contacts. Podcast guests and Work contacts are two views of the same people records ('v:guests', 'v:contacts').
  const E = (key, label) => Object.freeze({ key, label });
  const TOP = Object.freeze([E('dashboard', 'Overview'), E('notes', 'Notes')]);
  const GROUPS = Object.freeze([
    ['live', 'Live', [['v:money', 'Money'], ['v:assets', 'Assets'], ['countries', 'By country'], ['v:health', 'Health'], ['v:wellbeing', 'Wellbeing'], ['v:home', 'Home and property'],
      ['v:admin', 'Admin'], ['v:learning', 'Learning'], ['v:goals', 'Goals'], ['v:activities', 'Activities']]],
    ['work', 'Work', [['v:work', 'Projects and pipeline'], ['v:command', 'Command center'], ['v:jobs', 'Job search'], ['business', 'Business'], ['clients', 'AYiN and clients'],
      ['podcasts', 'Podcasts'], ['websites', 'Websites'], ['progress', 'Progress'], ['follow', 'Follow-through']]],
    ['people', 'People', [['v:social', 'All people'], ['v:guests', 'Podcast guests'], ['v:contacts', 'Work contacts']]],
  ].map(([key, label, items]) => Object.freeze({ key, label, items: Object.freeze(items.map(([k, l]) => E(k, l))) })));
  const TOOLS = Object.freeze([E('review', 'Review'), E('memory', 'Memory'), E('private', 'Private vault'), E('settings', 'Settings')]);
  // Every area once, in this order (the Overview shortcuts and search use it).
  const ALL = Object.freeze(TOP.concat(...GROUPS.map((g) => g.items), TOOLS));
  // The phone bottom bar: Overview, then the three groups (each opens a sheet of its areas), then More (Notes and the tools, and search).
  const BAR = Object.freeze([E('dashboard', 'Overview')].concat(GROUPS.map((g) => Object.freeze({ group: g.key, label: g.label }))));
  const MORE = Object.freeze(ALL.filter((x) => x.key === 'notes' || TOOLS.includes(x)));
  // A wide screen (owner decision, 5 Dec 2026: a labelled groups bar): Overview and Notes, then every area under its group's name, then the
  // tools on the right (the private vault keeps its button in the top bar). Every area is one click away. TABS is every button in that
  // order.
  const WIDE_TOOLS = Object.freeze(TOOLS.filter((x) => x.key !== 'private'));
  const TABS = Object.freeze(TOP.concat(...GROUPS.map((g) => g.items), WIDE_TOOLS));
  const groupOf = (key) => { const g = GROUPS.find((x) => x.items.some((y) => y.key === key)); return g ? g.key : null; };
  const group = (gk) => GROUPS.find((x) => x.key === gk) || null;
  const labelOf = (key) => { const x = ALL.find((y) => y.key === key); return x ? x.label : ''; };
  // Older names an area had, so a smoke or a habit that says Work or Social still finds it.
  const ALIASES = Object.freeze({ Work: 'v:work', Social: 'v:social', People: 'v:social' });
  const find = (name) => { const x = ALL.find((y) => y.label === name); return x ? x.key : (Object.prototype.hasOwnProperty.call(ALIASES, name) ? ALIASES[name] : null); };
  const KEYS = new Set(['dashboard', 'v:command', 'v:jobs', 'v:guests', 'v:contacts'].concat(NAMES, DOMAINS.map((d) => 'v:' + d)));
  // A view object ({ name, domain, revenue }) to its key, and back. Anything unknown maps to the dashboard.
  function keyOf(view) {
    if (!view || typeof view !== 'object') return 'dashboard';
    if (view.name === 'domain' && view.domain === 'social' && (view.people === 'guests' || view.people === 'contacts')) return 'v:' + view.people;
    if (view.name === 'domain') return view.domain === 'work' && view.jobs ? 'v:jobs' : view.domain === 'work' && view.revenue ? 'v:command' : (DOMAINS.includes(view.domain) ? 'v:' + view.domain : 'dashboard');
    if (view.name === 'print') return 'business';
    return NAMES.includes(view.name) ? view.name : 'dashboard';
  }
  function viewOf(key) {
    if (key === 'v:command') return { name: 'domain', domain: 'work', revenue: true };
    if (key === 'v:jobs') return { name: 'domain', domain: 'work', jobs: true };
    if (key === 'v:guests' || key === 'v:contacts') return { name: 'domain', domain: 'social', people: key.slice(2) };
    if (typeof key === 'string' && key.startsWith('v:') && DOMAINS.includes(key.slice(2))) return { name: 'domain', domain: key.slice(2) };
    return NAMES.includes(key) ? { name: key } : { name: 'dashboard' };
  }
  const entryOk = (x) => x === 'lock' || x === 'dialog' || KEYS.has(x);
  const all = () => ALL.map((x) => x.key);

  // env: { history, getView(), setView(view), isUnlocked(), dialogOpen(), closeDialog(), onShow() }. Nothing here reads or stores user data.
  function create(env) {
    const hist = env.history;
    let depth = 0, dlgEntry = false, ignore = 0;
    const top = () => hist.state;
    function base(key) { try { hist.replaceState(key, ''); } catch (e) { /* history may be unavailable */ } depth = 0; dlgEntry = false; }
    function start() { base(keyOf(env.getView())); }            // after unlock: the current entry becomes the dashboard base
    function reset() { base('lock'); }                          // at load: whatever an earlier session left, this entry is the lock screen
    function push(view) {
      const k = keyOf(view);
      // A view change made from inside a dialog (the More sheet, an action that moves on) takes over the dialog's entry.
      if (top() === 'dialog') { dlgEntry = false; try { hist.replaceState(k, ''); } catch (e) { /* ignore */ } return; }
      dlgEntry = false;
      if (top() === k) return;
      try { hist.pushState(k, ''); depth++; } catch (e) { /* ignore */ }
    }
    function dialogOpened() {
      if (dlgEntry && top() === 'dialog') return;
      try { hist.pushState('dialog', ''); depth++; dlgEntry = true; } catch (e) { /* ignore */ }
    }
    // A dialog closed by the app (Cancel, OK, a view change): remove its entry unless another dialog opens straight away.
    function dialogClosed(defer) {
      (defer || ((f) => setTimeout(f, 0)))(() => {
        if (env.dialogOpen() || !dlgEntry || top() !== 'dialog') return;
        dlgEntry = false; depth = Math.max(0, depth - 1); ignore++;
        try { hist.back(); } catch (e) { ignore = Math.max(0, ignore - 1); }
      });
    }
    // Locking: the app goes back to its first entry and marks it as the lock screen. Entries ahead of it hold only names and are ignored while locked.
    function lock() {
      const n = depth;
      depth = 0; dlgEntry = false;
      if (n > 0) { ignore++; try { hist.go(-n); } catch (e) { ignore = Math.max(0, ignore - 1); } }
      try { hist.replaceState('lock', ''); } catch (e) { /* ignore */ }
    }
    function onPop(state) {
      if (ignore > 0) { ignore--; if (!env.isUnlocked()) { try { hist.replaceState('lock', ''); } catch (e) { /* ignore */ } } return 'ignored'; }
      if (!env.isUnlocked()) { try { hist.replaceState('lock', ''); } catch (e) { /* ignore */ } return 'locked'; }
      if (state === 'dialog') {
        // back onto a dialog entry: a dialog that is open belongs to this entry; none open means a stale entry, so keep going back.
        if (env.dialogOpen()) return 'kept';
        dlgEntry = false; depth = Math.max(0, depth - 1); try { hist.back(); } catch (e) { /* ignore */ }
        return 'skipped';
      }
      if (env.dialogOpen()) { dlgEntry = false; depth = Math.max(0, depth - 1); env.closeDialog(true); return 'dialog-closed'; }
      depth = Math.max(0, depth - 1);
      if (!entryOk(state) || state === 'lock') return 'unknown';
      env.setView(viewOf(state));
      return 'view';
    }
    return { start, reset, push, dialogOpened, dialogClosed, lock, onPop, _depth: () => depth };
  }
  L.nav = { DOMAINS, TOP, GROUPS, TOOLS, WIDE_TOOLS, ALL, BAR, MORE, TABS, KEYS, groupOf, group, labelOf, find, keyOf, viewOf, entryOk, all, create };
})();
