// =====================================================================
// main.js
// ---------------------------------------------------------------------
// Application entry point. Owns the in-memory `state` object, wires
// every DOM event to the appropriate handler, and orchestrates the
// render pipeline (load from db -> filter/sort -> render to DOM).
//
// Design notes:
//   * State is a single plain object — there is no observable/reactive
//     layer. Every mutation that should update the DOM ends with an
//     explicit `renderAll()` (or the cheaper `renderNotesListOnly()`).
//   * The note currently loaded into the editor is tracked by id +
//     mode; we only re-pour content into the editor when those change,
//     to avoid clobbering the user's caret while they type.
//   * Saves are debounced (~600ms) and flushed before any action that
//     would lose unsaved input (switching notes, navigation, unload).
//   * All mobile-only behavior — gestures, bottom tabs, the
//     `data-mobile-view` attribute — lives in mobile.js. main.js calls
//     into it via small helpers and never reaches for matchMedia or the
//     attribute directly.
// =====================================================================

import * as db from './db.js';
import * as editor from './editor.js';
import * as mobile from './mobile.js';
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

// Single source of truth for everything the UI renders from. Persistence
// itself lives in IndexedDB (see db.js) — `state.notes` / `state.folders`
// are caches loaded on init and kept in sync via `refreshData()` after
// any structural change.
const state = {
  notes: [],
  folders: [],
  selectedNoteId: null,
  // Which left-nav entry the user is on. 'folder' and 'tag' use the
  // matching `currentFolderId` / `currentTag` to scope the list.
  currentView: 'all', // all | favorites | trash | folder | tag
  currentFolderId: null,
  currentTag: null,
  query: '',
  sortMode: 'modifiedDesc',
  mode: 'wysiwyg', // editor mode: 'wysiwyg' | 'markdown'
  // Initial theme: respect explicit user choice, else fall back to OS preference.
  theme: localStorage.getItem('noted.theme') || (matchMedia && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
};

// Search index keyed by note id. Rebuilt whenever the notes array
// changes structurally (create/delete/tag-edit/save). Cheap enough at
// the sizes we target (a few thousand notes) to recompute wholesale.
let searchIndex = new Map();

// ---------------- Handlers ----------------

// Bag of callbacks passed down to the renderers in ui.js so children
// (folder rows, note rows, tag chips) can dispatch user actions back up
// without ui.js needing to import db.js or main.js.
const handlers = {
  onSelectNote,
  onSelectFolder,
  onSelectTag,
  onAddSubfolder,
  onRenameFolder,
  onDeleteFolder,
  onMoveNoteToFolder,
  onRemoveTag,
  onToggleFavorite,
  onSoftDeleteNote,
  onRestoreNote,
  onPurgeNote,
};

// ---------------- Lifecycle ----------------

async function init() {
  applyTheme(state.theme);

  // Editor needs to exist before the first render — `renderAll` reads
  // word count from it via `editor.computeStats()`.
  editor.initEditor(onEditorChange);

  // Garbage-collect notes that have been in the trash longer than 30
  // days. Runs once per session at startup.
  const removed = await db.cleanupOldTrash(30);
  if (removed > 0) console.info(`Cleaned up ${removed} old trashed notes.`);

  await refreshData();
  wireEvents();
  renderAll();
}

/** Reload notes + folders from IndexedDB and rebuild the search index. */
async function refreshData() {
  const [notes, folders] = await Promise.all([db.getAllNotes(), db.getAllFolders()]);
  state.notes = notes;
  state.folders = folders;
  searchIndex = buildSearchIndex(notes);
}

/**
 * Full re-render pass: sidebar (folders/tags/views), notes list, editor
 * shell. Cheap because each renderer diffs by replacing innerHTML on a
 * single container. Called after any state change that affects more
 * than just the notes list.
 */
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

  // If a note is selected, pour its content into the editor — but only
  // if the selection or mode changed. Re-pouring while the user is
  // typing would reset their caret and discard their in-flight edits.
  if (state.selectedNoteId) {
    const note = state.notes.find((n) => n.id === state.selectedNoteId);
    if (note) {
      const needsLoad = currentEditorNoteId !== note.id || currentEditorMode !== state.mode;
      if (needsLoad) loadNoteIntoEditor(note);
      // Trashed notes are read-only; restoring re-enables the editor.
      editor.setReadOnly(!!note.isDeleted);
    }
  } else {
    currentEditorNoteId = null;
  }

  updateWordCount(editor.computeStats());
  mobile.renderBottomTabs(state.currentView);
}

/**
 * Dispatch table for the mobile bottom tab bar. The tabs are hidden on
 * desktop via CSS, so this is effectively mobile-only — but we route
 * through the same code paths as the sidebar so behavior stays in sync.
 */
async function handleBottomTab(tab) {
  if (tab === 'new') {
    await handleNewNote();
    return;
  }
  if (tab === 'browse') {
    // Show the sidebar so the user can pick a folder/tag.
    await flushSave();
    mobile.setMobileView('sidebar');
    mobile.renderBottomTabs(state.currentView);
    return;
  }
  // 'all' or 'favorites' — switch filter and bring the list pane forward.
  await flushSave();
  state.currentView = tab;
  state.currentFolderId = null;
  state.currentTag = null;
  mobile.setMobileView('list');
  renderAll();
}

// Track which note is currently loaded into the editor and in which
// mode. Used to skip re-pouring content on every render — see renderAll.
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
// Strategy: every editor/title change schedules a debounced save. The
// status pill flips to 'Saving…' on each keystroke and back to 'Saved'
// once the write resolves. `flushSave()` lets us force a synchronous
// save before any action that would otherwise drop unsaved input.

const debouncedSave = debounce(async () => {
  if (!state.selectedNoteId) return;
  const note = state.notes.find((n) => n.id === state.selectedNoteId);
  // Don't save into trashed notes — they're read-only.
  if (!note || note.isDeleted) return;

  const title = document.getElementById('note-title').value;
  const patch = { title };
  // Persist whichever buffer is active. The other buffer keeps its old
  // value in the db until the user toggles modes and edits over there.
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
    // Title may have changed → list snippet/sort can change, but we
    // don't need a full sidebar re-render.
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

/** Cheap re-render that only refreshes the notes list — no sidebar work. */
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
  // Flush any pending save into the *previous* note before switching.
  await flushSave();
  state.selectedNoteId = id;
  // Force the editor to reload — new note id != currentEditorNoteId.
  currentEditorNoteId = null;
  // On mobile, opening a note swaps to the editor pane.
  mobile.setMobileView('editor');
  renderAll();

  // Focus the title if the note is empty (likely freshly created),
  // otherwise jump straight into the body. Defer with setTimeout so the
  // DOM has settled and the editor has its content for sure.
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
  // Picking a folder on mobile means "show me the notes" — bring the
  // list pane forward.
  mobile.setMobileView('list');
  renderAll();
}

function onSelectTag(tag) {
  state.currentView = 'tag';
  state.currentTag = tag;
  state.currentFolderId = null;
  mobile.setMobileView('list');
  renderAll();
}

async function onAddSubfolder(parentId) {
  // Folder depth is capped at 3 levels (root + 2 nested) for navigability.
  // The "+" UI button is hidden by ui.js once depth >= 2; this guard
  // catches any other entry path and surfaces a toast.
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

/** Walk up parentId pointers to determine how nested a folder is. */
function folderDepth(folderId) {
  if (!folderId) return 0;
  let depth = 0;
  let current = state.folders.find((f) => f.id === folderId);
  while (current && current.parentId) {
    depth += 1;
    current = state.folders.find((f) => f.id === current.parentId);
    // Cycle safety — folders are a tree by construction, but a corrupt
    // db could in principle contain a loop; bail out rather than spin.
    if (depth > 10) break;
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
  // If we were viewing the folder we just deleted, reset to All.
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

async function onToggleFavorite(noteId) {
  const note = state.notes.find((n) => n.id === noteId);
  if (!note) return;
  const updated = await db.updateNote(noteId, { isFavorite: !note.isFavorite });
  Object.assign(note, updated);
  renderAll();
}

async function onSoftDeleteNote(noteId) {
  await db.softDeleteNote(noteId);
  if (state.selectedNoteId === noteId) state.selectedNoteId = null;
  await refreshData();
  renderAll();
  showToast('Moved to trash.');
}

async function onRestoreNote(noteId) {
  await db.restoreNote(noteId);
  await refreshData();
  renderAll();
  showToast('Restored.');
}

async function onPurgeNote(noteId) {
  const ok = await confirmDialog({
    title: 'Delete permanently?',
    message: 'This action cannot be undone.',
  });
  if (!ok) return;
  await db.purgeNote(noteId);
  if (state.selectedNoteId === noteId) state.selectedNoteId = null;
  await refreshData();
  renderAll();
  showToast('Deleted permanently.');
}

async function onRemoveTag(tag) {
  if (!state.selectedNoteId) return;
  const note = state.notes.find((n) => n.id === state.selectedNoteId);
  if (!note) return;
  const next = (note.tags || []).filter((t) => t !== tag);
  const updated = await db.updateNote(note.id, { tags: next });
  Object.assign(note, updated);
  // Tag set changed → search index entry for this note is stale.
  searchIndex = buildSearchIndex(state.notes);
  renderAll();
}

// ---------------- Event wiring ----------------

function wireEvents() {
  // New note (top-bar primary action + Ctrl/Cmd+N).
  document.getElementById('new-note-btn').addEventListener('click', handleNewNote);

  // Search box. Debounced so we don't re-filter on every keystroke.
  const searchInput = document.getElementById('search-input');
  searchInput.addEventListener('input', debounce((e) => {
    state.query = e.target.value.trim();
    renderAll();
  }, 120));

  // Sort dropdown.
  document.getElementById('sort-select').addEventListener('change', (e) => {
    state.sortMode = e.target.value;
    renderAll();
  });

  // Theme toggle (persisted to localStorage so it survives reloads).
  document.getElementById('theme-toggle').addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem('noted.theme', state.theme);
    applyTheme(state.theme);
  });

  // The hamburger button does double duty: on desktop it collapses the
  // sidebar; on mobile it cycles which of the three panes is foregrounded.
  document.getElementById('sidebar-toggle').addEventListener('click', () => {
    if (mobile.isMobile()) {
      mobile.cycleSidebarPanel();
    } else {
      document.body.classList.toggle('sidebar-collapsed');
    }
  });

  // Top-level views (All / Favorites / Trash) in the sidebar.
  document.querySelectorAll('#views-list li').forEach((li) => {
    li.addEventListener('click', () => {
      state.currentView = li.dataset.view;
      state.currentFolderId = null;
      state.currentTag = null;
      mobile.setMobileView('list');
      renderAll();
    });
  });

  // Mobile-only back button on the editor toolbar — return to the list.
  document.getElementById('back-btn').addEventListener('click', async () => {
    await flushSave();
    mobile.setMobileView('list');
    mobile.renderBottomTabs(state.currentView);
  });

  // Bottom tab bar (mobile) — wired via the mobile module.
  mobile.wireBottomTabs(handleBottomTab);

  // Edge-swipe-to-go-back on the editor pane (mobile gesture).
  mobile.attachEditorEdgeSwipe(document.getElementById('editor-pane'), async () => {
    await flushSave();
    mobile.setMobileView('list');
    mobile.renderBottomTabs(state.currentView);
  });

  // New top-level folder.
  document.getElementById('new-folder-btn').addEventListener('click', async () => {
    const name = await promptDialog({ title: 'New folder', message: 'Folder name:', defaultValue: '' });
    if (!name) return;
    await db.createFolder({ name, parentId: null });
    await refreshData();
    renderAll();
  });

  // Note title input — autosave on every keystroke.
  document.getElementById('note-title').addEventListener('input', () => {
    triggerAutosave();
  });

  // Folder picker in the editor meta row — moves the current note.
  document.getElementById('folder-select').addEventListener('change', async (e) => {
    if (!state.selectedNoteId) return;
    const value = e.target.value || null;
    const updated = await db.updateNote(state.selectedNoteId, { folderId: value });
    const note = state.notes.find((n) => n.id === state.selectedNoteId);
    if (note) Object.assign(note, updated);
    renderAll();
  });

  // Tag input. Pressing Enter or comma commits the current value as a
  // new tag on the active note. Leading '#' is stripped so users can
  // type the tag with or without it.
  const tagInput = document.getElementById('tag-input');
  tagInput.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      const val = tagInput.value.trim().replace(/^#/, '');
      if (!val || !state.selectedNoteId) return;
      const note = state.notes.find((n) => n.id === state.selectedNoteId);
      if (!note) return;
      // Reject duplicate tags silently — just clear the input.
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

  // Editor toolbar: favorite toggle.
  document.getElementById('favorite-btn').addEventListener('click', async () => {
    if (!state.selectedNoteId) return;
    const note = state.notes.find((n) => n.id === state.selectedNoteId);
    if (!note) return;
    const updated = await db.updateNote(note.id, { isFavorite: !note.isFavorite });
    Object.assign(note, updated);
    renderAll();
  });

  // Editor toolbar: duplicate. The new note is selected so the user
  // can immediately edit the copy.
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

  // Editor toolbar: delete. Soft-deletes (moves to trash). Permanent
  // delete is on the trash view's "Delete permanently" button.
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

  // Editor toolbar: switch between WYSIWYG and Markdown buffers. The
  // two buffers are stored independently (content / contentMarkdown);
  // toggling does not auto-convert between them.
  document.getElementById('mode-toggle').addEventListener('click', async () => {
    if (!state.selectedNoteId) return;
    await flushSave();
    const note = state.notes.find((n) => n.id === state.selectedNoteId);
    if (!note) return;
    state.mode = state.mode === 'wysiwyg' ? 'markdown' : 'wysiwyg';
    currentEditorNoteId = null; // force the editor to reload in the new mode
    renderAll();
  });

  // Trash actions: restore to the active view, or purge permanently.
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

  // Keyboard shortcuts. Ctrl/Cmd-N (new), -F (focus search), -S (force
  // save), Esc (clear search when search is focused).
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

  // Belt-and-braces: flush any pending save when the tab is closing.
  window.addEventListener('beforeunload', () => { flushSave(); });

  // When the viewport grows past the mobile breakpoint, the desktop
  // 3-pane layout takes over and the data-mobile-view attribute would
  // pin the user to a single pane. Clear it.
  window.addEventListener('resize', () => {
    if (!mobile.isMobile()) mobile.clearMobileView();
  });
}

/**
 * Create a fresh note. If we're currently scoped to a folder or tag,
 * pre-populate that on the new note so it shows up in the same view.
 */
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
  // Don't drop the user into the trash view after creating — switch
  // them to All so the new note is visible.
  if (state.currentView === 'trash') {
    state.currentView = 'all';
  }
  // On mobile, jump straight into the editor for the new note.
  mobile.setMobileView('editor');
  renderAll();
  setTimeout(() => document.getElementById('note-title').focus(), 50);
}

/**
 * Synchronously persist any pending edits. Called before any action
 * that would otherwise lose unsaved input (selecting another note,
 * navigating away, closing the tab, switching editor mode).
 *
 * Implementation: cancel the pending debounce, then perform an explicit
 * save inline. We don't rely on `debouncedSave.flush()` running the
 * task — `flush()` only cancels the pending timer.
 */
async function flushSave() {
  debouncedSave.flush && debouncedSave.flush();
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
  } catch (_) { /* best-effort flush; transient errors will be caught on next save */ }
}

// Kick off
init().catch((err) => {
  console.error(err);
  showToast('Failed to initialize. Check console.');
});
