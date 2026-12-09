(function () {
  'use strict';
  // v0.11.0 part A: the private vault. A second lock inside the main state (`state.priv`). The inner plaintext holds private
  // records and `links` overlays (references from public records to private ones); the key and the plaintext live in this module
  // only while open. Everything that is not a view, a private write or a move uses the main state alone.
  const L = (globalThis.LifeOS = globalThis.LifeOS || {});
  const ITER = 600000, CT_MAX = 40e6, LINK_CAP = 120000, WELL_MAX = 4e6, DEFAULT_SEC = 60;
  const BLOCKED = new Set(['__proto__', 'constructor', 'prototype']);
  const V = () => L.vault, S = () => L.store;
  // Validating the merged view (public and private records together): private goals may use wellbeing metrics. The stored main state is always validated without this.
  const PRIVATE_OK = Object.freeze({ privateGoals: true, merged: true });
  // Collections that can hold private records. `refs`: [field, target collection, isArray]. `key` defaults to id.
  const COLL = {
    entries: { refs: [['accountId', 'accounts'], ['projectId', 'projects'], ['billedInvoiceId', 'invoices'], ['payeeId', 'payees']] },
    accounts: {}, recurring: { refs: [['projectId', 'projects']] }, budgets: { key: (r) => r.category }, projects: { refs: [['parentId', 'projects']] }, pipeline: {},
    goals: { refs: [['parentId', 'goals'], ['projectId', 'projects']] },
    maintenance: { refs: [['propertyId', 'properties'], ['vehicleId', 'vehicles']] },
    vehicles: {}, properties: {}, renewals: {}, documents: {}, taxItems: {},
    learningItems: { refs: [['goalId', 'goals']] },
    studySessions: { refs: [['itemId', 'learningItems']] },
    takeaways: { refs: [['itemId', 'learningItems']] },
    activities: { refs: [['goalId', 'goals'], ['expenseId', 'entries']] },
    people: { refs: [['groupId', 'groups'], ['pipelineIds', 'pipeline', true], ['projectIds', 'projects', true]] },
    groups: {}, contacts: { refs: [['personId', 'people']] },
    habits: {}, habitLog: { key: (r) => r.habitId + '|' + r.date },
    // v2.1.0: a saved meal moves with its logged rows (like a daily check and its ticks); a row logged for a private meal is private.
    meals: {}, mealLog: { refs: [['mealId', 'meals']] },
    // v2.4.0: country tax records and a country's tax-year profile (keyed by country and year) can be private like any business record.
    countryTax: {}, countryTaxYears: { key: (r) => r.country + '|' + r.year },
    // v2.6.0: a project on the Progress screen can be private like any other record.
    progress: {},
    // v1.1.0: business records. An invoice and its income entry move together (one-to-one money link, like an activity and its expense).
    invoices: { refs: [['projectId', 'projects'], ['incomeId', 'entries'], ['clientId', 'clients']] }, trips: { refs: [['projectId', 'projects']] }, payees: {}, taxPayments: {},
    // v1.7.0: clients, shows, episodes, platform numbers, sites and site traffic. A show moves with its episodes and numbers, an episode with
    // the numbers tied to it, a site with its traffic (see closure), so no public record is left pointing at a private parent.
    clients: { refs: [['projectId', 'projects'], ['personIds', 'people', true]] },
    shows: { refs: [['siteId', 'sites'], ['projectId', 'projects']] },
    episodes: { refs: [['showId', 'shows'], ['guestIds', 'people', true]] },
    platformStats: { refs: [['showId', 'shows'], ['episodeId', 'episodes']] },
    sites: { refs: [['projectId', 'projects'], ['showId', 'shows'], ['domainRenewalId', 'renewals'], ['hostingRenewalId', 'renewals']] },
    siteTraffic: { refs: [['siteId', 'sites']] },
    cycle: { single: true, key: () => 'cycle' },
  };
  const COLLECTIONS = Object.keys(COLL);
  const MARK_NAMES = COLLECTIONS.concat(['wellbeing', 'notes']); // v2.5.0: 'notes' says a private note exists
  // v1.1.0 (amendment item 6): marks 'business' and 'business-YYYY' say that a private business record exists (of that year, or of a
  // year that cannot be told), so tax figures refuse while the vault is closed. They carry no count and no name.
  // SEC-76: 'business-link' says a public record points at a private record in a way that changes a tax figure (its line of work, payee or
  // invoice), so a closed-vault write that moves such a record to another year marks that year too. 'business-reserve' says a private
  // account or balance entry exists, so the tax reserve balance is not shown while closed. 'business' (any year) is accepted from older
  // copies only; it is no longer written.
  const isMarkName = (m) => MARK_NAMES.includes(m) || m === 'business' || m === 'business-link' || m === 'business-reserve' || /^business-\d{4}$/.test(m);
  const MARKS_MAX = MARK_NAMES.length + 3 + 400;
  const BIZ_KINDS = ['venture', 'client', 'website', 'podcast'];
  const keyOf = (c, r) => (COLL[c].key ? COLL[c].key(r) : r.id);
  const refsOf = (c) => COLL[c].refs || [];
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const listOf = (st, c) => (c === 'cycle' ? (st.cycle ? [st.cycle] : []) : (Array.isArray(st[c]) ? st[c] : []));
  const clone = (x) => JSON.parse(JSON.stringify(x));
  const bad = (m) => { const e = new Error(m); e.code = 'PRIVATE_INVALID'; return e; };

  // ---- module state: only while open ----
  let key = null, wraps = null, inner = null, deadline = 0, timer = null, hooked = false, queue = Promise.resolve(), gen = 0;
  const closers = [], viewBase = new WeakMap(), privRecs = new WeakSet();

  // ---- structural validation of the outer blob (needs no key) ----
  const B64 = /^[A-Za-z0-9+/]*={0,2}$/;
  function b64len(s, name, min, max) {
    if (typeof s !== 'string' || s.length % 4 || !B64.test(s)) throw bad('private vault ' + name + ' is not valid base64');
    if (s.length < min || s.length > max) throw bad('private vault ' + name + ' has a bad size');
    return s;
  }
  // v1 (before v1.8.0): { v:1, kdf, iv, ct, rev, marks }, the key derived from the passphrase. v2: { v:2, wraps, iv, ct, rev, marks }, a random
  // data key wrapped under the passphrase and, when turned on, a recovery key (strict: unknown fields refused, one wrap per kind).
  function cleanBlob(x) {
    if (!isObj(x)) throw bad('private vault must be an object');
    const two = x.v === 2;
    if (x.v !== 1 && !two) throw bad('private vault version');
    const allowed = two ? ['v', 'wraps', 'iv', 'ct', 'rev', 'marks'] : ['v', 'kdf', 'iv', 'ct', 'rev', 'marks'];
    for (const k of Object.keys(x)) if (!allowed.includes(k)) throw bad('private vault has an unknown field');
    let kdf = null, wr = null;
    if (two) {
      try { wr = V().cleanWraps(x.wraps); } catch (e) { throw bad('private vault key settings'); }
    } else {
      const k = x.kdf;
      if (!isObj(k) || k.name !== 'PBKDF2' || k.hash !== 'SHA-256' || k.iter !== ITER) throw bad('private vault key settings');
      for (const f of Object.keys(k)) if (!['name', 'hash', 'iter', 'salt'].includes(f)) throw bad('private vault has an unknown field');
      b64len(k.salt, 'salt', 24, 24);
      kdf = { name: 'PBKDF2', hash: 'SHA-256', iter: ITER, salt: k.salt };
    }
    b64len(x.iv, 'iv', 16, 16);
    b64len(x.ct, 'data', 24, CT_MAX);
    if (!Number.isInteger(x.rev) || x.rev < 0 || x.rev > 1e9) throw bad('private vault revision');
    if (!Array.isArray(x.marks) || x.marks.length > MARKS_MAX) throw bad('private vault marks');
    const seen = new Set();
    for (const m of x.marks) {
      if (typeof m !== 'string' || !isMarkName(m) || BLOCKED.has(m) || seen.has(m)) throw bad('private vault marks');
      seen.add(m);
    }
    const marks = MARK_NAMES.filter((m) => seen.has(m)).concat(Array.from(seen).filter((m) => !MARK_NAMES.includes(m)).sort());
    return two ? { v: 2, wraps: wr, iv: x.iv, ct: x.ct, rev: x.rev, marks } : { v: 1, kdf, iv: x.iv, ct: x.ct, rev: x.rev, marks };
  }

  // ---- inner plaintext ----
  const emptyInner = (rev) => ({ schema: 1, rev, records: {}, links: [], wellbeing: {} });
  function scanKeys(v, depth) {
    if (depth > 12) throw bad('private data is nested too deeply');
    if (v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) { for (const x of v) scanKeys(x, depth + 1); return; }
    for (const k of Object.keys(v)) { if (BLOCKED.has(k)) throw bad('private data has a forbidden key'); scanKeys(v[k], depth + 1); }
  }
  function checkInner(p, rev) {
    if (!isObj(p)) throw bad('private data must be an object');
    for (const k of Object.keys(p)) if (!['schema', 'rev', 'records', 'links', 'wellbeing', 'summaries', 'notes'].includes(k)) throw bad('private data has an unknown field');
    if (p.schema !== 1) throw bad('private data schema');
    if (rev !== undefined && p.rev !== rev) { const e = new Error('The private vault failed its revision check. It may have been altered.'); e.code = 'PRIVATE_REV'; throw e; }
    if (!Number.isInteger(p.rev) || p.rev < 0 || p.rev > 1e9) throw bad('private data revision');
    if (!isObj(p.records)) throw bad('private records');
    for (const c of Object.keys(p.records)) {
      if (!COLLECTIONS.includes(c)) throw bad('private records name an unknown collection');
      const a = p.records[c];
      if (!Array.isArray(a) || a.length > 60000 || (c === 'cycle' && a.length > 1)) throw bad('private records are malformed');
      for (const r of a) if (!isObj(r)) throw bad('private record');
    }
    if (!Array.isArray(p.links) || p.links.length > LINK_CAP) throw bad('private links');
    for (const l of p.links) {
      if (!isObj(l) || Object.keys(l).length !== 4 || !COLLECTIONS.includes(l.fromCollection)) throw bad('private link');
      const r = refsOf(l.fromCollection).find((x) => x[0] === l.field);
      if (!r || typeof l.fromId !== 'string' || !l.fromId || l.fromId.length > 100 || typeof l.toId !== 'string' || !l.toId || l.toId.length > 100) throw bad('private link');
    }
    if (!isObj(p.wellbeing) || JSON.stringify(p.wellbeing).length > WELL_MAX) throw bad('private wellbeing data');
    scanKeys(p, 0);
    if (L.wellbeing) { try { p.wellbeing = L.wellbeing.clean(p.wellbeing); } catch (e) { throw bad('private wellbeing data is not valid'); } }
    // SEC-85: the yearly figures of archived private records (numbers only).
    if (p.summaries !== undefined) {
      if (!L.archive) throw bad('private summaries');
      try { p.summaries = L.archive.cleanPrivSummaries(p.summaries); } catch (e) { throw bad('private summaries are not valid'); }
      if (!Object.keys(p.summaries).length) delete p.summaries;
    }
    // v2.5.0: private notes (the same checks as the notes store, with the private caps).
    if (p.notes !== undefined) {
      if (!L.notes) throw bad('private notes');
      try { p.notes = L.notes.cleanPrivate(p.notes); } catch (e) { throw bad(e && e.code === 'NOTES_FULL' ? e.message : 'private notes are not valid'); }
      if (!p.notes.length) delete p.notes;
    }
    return p;
  }
  const keySets = (st) => { const o = {}; for (const c of COLLECTIONS) o[c] = new Set(listOf(st, c).map((r) => keyOf(c, r))); return o; };
  const SUM_MARKS = { money: 'entries', assets: 'entries', revenue: 'entries', health: 'entries', learning: 'studySessions', activities: 'activities', social: 'contacts' };
  function marksOf(p, pub) {
    const m = COLLECTIONS.filter((c) => (p.records[c] || []).length > 0);
    if (Object.keys(p.wellbeing || {}).length) m.push('wellbeing');
    if ((p.notes || []).length) m.push('notes');
    // SEC-85: figures of archived private records still change what the open vault shows, so the closed views keep the marker.
    for (const y of Object.keys(p.summaries || {})) for (const sec of Object.keys(p.summaries[y])) { const c = SUM_MARKS[sec]; if (c && !m.includes(c)) m.push(c); }
    return m.concat(bizMarks(p, pub));
  }
  // SEC-76 (deviation a): a year is marked exactly when a business record of that year is private, or a public record of that year belongs
  // to (points at) a private record that changes a tax figure: its line of work, its payee or its invoice, or its line of work's parent.
  // A private payee or line of work with no record in a year marks nothing. An unscoped private entry with a line of work is counted as
  // business (its scope could follow a kind change made while the vault is closed), so it can only over-refuse, never under-refuse.
  const isMoneyEntry = (e) => !!e && e.domain === 'money' && (e.type === 'income' || e.type === 'expense');
  const yearOf = (d) => (typeof d === 'string' && /^\d{4}-/.test(d) ? d.slice(0, 4) : null);
  const recYears = (c, r) => (c === 'invoices' ? [yearOf(r.issueDate), yearOf(r.paidOn)] : [yearOf(r.date)]).filter(Boolean);
  const TAX_LINKS = { entries: ['projectId', 'payeeId', 'billedInvoiceId'], trips: ['projectId'], invoices: ['projectId'], projects: ['parentId'] };
  function bizMarks(p, pub) {
    const r = p.records || {}, ys = new Set();
    let wild = false, linked = false;
    const add = (d) => { const y = yearOf(d); if (y) ys.add(y); };
    for (const e of r.entries || []) if (isMoneyEntry(e) && (e.scope === 'business' || (!e.scope && e.projectId))) add(e.date);
    for (const i of r.invoices || []) { add(i.issueDate); add(i.paidOn); }
    for (const t of r.trips || []) add(t.date);
    for (const x of r.taxPayments || []) if (Number.isInteger(x.year)) ys.add(String(x.year));
    // SEC-77: the reserve account chosen in settings, or its balance entries, are private.
    const rid = pub && pub.settings && pub.settings.business ? pub.settings.business.reserveAccountId : null;
    const reserve = !!rid && ((r.accounts || []).some((a) => a && a.id === rid) || (r.entries || []).some((e) => e && e.type === 'balance' && e.accountId === rid));
    const idx = {};
    const find = (c, id) => { if (!pub) return null; if (!idx[c]) idx[c] = new Map(listOf(pub, c).map((x) => [x.id, x])); return idx[c].get(id) || null; };
    for (const l of p.links || []) {
      if (!(TAX_LINKS[l.fromCollection] || []).includes(l.field)) continue;
      linked = true;
      const from = find(l.fromCollection, l.fromId);
      if (!from) { wild = true; continue; }
      if (l.fromCollection === 'projects') {
        // a public line of work under a private parent: every year in which it has a business record
        for (const c of ['entries', 'trips', 'invoices']) for (const x of listOf(pub, c)) if (x.projectId === from.id && (c !== 'entries' || isMoneyEntry(x))) for (const y of recYears(c, x)) ys.add(y);
        continue;
      }
      if (l.fromCollection === 'entries' && !isMoneyEntry(from)) continue;
      for (const y of recYears(l.fromCollection, from)) ys.add(y);
    }
    return (wild ? ['business'] : []).concat(linked ? ['business-link'] : [], reserve ? ['business-reserve'] : [], Array.from(ys).sort().map((y) => 'business-' + y));
  }
  // While closed: with 'business-link' set, a public money entry, trip or invoice that is new, changes year or changes line of work marks its
  // years, so a record that a hidden link ties to a private record can never leave the marked years unseen.
  const sigOf = (c, x) => recYears(c, x).join(',') + '|' + (x.projectId || '');
  function sigs(st) {
    const m = new Map();
    for (const c of ['entries', 'trips', 'invoices']) for (const x of listOf(st, c)) if (x && (c !== 'entries' || isMoneyEntry(x))) m.set(c + '\u0000' + x.id, [c, x]);
    return m;
  }
  function closedMarks(fn) {
    return async (st) => {
      const linked = !!(st.priv && Array.isArray(st.priv.marks) && st.priv.marks.includes('business-link'));
      const before = linked ? new Map(Array.from(sigs(st)).map(([k, v]) => [k, sigOf(v[0], v[1])])) : null;
      const rid = (st) => (st.settings && st.settings.business && st.settings.business.reserveAccountId) || '';
      const rid0 = rid(st);
      await fn(st);
      if (!st.priv || !Array.isArray(st.priv.marks)) return;
      const add = new Set();
      // a reserve account chosen while closed may have private balance entries: hide the reserve rather than guess it
      if (rid(st) && rid(st) !== rid0 && (st.priv.marks.includes('accounts') || st.priv.marks.includes('entries'))) add.add('business-reserve');
      if (!linked) { for (const m of add) if (!st.priv.marks.includes(m)) st.priv.marks.push(m); return; }
      for (const [k, [c, x]] of sigs(st)) if (before.get(k) !== sigOf(c, x)) for (const y of recYears(c, x)) add.add('business-' + y);
      const have = new Set(st.priv.marks);
      for (const m of add) if (!have.has(m)) st.priv.marks.push(m);
    };
  }

  // ---- merge, overlay, split ----
  // Private records join the public ones. A private record whose key collides with a public one (budget category, habit tick,
  // training cycle) is shadowed: hidden, kept untouched by the next write.
  function merge(base, p) {
    const out = Object.assign({}, base);
    delete out.priv;
    const shadow = {}, privKeys = {};
    for (const c of COLLECTIONS) {
      const pub = listOf(base, c), recs = (p.records && p.records[c]) || [];
      privKeys[c] = new Set(); shadow[c] = [];
      if (!recs.length) { if (c !== 'cycle') out[c] = pub.slice(); continue; }
      const have = new Set(pub.map((r) => keyOf(c, r))), add = [];
      for (const r of recs) {
        const k = keyOf(c, r);
        if (have.has(k)) { shadow[c].push(r); continue; }
        have.add(k); privKeys[c].add(k); add.push(r);
      }
      if (c === 'cycle') out.cycle = add.length ? add[0] : base.cycle;
      else out[c] = pub.concat(add);
    }
    return { out, shadow, privKeys };
  }
  // Re-attach references to private records. cow: copy a record before changing it (the view shares records with the base).
  function overlay(st, links, cow) {
    const idx = {}, copied = {}, ks = {};
    for (const l of links) {
      const c = l.fromCollection;
      if (!idx[c]) { idx[c] = new Map(); st[c].forEach((r, i) => idx[c].set(r.id, i)); copied[c] = new Set(); }
      const i = idx[c].get(l.fromId);
      if (i === undefined) continue;
      const tc = refsOf(c).find((x) => x[0] === l.field)[1];
      if (!ks[tc]) ks[tc] = new Set(listOf(st, tc).map((r) => keyOf(tc, r)));
      if (!ks[tc].has(l.toId)) continue;
      let r = st[c][i];
      if (cow && !copied[c].has(i)) { r = Object.assign({}, r); for (const x of refsOf(c)) if (Array.isArray(r[x[0]])) r[x[0]] = r[x[0]].slice(); st[c][i] = r; copied[c].add(i); }
      if (refsOf(c).find((x) => x[0] === l.field)[2]) { if (!Array.isArray(r[l.field])) r[l.field] = []; if (!r[l.field].includes(l.toId)) r[l.field].push(l.toId); } else r[l.field] = l.toId;
    }
  }
  function split(clean, ctx) {
    const isP = {}, pub = Object.assign({}, clean), records = {}, links = [];
    delete pub.priv;
    const inSet = (c, k) => !!(ctx.moveIn[c] && ctx.moveIn[c].has(k)), outSet = (c, k) => !!(ctx.moveOut[c] && ctx.moveOut[c].has(k));
    for (const c of COLLECTIONS) {
      isP[c] = new Set();
      for (const r of listOf(clean, c)) {
        const k = keyOf(c, r);
        let p = ctx.privKeys[c].has(k) || (!ctx.idsBefore[c].has(k) && ctx.newPrivate);
        if (inSet(c, k)) p = true;
        if (outSet(c, k)) p = false;
        if (p) isP[c].add(k);
      }
    }
    // An activity and its expense move together or not at all; a habit's ticks follow the habit.
    for (const [pc, pf] of [['activities', 'expenseId'], ['invoices', 'incomeId']]) for (const a of listOf(clean, pc)) {
      if (!a[pf]) continue;
      const ap = isP[pc].has(a.id), ep = isP.entries.has(a[pf]);
      if (ap === ep || !listOf(clean, 'entries').some((e) => e.id === a[pf])) continue;
      const out = outSet(pc, a.id) || outSet('entries', a[pf]);
      const to = !out;
      for (const [c, k] of [[pc, a.id], ['entries', a[pf]]]) { if (to) isP[c].add(k); else isP[c].delete(k); }
    }
    for (const t of listOf(clean, 'habitLog')) if (isP.habits.has(t.habitId)) isP.habitLog.add(keyOf('habitLog', t));
    for (const t of listOf(clean, 'mealLog')) if (t.mealId && isP.meals.has(t.mealId)) isP.mealLog.add(t.id);
    // SEC-62: a record created from or under a private record is private too, so no private text reaches the main state through a
    // derived record (a confirmed recurring item, a carried-over outcome, the next maintenance task or renewal, a person added from
    // an activity, a contact or study session logged for a private person or item). New records inherit when the caller names a
    // private source (ctx.from), when the same write changed or removed a private record, or when they reference a private record.
    // ctx.noInherit names collections whose new records in this write are built only from outside text (a progress update), never
    // from a private record: they are not made private just because the same write also changed a private record.
    if (!ctx.newPrivate) {
      const fresh = [];
      for (const c of COLLECTIONS) for (const r of listOf(clean, c)) { const k = keyOf(c, r); if (!ctx.idsBefore[c].has(k) && !isP[c].has(k)) fresh.push([c, k, r]); }
      if (fresh.length) {
        const all = (ctx.from || []).some(([c, k]) => isP[c] && isP[c].has(k)) || (ctx.privChanged && ctx.privChanged());
        let more = true;
        while (more) {
          more = false;
          for (const [c, k, r] of fresh) {
            if (isP[c].has(k)) continue;
            const hit = (all && !(ctx.noInherit || []).includes(c)) || refsOf(c).some(([f, tc, isArr]) => (isArr ? Array.isArray(r[f]) && r[f].some((v) => isP[tc].has(v)) : typeof r[f] === 'string' && isP[tc].has(r[f])));
            if (hit) { isP[c].add(k); more = true; }
          }
        }
        for (const t of listOf(clean, 'habitLog')) if (isP.habits.has(t.habitId)) isP.habitLog.add(keyOf('habitLog', t));
    for (const t of listOf(clean, 'mealLog')) if (t.mealId && isP.meals.has(t.mealId)) isP.mealLog.add(t.id);
      }
    }
    for (const c of COLLECTIONS) {
      const all = listOf(clean, c), mine = all.filter((r) => isP[c].has(keyOf(c, r))), rest = all.filter((r) => !isP[c].has(keyOf(c, r)));
      const keep = (ctx.shadow[c] || []).filter((r) => !isP[c].has(keyOf(c, r))).map(clone);
      if (c === 'cycle') { pub.cycle = rest.length ? rest[0] : null; }
      else pub[c] = rest;
      if (mine.length || keep.length) records[c] = mine.concat(keep);
    }
    for (const c of COLLECTIONS) {
      for (const r of listOf(pub, c)) {
        for (const [f, tc, isArr] of refsOf(c)) {
          if (!isArr) {
            const v = r[f];
            if (typeof v === 'string' && isP[tc].has(v)) { links.push({ fromCollection: c, fromId: r.id, field: f, toId: v }); delete r[f]; }
          } else if (Array.isArray(r[f])) {
            const keepIds = [];
            for (const v of r[f]) { if (isP[tc].has(v)) links.push({ fromCollection: c, fromId: r.id, field: f, toId: v }); else keepIds.push(v); }
            r[f] = keepIds;
          }
        }
      }
    }
    return { pub, records, links };
  }

  // ---- open / close / timer ----
  const isOpen = () => !!(key && inner);
  const pserial = (fn) => { const run = queue.then(fn); queue = run.catch(() => {}); return run; };
  function scrub(p) {
    if (!p) return;
    try {
      for (const c of Object.keys(p.records || {})) { for (const r of p.records[c]) for (const k of Object.keys(r)) delete r[k]; p.records[c].length = 0; delete p.records[c]; }
      if (Array.isArray(p.links)) p.links.length = 0;
      if (p.wellbeing) for (const k of Object.keys(p.wellbeing)) delete p.wellbeing[k];
      if (p.summaries) for (const k of Object.keys(p.summaries)) delete p.summaries[k];
      if (Array.isArray(p.notes)) { for (const n of p.notes) if (n && typeof n === 'object') for (const k of Object.keys(n)) delete n[k]; p.notes.length = 0; }
    } catch (e) { /* ignore */ }
  }
  // Empty working copies (merged views) after a write, so a pending continuation holds no private text.
  function scrubState(w) {
    if (!w) return;
    try { for (const c of COLLECTIONS) { const a = listOf(w, c); for (const r of a) if (r && typeof r === 'object') for (const x of Object.keys(r)) delete r[x]; } for (const f of Object.keys(w)) delete w[f]; } catch (e) { /* ignore */ }
  }
  function scrubWb(w) { if (w && typeof w === 'object') for (const x of Object.keys(w)) delete w[x]; }
  function auditQuiet(action) {
    try {
      if (!S().isUnlocked()) return;
      S().commit((x) => {
        if (!Array.isArray(x.audit)) x.audit = [];
        x.audit.push({ ts: new Date().toISOString(), action });
        while (x.audit.length > 200) x.audit.shift();
      }, { quiet: true }).catch(() => {});
    } catch (e) { /* ignore */ }
  }
  // why: undefined = the user or the timer (audited); 'system' = lock, wipe, passphrase change, sync replace, AI call (the caller audits).
  function close(why) {
    gen++; // an open or set-up still in flight when any close trigger fires must not leave the vault open (SEC-63)
    clearTimeout(timer); timer = null; deadline = 0;
    const was = isOpen();
    const p = inner;
    key = null; wraps = null; inner = null;
    scrub(p);
    if (!was) return false;
    if (why === undefined) auditQuiet('private vault closed');
    for (const f of closers.slice()) { try { f(why); } catch (e) { /* ignore */ } }
    return true;
  }
  function secs() {
    try { const v = S().getState().settings.privAutoLockSec; return Number.isInteger(v) && v >= 15 && v <= 1800 ? v : DEFAULT_SEC; } catch (e) { return DEFAULT_SEC; }
  }
  function touch() {
    if (!isOpen()) return;
    const ms = secs() * 1000;
    deadline = Date.now() + ms;
    clearTimeout(timer);
    timer = setTimeout(() => { close(); }, ms);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }
  function checkExpiry() { if (isOpen() && deadline && Date.now() >= deadline) { close(); return true; } return false; }
  const hidden = () => typeof document !== 'undefined' && !!document.hidden;
  function hook() {
    if (hooked || typeof document === 'undefined' || !document.addEventListener) return;
    hooked = true;
    document.addEventListener('visibilitychange', () => { if (document.hidden) close(); });
  }
  const onClose = (f) => { if (typeof f === 'function') closers.push(f); };

  async function sealPlain(p, k, wr, pub) {
    const { iv, ct } = await V().encrypt(k, p);
    if (ct.length > CT_MAX) throw new Error('The private vault would be too large. Move some items out or delete old ones.');
    return { v: 2, wraps: clone(wr), iv, ct, rev: p.rev, marks: marksOf(p, pub) };
  }
  const v1key = async (pass, blob) => V().deriveKey(pass, Uint8Array.from(atob(blob.kdf.salt), (ch) => ch.charCodeAt(0)));
  const badPass = (secret) => { const e = new Error(secret && typeof secret === 'object' ? 'BAD_RECOVERY_KEY' : 'BAD_PRIVATE_PASSPHRASE'); if (secret && typeof secret === 'object') e.code = 'BAD_RECOVERY_KEY'; return e; };
  // Open a private blob with a secret (a passphrase, or { recovery }). Returns { k: the data key to write with, wr: the wraps that go with it, p }.
  // A v1 blob opens with the passphrase and gets its v2 key set now (a new data key under the same passphrase); the next write stores it.
  async function decryptBlob(blob, secret) {
    let k, wr, p;
    if (blob.v === 2) {
      try {
        const o = await V().unwrapWith(blob.wraps, secret);
        p = await V().decrypt(o.key, blob); k = o.key; wr = blob.wraps;
      } catch (e) { if (e && e.code === 'RECOVERY_KEY_FORMAT') throw e; throw badPass(secret); }
    } else {
      if (typeof secret !== 'string') throw badPass(secret);
      try { p = await V().decrypt(await v1key(secret, blob), blob); } catch (e) { throw badPass(secret); }
      const nk = await V().newKeyset(secret, null);
      k = nk.key; wr = nk.wraps;
    }
    checkInner(p, blob.rev);
    return { k, wr, p };
  }
  // True when `pass` opens the private blob (used to keep the main passphrase different without ever storing either).
  async function matches(blob, pass) {
    try {
      if (blob.v === 2) await V().unwrapWith(blob.wraps, pass);
      else await V().decrypt(await v1key(pass, blob), blob);
      return true;
    } catch (e) { return false; }
  }
  const needBase = () => { const st = S().getState(); return st; };
  const isSetUp = (st) => !!(st && st.priv);
  const marks = (st) => (st && st.priv ? st.priv.marks.slice() : []);

  async function setUp(pass) {
    return pserial(async () => {
      const st = needBase(), g0 = gen;
      if (st.priv) throw new Error('The private vault is already set up.');
      V().checkPassphrase(pass);
      if (await S().matchesMain(pass)) throw new Error('The private passphrase must be different from your main passphrase.');
      const nk = await V().newKeyset(pass, null), k = nk.key;
      const p = emptyInner(0), blob = await sealPlain(p, k, nk.wraps);
      await S().commit((x) => {
        if (x.priv) throw new Error('The private vault is already set up.');
        x.priv = blob;
        if (!Array.isArray(x.audit)) x.audit = [];
        x.audit.push({ ts: new Date().toISOString(), action: 'private vault set up' });
        while (x.audit.length > 200) x.audit.shift();
      });
      // A close trigger (tab hidden, app lock, AI call) during set-up leaves the new vault closed.
      if (gen !== g0 || hidden()) { close('system'); return; }
      close('system'); key = k; wraps = nk.wraps; inner = p; hook(); touch(); markRecs(p);
    });
  }
  function markRecs(p) { for (const c of Object.keys(p.records)) for (const r of p.records[c]) privRecs.add(r); }
  async function open(pass) {
    return pserial(async () => {
      const st = needBase();
      if (!st.priv) throw new Error('No private vault is set up.');
      if (isOpen()) return true;
      const g0 = gen;
      const { k, wr, p } = await decryptBlob(st.priv, pass);
      if (!S().isUnlocked() || S().getState() !== st) { scrub(p); throw new Error('LOCKED'); }
      // A close trigger fired while the key was being derived (tab hidden, app lock, AI call, Close): stay closed.
      if (gen !== g0 || hidden()) { scrub(p); throw new Error('The private vault closed while it was opening. Open it again.'); }
      const m = merge(st, p);
      try { const w = clone(m.out); overlay(w, p.links, false); S().validateState(w, PRIVATE_OK); } catch (e) { scrub(p); const x = bad('The private vault data is not valid: ' + String(e.message || '').slice(0, 120)); throw x; }
      key = k; wraps = wr; inner = p; hook(); touch(); markRecs(p);
      auditQuiet('private vault opened');
      return true;
    });
  }
  // CR-3: the private data re-encrypted is the private data stored when the change commits. If a restore or sync adoption replaced the
  // private vault while the keys were being derived, the newer copy is decrypted (with the current passphrase) and used instead.
  // One rotation: a new data key and new wraps (fresh salts) for the private vault, the inner data re-sealed under it, in one write.
  // secret opens the current blob (a passphrase, or { recovery } when the passphrase was forgotten); newP is the passphrase to wrap under;
  // recText is the recovery key to wrap under, or null for none. The vault ends closed.
  async function rotate(secret, newP, recText, action) {
    return pserial(async () => {
      if (!needBase().priv) throw new Error('No private vault is set up.');
      V().checkPassphrase(newP);
      if (await S().matchesMain(newP)) throw new Error('The private passphrase must be different from your main passphrase.');
      const nk = await V().newKeyset(newP, recText || null);
      const STALE = {};
      for (let attempt = 0; attempt < 4; attempt++) {
        const blob0 = needBase().priv;
        if (!blob0) throw new Error('No private vault is set up.');
        const { p } = await decryptBlob(blob0, secret);
        const next = clone(p); next.rev = p.rev + 1;
        let blob;
        try { blob = await sealPlain(next, nk.key, nk.wraps, needBase()); } catch (e) { scrub(next); scrub(p); throw e; }
        close('system');
        try {
          await S().commit((x) => {
            if (!x.priv || x.priv.rev !== blob0.rev || x.priv.ct !== blob0.ct || x.priv.iv !== blob0.iv) throw STALE;
            x.priv = blob;
            if (!Array.isArray(x.audit)) x.audit = [];
            x.audit.push({ ts: new Date().toISOString(), action });
            while (x.audit.length > 200) x.audit.shift();
          });
        } catch (e) { scrub(next); scrub(p); if (e === STALE) continue; throw e; }
        scrub(next); scrub(p);
        return;
      }
      throw new Error('The private vault changed while the passphrase was being changed. Nothing was changed. Try again.');
    });
  }
  const hasRecovery = (st) => !!(st && st.priv && st.priv.v === 2 && st.priv.wraps.some((w) => w.kind === 'recovery'));
  const wrongRecovery = () => { const e = new Error('BAD_RECOVERY_KEY'); e.code = 'BAD_RECOVERY_KEY'; return e; };
  // CR-3: the private data re-encrypted is the private data stored when the change commits (see rotate). With a recovery key on, opts.keepRecovery
  // (the current key, typed) keeps it, or opts.newRecoveryKey (a new key already shown and retyped) replaces it; with neither the change is refused.
  async function changePassphrase(oldP, newP, opts) {
    const st = needBase();
    if (!st.priv) throw new Error('No private vault is set up.');
    let rec = null;
    if (hasRecovery(st)) {
      if (opts && typeof opts.keepRecovery === 'string' && opts.keepRecovery) {
        try { await V().unwrapWith(st.priv.wraps, { recovery: opts.keepRecovery }); } catch (e) { if (e && e.code === 'RECOVERY_KEY_FORMAT') throw e; throw wrongRecovery(); }
        rec = opts.keepRecovery;
      } else if (opts && typeof opts.newRecoveryKey === 'string' && opts.newRecoveryKey) { await V().parseRecoveryKey(opts.newRecoveryKey); rec = opts.newRecoveryKey; }
      else { const e = new Error('Type your current recovery key to keep it, or choose a new one.'); e.code = 'RECOVERY_CHOICE'; throw e; }
    }
    await rotate(oldP, newP, rec, 'private vault passphrase changed');
  }
  // Recovery key for the private vault. beginRecovery(pass) resolves to { key, finish(typed), cancel() }: key is shown once by the caller and
  // nothing changes until finish gets it retyped (all of it, or its last two groups). Works for turning on and for replacing.
  async function beginRecovery(pass) {
    const st = needBase();
    if (!st.priv) throw new Error('No private vault is set up.');
    if (!(await matches(st.priv, pass))) throw new Error('BAD_PRIVATE_PASSPHRASE');
    const text = await V().newRecoveryKey(), blob0 = st.priv;
    let live = true;
    return {
      key: text,
      cancel() { live = false; },
      finish: async (typed) => {
        if (!live || needBase().priv !== blob0) throw new Error('That recovery key is no longer valid. Start again.');
        if (!V().retypeMatches(text, typed)) { const e = new Error('That is not the recovery key shown. Check it against the key on screen and try again.'); e.code = 'RECOVERY_RETYPE'; throw e; }
        await rotate(pass, pass, text, hasRecovery(needBase()) ? 'private vault recovery key replaced' : 'private vault recovery key on');
        live = false;
      },
    };
  }
  async function turnOffRecovery(pass) {
    if (!needBase().priv) throw new Error('No private vault is set up.');
    await rotate(pass, pass, null, 'private vault recovery key off');
  }
  // Forgot the private passphrase: check the recovery key (nothing is written), then prepare(newPass) resolves to { key, finish(typed) }:
  // a new data key, the new passphrase and a new recovery key (the key used stops working). The vault is open afterwards.
  async function openWithRecovery(recText) {
    const st = needBase();
    if (!st.priv) throw new Error('No private vault is set up.');
    if (st.priv.v !== 2 || !hasRecovery(st)) throw wrongRecovery();
    const chk = await decryptBlob(st.priv, { recovery: recText }); scrub(chk.p);
    const blob0 = st.priv;
    let live = true;
    return {
      cancel() { live = false; },
      prepare: async (newPass) => {
        V().checkPassphrase(newPass);
        if (await S().matchesMain(newPass)) throw new Error('The private passphrase must be different from your main passphrase.');
        const text = await V().newRecoveryKey();
        return {
          key: text,
          finish: async (typed) => {
            if (!live || needBase().priv !== blob0) throw new Error('That recovery key is no longer valid. Start again.');
            if (!V().retypeMatches(text, typed)) { const e = new Error('That is not the recovery key shown. Check it against the key on screen and try again.'); e.code = 'RECOVERY_RETYPE'; throw e; }
            await rotate({ recovery: recText }, newPass, text, 'private vault recovered with recovery key');
            live = false;
            await open(newPass);
          },
        };
      },
    };
  }
  async function destroy() {
    return pserial(async () => {
      needBase();
      close('system');
      await S().commit((x) => {
        delete x.priv;
        if (!Array.isArray(x.audit)) x.audit = [];
        x.audit.push({ ts: new Date().toISOString(), action: 'private vault destroyed' });
        while (x.audit.length > 200) x.audit.shift();
      });
    });
  }

  // ---- views ----
  function view(st) {
    if (!isOpen() || !st || !st.priv || viewBase.has(st)) return st;
    const m = merge(st, inner);
    overlay(m.out, inner.links, true);
    // SEC-85: archived years read the private vault's own figures on top of the public ones (view only; never written to the main state).
    if (inner.summaries && L.archive) m.out.summaries = L.archive.addSummaries(st.summaries, inner.summaries, st.archives);
    viewBase.set(m.out, st);
    return m.out;
  }
  const isView = (s) => viewBase.has(s);
  const mainOnly = (s) => (viewBase.has(s) ? viewBase.get(s) : s);
  const isPrivateRecord = (r) => privRecs.has(r);

  // ---- the single write path ----
  // fn mutates a state-shaped working copy (public and private records together, overlays applied). Afterwards every record is
  // routed to the main state or the inner plaintext by where it lives, in one write. Closed: plain store.commit.
  // o: { newPrivate, moveIn:{c:Set}, moveOut:{c:Set}, audit, from, noInherit:[collections] }
  // SEC-65: wellbeing values live only in the private vault. No write may add a wellbeing entry to the main state (earlier thin
  // mood entries already there stay until they are moved in).
  const isWbEntry = (e) => !!e && e.domain === 'wellbeing';
  function noWellbeing(fn) {
    return async (st, wb) => {
      const had = new Set((Array.isArray(st.entries) ? st.entries : []).filter(isWbEntry).map((e) => e.id));
      if (fn) await fn(st, wb);
      if ((Array.isArray(st.entries) ? st.entries : []).some((e) => isWbEntry(e) && !had.has(e.id))) throw new Error('Wellbeing is kept only in the private vault. Use the Wellbeing check-in.');
    };
  }
  function write(fn, o) {
    o = o || {};
    fn = noWellbeing(fn);
    if (!isOpen()) {
      if (o.newPrivate || o.moveIn || o.moveOut || o.summaries) return Promise.reject(new Error('The private vault is closed.'));
      return S().commit(closedMarks(fn));
    }
    return pserial(() => writeRaw(fn, o));
  }
  function writeRaw(fn, o) {
    return (async () => {
      if (!isOpen()) throw new Error('The private vault is closed.');
      const k = key, before = inner, wr = wraps;
      let next = null, next_wb = null, work = null, wb = null;
      try {
      await S().commit(async (st) => {
        if (!st.priv || st.priv.rev !== before.rev) throw new Error('The private vault changed. Close it and open it again.');
        const m = merge(st, before);
        work = clone(m.out);
        overlay(work, before.links, false);
        const idsBefore = keySets(work);
        wb = clone(before.wellbeing);
        if (fn) await fn(work, wb);
        // Did this write change or remove a private record? (Only asked when it also created records; see split.)
        const privChanged = () => COLLECTIONS.some((c) => {
          if (!m.privKeys[c].size) return false;
          const now = new Map(listOf(work, c).map((r) => [keyOf(c, r), r]));
          for (const r of (before.records[c] || [])) { const kk = keyOf(c, r); if (!m.privKeys[c].has(kk)) continue; const w = now.get(kk); if (!w || JSON.stringify(w) !== JSON.stringify(r)) return true; }
          return false;
        });
        if (L.wellbeing) { try { next_wb = L.wellbeing.clean(wb); } catch (e) { throw bad('private wellbeing data is not valid'); } } else next_wb = wb;
        if (o.audit) { if (!Array.isArray(work.audit)) work.audit = []; work.audit.push({ ts: new Date().toISOString(), action: o.audit }); while (work.audit.length > 200) work.audit.shift(); }
        delete work.priv;
        const clean = S().validateState(work, PRIVATE_OK);
        const sp = split(clean, { privKeys: m.privKeys, shadow: m.shadow, idsBefore, moveIn: o.moveIn || {}, moveOut: o.moveOut || {}, newPrivate: !!o.newPrivate, from: Array.isArray(o.from) ? o.from : [], noInherit: Array.isArray(o.noInherit) ? o.noInherit.filter((c) => COLLECTIONS.includes(c)) : [], privChanged });
        next = { schema: 1, rev: before.rev + 1, records: sp.records, links: sp.links, wellbeing: next_wb };
        if (Array.isArray(before.notes) && before.notes.length) next.notes = clone(before.notes); // v2.5.0: record writes keep the private notes
        // SEC-85: archiving sets a year's private figures and restoring removes them, in the same write as the records.
        const sums = Object.assign({}, before.summaries ? clone(before.summaries) : {});
        if (o.summaries) { for (const y of Object.keys(o.summaries.set || {})) sums[y] = clone(o.summaries.set[y]); for (const y of o.summaries.del || []) delete sums[y]; }
        if (Object.keys(sums).length) next.summaries = L.archive ? L.archive.cleanPrivSummaries(sums) : sums;
        if (key !== k) throw new Error('The private vault is closed.');
        const blob = await sealPlain(next, k, wr, sp.pub);
        if (key !== k) throw new Error('The private vault is closed.');
        for (const f of Object.keys(st)) delete st[f];
        Object.assign(st, sp.pub, { priv: blob });
      });
      } catch (e) { scrub(next); scrubState(work); scrubWb(wb); throw e; }
      // Success: drop the working copy's references only (its records were copied by validateState, never shared, but the stored state must never be touched here).
      if (work) for (const f of Object.keys(work)) delete work[f];
      scrubWb(wb);
      // SEC-64: the vault closed while the write was being stored. The write is saved (encrypted); only the plaintext is dropped.
      if (key !== k) { scrub(next); return; }
      inner = next; scrub(before); markRecs(next); touch();
    })();
  }
  // Part B and other inner-only changes: fn mutates a copy of the inner plaintext (records, links and wellbeing); one write.
  function commit(fn) {
    if (!isOpen()) return Promise.reject(new Error('The private vault is closed.'));
    return pserial(async () => {
      if (!isOpen()) throw new Error('The private vault is closed.');
      const k = key, before = inner, wr = wraps;
      const next = clone(before);
      let w = null;
      try {
        await fn(next);
        if (key !== k) throw new Error('The private vault is closed.');
        next.rev = before.rev + 1;
        checkInner(next, next.rev);
        await S().commit(async (st) => {
          if (!st.priv || st.priv.rev !== before.rev) throw new Error('The private vault changed. Close it and open it again.');
          const m = merge(st, next); w = clone(m.out); overlay(w, next.links, false);
          S().validateState(w, PRIVATE_OK);
          if (key !== k) throw new Error('The private vault is closed.');
          const blob = await sealPlain(next, k, wr, st);
          if (key !== k) throw new Error('The private vault is closed.');
          st.priv = blob;
        });
      } catch (e) { scrub(next); scrubState(w); throw e; }
      scrubState(w);
      // SEC-64: closed while the write was being stored: it is saved (encrypted); only the plaintext is dropped.
      if (key !== k) { scrub(next); return; }
      inner = next; scrub(before); markRecs(next); touch();
    });
  }
  const getWellbeing = () => { if (!isOpen()) throw new Error('The private vault is closed.'); return clone(inner.wellbeing); };
  // v2.5.0: a copy of the private notes (only while open).
  const getNotes = () => { if (!isOpen()) throw new Error('The private vault is closed.'); return Array.isArray(inner.notes) ? clone(inner.notes) : []; };

  // ---- moving ----
  const CHILDREN = {
    people: [['contacts', 'personId']],
    learningItems: [['studySessions', 'itemId'], ['takeaways', 'itemId']],
    projects: [['entries', 'projectId'], ['recurring', 'projectId'], ['projects', 'parentId'], ['invoices', 'projectId'], ['trips', 'projectId'], ['clients', 'projectId'], ['shows', 'projectId'], ['sites', 'projectId']],
    clients: [['invoices', 'clientId']],
    payees: [['entries', 'payeeId']],
    accounts: [['entries', 'accountId']],
    properties: [['maintenance', 'propertyId']],
    vehicles: [['maintenance', 'vehicleId']],
    groups: [['people', 'groupId']],
  };
  // Everything that has to move with (c, id): its pair (activity and expense), a habit's ticks, and with `children` its children.
  function closure(st, c, id, children) {
    if (!COLLECTIONS.includes(c)) throw new Error('Unknown collection');
    // SEC-68: indexes built once per call, so a parent with tens of thousands of children is linear, not quadratic.
    const byKey = {}, byRef = {};
    const rec = (cc, k) => { if (!byKey[cc]) byKey[cc] = new Map(listOf(st, cc).map((r) => [keyOf(cc, r), r])); return byKey[cc].get(k); };
    const refs = (cc, f, v) => {
      const t = cc + '\u0000' + f;
      if (!byRef[t]) { const m = new Map(); for (const r of listOf(st, cc)) { const x = r[f]; if (typeof x === 'string') { if (!m.has(x)) m.set(x, []); m.get(x).push(r); } } byRef[t] = m; }
      return byRef[t].get(v) || [];
    };
    const seen = new Set(), out = [], q = [[c, id]];
    for (let qi = 0; qi < q.length; qi++) {
      const [cc, k] = q[qi], tag = cc + '\u0000' + k;
      if (seen.has(tag)) continue;
      const r0 = rec(cc, k);
      if (!r0) { if (cc === c && k === id) throw new Error('That item no longer exists.'); continue; }
      seen.add(tag); out.push([cc, k]);
      if (cc === 'activities' && r0.expenseId) q.push(['entries', r0.expenseId]);
      if (cc === 'invoices' && r0.incomeId) q.push(['entries', r0.incomeId]);
      if (cc === 'entries') { for (const a of refs('activities', 'expenseId', k)) q.push(['activities', a.id]); for (const a of refs('invoices', 'incomeId', k)) q.push(['invoices', a.id]); }
      if (cc === 'shows') { for (const a of refs('episodes', 'showId', k)) q.push(['episodes', a.id]); for (const a of refs('platformStats', 'showId', k)) q.push(['platformStats', a.id]); }
      if (cc === 'episodes') for (const a of refs('platformStats', 'episodeId', k)) q.push(['platformStats', a.id]);
      if (cc === 'sites') for (const a of refs('siteTraffic', 'siteId', k)) q.push(['siteTraffic', a.id]);
      if (cc === 'habits') for (const t of refs('habitLog', 'habitId', k)) q.push(['habitLog', keyOf('habitLog', t)]);
      if (cc === 'meals') for (const t of refs('mealLog', 'mealId', k)) q.push(['mealLog', t.id]);
      if (children) for (const [ch, f] of CHILDREN[cc] || []) for (const r of refs(ch, f, k)) if (ch !== 'entries' || (cc === 'accounts' ? r.type === 'balance' : (r.type === 'outcome' || r.type === 'income' || r.type === 'expense'))) q.push([ch, keyOf(ch, r)]);
    }
    return out;
  }
  function childrenOf(st, c, id) {
    const all = closure(st, c, id, true), base = new Set(closure(st, c, id, false).map((x) => x[0] + '\u0000' + x[1]));
    return all.filter((x) => !base.has(x[0] + '\u0000' + x[1])).map((x) => ({ collection: x[0], id: x[1] }));
  }
  const toSets = (list) => { const o = {}; for (const [c, k] of list) (o[c] = o[c] || new Set()).add(k); return o; };
  async function move(dir, c, id, opts) {
    if (!isOpen()) throw new Error('Open the private vault first.');
    const st = view(S().getState()), want = dir === 'in';
    const base = S().getState(), pk = {}, bk = {};
    const inPriv = (cc, k) => { if (!pk[cc]) pk[cc] = new Set((inner.records[cc] || []).map((r) => keyOf(cc, r))); return pk[cc].has(k); };
    const inBase = (cc, k) => { if (!bk[cc]) bk[cc] = new Set(listOf(base, cc).map((r) => keyOf(cc, r))); return bk[cc].has(k); };
    const list = closure(st, c, id, !!(opts && opts.children)).filter(([cc, k]) => {
      const priv = inPriv(cc, k) && !inBase(cc, k);
      return want ? !priv : priv;
    });
    if (!list.length) return 0;
    // SEC-121: an episode or a platform number cannot leave while its show stays private, nor a traffic month while its site does (the
    // public record would point at a private parent). Refused before anything is written, with a plain message.
    if (!want) {
      const going = new Set(list.map(([cc, k]) => cc + '\u0000' + k));
      for (const [cc, k] of list) {
        // SEC-140 (v2.1.0): the same holds for a logged meal while its saved meal stays private.
        const need = cc === 'episodes' || cc === 'platformStats' ? ['shows', 'showId', 'show'] : cc === 'siteTraffic' ? ['sites', 'siteId', 'site'] : cc === 'mealLog' ? ['meals', 'mealId', 'saved meal'] : null;
        if (!need) continue;
        const r = listOf(st, cc).find((x) => keyOf(cc, x) === k), pid = r && r[need[1]];
        if (typeof pid === 'string' && inPriv(need[0], pid) && !inBase(need[0], pid) && !going.has(need[0] + '\u0000' + pid)) throw new Error('Its ' + need[2] + ' is in the private vault. Move the ' + need[2] + ' out instead; it takes this with it.');
      }
    }
    for (const [cc, k] of list) {
      if (want && inPriv(cc, k)) throw new Error('A private item with the same name already exists.');
      if (want && cc === 'cycle' && inner.records.cycle && inner.records.cycle.length) throw new Error('A training cycle is already in the private vault.');
      if (!want && cc === 'cycle' && S().getState().cycle) throw new Error('A training cycle already exists outside the private vault.');
    }
    await writeRaw(null, { [want ? 'moveIn' : 'moveOut']: toSets(list), audit: want ? 'private vault moved in' : 'private vault moved out' });
    return list.length;
  }
  function isPrivateKey(c, k) {
    if (!isOpen()) return false;
    const base = S().getState();
    return (inner.records[c] || []).some((r) => keyOf(c, r) === k) && !listOf(base, c).some((r) => keyOf(c, r) === k);
  }
  const moveIn = (c, id, opts) => pserial(() => move('in', c, id, opts));
  const moveOut = (c, id, opts) => pserial(() => move('out', c, id, opts));
  // Which collection keys are private right now (open only): for UI badges and routing checks.
  function isPrivate(c, id) { return isPrivateKey(c, id); }
  // v1.2.0 part B: archive files keep a year's private records in a box under the private key (own fresh IV). Since v1.8.0 the box carries the
  // private vault's wraps (so the private passphrase or recovery key in force then opens it); a v1 box names the vault's salt instead and still opens.
  // The key itself never leaves this module.
  async function sealBox(obj) {
    if (!isOpen()) throw new Error('The private vault is closed.');
    const k = key, wr = wraps;
    const { iv, ct } = await V().encrypt(k, obj);
    if (key !== k) throw new Error('The private vault is closed.');
    return { wraps: clone(wr), iv, ct };
  }
  async function openBox(box, pass) {
    const v2 = !!box && typeof box === 'object' && Array.isArray(box.wraps);
    let wr = null;
    if (v2) { try { wr = V().cleanWraps(box.wraps); } catch (e) { throw new Error('BAD_PRIVATE_PASSPHRASE'); } }
    else if (!box || typeof box !== 'object' || !box.kdf || typeof box.kdf.salt !== 'string' || !/^[A-Za-z0-9+/]{22}==$/.test(box.kdf.salt)) throw new Error('BAD_PRIVATE_PASSPHRASE');
    const same = v2 && isOpen() && JSON.stringify(wr) === JSON.stringify(wraps);
    let k = null;
    if (same) k = key;
    else if (typeof pass === 'string' && pass || (pass && typeof pass === 'object' && pass.recovery)) {
      try { k = v2 ? (await V().unwrapWith(wr, pass)).key : await v1key(pass, { kdf: { salt: box.kdf.salt } }); }
      catch (e) { if (e && e.code === 'RECOVERY_KEY_FORMAT') throw e; throw badPass(pass); }
    }
    else { const e = new Error(isOpen() ? 'This archive was sealed with an earlier private passphrase. Enter it to continue.' : 'The private vault is closed.'); e.code = isOpen() ? 'NEED_PRIVATE_PASSPHRASE' : 'PRIVATE_CLOSED'; throw e; }
    try { return await V().decrypt(k, box); } catch (e) { throw new Error('BAD_PRIVATE_PASSPHRASE'); }
  }

  // v2.6.3: merge sync. Both this device and the sync copy changed the private vault since the last sync. With the vault open (its key in
  // memory), the two copies (and the copy as last synced, when it opens with the same key) are decrypted here, merged record by record
  // (merge.mergeInner) and sealed again under the same key. Never stored here: the caller uploads and applies it.
  // blobs: { base, local, remote } (outer blobs); pub: the merged main state. Returns { state (pub with the merged blob), conflicts },
  // { closed: true } when the vault is not open, or null when the copies use different private passphrases (not merged).
  async function mergeForSync(blobs, pub, prefer) {
    return pserial(async () => {
      if (!isOpen()) return { closed: true };
      const k = key, wr = wraps;
      const sameKey = (b) => !!b && b.v === 2 && JSON.stringify(b.wraps) === JSON.stringify(wr);
      if (!sameKey(blobs.local) || !sameKey(blobs.remote)) return null;
      const dec = async (b) => checkInner(await V().decrypt(k, b), b.rev);
      let li = null, ri = null, bi = null, out = null, w = null;
      try {
        try { li = await dec(blobs.local); ri = await dec(blobs.remote); } catch (e) { return null; }
        if (sameKey(blobs.base)) { try { bi = await dec(blobs.base); } catch (e) { bi = null; } }
        const m = L.merge.mergeInner(bi, li, ri, { prefer });
        out = m.inner;
        out.schema = 1; out.rev = Math.max(li.rev, ri.rev) + 1;
        if (!isObj(out.records)) out.records = {};
        if (!Array.isArray(out.links)) out.links = [];
        if (!isObj(out.wellbeing)) out.wellbeing = {};
        try { checkInner(out, out.rev); } catch (e) { return null; }
        // A record that is private on either side stays private: a public copy of it (kept because it was edited on the other device
        // before it was moved in) is dropped from the main state.
        const p2 = clone(pub);
        delete p2.priv;
        for (const c of COLLECTIONS) {
          if (c === 'cycle') continue;
          const recs = out.records[c] || [];
          if (!recs.length || !Array.isArray(p2[c])) continue;
          const ks = new Set(recs.map((r) => keyOf(c, r)));
          p2[c] = p2[c].filter((r) => !ks.has(keyOf(c, r)));
        }
        const v = merge(p2, out); w = clone(v.out); overlay(w, out.links, false);
        try { S().validateState(w, PRIVATE_OK); } catch (e) { return null; }
        if (key !== k) return { closed: true };
        p2.priv = await sealPlain(out, k, wr, p2);
        return { state: p2, conflicts: m.conflicts.map((x) => Object.assign({}, x, { area: 'priv', label: 'private ' + x.label })) };
      } finally { scrub(li); scrub(ri); scrub(bi); scrub(out); scrubState(w); }
    });
  }

  L.priv = {
    mergeForSync, COLLECTIONS, MARK_NAMES, isSetUp, setUp, open, close, isOpen, view, commit, write, moveIn, moveOut, childrenOf, changePassphrase, hasRecovery, beginRecovery, turnOffRecovery, openWithRecovery, destroy, marks,
    touch, checkExpiry, onClose, sealBox, openBox, isView, mainOnly, isPrivateRecord, isPrivate, cleanBlob, matches, getWellbeing, getNotes, secsLeft: () => (isOpen() ? Math.max(0, Math.ceil((deadline - Date.now()) / 1000)) : 0),
  };
})();
