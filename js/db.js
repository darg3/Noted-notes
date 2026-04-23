// =====================================================================
// db.js
// ---------------------------------------------------------------------
// Thin wrapper over IndexedDB. Exposes promise-returning helpers for
// notes and folders so the rest of the app never has to deal with the
// raw event-based IndexedDB API.
//
// Schema (single database, two stores):
//   notes:   keyPath 'id', indexed by folderId / isDeleted / isFavorite
//            / modifiedAt / createdAt
//   folders: keyPath 'id', indexed by parentId
//
// Soft delete: setting `isDeleted: 1` and stamping `deletedAt`. The
// 30-day retention sweep (`cleanupOldTrash`) hard-deletes from there.
// =====================================================================

import { uuid, now, getDeviceId } from './utils.js';

const DB_NAME = 'noted';
const DB_VERSION = 1;
const STORE_NOTES = 'notes';
const STORE_FOLDERS = 'folders';

// Cached open-database promise. The first caller triggers the open;
// every subsequent call resolves with the same connection. IndexedDB
// allows reusing one db handle across many transactions, so we don't
// need to re-open per call.
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    // onupgradeneeded fires for fresh databases and version bumps. All
    // schema definition (object stores + indexes) goes here.
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NOTES)) {
        const store = db.createObjectStore(STORE_NOTES, { keyPath: 'id' });
        store.createIndex('folderId', 'folderId', { unique: false });
        store.createIndex('isDeleted', 'isDeleted', { unique: false });
        store.createIndex('isFavorite', 'isFavorite', { unique: false });
        store.createIndex('modifiedAt', 'modifiedAt', { unique: false });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_FOLDERS)) {
        const fstore = db.createObjectStore(STORE_FOLDERS, { keyPath: 'id' });
        fstore.createIndex('parentId', 'parentId', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

/** Open a transaction over `storeNames`. `mode` defaults to readonly. */
function tx(storeNames, mode = 'readonly') {
  return openDb().then((db) => {
    const transaction = db.transaction(storeNames, mode);
    return transaction;
  });
}

/**
 * Convert an IndexedDB request (event-based API) into a Promise.
 * Used to await store operations like `store.get(id)` and `store.put(x)`.
 */
function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// ---------------- Notes ----------------

/**
 * Build a fresh note object with default fields. Exported so tests and
 * import paths can construct notes without touching the database.
 *
 * Note the booleans-as-integers: IndexedDB indexes don't accept boolean
 * values as keys, so `isDeleted` is stored as 0/1 to support indexed
 * queries like `index.getAll(1)` for the trash sweep.
 */
export function newNoteObject({
  title = '',
  content = '',
  contentMarkdown = '',
  folderId = null,
  tags = [],
} = {}) {
  const ts = now();
  return {
    id: uuid(),
    title,
    content,
    contentMarkdown,
    folderId,
    tags,
    isFavorite: false,
    createdAt: ts,
    modifiedAt: ts,
    deletedAt: null,
    isDeleted: 0, // 0/1 so it is indexable in IndexedDB (booleans aren't valid keys)
    // Sync metadata reserved for future cloud sync (Phase 2). Stored
    // unconditionally so older clients write compatible records.
    syncStatus: 'local',
    lastSyncedAt: null,
    deviceId: getDeviceId(),
  };
}

export async function createNote(partial = {}) {
  const note = newNoteObject(partial);
  const t = await tx(STORE_NOTES, 'readwrite');
  const store = t.objectStore(STORE_NOTES);
  await reqToPromise(store.add(note));
  return note;
}

export async function getNote(id) {
  const t = await tx(STORE_NOTES);
  return reqToPromise(t.objectStore(STORE_NOTES).get(id));
}

/**
 * Read-modify-write update. Always bumps `modifiedAt` so any save is
 * visible in "Modified (newest)" sorting and search re-indexing.
 */
export async function updateNote(id, patch) {
  const t = await tx(STORE_NOTES, 'readwrite');
  const store = t.objectStore(STORE_NOTES);
  const existing = await reqToPromise(store.get(id));
  if (!existing) throw new Error('Note not found: ' + id);
  const merged = { ...existing, ...patch, modifiedAt: now() };
  await reqToPromise(store.put(merged));
  return merged;
}

/** Soft delete: keep the row but flag it as trashed. Recoverable. */
export async function softDeleteNote(id) {
  return updateNote(id, { isDeleted: 1, deletedAt: now() });
}

export async function restoreNote(id) {
  return updateNote(id, { isDeleted: 0, deletedAt: null });
}

/** Hard delete from IndexedDB. Irreversible. */
export async function purgeNote(id) {
  const t = await tx(STORE_NOTES, 'readwrite');
  await reqToPromise(t.objectStore(STORE_NOTES).delete(id));
}

/**
 * Copy a note. The duplicate inherits content, folder, and tags but
 * gets a new id, bumped timestamps, and " (copy)" appended to its title
 * so the user can spot it in the list.
 */
export async function duplicateNote(id) {
  const orig = await getNote(id);
  if (!orig) throw new Error('Note not found: ' + id);
  const copy = newNoteObject({
    title: orig.title ? orig.title + ' (copy)' : 'Untitled (copy)',
    content: orig.content,
    contentMarkdown: orig.contentMarkdown,
    folderId: orig.folderId,
    tags: [...(orig.tags || [])],
  });
  const t = await tx(STORE_NOTES, 'readwrite');
  await reqToPromise(t.objectStore(STORE_NOTES).add(copy));
  return copy;
}

export async function getAllNotes() {
  const t = await tx(STORE_NOTES);
  return reqToPromise(t.objectStore(STORE_NOTES).getAll());
}

/** Hard-delete every trashed note. Used by the (currently unwired) "empty trash" action. */
export async function emptyTrash() {
  const t = await tx(STORE_NOTES, 'readwrite');
  const store = t.objectStore(STORE_NOTES);
  const idx = store.index('isDeleted');
  const trashed = await reqToPromise(idx.getAll(1));
  for (const n of trashed) store.delete(n.id);
  return trashed.length;
}

/**
 * Drop trashed notes whose `deletedAt` is older than `retentionDays`.
 * Called once at app startup so users don't accumulate trash forever.
 */
export async function cleanupOldTrash(retentionDays = 30) {
  const cutoff = now() - retentionDays * 24 * 60 * 60 * 1000;
  const t = await tx(STORE_NOTES, 'readwrite');
  const store = t.objectStore(STORE_NOTES);
  const idx = store.index('isDeleted');
  const trashed = await reqToPromise(idx.getAll(1));
  let removed = 0;
  for (const n of trashed) {
    if (n.deletedAt && n.deletedAt < cutoff) {
      store.delete(n.id);
      removed += 1;
    }
  }
  return removed;
}

// ---------------- Folders ----------------

export async function createFolder({ name, parentId = null }) {
  const folder = {
    id: uuid(),
    name,
    parentId,
    createdAt: now(),
  };
  const t = await tx(STORE_FOLDERS, 'readwrite');
  await reqToPromise(t.objectStore(STORE_FOLDERS).add(folder));
  return folder;
}

export async function getAllFolders() {
  const t = await tx(STORE_FOLDERS);
  return reqToPromise(t.objectStore(STORE_FOLDERS).getAll());
}

export async function renameFolder(id, name) {
  const t = await tx(STORE_FOLDERS, 'readwrite');
  const store = t.objectStore(STORE_FOLDERS);
  const existing = await reqToPromise(store.get(id));
  if (!existing) throw new Error('Folder not found');
  existing.name = name;
  await reqToPromise(store.put(existing));
  return existing;
}

/**
 * Delete a folder and all of its descendants. Notes inside any of the
 * removed folders are moved back to "no folder" rather than deleted —
 * destroying notes alongside their folder would be a footgun for users
 * who hit the wrong button.
 *
 * Implementation: we run a single read/write transaction over both
 * stores so the operation is atomic — partial failure can't leave
 * notes pointing at a folder that no longer exists.
 */
export async function deleteFolder(id) {
  const t = await tx([STORE_FOLDERS, STORE_NOTES], 'readwrite');
  const fstore = t.objectStore(STORE_FOLDERS);
  const nstore = t.objectStore(STORE_NOTES);

  // Compute the closure: id + every folder descended from it. We loop
  // until no new folders are added (could be replaced with a single
  // BFS, but folder counts are tiny and the loop is clearer).
  const allFolders = await reqToPromise(fstore.getAll());
  const toRemove = new Set([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const f of allFolders) {
      if (f.parentId && toRemove.has(f.parentId) && !toRemove.has(f.id)) {
        toRemove.add(f.id);
        changed = true;
      }
    }
  }

  // Re-parent notes that lived in any removed folder.
  const allNotes = await reqToPromise(nstore.getAll());
  for (const n of allNotes) {
    if (n.folderId && toRemove.has(n.folderId)) {
      n.folderId = null;
      n.modifiedAt = now();
      nstore.put(n);
    }
  }
  for (const fid of toRemove) fstore.delete(fid);
}
