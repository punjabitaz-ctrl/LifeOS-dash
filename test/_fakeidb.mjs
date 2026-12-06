// A small stand-in for IndexedDB (no browser here): one key-value store per database, asynchronous like the real thing, values copied
// in and out. Enough for the v2.7.0 alert store shared by push-ui.js and sw.js.
export function fakeIDB() {
  const dbs = new Map(), later = (f) => setTimeout(f, 0);
  return {
    dbs,
    open(name) {
      const r = {};
      later(() => {
        const fresh = !dbs.has(name);
        if (fresh) dbs.set(name, new Map());
        const stores = dbs.get(name);
        r.result = {
          objectStoreNames: { contains: (s) => stores.has(s) },
          createObjectStore: (s) => { stores.set(s, new Map()); },
          close() {},
          transaction(s) {
            const m = stores.get(s), t = {};
            t.objectStore = () => ({
              get(k) { const q = {}; later(() => { q.result = m.has(k) ? structuredClone(m.get(k)) : undefined; if (q.onsuccess) q.onsuccess(); }); return q; },
              put(v, k) { m.set(k, structuredClone(v)); },
              delete(k) { m.delete(k); },
            });
            later(() => later(() => { if (t.oncomplete) t.oncomplete(); }));
            return t;
          },
        };
        if (fresh && r.onupgradeneeded) r.onupgradeneeded();
        if (r.onsuccess) r.onsuccess();
      });
      return r;
    },
    deleteDatabase(name) { const r = {}; later(() => { dbs.delete(name); if (r.onsuccess) r.onsuccess(); }); return r; },
    // The store's contents, creating it as the app would on first use.
    kv(name) { const n = name || 'lifeos-nudge'; if (!dbs.has(n)) dbs.set(n, new Map()); const d = dbs.get(n); if (!d.has('kv')) d.set('kv', new Map()); return d.get('kv'); },
  };
}
