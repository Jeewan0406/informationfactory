// Tiny IndexedDB wrapper. Everything stored here is either encrypted or non-secret.
//   kv    : small records (vault header, encrypted GitHub settings, sync state)
//   blobs : encrypted files, keyed by their path in the GitHub vault repository
//           { path, data, sha, dirty, deleted }

const DB_NAME = 'jeewan-information-factory';
const DB_VERSION = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('blobs')) {
        const s = db.createObjectStore('blobs', { keyPath: 'path' });
        s.createIndex('dirty', 'dirty');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function done(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
  });
}
function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function kvGet(key) {
  const db = await open();
  return wrap(db.transaction('kv').objectStore('kv').get(key));
}
export async function kvSet(key, value) {
  const db = await open();
  const tx = db.transaction('kv', 'readwrite');
  tx.objectStore('kv').put(value, key);
  return done(tx);
}
export async function kvDel(key) {
  const db = await open();
  const tx = db.transaction('kv', 'readwrite');
  tx.objectStore('kv').delete(key);
  return done(tx);
}

export async function blobGet(path) {
  const db = await open();
  return wrap(db.transaction('blobs').objectStore('blobs').get(path));
}
export async function blobPutMany(records) {
  if (!records.length) return;
  const db = await open();
  const tx = db.transaction('blobs', 'readwrite');
  const s = tx.objectStore('blobs');
  for (const r of records) s.put(r);
  return done(tx);
}
export async function blobPut(record) {
  return blobPutMany([record]);
}
export async function blobDelete(path) {
  const db = await open();
  const tx = db.transaction('blobs', 'readwrite');
  tx.objectStore('blobs').delete(path);
  return done(tx);
}
// Reads every blob whose path starts with prefix.
export async function blobsWithPrefix(prefix) {
  const db = await open();
  const range = IDBKeyRange.bound(prefix, prefix + '\uffff');
  return wrap(db.transaction('blobs').objectStore('blobs').getAll(range));
}
export async function blobPaths(prefix) {
  const db = await open();
  const range = IDBKeyRange.bound(prefix, prefix + '\uffff');
  return wrap(db.transaction('blobs').objectStore('blobs').getAllKeys(range));
}
// Reads up to `count` blobs under prefix whose path is greater than afterPath.
export async function blobsPage(prefix, afterPath, count) {
  const db = await open();
  const lower = afterPath || prefix;
  const range = IDBKeyRange.bound(lower, prefix + '\uffff', !!afterPath, false);
  return wrap(db.transaction('blobs').objectStore('blobs').getAll(range, count));
}
export async function dirtyBlobs() {
  const db = await open();
  const all = await wrap(db.transaction('blobs').objectStore('blobs').index('dirty').getAll(IDBKeyRange.only(1)));
  return all;
}
export async function countDirty() {
  const db = await open();
  return wrap(db.transaction('blobs').objectStore('blobs').index('dirty').count(IDBKeyRange.only(1)));
}

// Deletes everything on this device (used by "Erase this device").
export async function wipeAll() {
  const db = await open();
  db.close();
  dbp = null;
  await new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

export async function persistStorage() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch {}
  return false;
}
export async function storageEstimate() {
  try {
    if (navigator.storage && navigator.storage.estimate) return await navigator.storage.estimate();
  } catch {}
  return null;
}
