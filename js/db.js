// IndexedDB storage. 'summaries' is small (for the list), 'rides' holds full data,
// 'live' holds the autosave of a ride in progress.
const NAME = 'leanlog', VER = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(NAME, VER);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('summaries')) db.createObjectStore('summaries', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('rides')) db.createObjectStore('rides', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('live')) db.createObjectStore('live', { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}

function tx(store, mode, fn) {
  return open().then((db) => new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    const r = fn(s);
    if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  }));
}

// ride + summary written in ONE transaction, so a ride is either fully saved or not at all;
// 'strict' durability asks the browser to flush to disk before reporting success.
function saveBoth(ride, summary) {
  return open().then((db) => new Promise((res, rej) => {
    let t;
    try { t = db.transaction(['rides', 'summaries'], 'readwrite', { durability: 'strict' }); } catch { t = db.transaction(['rides', 'summaries'], 'readwrite'); }
    t.objectStore('rides').put(ride);
    t.objectStore('summaries').put(summary);
    t.oncomplete = () => res();
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  }));
}

export const db = {
  saveRide: saveBoth,
  listSummaries: () => tx('summaries', 'readonly', (s) => s.getAll()).then((a) => (a || []).sort((x, y) => y.start - x.start)),
  getRide: (id) => tx('rides', 'readonly', (s) => s.get(id)),
  getSummary: (id) => tx('summaries', 'readonly', (s) => s.get(id)),
  async deleteRide(id) {
    await tx('rides', 'readwrite', (s) => s.delete(id));
    await tx('summaries', 'readwrite', (s) => s.delete(id));
  },
  saveLive: (ride) => tx('live', 'readwrite', (s) => s.put({ ...ride, id: 'current' })),
  getLive: () => tx('live', 'readonly', (s) => s.get('current')),
  clearLive: () => tx('live', 'readwrite', (s) => s.delete('current')),
  async allRides() { return tx('rides', 'readonly', (s) => s.getAll()); },
  async persist() { try { return await navigator.storage?.persist?.(); } catch { return false; } },
  async persisted() { try { return await navigator.storage?.persisted?.(); } catch { return null; } },
};
