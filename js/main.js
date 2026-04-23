import * as db from './db.js';
import * as editor from './editor.js';
import {
  renderSidebar,
  renderNotesList,
  renderEditorShell,
  updateSaveStatus,
  updateWordCount,
  applyTheme,
} from './ui.js';
import { buildSearchIndex, filterNotes, sortNotes } from './search.js';
import { debounce, showToast, promptDialog, confirmDialog } from './utils.js';

// ---------------- State ----------------

const state = {
  notes: [],
  folders: [],
  selectedNoteId: null,
  currentView: 'all', // all | favorites | trash | folder | tag
  currentFolderId: null,
  currentTag: null,
  query: '',
  sortMode: 'modifiedDesc',
  mode: 'wysiwyg', // editor mode
  theme: localStorage.getItem('noted.theme') || (matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
};

let searchIndex = new Map();

// ---------------- Handlers ----------------

const handlers = {
  onSelectNote,
  onSelectFolder,
  onSelectTag,
  onAddSubfolder,
  onRenameFolder,
  onDeleteFolder,
  onMoveNoteToFolder,
  onRemoveTag,
};

// ---------------- Lifecycle ----------------

async function init() {
  applyTheme(state.theme);

  editor.initEditor(onEditorChange);

  const removed = await db.cleanupOldTrash(30);
  if (removed > 0) console.info(`Cleaned up ${removed} old trashed notes.`);

  await refreshData();
  wireEvents();
  renderAll();
}

async function refreshData() {
  const [notes, folders] = await Promise.all([db.getAllNotes(), db.getAllFolders()]);
  state.notes = notes;
  state.folders = folders;
  searchIndex = buildSearchIndex(notes);
}

function renderAll() {
  renderSidebar(state, handlers);
  const visibleNotes = sortNotes(
    filterNotes(state.notes, {
      view: state.currentView,
      folderId: state.currentView === 'folder' ? state.currentFolderId : undefined,
      tag: state.currentView === 'tag' ? state.currentTag : undefined,
      query: state.query,
      searchIndex,
    }),
    state.sortMode,
  );
  renderNotesList(state, handlers, visibleNotes);
  renderEditorShell(state, handlers);

  // Load content into editor if selection changed
  if (state.selectedNoteId) {
    const note = state.notes.find((n) => n.id === state.selectedNoteId);
    if (note) {
      const needsLoad = currentEditorNoteId !== note.id || currentEditorMode !== state.mode;
      if (needsLoad) loadNoteIntoEditor(note);
      editor.setReadOnly(!!note.isDeleted);
    }
  } else {
    currentEditorNoteId = null;
  }

  updateWordCount(editor.computeStats());
}

// Track which note is loaded into the editor, to avoid overwriting while user types
let currentEditorNoteId = null;
let currentEditorMode = 'wysiwyg';

function loadNoteIntoEditor(note) {
  currentEditorNoteId = note.id;
  currentEditorMode = state.mode;
  editor.setMode(state.mode, {
    html: note.content || '',
    markdown: note.contentMarkdown || '',
  });
  updateSaveStatus('Saved');
}

// ---------------- Auto-save ----------------

const debouncedSave = debounce(async () => {
  if (!state.selectedNoteId) return;
  const note = state.notes.find((n) => n.id === state.selectedNoteId);
  if (!note || note.isDeleted) return;

  const title = document.getElementById('note-title').value;
  const patch = { title };
  if (state.mode === 'wysiwyg') {
    patch.content = editor.getHtml();
  } else {
    patch.contentMarkdown = editor.getMarkdown();
  }

  try {
    const updated = await db.updateNote(note.id, patch);
    Object.assign(note, updated);
    searchIndex = buildSearchIndex(state.notes);
    updateSaveStatus('Saved');
    renderNotesListOnly();
  } catch (err) {
    console.error('Save failed', err);
    updateSaveStatus('Save failed');
  }
}, 600);

function triggerAutosave() {
  if (!state.selectedNoteId) return;
  updateSaveStatus('Saving…');
  debouncedSave();
}

function onEditorChange() {
  if (state.mode === 'markdown') editor.renderMarkdownPreview();
  updateWordCount(editor.computeStats());
  triggerAutosave();
}

function renderNotesListOnly() {
  const visibleNotes = sortNotes(
    filterNotes(state.notes, {
      view: state.currentView,
      folderId: state.currentView === 'folder' ? state.currentFolderId : undefined,
      tag: state.currentView === 'tag' ? state.currentTag : undefined,
      query: state.query,
      searchIndex,
    }),
    state.sortMode,
  );
  renderNotesList(state, handlers, visibleNotes);
}

// ---------------- Handler implementations ----------------

async function onSelectNote(id) {
  // Flush pending save before switching
  await flushSave();
  state.selectedNoteId = id;
  currentEditorNoteId = null; // force reload
  if (window.matchMedia && window.matchMedia('(max-width: 720px)').matches) {
    document.body.setAttribute('data-mobile-view', 'editor');
  }
  renderAll();
  // Focus title if empty, else editor
  setTimeout(() => {
    const note = state.notes.find((n) => n.id === id);
    if (!note) return;
    const titleEl = document.getElementById('note-title');
    if (!note.title) titleEl.focus();
    else if (!note.isDeleted) editor.focusEditor();
  }, 50);
}

function onSelectFolder(folderId) {
  state.currentView = 'folder';
  state.currentFolderId = folderId;
  state.currentTag = null;
  renderAll();
}

function onSelectTag(tag) {
  state.currentView = 'tag';
  state.currentTag = tag;
  state.currentFolderId = null;
  renderAll();
}

async function onAddSubfolder(parentId) {
  // enforce max 3 levels (0-indexed depth): root(0), nested(1), nested2(2)
  const depth = folderDepth(parentId);
  if (depth >= 2) {
    showToast('Maximum folder depth reached (3 levels).');
    return;
  }
  const name = await promptDialog({ title: 'New subfolder', message: 'Folder name:', defaultValue: '' });
  if (!name) return;
  await db.createFolder({ name, parentId });
  await refreshData();
  renderAll();
}

function folderDepth(folderId) {
  if (!folderId) return 0;
  let depth = 0;
  let current = state.folders.find((f) => f.id === folderId);
  while (current && current.parentId) {
    depth += 1;
    current = state.folders.find((f) => f.id === current.parentId);
    if (depth > 10) break; // safety
  }
  return depth;
}

async function onRenameFolder(id) {
  const folder = state.folders.find((f) => f.id === id);
  if (!folder) return;
  const name = await promptDialog({ title: 'Rename folder', message: 'New name:', defaultValue: folder.name });
  if (!name || name === folder.name) return;
  await db.renameFolder(id, name);
  await refreshData();
  renderAll();
}

async function onDeleteFolder(id) {
  const folder = state.folders.find((f) => f.id === id);
  if (!folder) return;
  const ok = await confirmDialog({
    title: `Delete "${folder.name}"?`,
    message: 'Folder and subfolders will be removed. Notes inside will be moved to "No folder".',
  });
  if (!ok) return;
  await db.deleteFolder(id);
  if (state.currentFolderId === id) {
    state.currentView = 'all';
    state.currentFolderId = null;
  }
  await refreshData();
  renderAll();
}

async function onMoveNoteToFolder(noteId, folderId) {
  await db.updateNote(noteId, { folderId });
  await refreshData();
  renderAll();
  showToast('Moved.');
}

async function onRemoveTag(tag) {
  if (!state.selectedNoteId) return;
  const note = state.notes.find((n) => n.id === state.selectedNoteId);
  if (!note) return;
  const next = (note.tags || []).filter((t) => t !== tag);
  const updated = await db.updateNote(note.id, { tags: next });
  Object.assign(note, updated);
  searchIndex = buildSearchIndex(state.notes);
  renderAll();
}

// ---------------- Event wiring ----------------

function wireEvents() {
  // New note
  document.getElementById('new-note-btn').addEventListener('click', handleNewNote);

  // Search
  const searchInput = document.getElementById('search-input');
  searchInput.addEventListener('input', debounce((e) => {
    state.query = e.target.value.trim();
    renderAll();
  }, 120));

  // Sort
  document.getElementById('sort-select').addEventListener('change', (e) => {
    state.sortMode = e.target.value;
    renderAll();
  });

  // Theme toggle
  document.getElementById('theme-toggle').addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('noted.theme', state.theme);
    applyTheme(state.theme);
  });

  // Sidebar toggle (desktop collapse / mobile switcher)
  document.getElementById('sidebar-toggle').addEventListener('click', () => {
    if (window.matchMedia('(max-width: 720px)').matches) {
      const cur = document.body.getAttribute('data-mobile-view') || 'list';
      // Cycle: editor -> list -> sidebar -> list
      const next = cur === 'editor' ? 'list' : cur === 'list' ? 'sidebar' : 'list';
      document.body.setAttribute('data-mobile-view', next);
    } else {
      document.body.classList.toggle('sidebar-collapsed');
    }
  });

  // Views sidebar
  document.querySelectorAll('#views-list li').forEach((li) => {
    li.addEventListener('click', () => {
      state.currentView = li.dataset.view;
      state.currentFolderId = null;
      state.currentTag = null;
      renderAll();
    });
  });

  // New folder (top-level)
  document.getElementById('new-folder-btn').addEventListener('click', async () => {
    const name = await promptDialog({ title: 'New folder', message: 'Folder name:', defaultValue: '' });
    if (!name) return;
    await db.createFolder({ name, parentId: null });
    await refreshData();
    renderAll();
  });

  // Title input
  document.getElementById('note-title').addEventListener('input', () => {
    triggerAutosave();
  });

  // Folder select in editor meta
  document.getElementById('folder-select').addEventListener('change', async (e) => {
    if (!state.selectedNoteId) return;
    const value = e.target.value || null;
    const updated = await db.updateNote(state.selectedNoteId, { folderId: value });
    const note = state.notes.find((n) => n.id === state.selectedNoteId);
    if (note) Object.assign(note, updated);
    renderAll();
  });

  // Tag input
  const tagInput = document.getElementById('tag-input');
  tagInput.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      const val = tagInput.value.trim().replace(/^#/, '');
      if (!val || !state.selectedNoteId) return;
      const note = state.notes.find((n) => n.id === state.selectedNoteId);
      if (!note) return;
      if ((note.tags || []).includes(val)) {
        tagInput.value = '';
        return;
      }
      const updated = await db.updateNote(note.id, { tags: [...(note.tags || []), val] });
      Object.assign(note, updated);
      tagInput.value = '';
      searchIndex = buildSearchIndex(state.notes);
      renderAll();
    }
  });

  // Favorite toggle
  document.getElementById('favorite-btn').addEventListener('click', async () => {
    if (!state.selectedNoteId) return;
    const note = state.notes.find((n) => n.id === state.selectedNoteId);
    if (!note) return;
    const updated = await db.updateNote(note.id, { isFavorite: !note.isFavorite });
    Object.assign(note, updated);
    renderAll();
  });

  // Duplicate
  document.getElementById('duplicate-btn').addEventListener('click', async () => {
    if (!state.selectedNoteId) return;
    await flushSave();
    const copy = await db.duplicateNote(state.selectedNoteId);
    await refreshData();
    state.selectedNoteId = copy.id;
    currentEditorNoteId = null;
    renderAll();
    showToast('Duplicated.');
  });

  // Delete
  document.getElementById('delete-btn').addEventListener('click', async () => {
    if (!state.selectedNoteId) return;
    const note = state.notes.find((n) => n.id === state.selectedNoteId);
    if (!note) return;
    if (!note.isDeleted) {
      await db.softDeleteNote(note.id);
      await refreshData();
      showToast('Moved to trash.');
    }
    state.selectedNoteId = null;
    renderAll();
  });

  // Mode toggle (wysiwyg <-> markdown)
  document.getElementById('mode-toggle').addEventListener('click', async () => {
    if (!state.selectedNoteId) return;
    await flushSave();
    const note = state.notes.find((n) => n.id === state.selectedNoteId);
    if (!note) return;
    state.mode = state.mode === 'wysiwyg' ? 'markdown' : 'wysiwyg';
    currentEditorNoteId = null; // force reload into new mode
    renderAll();
  });

  // Restore / purge
  document.getElementById('restore-btn').addEventListener('click', async () => {
    if (!state.selectedNoteId) return;
    await db.restoreNote(state.selectedNoteId);
    await refreshData();
    renderAll();
    showToast('Restored.');
  });

  document.getElementById('purge-btn').addEventListener('click', async () => {
    if (!state.selectedNoteId) return;
    const ok = await confirmDialog({
      title: 'Delete permanently?',
      message: 'This action cannot be undone.',
    });
    if (!ok) return;
    await db.purgeNote(state.selectedNoteId);
    state.selectedNoteId = null;
    await refreshData();
    renderAll();
    showToast('Deleted permanently.');
  });

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      handleNewNote();
    } else if (mod && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      document.getElementById('search-input').focus();
    } else if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      flushSave();
      showToast('Saved.');
    } else if (e.key === 'Escape' && document.activeElement === document.getElementById('search-input')) {
      document.getElementById('search-input').value = '';
      state.query = '';
      renderAll();
    }
  });

  // Flush save before unload
  window.addEventListener('beforeunload', () => { flushSave(); });

  // Mobile back: tapping list on mobile should return to list view
  window.addEventListener('resize', () => {
    if (!window.matchMedia('(max-width: 720px)').matches) {
      document.body.removeAttribute('data-mobile-view');
    }
  });
}

async function handleNewNote() {
  await flushSave();
  const partial = {};
  if (state.currentView === 'folder' && state.currentFolderId !== undefined) {
    partial.folderId = state.currentFolderId;
  }
  if (state.currentView === 'tag' && state.currentTag) {
    partial.tags = [state.currentTag];
  }
  const note = await db.createNote(partial);
  state.notes.push(note);
  searchIndex = buildSearchIndex(state.notes);
  state.selectedNoteId = note.id;
  currentEditorNoteId = null;
  if (state.currentView === 'trash') {
    state.currentView = 'all';
  }
  if (window.matchMedia && window.matchMedia('(max-width: 720px)').matches) {
    document.body.setAttribute('data-mobile-view', 'editor');
  }
  renderAll();
  setTimeout(() => document.getElementById('note-title').focus(), 50);
}

async function flushSave() {
  // Force the debounced save to run immediately, then wait a tick.
  debouncedSave.flush && debouncedSave.flush();
  // Perform an explicit save now, synchronously from the caller's perspective
  if (!state.selectedNoteId) return;
  const note = state.notes.find((n) => n.id === state.selectedNoteId);
  if (!note || note.isDeleted) return;
  const title = document.getElementById('note-title').value;
  const patch = { title };
  if (state.mode === 'wysiwyg') patch.content = editor.getHtml();
  else patch.contentMarkdown = editor.getMarkdown();
  try {
    const updated = await db.updateNote(note.id, patch);
    Object.assign(note, updated);
  } catch (_) { /* ignore */ }
}

// Kick off
init().catch((err) => {
  console.error(err);
  showToast('Failed to initialize. Check console.');
});
