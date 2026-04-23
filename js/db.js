import { uuid, now, getDeviceId } from './utils.js';

const DB_NAME = 'noted';
const DB_VERSION = 1;
const STORE_NOTES = 'notes';
const STORE_FOLDERS = 'folders';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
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

function tx(storeNames, mode = 'readonly') {
  return openDb().then((db) => {
    const transaction = db.transaction(storeNames, mode);
    return transaction;
  });
}

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// ---------------- Notes ----------------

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

export async function updateNote(id, patch) {
  const t = await tx(STORE_NOTES, 'readwrite');
  const store = t.objectStore(STORE_NOTES);
  const existing = await reqToPromise(store.get(id));
  if (!existing) throw new Error('Note not found: ' + id);
  const merged = { ...existing, ...patch, modifiedAt: now() };
  await reqToPromise(store.put(merged));
  return merged;
}

export async function softDeleteNote(id) {
  return updateNote(id, { isDeleted: 1, deletedAt: now() });
}

export async function restoreNote(id) {
  return updateNote(id, { isDeleted: 0, deletedAt: null });
}

export async function purgeNote(id) {
  const t = await tx(STORE_NOTES, 'readwrite');
  await reqToPromise(t.objectStore(STORE_NOTES).delete(id));
}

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

export async function emptyTrash() {
  const t = await tx(STORE_NOTES, 'readwrite');
  const store = t.objectStore(STORE_NOTES);
  const idx = store.index('isDeleted');
  const trashed = await reqToPromise(idx.getAll(1));
  for (const n of trashed) store.delete(n.id);
  return trashed.length;
}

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

export async function deleteFolder(id) {
  // Soft behaviour: move folder's notes back to "no folder", remove subfolders' parent pointer
  const t = await tx([STORE_FOLDERS, STORE_NOTES], 'readwrite');
  const fstore = t.objectStore(STORE_FOLDERS);
  const nstore = t.objectStore(STORE_NOTES);

  // Find descendants to also remove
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

  // Unlink notes in any removed folder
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
