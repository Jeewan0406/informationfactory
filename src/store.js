// The vault: notes, folders, tags, search and GitHub sync.
//
// Storage layout (the same on this device and in the private GitHub repository):
//   vault.json            plain header: salt, Argon2id settings, wrapped data key (no secrets)
//   meta.jif              encrypted: folders
//   index/YYYY-MM.jif     encrypted: note details (title, folder, tags, dates, preview) by creation month
//   notes/xx/<id>.jif     encrypted: one note's content
//
// Splitting the index by month means a sync only downloads the months that changed,
// and note contents are downloaded only when a note is opened.

import * as C from './crypto.js';
import * as DB from './db.js';
import { GitHub, GitHubError } from './github.js';

export const HEADER_PATH = 'vault.json';
export const META_PATH = 'meta.jif';
export const notePath = (id) => `notes/${id.slice(-2)}/${id}.jif`;
export const shardPath = (shard) => `index/${shard}.jif`;
const shardOf = (ts) => {
  const d = new Date(ts);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

const listeners = {};
export function on(evt, fn) {
  (listeners[evt] ||= new Set()).add(fn);
  return () => listeners[evt].delete(fn);
}
function emit(evt, data) {
  for (const fn of listeners[evt] || []) {
    try {
      fn(data);
    } catch (e) {
      console.error(e);
    }
  }
}

const S = {
  header: null,
  dek: null,
  meta: { v: 1, folders: {} },
  index: new Map(),
  searchText: new Map(),
  contentCache: new Map(),
  dirtyShards: new Set(),
  metaDirty: false,
  flushTimer: null,
  gh: null,
  ghConfig: null,
  syncState: { lastCommit: null, headerSha: null, metaSha: null, headerDirty: false, lastSync: 0 },
  sync: { status: 'local', message: '', pending: 0 },
  syncing: null,
  syncAgain: false,
  syncTimer: null,
  searchBuilt: false,
  beforeSync: null,
};

// The editor registers a function here so unsaved typing is saved before sync or lock.
export function setBeforeSync(fn) {
  S.beforeSync = fn;
}

export const isUnlocked = () => !!S.dek;
export const getHeader = () => S.header;

// ---------------------------------------------------------------- setup and unlock

export async function hasLocalVault() {
  return !!(await DB.kvGet('header'));
}

export async function createNewVault(passphrase) {
  const { header, dek } = await C.createVault(passphrase);
  await DB.kvSet('header', header);
  await DB.kvSet('syncState', { ...S.syncState, headerDirty: true });
  S.header = header;
  S.dek = dek;
  S.meta = { v: 1, folders: {} };
  S.metaDirty = true;
  await flushNow();
  await afterUnlock();
}

export async function unlock(passphrase) {
  const header = await DB.kvGet('header');
  if (!header) throw new Error('No vault on this device.');
  const dek = await C.unlockVault(header, passphrase);
  S.header = header;
  S.dek = dek;
  await loadFromDevice();
  await afterUnlock();
}

// Connects a new device to a vault that already exists in GitHub.
export async function joinFromGitHub(cfg, passphrase, known = null) {
  const gh = new GitHub(cfg);
  const head = await gh.headSha();
  if (!head) throw new Error('No notes were found in this repository yet.');
  const text = await gh.fileText(HEADER_PATH, head);
  if (!text) throw new Error('No Jeewan Information Factory notes were found in this repository.');
  const header = JSON.parse(text);
  // A sign-in link already unlocked the same key: skip the second slow passphrase check.
  const dek = known && known.header.wrappedKey === header.wrappedKey ? known.dek : await C.unlockVault(header, passphrase);
  await DB.wipeAll();
  await DB.kvSet('header', header);
  await DB.kvSet('syncState', { lastCommit: null, headerSha: null, metaSha: null, headerDirty: false, lastSync: 0 });
  S.header = header;
  S.dek = dek;
  S.meta = { v: 1, folders: {} };
  S.index = new Map();
  await saveGitHubConfig(cfg);
  await afterUnlock();
  await syncNow();
}

// Restores a full encrypted backup on a device with no vault.
export async function restoreBackupToNewDevice(files, passphrase) {
  const header = JSON.parse(files[HEADER_PATH]);
  const dek = await C.unlockVault(header, passphrase);
  await DB.wipeAll();
  await DB.kvSet('header', header);
  await DB.kvSet('syncState', { lastCommit: null, headerSha: null, metaSha: null, headerDirty: true, lastSync: 0 });
  const recs = [];
  for (const [path, data] of Object.entries(files)) {
    if (path === HEADER_PATH) continue;
    if (!/^(meta\.jif|index\/[\w-]+\.jif|notes\/\w\w\/\w+\.jif)$/.test(path)) continue;
    recs.push({ path, data, dirty: 1, deleted: 0, remoteSha: null, restored: 1 });
  }
  await DB.blobPutMany(recs);
  S.header = header;
  S.dek = dek;
  await loadFromDevice();
  await afterUnlock();
}

async function loadFromDevice() {
  S.syncState = (await DB.kvGet('syncState')) || S.syncState;
  const metaRec = await DB.blobGet(META_PATH);
  S.meta = metaRec && metaRec.data ? await C.decryptJson(S.dek, 'meta', metaRec.data) : { v: 1, folders: {} };
  S.meta.folders ||= {};
  S.index = new Map();
  const shards = await DB.blobsWithPrefix('index/');
  for (const rec of shards) {
    if (!rec.data) continue;
    const shard = rec.path.slice(6, -4);
    const data = await C.decryptJson(S.dek, 'index:' + shard, rec.data);
    for (const e of data.entries) S.index.set(e.id, e);
  }
  const enc = await DB.kvGet('ghcfg');
  if (enc) {
    try {
      S.ghConfig = await C.decryptJson(S.dek, 'local:github', enc);
      S.gh = new GitHub(S.ghConfig);
    } catch {
      S.ghConfig = null;
    }
  }
}

async function afterUnlock() {
  DB.persistStorage();
  await refreshPending();
  setSyncStatus(S.gh ? 'idle' : 'local');
  emit('change', { type: 'load' });
  buildSearchTextInBackground();
  if (S.gh) scheduleSync(1500);
}

// Locks by reloading the page: this wipes every key and decrypted note from memory.
export async function lock() {
  if (S.beforeSync) await S.beforeSync();
  await flushNow();
  location.reload();
}

// ---------------------------------------------------------------- this device remembers you
// The data key is kept in this browser's own storage as a non-extractable CryptoKey:
// this site can use it to open the notes, but no code can read the key's bytes or copy it out.
let remembered = false;
export const isRemembered = () => remembered;

export async function rememberDevice() {
  if (!S.dek) return;
  await DB.kvSet('deviceKey', S.dek);
  await DB.kvSet('deviceCheck', await C.encryptJson(S.dek, 'local:device', { at: Date.now() }));
  remembered = true;
}

export async function forgetDevice() {
  await DB.kvDel('deviceKey');
  await DB.kvDel('deviceCheck');
  remembered = false;
}

// Opens the notes without a passphrase on a remembered device. Returns false if this device is not remembered.
export async function unlockRemembered() {
  const [header, key, check] = await Promise.all([DB.kvGet('header'), DB.kvGet('deviceKey'), DB.kvGet('deviceCheck')]);
  if (!header || !key || !check) return false;
  try {
    await C.decryptJson(key, 'local:device', check);
  } catch {
    await forgetDevice();
    return false;
  }
  S.header = header;
  S.dek = key;
  remembered = true;
  await loadFromDevice();
  await afterUnlock();
  return true;
}

// Saves everything, forgets this device, and goes back to the log-in screen.
export async function logOut() {
  if (S.beforeSync) await S.beforeSync();
  await flushNow();
  await forgetDevice();
  location.reload();
}

// A sign-in link for another device: the vault's salt, Argon2id settings and wrapped key,
// plus the GitHub details encrypted with the data key. Useless without the passphrase.
// Format: #login=1.<salt>.<wrapIv>.<wrappedKey>.<memKiB>.<iterations>.<parallelism>.<encrypted GitHub details>
const b64u = (b64) => b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export async function makeSignInLink() {
  if (!S.ghConfig) throw new Error('Connect GitHub first, so the other device can download your notes.');
  const c = await C.encryptJson(S.dek, 'link:github', S.ghConfig);
  const k = S.header.kdf;
  const code = ['1', b64u(k.salt), b64u(S.header.wrapIv), b64u(S.header.wrappedKey), k.memKiB, k.iterations, k.parallelism, c.slice(C.BLOB_PREFIX.length)].join('.');
  return location.origin + location.pathname + '#login=' + code;
}

export function readSignInLink(code) {
  const parts = String(code).split('.');
  if (parts.length !== 8 || parts[0] !== '1') return null;
  const fromU = (u) => {
    let b = u.replace(/-/g, '+').replace(/_/g, '/');
    while (b.length % 4) b += '=';
    return b;
  };
  const [, salt, iv, wrapped, m, t, p, c] = parts;
  return {
    h: {
      format: 'jif-vault',
      version: 1,
      cipher: 'AES-256-GCM',
      kdf: { alg: 'argon2id', memKiB: Number(m), iterations: Number(t), parallelism: Number(p), salt: fromU(salt) },
      wrapIv: fromU(iv),
      wrappedKey: fromU(wrapped),
    },
    c: C.BLOB_PREFIX + c,
  };
}

export async function joinWithLink(link, passphrase) {
  const dek = await C.unlockVault(link.h, passphrase);
  const cfg = await C.decryptJson(dek, 'link:github', link.c);
  await joinFromGitHub(cfg, passphrase, { header: link.h, dek });
}

export async function changePassphrase(oldPass, newPass) {
  await flushNow();
  const header = await C.rewrapVault(S.header, oldPass, newPass);
  await DB.kvSet('header', header);
  S.header = header;
  S.syncState.headerDirty = true;
  await DB.kvSet('syncState', S.syncState);
  scheduleSync(500);
}

// ---------------------------------------------------------------- GitHub settings

export const getGitHubConfig = () => (S.ghConfig ? { ...S.ghConfig } : null);

export async function saveGitHubConfig(cfg) {
  const clean = {
    owner: cfg.owner.trim(),
    repo: cfg.repo.trim(),
    branch: (cfg.branch || 'main').trim(),
    token: cfg.token.trim(),
  };
  await DB.kvSet('ghcfg', await C.encryptJson(S.dek, 'local:github', clean));
  S.ghConfig = clean;
  S.gh = new GitHub(clean);
  setSyncStatus('idle');
}

export async function disconnectGitHub() {
  await DB.kvDel('ghcfg');
  S.ghConfig = null;
  S.gh = null;
  setSyncStatus('local');
}

// Checks the repository and token before saving them.
export async function testGitHub(cfg) {
  const gh = new GitHub(cfg);
  const info = await gh.repoInfo();
  const head = await gh.headSha();
  let hasVault = false;
  let sameVault = false;
  if (head) {
    const text = await gh.fileText(HEADER_PATH, head);
    if (text) {
      hasVault = true;
      try {
        sameVault = S.header ? JSON.parse(text).created === S.header.created : false;
      } catch {}
    }
  }
  return {
    private: !!info.private,
    canPush: info.permissions ? !!info.permissions.push : true,
    empty: !head,
    hasVault,
    sameVault,
    fullName: info.full_name,
    defaultBranch: info.default_branch || 'main',
  };
}

// ---------------------------------------------------------------- notes

const now = () => Date.now();

function textInfo(text) {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  return { snippet: t.slice(0, 200), words: t ? t.split(' ').length : 0, size: t.length };
}

export function normaliseTags(tags) {
  const seen = new Set();
  const out = [];
  for (let t of tags || []) {
    t = String(t).replace(/[#,]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!t) continue;
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

// Creates a note at once (in memory) and saves it in the background.
// Returns { entry, saved } where saved resolves when the encrypted copy is stored.
export function createNoteNow({ title = '', html = '<p></p>', text = '', folder = null, tags = [], source = '', created } = {}) {
  const id = C.newId();
  const t = created || now();
  const e = {
    id,
    shard: shardOf(t),
    title: title.slice(0, 300),
    folder,
    tags: normaliseTags(tags),
    source,
    pinned: false,
    starred: false,
    trashed: 0,
    created: t,
    mtime: now(),
    crev: now(),
    ...textInfo(text),
  };
  S.index.set(id, e);
  const saved = writeContent(id, html, text, e.crev);
  markShard(e.shard);
  setSearchText(e, text);
  emit('change', { type: 'create', id });
  return { entry: e, saved };
}

export async function createNote(opts = {}) {
  const { entry, saved } = createNoteNow(opts);
  await saved;
  return entry;
}

// Encrypted writes run one after another, so an older version can never overwrite a newer one.
let writeChain = Promise.resolve();
function writeContent(id, html, text, crev) {
  S.contentCache.set(id, { html, text, crev });
  trimCache();
  const run = async () => {
    const data = await C.encryptJson(S.dek, 'note:' + id, { id, html, text, crev });
    const prev = await DB.blobGet(notePath(id));
    await DB.blobPut({ path: notePath(id), data, dirty: 1, deleted: 0, remoteSha: prev ? prev.remoteSha || null : null });
    bumpPending();
  };
  writeChain = writeChain.then(run, run);
  return writeChain;
}

function trimCache() {
  while (S.contentCache.size > 60) S.contentCache.delete(S.contentCache.keys().next().value);
}

// Saves edited content (and optionally a new title).
export async function saveContent(id, html, text) {
  const e = S.index.get(id);
  if (!e || e.deleted) return;
  e.crev = Math.max(now(), (e.crev || 0) + 1);
  Object.assign(e, textInfo(text));
  await writeContent(id, html, text, e.crev);
  markShard(e.shard);
  setSearchText(e, text);
  emit('change', { type: 'content', id });
}

// Changes title, folder, tags, pinned, starred, source or trashed.
export function updateNote(id, patch) {
  const e = S.index.get(id);
  if (!e || e.deleted) return;
  if ('tags' in patch) patch.tags = normaliseTags(patch.tags);
  if ('title' in patch) patch.title = String(patch.title).slice(0, 300);
  Object.assign(e, patch);
  e.mtime = Math.max(now(), (e.mtime || 0) + 1);
  markShard(e.shard);
  if ('title' in patch || 'tags' in patch || 'source' in patch) setSearchText(e);
  emit('change', { type: 'meta', id });
}

export function getNote(id) {
  return S.index.get(id) || null;
}

// Returns the content at once if it is already decrypted in memory, otherwise null.
export function peekContent(id) {
  const cached = S.contentCache.get(id);
  const e = S.index.get(id);
  return cached && (!e || cached.crev >= (e.crev || 0)) ? cached : null;
}

// Returns { html, text } or { missing: true } if the note is not on this device and cannot be fetched.
export async function getContent(id) {
  const cached = S.contentCache.get(id);
  const e = S.index.get(id);
  if (cached && (!e || cached.crev >= (e.crev || 0))) return cached;
  let rec = await DB.blobGet(notePath(id));
  if ((!rec || !rec.data) && S.gh && S.syncState.lastCommit) {
    try {
      const text = await S.gh.fileText(notePath(id), S.syncState.lastCommit);
      if (text) {
        rec = { path: notePath(id), data: text, dirty: 0, deleted: 0, remoteSha: await C.gitBlobSha(text) };
        await DB.blobPut(rec);
      }
    } catch (err) {
      return { missing: true, error: err.message };
    }
  }
  if (!rec || !rec.data) return { missing: true };
  const c = await C.decryptJson(S.dek, 'note:' + id, rec.data);
  const val = { html: c.html, text: c.text, crev: c.crev || 0 };
  S.contentCache.set(id, val);
  trimCache();
  if (e) setSearchText(e, c.text);
  return val;
}

export async function duplicateNote(id) {
  const e = S.index.get(id);
  const c = await getContent(id);
  if (!e || c.missing) return null;
  return createNote({ title: (e.title || 'Untitled') + ' (copy)', html: c.html, text: c.text, folder: e.folder, tags: e.tags, source: e.source });
}

export const trashNote = (id) => updateNote(id, { trashed: now(), pinned: false });
export const restoreNote = (id) => updateNote(id, { trashed: 0 });

// Permanently deletes a note (only allowed from the trash).
export async function destroyNote(id) {
  const e = S.index.get(id);
  if (!e) return;
  const tomb = { id, shard: e.shard, deleted: now(), mtime: now(), crev: e.crev || 0 };
  S.index.set(id, tomb);
  markShard(e.shard);
  S.contentCache.delete(id);
  S.searchText.delete(id);
  const rec = await DB.blobGet(notePath(id));
  if (rec && rec.remoteSha) await DB.blobPut({ path: notePath(id), data: '', dirty: 1, deleted: 1, remoteSha: rec.remoteSha });
  else await DB.blobDelete(notePath(id));
  bumpPending();
  emit('change', { type: 'destroy', id });
}

export async function emptyTrash() {
  const ids = [...S.index.values()].filter((e) => !e.deleted && e.trashed).map((e) => e.id);
  for (const id of ids) await destroyNote(id);
  return ids.length;
}

// ---------------------------------------------------------------- folders

export function folders() {
  return Object.values(S.meta.folders).filter((f) => !f.deleted);
}
export function createFolder(name, parent = null) {
  const id = C.newId();
  S.meta.folders[id] = { id, name: name.trim().slice(0, 80) || 'New folder', parent, created: now(), mtime: now() };
  markMeta();
  return S.meta.folders[id];
}
export function renameFolder(id, name) {
  const f = S.meta.folders[id];
  if (!f) return;
  f.name = name.trim().slice(0, 80) || f.name;
  f.mtime = now();
  markMeta();
}
export function moveFolder(id, parent) {
  const f = S.meta.folders[id];
  if (!f || id === parent || descendantsOf(id).has(parent)) return false;
  f.parent = parent;
  f.mtime = now();
  markMeta();
  return true;
}
export function descendantsOf(id) {
  const out = new Set();
  const all = folders();
  const walk = (pid) => {
    for (const f of all) if (f.parent === pid && !out.has(f.id)) {
      out.add(f.id);
      walk(f.id);
    }
  };
  walk(id);
  return out;
}
// Deletes a folder. Its notes and sub-folders move up to the parent folder.
export function deleteFolder(id) {
  const f = S.meta.folders[id];
  if (!f) return;
  for (const c of folders()) if (c.parent === id) {
    c.parent = f.parent || null;
    c.mtime = now();
  }
  for (const e of S.index.values()) if (!e.deleted && e.folder === id) updateNote(e.id, { folder: f.parent || null });
  S.meta.folders[id] = { id, deleted: now(), mtime: now() };
  markMeta();
}
export function folderPath(id) {
  const parts = [];
  let f = S.meta.folders[id];
  let guard = 0;
  while (f && !f.deleted && guard++ < 50) {
    parts.unshift(f.name);
    f = f.parent ? S.meta.folders[f.parent] : null;
  }
  return parts.join(' / ');
}

// ---------------------------------------------------------------- listing and search

export function allTags() {
  const counts = new Map();
  for (const e of S.index.values()) {
    if (e.deleted || e.trashed) continue;
    for (const t of e.tags || []) {
      const k = t.toLowerCase();
      const c = counts.get(k);
      if (c) c.count++;
      else counts.set(k, { name: t, count: 1 });
    }
  }
  return [...counts.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function counts() {
  let all = 0, starred = 0, unfiled = 0, trash = 0;
  const byFolder = new Map();
  for (const e of S.index.values()) {
    if (e.deleted) continue;
    if (e.trashed) {
      trash++;
      continue;
    }
    all++;
    if (e.starred) starred++;
    if (!e.folder) unfiled++;
    else byFolder.set(e.folder, (byFolder.get(e.folder) || 0) + 1);
  }
  return { all, starred, unfiled, trash, byFolder };
}

function setSearchText(e, text) {
  const prev = S.searchText.get(e.id);
  let body = text;
  if (body === undefined) body = prev ? prev.body : null;
  const head = [e.title, ...(e.tags || []), e.source || ''].join(' ').toLowerCase();
  S.searchText.set(e.id, { head, body: body == null ? null : body.slice(0, 20000).toLowerCase() });
}

// Decrypts stored notes in small batches so full-text search covers them.
async function buildSearchTextInBackground() {
  if (S.searchBuilt) return;
  S.searchBuilt = true;
  let after = null;
  for (;;) {
    if (!S.dek) return;
    const page = await DB.blobsPage('notes/', after, 150);
    if (!page.length) break;
    for (const rec of page) {
      if (!rec.data) continue;
      const id = rec.path.split('/').pop().slice(0, -4);
      const e = S.index.get(id);
      if (!e || e.deleted) continue;
      const cur = S.searchText.get(id);
      if (cur && cur.body != null) continue;
      try {
        const c = await C.decryptJson(S.dek, 'note:' + id, rec.data);
        setSearchText(e, c.text || '');
      } catch {}
    }
    after = page[page.length - 1].path;
    await new Promise((r) => setTimeout(r, 0));
  }
  emit('change', { type: 'search-ready' });
}

// view: all | starred | unfiled | trash | folder:<id> | tag:<name>
export function query({ view = 'all', search = '', sort = 'updated' } = {}) {
  let folderSet = null;
  let tag = null;
  if (view.startsWith('folder:')) {
    const fid = view.slice(7);
    folderSet = descendantsOf(fid);
    folderSet.add(fid);
  } else if (view.startsWith('tag:')) tag = view.slice(4).toLowerCase();

  const terms = search.toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  for (const e of S.index.values()) {
    if (e.deleted) continue;
    if (view === 'trash') {
      if (!e.trashed) continue;
    } else {
      if (e.trashed) continue;
      if (view === 'starred' && !e.starred) continue;
      if (view === 'unfiled' && e.folder) continue;
      if (folderSet && !folderSet.has(e.folder)) continue;
      if (tag && !(e.tags || []).some((t) => t.toLowerCase() === tag)) continue;
    }
    if (terms.length) {
      const st = S.searchText.get(e.id);
      const hay = (st ? st.head + ' ' + (st.body ?? (e.snippet || '').toLowerCase()) : ((e.title || '') + ' ' + (e.snippet || '')).toLowerCase());
      let ok = true;
      for (const t of terms) if (!hay.includes(t)) {
        ok = false;
        break;
      }
      if (!ok) continue;
    }
    out.push(e);
  }
  const upd = (e) => Math.max(e.mtime || 0, e.crev || 0);
  const cmp =
    sort === 'created' ? (a, b) => b.created - a.created
      : sort === 'title' ? (a, b) => (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base' })
      : sort === 'oldest' ? (a, b) => a.created - b.created
      : (a, b) => upd(b) - upd(a);
  out.sort((a, b) => (view !== 'trash' && a.pinned !== b.pinned ? (a.pinned ? -1 : 1) : cmp(a, b)));
  return out;
}

export function liveNotes() {
  return [...S.index.values()].filter((e) => !e.deleted && !e.trashed);
}

export function stats() {
  let notes = 0, words = 0, local = 0;
  for (const e of S.index.values()) {
    if (e.deleted) continue;
    notes++;
    words += e.words || 0;
  }
  for (const v of S.searchText.values()) if (v.body != null) local++;
  return { notes, words, folders: folders().length, tags: allTags().length, searchable: local };
}

// ---------------------------------------------------------------- saving encrypted index and folders

function markShard(shard) {
  S.dirtyShards.add(shard);
  scheduleFlush();
}
function markMeta() {
  S.meta.mtime = now();
  S.metaDirty = true;
  scheduleFlush();
  emit('change', { type: 'folders' });
}
function scheduleFlush() {
  clearTimeout(S.flushTimer);
  S.flushTimer = setTimeout(() => flushNow().catch((e) => console.error(e)), 400);
  bumpPending();
}

let flushing = Promise.resolve();
export function flushNow() {
  flushing = flushing.then(doFlush, doFlush);
  return flushing;
}
async function doFlush() {
  clearTimeout(S.flushTimer);
  if (!S.dek) return;
  await writeChain.catch(() => {});
  const recs = [];
  const shards = [...S.dirtyShards];
  S.dirtyShards.clear();
  for (const shard of shards) {
    const entries = [];
    for (const e of S.index.values()) if (e.shard === shard) entries.push(e);
    const data = await C.encryptJson(S.dek, 'index:' + shard, { v: 1, shard, entries });
    const prev = await DB.blobGet(shardPath(shard));
    recs.push({ path: shardPath(shard), data, dirty: 1, deleted: 0, remoteSha: prev ? prev.remoteSha || null : null });
  }
  if (S.metaDirty) {
    S.metaDirty = false;
    const data = await C.encryptJson(S.dek, 'meta', S.meta);
    const prev = await DB.blobGet(META_PATH);
    recs.push({ path: META_PATH, data, dirty: 1, deleted: 0, remoteSha: prev ? prev.remoteSha || null : null });
  }
  await DB.blobPutMany(recs);
  if (recs.length) {
    bumpPending();
    scheduleSync();
  }
}

// ---------------------------------------------------------------- sync

export const syncInfo = () => ({ ...S.sync, lastSync: S.syncState.lastSync, connected: !!S.gh });

function setSyncStatus(status, message = '') {
  S.sync.status = status;
  S.sync.message = message;
  emit('sync', syncInfo());
}
async function refreshPending() {
  try {
    S.sync.pending = await DB.countDirty();
  } catch {}
  emit('sync', syncInfo());
}
// Counting waiting changes is only for display, so it runs at most a few times per second.
let pendingTimer = null;
function bumpPending() {
  if (pendingTimer) return;
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    refreshPending();
  }, 400);
}

export function scheduleSync(delay = 15000) {
  if (!S.gh) return;
  clearTimeout(S.syncTimer);
  S.syncTimer = setTimeout(() => syncNow().catch(() => {}), delay);
}

export function syncNow() {
  if (!S.gh || !S.dek) return Promise.resolve();
  if (S.syncing) {
    S.syncAgain = true;
    return S.syncing;
  }
  S.syncing = (async () => {
    clearTimeout(S.syncTimer);
    setSyncStatus('syncing');
    try {
      do {
        S.syncAgain = false;
        if (S.beforeSync) await S.beforeSync();
        await flushNow();
        await syncOnce();
      } while (S.syncAgain);
      S.syncState.lastSync = now();
      await DB.kvSet('syncState', S.syncState);
      await refreshPending();
      setSyncStatus('synced');
    } catch (e) {
      console.error(e);
      setSyncStatus('error', e.message || String(e));
      throw e;
    } finally {
      S.syncing = null;
    }
  })();
  return S.syncing;
}

async function syncOnce() {
  const gh = S.gh;
  for (let attempt = 0; attempt < 5; attempt++) {
    let head = await gh.headSha();
    if (!head) {
      await gh.createFirstFile(HEADER_PATH, JSON.stringify(S.header, null, 2), 'Create Jeewan Information Factory vault');
      S.syncState.headerDirty = false;
      continue;
    }
    if (head !== S.syncState.lastCommit) {
      await pull(head);
      S.syncState.lastCommit = head;
      await DB.kvSet('syncState', S.syncState);
      await flushNow();
    }
    const ok = await push(head);
    if (ok) return;
  }
  throw new Error('Another device kept changing the vault. Please try Sync again.');
}

const sameVaultError = () =>
  new Error('This repository holds a different vault (made with another passphrase or on another start). Choose an empty repository or the right one.');

async function pull(head) {
  const gh = S.gh;
  const commit = await gh.commit(head);
  const root = await gh.listDir(commit.tree.sha, '');

  // 1. Vault header (changes when the passphrase was changed on another device).
  if (root[HEADER_PATH]) {
    if (root[HEADER_PATH].sha !== S.syncState.headerSha) {
      const remote = JSON.parse(await gh.blobText(root[HEADER_PATH].sha));
      if (remote.created !== S.header.created) throw sameVaultError();
      if (!S.syncState.headerDirty && remote.wrappedKey !== S.header.wrappedKey) {
        S.header = remote;
        await DB.kvSet('header', remote);
      }
      S.syncState.headerSha = root[HEADER_PATH].sha;
    }
  } else {
    if (root[META_PATH] || root.index) throw sameVaultError();
    S.syncState.headerDirty = true;
  }

  // 2. Folders.
  if (root[META_PATH] && root[META_PATH].sha !== S.syncState.metaSha) {
    const text = await gh.blobText(root[META_PATH].sha);
    let remote;
    try {
      remote = await C.decryptJson(S.dek, 'meta', text);
    } catch {
      throw sameVaultError();
    }
    const localNewer = mergeMeta(remote.folders || {});
    if (localNewer) S.metaDirty = true;
    else if (!S.metaDirty) await DB.blobPut({ path: META_PATH, data: text, dirty: 0, deleted: 0, remoteSha: root[META_PATH].sha });
    S.syncState.metaSha = root[META_PATH].sha;
    emit('change', { type: 'folders' });
  }

  // 3. Index months that changed.
  const changedIds = [];
  if (root.index && root.index.type === 'tree') {
    const files = await gh.listDir(root.index.sha, '');
    for (const [name, info] of Object.entries(files)) {
      if (!name.endsWith('.jif')) continue;
      const shard = name.slice(0, -4);
      const local = await DB.blobGet(shardPath(shard));
      if (local && local.remoteSha === info.sha) continue;
      const text = await gh.blobText(info.sha);
      let remote;
      try {
        remote = await C.decryptJson(S.dek, 'index:' + shard, text);
      } catch {
        throw sameVaultError();
      }
      const localNewer = await mergeShard(shard, remote.entries || [], changedIds);
      if (localNewer || (local && local.dirty) || S.dirtyShards.has(shard)) {
        S.dirtyShards.add(shard);
        // keep remoteSha so we know this month exists remotely
        if (local) await DB.blobPut({ ...local, remoteSha: info.sha });
        else await DB.blobPut({ path: shardPath(shard), data: text, dirty: 1, deleted: 0, remoteSha: info.sha });
      } else {
        await DB.blobPut({ path: shardPath(shard), data: text, dirty: 0, deleted: 0, remoteSha: info.sha });
      }
    }
  }
  if (changedIds.length) emit('change', { type: 'remote', ids: changedIds });
}

function mergeMeta(remoteFolders) {
  let localNewer = false;
  const local = S.meta.folders;
  for (const [id, r] of Object.entries(remoteFolders)) {
    const l = local[id];
    if (!l || (r.mtime || 0) > (l.mtime || 0)) local[id] = r;
    else if ((l.mtime || 0) > (r.mtime || 0)) localNewer = true;
  }
  for (const id of Object.keys(local)) if (!remoteFolders[id]) localNewer = true;
  return localNewer;
}

// Merges one month of remote note details. Returns true if this device has newer data.
async function mergeShard(shard, remoteEntries, changedIds) {
  let localNewer = false;
  const remoteIds = new Set();
  for (const r of remoteEntries) {
    remoteIds.add(r.id);
    const l = S.index.get(r.id);
    if (!l) {
      S.index.set(r.id, r);
      if (!r.deleted) setSearchText(r);
      changedIds.push(r.id);
      continue;
    }
    if (r.deleted || l.deleted) {
      if (!l.deleted) {
        S.index.set(r.id, r);
        S.contentCache.delete(r.id);
        S.searchText.delete(r.id);
        await DB.blobDelete(notePath(r.id));
        changedIds.push(r.id);
      } else if (!r.deleted) localNewer = true;
      continue;
    }
    const merged = { ...l };
    // Details (title, folder, tags...) follow whichever side changed them last.
    if ((r.mtime || 0) > (l.mtime || 0)) {
      for (const k of ['title', 'folder', 'tags', 'source', 'pinned', 'starred', 'trashed', 'mtime']) merged[k] = r[k];
    } else if ((l.mtime || 0) > (r.mtime || 0)) localNewer = true;
    // Content follows whichever side edited it last.
    if ((r.crev || 0) > (l.crev || 0)) {
      const rec = await DB.blobGet(notePath(r.id));
      if (rec && rec.dirty && rec.data && !rec.restored) {
        // Both devices edited the same note: keep this device's version as a copy.
        try {
          const mine = await C.decryptJson(S.dek, 'note:' + r.id, rec.data);
          await createNote({
            title: (l.title || 'Untitled') + ' (conflict copy)',
            html: mine.html,
            text: mine.text,
            folder: l.folder,
            tags: l.tags,
            source: l.source,
          });
        } catch {}
      }
      for (const k of ['crev', 'snippet', 'words', 'size']) merged[k] = r[k];
      S.contentCache.delete(r.id);
      await DB.blobDelete(notePath(r.id));
      const st = S.searchText.get(r.id);
      if (st) st.body = null;
    } else if ((l.crev || 0) > (r.crev || 0)) localNewer = true;
    S.index.set(r.id, merged);
    setSearchText(merged);
    changedIds.push(r.id);
  }
  for (const e of S.index.values()) if (e.shard === shard && !remoteIds.has(e.id)) localNewer = true;
  return localNewer;
}

async function push(head) {
  const gh = S.gh;
  const dirty = await DB.dirtyBlobs();
  const changes = [];
  if (S.syncState.headerDirty) changes.push({ path: HEADER_PATH, content: JSON.stringify(S.header, null, 2), header: true });
  if (!dirty.length && !changes.length) return true;

  // Notes first, then index months and folders, so other devices never see details before content.
  const rank = (p) => (p.startsWith('notes/') ? 0 : p.startsWith('index/') ? 1 : 2);
  dirty.sort((a, b) => rank(a.path) - rank(b.path));
  for (const rec of dirty) {
    if (rec.deleted) {
      if (rec.remoteSha) changes.push({ path: rec.path, delete: true, rec });
      else await DB.blobDelete(rec.path);
    } else changes.push({ path: rec.path, content: rec.data, rec });
  }

  // Split very large pushes into several commits.
  const batches = [];
  let cur = [];
  let size = 0;
  for (const c of changes) {
    const s = c.content ? c.content.length : 100;
    if (cur.length && (cur.length >= 400 || size + s > 20_000_000)) {
      batches.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(c);
    size += s;
  }
  if (cur.length) batches.push(cur);

  let parent = head;
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    const msg = `Sync ${new Date().toISOString()}${batches.length > 1 ? ` (${i + 1}/${batches.length})` : ''}`;
    let newHead;
    for (let tries = 0; ; tries++) {
      try {
        newHead = await gh.commitFiles(parent, batch, msg);
        break;
      } catch (e) {
        if (e instanceof GitHubError && (e.status === 409 || e.status === 422)) return false;
        if (e.retryAfter && tries < 10) {
          setSyncStatus('syncing', `Waiting ${e.retryAfter} s for GitHub…`);
          await new Promise((r) => setTimeout(r, e.retryAfter * 1000));
          continue;
        }
        throw e;
      }
    }
    parent = newHead;
    S.syncState.lastCommit = newHead;
    const updates = [];
    for (const c of batch) {
      if (c.header) {
        S.syncState.headerDirty = false;
        S.syncState.headerSha = await C.gitBlobSha(c.content);
        continue;
      }
      const now = await DB.blobGet(c.path);
      if (c.delete) {
        if (now && now.deleted) await DB.blobDelete(c.path);
        continue;
      }
      if (!now || now.data !== c.content) continue; // changed again while syncing
      const sha = await C.gitBlobSha(c.content);
      updates.push({ ...now, dirty: 0, remoteSha: sha });
      if (c.path === META_PATH) S.syncState.metaSha = sha;
    }
    await DB.blobPutMany(updates);
    await DB.kvSet('syncState', S.syncState);
    bumpPending();
    // Space out large uploads so GitHub does not see a burst of writes.
    if (i < batches.length - 1) await new Promise((r) => setTimeout(r, 1500));
  }
  return true;
}

// Downloads every note's content so full-text search and export cover all notes.
export async function downloadAll(progress) {
  const ids = [...S.index.values()].filter((e) => !e.deleted).map((e) => e.id);
  let done = 0;
  let missing = 0;
  for (const id of ids) {
    const rec = await DB.blobGet(notePath(id));
    if (!rec || !rec.data) {
      const c = await getContent(id);
      if (c.missing) missing++;
    }
    done++;
    if (progress && done % 10 === 0) progress(done, ids.length);
  }
  if (progress) progress(done, ids.length);
  S.searchBuilt = false;
  buildSearchTextInBackground();
  return { total: ids.length, missing };
}

// ---------------------------------------------------------------- backup

// Returns {path: text} for every encrypted file, after making sure all notes are on this device.
export async function backupFiles(progress) {
  await flushNow();
  await downloadAll(progress);
  const files = { [HEADER_PATH]: JSON.stringify(S.header, null, 2) };
  for (const prefix of ['meta.jif', 'index/', 'notes/']) {
    const recs = await DB.blobsWithPrefix(prefix);
    for (const r of recs) if (r.data && !r.deleted) files[r.path] = r.data;
  }
  return files;
}

// Merges a backup of this same vault into the current notes.
export async function restoreBackupIntoVault(files) {
  const h = JSON.parse(files[HEADER_PATH] || 'null');
  if (!h || h.created !== S.header.created) throw new Error('This backup belongs to a different vault.');
  let added = 0;
  if (files[META_PATH]) {
    const m = await C.decryptJson(S.dek, 'meta', files[META_PATH]);
    mergeMeta(m.folders || {});
    S.metaDirty = true;
  }
  for (const [path, text] of Object.entries(files)) {
    const m = /^index\/([\w-]+)\.jif$/.exec(path);
    if (!m) continue;
    const shard = m[1];
    const data = await C.decryptJson(S.dek, 'index:' + shard, text);
    for (const r of data.entries || []) {
      if (r.deleted) continue;
      const l = S.index.get(r.id);
      const np = notePath(r.id);
      if (!l || (!l.deleted && (r.crev || 0) > (l.crev || 0))) {
        if (files[np]) await DB.blobPut({ path: np, data: files[np], dirty: 1, deleted: 0, remoteSha: null, restored: 1 });
        S.contentCache.delete(r.id);
        S.index.set(r.id, l && !l.deleted ? { ...l, ...r, mtime: Math.max(l.mtime, r.mtime) } : r);
        setSearchText(S.index.get(r.id), null);
        added++;
      }
    }
    S.dirtyShards.add(shard);
  }
  await flushNow();
  S.searchBuilt = false;
  buildSearchTextInBackground();
  emit('change', { type: 'load' });
  return added;
}

export async function eraseDevice() {
  await DB.wipeAll();
  try {
    localStorage.clear();
  } catch {}
  location.reload();
}
