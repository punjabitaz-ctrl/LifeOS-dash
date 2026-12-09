(function () {
  'use strict';
  // v2.6.3: merge sync. When this device and the sync copy (Google Drive or the NAS) both changed since the last sync, the two vaults are
  // merged against what this device last synced (the base, kept sealed on this device by store.saveSyncBase), one record and one field
  // at a time, instead of asking the owner to keep one whole copy:
  //   - a change made on one side only is taken;
  //   - a record added on either side is kept; a record deleted on one side and unchanged on the other is deleted;
  //   - a record deleted on one side and edited on the other is kept (an edit beats a delete);
  //   - a field changed differently on both sides takes the newer change (the record's own updatedAt when both have one, else the copy
  //     saved last) and is counted as a conflict; the copies from before the merge are kept on this device (store.keepPremerge).
  // Lists of records match by id (or a fixed key for the few lists without one); other lists merge as sets. Settings that describe this
  // device (sync and NAS bookkeeping, which copy is this vault's own, the AI provider and key, the setup checklist, diagnostics) are never
  // taken from the other copy. Without a base (the first merge on this device) nothing is treated as deleted: both sides are kept.
  const L = (globalThis.LifeOS = globalThis.LifeOS || {});
  const MISSING = Object.freeze({ missing: true });
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
  const has = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k);
  function stable(v) {
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
    return v === undefined ? 'undefined' : JSON.stringify(v);
  }
  const eq = (a, b) => a === b || (a !== MISSING && b !== MISSING && stable(a) === stable(b));
  const AUDIT_MAX = 200;

  // Paths whose value is always this device's own (never merged, never taken from the other copy).
  const DEVICE = new Set(['ops', 'settings.sync', 'settings.nas', 'settings.syncSlot', 'settings.provider', 'settings.setup']);
  // Lists whose records carry no id: the key that names a record (the same keys the private vault uses).
  const KEYS = {
    budgets: (r) => r.category, habitLog: (r) => r.habitId + '|' + r.date, countryTaxYears: (r) => r.country + '|' + r.year,
    'records.cycle': () => 'cycle', 'records.budgets': (r) => r.category, 'records.habitLog': (r) => r.habitId + '|' + r.date, 'records.countryTaxYears': (r) => r.country + '|' + r.year,
  };
  const LABELS = {
    entries: 'entries', accounts: 'accounts', recurring: 'recurring items', budgets: 'budgets', categories: 'categories', projects: 'projects', pipeline: 'pipeline items',
    goals: 'goals', properties: 'properties', vehicles: 'vehicles', maintenance: 'maintenance items', renewals: 'renewals', documents: 'documents', taxItems: 'tax checklist items',
    learningItems: 'learning items', studySessions: 'study sessions', takeaways: 'takeaways', activities: 'activities', groups: 'groups', people: 'people', contacts: 'logged contacts',
    payees: 'payees', invoices: 'invoices', trips: 'trips', taxPayments: 'tax payments', taxYears: 'tax years', clients: 'clients', shows: 'shows', episodes: 'episodes',
    platformStats: 'platform numbers', sites: 'sites', siteTraffic: 'site traffic', habits: 'daily checks', habitLog: 'daily check ticks', meals: 'saved meals', mealLog: 'logged meals',
    countryTax: 'country tax amounts', countryTaxYears: 'country tax years', progress: 'progress projects', memory: 'review memory', settings: 'settings', cycle: 'training cycle',
    priv: 'private vault', records: 'private records', wellbeing: 'wellbeing check-ins', notes: 'private notes', links: 'private links', nudges: 'nudges and alerts',
  };
  const label = (top) => LABELS[top] || top;

  function keyFnFor(path, lists) {
    if (KEYS[path]) return KEYS[path];
    let any = false;
    for (const a of lists) {
      if (!Array.isArray(a)) continue;
      for (const x of a) { if (!isObj(x) || typeof x.id !== 'string' || !x.id) return null; any = true; }
    }
    return any ? (r) => r.id : null;
  }
  // Newer side for a record changed on both sides: its own updatedAt when both carry one and they differ, else the copy-level choice.
  function preferFor(l, r, prefer) {
    if (isObj(l) && isObj(r) && typeof l.updatedAt === 'string' && typeof r.updatedAt === 'string' && l.updatedAt !== r.updatedAt) return l.updatedAt > r.updatedAt ? 'local' : 'remote';
    return prefer;
  }
  function conflict(ctx, path, l, r, prefer) {
    const top = path.split('.')[0] || 'vault';
    ctx.conflicts.set(top, (ctx.conflicts.get(top) || 0) + 1);
    return clone(prefer === 'remote' ? r : l);
  }

  // Three-way merge of one value. b may be MISSING (no base, or the key was not there).
  function m3(b, l, r, path, ctx, prefer) {
    if (eq(l, r)) return clone(l);
    if (b !== MISSING && eq(l, b)) return clone(r);
    if (b !== MISSING && eq(r, b)) return clone(l);
    if (isObj(l) && isObj(r)) return mObj(isObj(b) ? b : MISSING, l, r, path, ctx, prefer);
    if (Array.isArray(l) && Array.isArray(r)) return mArr(Array.isArray(b) ? b : MISSING, l, r, path, ctx, prefer);
    return conflict(ctx, path, l, r, prefer);
  }
  function mObj(b, l, r, path, ctx, prefer) {
    const out = {};
    const keys = Object.keys(l).concat(Object.keys(r).filter((k) => !has(l, k)));
    for (const k of keys) {
      const p = path ? path + '.' + k : k;
      const lv = has(l, k) ? l[k] : MISSING, rv = has(r, k) ? r[k] : MISSING, bv = has(b, k) ? b[k] : MISSING;
      if (ctx.special && ctx.special[p]) { const v = ctx.special[p](bv, lv, rv); if (v !== MISSING) out[k] = v; continue; }
      if (lv === MISSING) {
        if (bv !== MISSING && eq(rv, bv)) continue; // removed here, unchanged there
        out[k] = clone(rv); continue; // added there, or changed there (an edit beats a removal)
      }
      if (rv === MISSING) {
        if (bv !== MISSING && eq(lv, bv)) continue; // removed there, unchanged here
        out[k] = clone(lv); continue;
      }
      out[k] = m3(bv, lv, rv, p, ctx, prefer);
    }
    return out;
  }
  function mArr(b, l, r, path, ctx, prefer) {
    const kf = keyFnFor(path, [b === MISSING ? null : b, l, r]);
    if (kf) {
      const lm = new Map(), rm = new Map(), bm = b === MISSING ? null : new Map();
      let dup = false;
      for (const x of l) { const k = kf(x); if (lm.has(k)) dup = true; lm.set(k, x); }
      for (const x of r) { const k = kf(x); if (rm.has(k)) dup = true; rm.set(k, x); }
      if (bm) for (const x of b) bm.set(kf(x), x);
      if (!dup) {
        const out = [];
        for (const x of l) {
          const k = kf(x), bx = bm && bm.has(k) ? bm.get(k) : MISSING;
          if (rm.has(k)) { const y = rm.get(k); out.push(m3(bx, x, y, path, ctx, preferFor(x, y, prefer))); continue; }
          if (bx !== MISSING && eq(bx, x)) continue; // deleted there, unchanged here
          if (bx !== MISSING) ctx.revived.push(path.split('.')[0]); // deleted there, edited here: kept
          out.push(clone(x));
        }
        for (const y of r) {
          const k = kf(y);
          if (lm.has(k)) continue;
          const bx = bm && bm.has(k) ? bm.get(k) : MISSING;
          if (bx !== MISSING && eq(bx, y)) continue; // deleted here, unchanged there
          if (bx !== MISSING) ctx.revived.push(path.split('.')[0]);
          out.push(clone(y));
        }
        return out;
      }
    }
    // A list of plain values (or records without a key): merged as a set. What the other side removed since the base goes, what it added comes in.
    const ls = l.map(stable), rs = new Set(r.map(stable)), bs = b === MISSING ? null : new Set(b.map(stable)), lset = new Set(ls);
    const out = [];
    l.forEach((x, i) => { const s = ls[i]; if (bs && bs.has(s) && !rs.has(s)) return; out.push(clone(x)); });
    for (const y of r) { const s = stable(y); if (lset.has(s) || (bs && bs.has(s))) continue; lset.add(s); out.push(clone(y)); }
    return out;
  }

  // The audit list: both sides' lines, oldest first, the newest 200 kept.
  function mergeAudit(bv, lv, rv) {
    const a = (Array.isArray(lv) ? lv : []).concat(Array.isArray(rv) ? rv : []);
    const seen = new Set(), out = [];
    for (const x of a) { const s = stable(x); if (seen.has(s)) continue; seen.add(s); out.push(clone(x)); }
    out.sort((x, y) => String(x && x.ts).localeCompare(String(y && y.ts)));
    return out.slice(-AUDIT_MAX);
  }
  // The notes keys: this device's first (the key in use stays), then any the other copy adds.
  function mergeNotesKeys(bv, lv, rv) {
    if (L.notes && typeof L.notes.mergeKeys === 'function') { const mk = L.notes.mergeKeys(lv === MISSING ? undefined : lv, rv === MISSING ? undefined : rv); return mk ? clone(mk) : MISSING; }
    return lv === MISSING ? MISSING : clone(lv);
  }
  const keepLocal = (bv, lv) => (lv === MISSING ? MISSING : clone(lv));
  // v2.8.0: what nudges learned (nudges.words: { list: { line: [shown, answered, day last shown] } }). Counts changed on both sides take
  // the larger of each number per line, never a conflict. A side that started learning over (now empty, though the base was not) wins.
  function mergeCounts(bv, lv, rv) {
    if (eq(lv, rv)) return lv === MISSING ? MISSING : clone(lv);
    if (bv !== MISSING && eq(lv, bv)) return rv === MISSING ? MISSING : clone(rv);
    if (bv !== MISSING && eq(rv, bv)) return lv === MISSING ? MISSING : clone(lv);
    const empty = (v) => isObj(v) && !Object.keys(v).length;
    if (isObj(bv) && Object.keys(bv).length && (empty(lv) || empty(rv))) return {};
    const a = isObj(lv) ? lv : {}, b = isObj(rv) ? rv : {}, out = {}, num = (v) => (typeof v === 'number' && isFinite(v) ? v : 0);
    for (const k of new Set(Object.keys(a).concat(Object.keys(b)))) {
      const x = isObj(a[k]) ? a[k] : {}, y = isObj(b[k]) ? b[k] : {}, o = {};
      for (const i of new Set(Object.keys(x).concat(Object.keys(y)))) {
        const p = Array.isArray(x[i]) ? x[i] : [], q = Array.isArray(y[i]) ? y[i] : [];
        const sh = Math.max(num(p[0]), num(q[0])), an = Math.min(sh, Math.max(num(p[1]), num(q[1])));
        o[i] = [sh, an, Math.max(num(p[2]), num(q[2]))];
      }
      out[k] = o;
    }
    return out;
  }

  // Merge two whole vault states against a base (or null). opts.prefer: 'local' | 'remote', the copy saved last (used for a field changed
  // on both sides when the record has no updatedAt of its own). Returns { state, conflicts: [{ area, count }], revived: [area], priv }:
  // priv is 'same' | 'local' | 'remote' | 'both' (which side changed the private vault since the base); for 'both' the state holds this
  // device's private vault and the caller merges the two private vaults (priv.mergeForSync, which needs the private vault open).
  function mergeState(base, local, remote, opts) {
    const prefer = opts && opts.prefer === 'remote' ? 'remote' : 'local';
    const ctx = { conflicts: new Map(), revived: [], special: {} };
    for (const p of DEVICE) ctx.special[p] = keepLocal;
    ctx.special.audit = mergeAudit;
    ctx.special.notesKeys = mergeNotesKeys;
    ctx.special['nudges.words'] = mergeCounts;
    let priv = 'same';
    ctx.special.priv = (bv, lv, rv) => {
      if (eq(lv, rv)) return lv === MISSING ? MISSING : clone(lv);
      if (bv !== MISSING ? eq(lv, bv) : lv === MISSING) { priv = 'remote'; return rv === MISSING ? MISSING : clone(rv); }
      if (bv !== MISSING ? eq(rv, bv) : rv === MISSING) { priv = 'local'; return lv === MISSING ? MISSING : clone(lv); }
      priv = 'both';
      return lv === MISSING ? clone(rv) : clone(lv);
    };
    const b = base && isObj(base) ? base : MISSING;
    const state = mObj(b, local, remote, '', ctx, prefer);
    return { state, conflicts: Array.from(ctx.conflicts, ([area, count]) => ({ area, label: label(area), count })), revived: Array.from(new Set(ctx.revived)), priv };
  }
  // The private vault's inner data (records by collection, links, wellbeing, summaries, notes). keyOf(collection, record) names a record.
  function mergeInner(base, local, remote, opts) {
    const prefer = opts && opts.prefer === 'remote' ? 'remote' : 'local';
    const ctx = { conflicts: new Map(), revived: [], special: { schema: keepLocal, rev: keepLocal } };
    const b = base && isObj(base) ? base : MISSING;
    const out = mObj(b, local, remote, '', ctx, prefer);
    return { inner: out, conflicts: Array.from(ctx.conflicts, ([area, count]) => ({ area, label: label(area), count })) };
  }

  // How many records (or values) differ between two states, for the "came in" and "went out" counts. Device settings and the audit are left out.
  function changes(a, b) {
    let n = 0;
    const keys = new Set(Object.keys(a || {}).concat(Object.keys(b || {})));
    for (const k of keys) {
      if (k === 'audit' || k === 'ops' || k === 'notesKeys') continue;
      const x = a ? a[k] : undefined, y = b ? b[k] : undefined;
      if (k === 'settings') {
        const sk = new Set(Object.keys(x || {}).concat(Object.keys(y || {})));
        for (const s of sk) if (!DEVICE.has('settings.' + s) && !eq(x && x[s], y && y[s])) n++;
        continue;
      }
      if (Array.isArray(x) && Array.isArray(y)) {
        const kf = keyFnFor(k, [x, y]);
        if (kf) {
          const xm = new Map(x.map((r) => [kf(r), stable(r)])), ym = new Map(y.map((r) => [kf(r), stable(r)]));
          for (const [id, s] of xm) if (ym.get(id) !== s) n++;
          for (const id of ym.keys()) if (!xm.has(id)) n++;
          continue;
        }
      }
      if (!eq(x === undefined ? MISSING : x, y === undefined ? MISSING : y)) n++;
    }
    return n;
  }

  // ---- the sync step (shared by Google Drive and the NAS) ----
  const err = (code, message) => { const e = L.sync && L.sync._shared ? L.sync._shared.err(code, message) : new Error(message); e.code = code; return e; };
  const content = (st) => { const s = clone(st); delete s.audit; delete s.ops; if (s.settings) for (const p of DEVICE) if (p.indexOf('settings.') === 0) delete s.settings[p.slice(9)]; return s; };
  const sameContent = (a, b) => stable(content(a)) === stable(content(b));
  // Called by sync.run / nas.run ({ merge: true }) when the other copy changed since the last sync. c: { target: 'drive' | 'nas', where (for
  // the audit), info (the inspected other copy), remoteText, lastRev, localChanged, keyDiffers, fp, write(text) -> tag, remoteTag,
  // book(rev, tag, action, fp, keySalt) }. Returns a result ({ kind: 'downloaded' | 'merged' | 'needs-private', ... }), or null when the
  // copies cannot be merged safely (another passphrase, an older format that would drop data, different archived years, different private
  // vault passphrases, or a merge that does not validate): the caller then asks the owner to choose a copy, as before 2.6.3.
  async function resolve(c) {
    const S = L.store, fingerprint = L.sync._shared.fingerprint, info = c.info, rr = info.meta.rev;
    if (c.keyDiffers) return null;
    const cur = S.getState();
    const probe = Object.defineProperty(Object.assign({}, info.state), 'sourceSchema', { value: info.sourceSchema, enumerable: false });
    if (S.droppedData(cur, probe).length) return null;
    const local = clone(cur);
    const privOpen = () => !!(L.priv && L.priv.isOpen());
    // Only the other copy changed: take it whole (this device's own settings stay), unless this device changed while it was read.
    if (!c.localChanged && (await fingerprint(S.getState())) === c.fp) {
      if (L.priv && !eq(local.priv === undefined ? MISSING : local.priv, info.state.priv === undefined ? MISSING : info.state.priv)) L.priv.close('system');
      const afp = await fingerprint(info.state);
      await S.adoptEnvelope(info);
      await c.book(rr, c.remoteTag, 'sync: downloaded from ' + c.where, afp, S.saltId());
      await S.saveSyncBase(c.target, rr, info.state);
      return { kind: 'downloaded', rev: rr, target: c.target, incoming: changes(content(local), content(info.state)) };
    }
    // Both changed. Archived years move records out of the vault into year files; a year archived on one side only is not merged.
    if (stable(local.archives || []) !== stable(info.state.archives || [])) return null;
    const base = await S.loadSyncBase(c.target, c.lastRev);
    const prefer = String(info.meta.updatedAt) > String(S.getMeta().updatedAt) ? 'remote' : 'local';
    const r = mergeState(base, local, info.state, { prefer });
    let merged = r.state, conflicts = r.conflicts;
    if (r.priv === 'both') {
      if (!privOpen()) return { kind: 'needs-private', target: c.target };
      const pm = await L.priv.mergeForSync({ base: base ? base.priv : null, local: local.priv, remote: info.state.priv }, merged, prefer);
      if (!pm) return null;
      if (pm.closed) return { kind: 'needs-private', target: c.target };
      merged = pm.state;
      conflicts = conflicts.filter((x) => x.area !== 'priv').concat(pm.conflicts);
    }
    try { merged = S.validateState(merged); } catch (e) { return null; }
    // The other copy already holds everything this device changed: nothing goes up, this device takes the merge.
    const upload = !sameContent(merged, info.state);
    let rev = rr, tag = c.remoteTag;
    if (conflicts.length) await S.keepPremerge(c.target, await S.exportEnvelope(), c.remoteText);
    if (upload) {
      rev = Math.max(rr, c.lastRev, S.getMeta().rev) + 1;
      const sealed = await S.sealForSync(merged, rev);
      tag = await c.write(JSON.stringify(sealed.env));
    }
    // Apply here. Anything changed on this device while the copies were read and sent is merged on top (an edit made meanwhile wins
    // over the merge; the next sync sends it). A private vault replaced by the merge is closed first, as after a download.
    const privChanged = !eq(local.priv === undefined ? MISSING : local.priv, merged.priv === undefined ? MISSING : merged.priv);
    if (privChanged && L.priv) L.priv.close('system');
    await S.commit((x) => {
      const r2 = mergeState(local, x, merged, { prefer: 'local' });
      if (r2.priv === 'both') throw err('LOCAL_CHANGED', 'This device changed while syncing. Nothing on this device was replaced. Run sync again.');
      for (const k of Object.keys(x)) delete x[k];
      Object.assign(x, r2.state);
    });
    if (L.notes && !eq(local.notesKeys === undefined ? MISSING : local.notesKeys, merged.notesKeys === undefined ? MISSING : merged.notesKeys)) await L.notes.reloadKeys();
    const action = 'sync: merged with ' + c.where + (conflicts.length ? ' (' + conflicts.reduce((n, x) => n + x.count, 0) + ' changed on both)' : '');
    await c.book(rev, tag, action, await fingerprint(merged), S.saltId());
    await S.saveSyncBase(c.target, rev, merged);
    return {
      kind: 'merged', rev, target: c.target, uploaded: upload, firstMerge: !base,
      incoming: changes(content(local), content(merged)), outgoing: upload ? changes(content(info.state), content(merged)) : 0,
      conflicts, kept: r.revived, premerge: conflicts.length > 0,
    };
  }

  L.merge = { mergeState, mergeInner, changes, resolve, stable, eq: (a, b) => eq(a, b), DEVICE, label };
})();
