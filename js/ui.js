// =====================================================================
// ui.js
// ---------------------------------------------------------------------
// Pure DOM rendering. Every export is a function that takes the current
// `state` (and a `handlers` bag for user actions) and writes into known
// container elements in index.html. Nothing here owns state or talks to
// IndexedDB — that's main.js / db.js.
//
// Render strategy: replace innerHTML on a single container per render
// pass. The data volumes are small (a few thousand notes max) and the
// markup per row is simple, so this is plenty fast and keeps the code
// trivial. No virtual DOM, no diffing.
// =====================================================================

import {
  formatDate,
  formatDateFull,
  stripHtml,
  escapeHtml,
  highlight,
} from './utils.js';
import { attachNoteItemSwipe } from './mobile.js';

// ---------- Sidebar ----------

/** Top-level sidebar render: the four sub-renderers each own one section. */
export function renderSidebar(state, handlers) {
  renderViews(state);
  renderFolders(state, handlers);
  renderTags(state, handlers);
  renderCounts(state);
}

function renderViews(state) {
  const list = document.getElementById('views-list');
  if (!list) return;
  list.querySelectorAll('li').forEach((li) => {
    const v = li.dataset.view;
    li.classList.toggle('active', state.currentView === v && !state.currentFolderId && !state.currentTag);
  });
}

function renderFolders(state, handlers) {
  const container = document.getElementById('folders-list');
  if (!container) return;
  container.innerHTML = '';

  // Group folders by parent so we can render the tree depth-first.
  // '__root__' bucket holds all top-level folders.
  const byParent = new Map();
  for (const f of state.folders) {
    const k = f.parentId || '__root__';
    if (!byParent.has(k)) byParent.set(k, []);
    byParent.get(k).push(f);
  }

  // Recursive walk: render each folder, then its children (depth+1).
  // The `+` (add subfolder) button is hidden once depth reaches 2 to
  // enforce the 3-level cap (root + 2 nested) — the cap is also
  // enforced server-side in main.js's onAddSubfolder.
  const walk = (parentId, depth) => {
    const children = byParent.get(parentId || '__root__') || [];
    children.sort((a, b) => a.name.localeCompare(b.name));
    for (const f of children) {
      const li = document.createElement('li');
      li.className = 'folder-item' + (depth === 1 ? ' nested' : depth >= 2 ? ' nested2' : '');
      li.dataset.folderId = f.id;
      li.draggable = false;
      li.innerHTML = `
        <span>📁 ${escapeHtml(f.name)}</span>
        <span class="folder-actions">
          ${depth < 2 ? `<button class="inline-btn" data-action="subfolder" title="Add subfolder">+</button>` : ''}
          <button class="inline-btn" data-action="rename" title="Rename">✎</button>
          <button class="inline-btn" data-action="delete" title="Delete">×</button>
        </span>
      `;
      if (state.currentView === 'folder' && state.currentFolderId === f.id) li.classList.add('active');

      li.addEventListener('click', (e) => {
        if (e.target.closest('button')) return;
        handlers.onSelectFolder(f.id);
      });

      li.querySelectorAll('button[data-action]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const action = btn.dataset.action;
          if (action === 'subfolder') handlers.onAddSubfolder(f.id);
          else if (action === 'rename') handlers.onRenameFolder(f.id);
          else if (action === 'delete') handlers.onDeleteFolder(f.id);
        });
      });

      // Folder rows are drop targets — dragging a note onto a folder
      // moves it. Note rows set `application/x-note-id` on dragstart;
      // we only highlight when that exact MIME type is present so we
      // ignore other drags (text selections, files, etc.).
      li.addEventListener('dragover', (e) => {
        if (e.dataTransfer && e.dataTransfer.types.includes('application/x-note-id')) {
          e.preventDefault();
          li.classList.add('drop-target');
        }
      });
      li.addEventListener('dragleave', () => li.classList.remove('drop-target'));
      li.addEventListener('drop', (e) => {
        li.classList.remove('drop-target');
        const noteId = e.dataTransfer.getData('application/x-note-id');
        if (noteId) {
          e.preventDefault();
          handlers.onMoveNoteToFolder(noteId, f.id);
        }
      });

      container.appendChild(li);
      if (depth < 2) walk(f.id, depth + 1);
    }
  };

  // Render a "No folder" pseudo-row so the user has a drop target for
  // un-foldering a note (and a way to view notes that aren't in any folder).
  const unassignedLi = document.createElement('li');
  unassignedLi.innerHTML = `<span>📂 No folder</span>`;
  if (state.currentView === 'folder' && state.currentFolderId === null) unassignedLi.classList.add('active');
  unassignedLi.addEventListener('click', () => handlers.onSelectFolder(null));
  unassignedLi.addEventListener('dragover', (e) => {
    if (e.dataTransfer && e.dataTransfer.types.includes('application/x-note-id')) {
      e.preventDefault();
      unassignedLi.classList.add('drop-target');
    }
  });
  unassignedLi.addEventListener('dragleave', () => unassignedLi.classList.remove('drop-target'));
  unassignedLi.addEventListener('drop', (e) => {
    unassignedLi.classList.remove('drop-target');
    const noteId = e.dataTransfer.getData('application/x-note-id');
    if (noteId) {
      e.preventDefault();
      handlers.onMoveNoteToFolder(noteId, null);
    }
  });
  container.appendChild(unassignedLi);

  walk(null, 0);
}

function renderTags(state, handlers) {
  const container = document.getElementById('tags-list');
  if (!container) return;
  container.innerHTML = '';

  // Tags aren't a first-class entity; they're derived from the union of
  // every (non-trashed) note's `tags` array. We rebuild this on every
  // sidebar render — cheap at our scale, avoids any cache-invalidation work.
  const tagCounts = new Map();
  for (const n of state.notes) {
    if (n.isDeleted) continue;
    for (const t of n.tags || []) {
      tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
    }
  }

  const tags = [...tagCounts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  if (tags.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'muted';
    empty.style.fontSize = '12px';
    empty.style.cursor = 'default';
    empty.textContent = 'No tags yet';
    empty.onmouseenter = (e) => e.currentTarget.style.background = 'transparent';
    container.appendChild(empty);
    return;
  }

  for (const [tag, count] of tags) {
    const li = document.createElement('li');
    li.innerHTML = `<span>${escapeHtml(tag)}</span><span class="count">${count}</span>`;
    if (state.currentView === 'tag' && state.currentTag === tag) li.classList.add('active');
    li.addEventListener('click', () => handlers.onSelectTag(tag));
    container.appendChild(li);
  }
}

function renderCounts(state) {
  const all = state.notes.filter((n) => !n.isDeleted).length;
  const fav = state.notes.filter((n) => !n.isDeleted && n.isFavorite).length;
  const trash = state.notes.filter((n) => n.isDeleted).length;
  setCount('all', all);
  setCount('favorites', fav);
  setCount('trash', trash);
}

function setCount(key, n) {
  const el = document.querySelector(`[data-count="${key}"]`);
  if (el) el.textContent = n > 0 ? n : '';
}

// ---------- Notes list ----------

/**
 * Render the middle pane: a row per note, each with title, snippet,
 * timestamp, tags, and (mobile-only) swipe-to-reveal action buttons.
 *
 * `visibleNotes` is pre-filtered + pre-sorted by main.js — this
 * function does no filtering of its own.
 */
export function renderNotesList(state, handlers, visibleNotes) {
  const list = document.getElementById('notes-list');
  const title = document.getElementById('notes-list-title');
  const countEl = document.getElementById('notes-list-count');
  const emptyEl = document.getElementById('notes-list-empty');
  if (!list) return;

  // Title reflects current filter
  title.textContent = listTitleFor(state);
  countEl.textContent = visibleNotes.length > 0 ? `${visibleNotes.length}` : '';

  list.innerHTML = '';
  if (visibleNotes.length === 0) {
    emptyEl.textContent = state.query
      ? 'No notes match your search.'
      : state.currentView === 'trash'
        ? 'Trash is empty.'
        : 'No notes yet. Create one to get started.';
    emptyEl.classList.remove('hidden');
    return;
  }
  emptyEl.classList.add('hidden');

  for (const n of visibleNotes) {
    const li = document.createElement('li');
    li.className = 'note-item';
    li.dataset.noteId = n.id;
    if (n.id === state.selectedNoteId) li.classList.add('active');

    const snippet = buildSnippet(n, state.query);
    const tagsHtml = (n.tags || []).slice(0, 4)
      .map((t) => `<span class="tag-chip">#${escapeHtml(t)}</span>`)
      .join('');

    const titleHtml = highlight(n.title || 'Untitled', state.query);
    const star = n.isFavorite ? '⭐ ' : '';

    const swipeActionsHtml = n.isDeleted
      ? `
        <button class="restore-action" data-action="restore" aria-label="Restore">↩</button>
        <button class="del-action" data-action="purge" aria-label="Delete permanently">🗑</button>
      `
      : `
        <button class="fav-action" data-action="favorite" aria-label="Toggle favorite">${n.isFavorite ? '★' : '☆'}</button>
        <button class="del-action" data-action="delete" aria-label="Delete">🗑</button>
      `;

    li.innerHTML = `
      <div class="note-swipe-actions">${swipeActionsHtml}</div>
      <div class="note-item-inner">
        <div class="note-title">${star}${titleHtml}</div>
        <div class="note-snippet">${snippet}</div>
        <div class="note-meta">
          <span>${formatDate(n.modifiedAt)}</span>
          ${tagsHtml}
        </div>
      </div>
    `;

    // Trashed notes can't be dragged into folders. Live notes use a
    // custom MIME so folder drop targets can recognize them and ignore
    // unrelated drags (file uploads, text selections, etc.).
    li.draggable = !n.isDeleted;
    li.addEventListener('dragstart', (e) => {
      if (e.dataTransfer) {
        e.dataTransfer.setData('application/x-note-id', n.id);
        e.dataTransfer.setData('text/plain', n.title || 'note');
        e.dataTransfer.effectAllowed = 'move';
      }
    });

    // Wire swipe action buttons
    li.querySelectorAll('.note-swipe-actions button').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const action = btn.dataset.action;
        if (action === 'favorite') handlers.onToggleFavorite(n.id);
        else if (action === 'delete') handlers.onSoftDeleteNote(n.id);
        else if (action === 'restore') handlers.onRestoreNote(n.id);
        else if (action === 'purge') handlers.onPurgeNote(n.id);
      });
    });

    // Mobile swipe-to-reveal gesture and tap-to-select. The gesture
    // lives in mobile.js; we just hand it the row + the foreground
    // element + a tap callback.
    const inner = li.querySelector('.note-item-inner');
    attachNoteItemSwipe(li, inner, () => handlers.onSelectNote(n.id));

    list.appendChild(li);
  }
}

function listTitleFor(state) {
  if (state.currentView === 'favorites') return 'Favorites';
  if (state.currentView === 'trash') return 'Trash';
  if (state.currentView === 'tag') return `#${state.currentTag}`;
  if (state.currentView === 'folder') {
    if (state.currentFolderId === null) return 'No folder';
    const f = state.folders.find((x) => x.id === state.currentFolderId);
    return f ? f.name : 'Folder';
  }
  return 'All Notes';
}

/**
 * Two-line preview for a note row. When a search query is active, we
 * try to start the snippet near the first match (with an ellipsis
 * prefix if we cropped the start) and highlight the match. Otherwise
 * just show the first 160 plaintext characters.
 */
function buildSnippet(note, query) {
  // Prefer rich-text content; fall back to markdown for notes that were
  // only ever edited in markdown mode.
  const plain = stripHtml(note.content || '').trim() || (note.contentMarkdown || '').trim();
  if (!plain) return '<span class="muted">Empty note</span>';
  if (query) {
    const idx = plain.toLowerCase().indexOf(query.toLowerCase());
    if (idx !== -1) {
      const start = Math.max(0, idx - 30);
      const snippet = (start > 0 ? '…' : '') + plain.slice(start, start + 160);
      return highlight(snippet, query);
    }
  }
  return escapeHtml(plain.slice(0, 160));
}

// ---------- Editor surface ----------

/**
 * Render the *chrome* around the editor (title input, favorite/mode
 * buttons, folder picker, tag chips, footer timestamps). The actual
 * editable surface is owned by editor.js (Quill / textarea); main.js
 * pours content into it via editor.setMode() when the selection changes.
 */
export function renderEditorShell(state, handlers) {
  const emptyEl = document.getElementById('editor-empty');
  const container = document.getElementById('editor-container');
  const trashActions = document.getElementById('trash-actions');

  // No note selected → show the empty-state placeholder.
  if (!state.selectedNoteId) {
    emptyEl.classList.remove('hidden');
    container.classList.add('hidden');
    return;
  }

  // Selected note disappeared (purged?) → also fall back to empty state.
  const note = state.notes.find((n) => n.id === state.selectedNoteId);
  if (!note) {
    emptyEl.classList.remove('hidden');
    container.classList.add('hidden');
    return;
  }

  emptyEl.classList.add('hidden');
  container.classList.remove('hidden');

  // Don't clobber the title input while the user is typing in it —
  // the autosave roundtrip would otherwise reset their caret position.
  const titleEl = document.getElementById('note-title');
  if (document.activeElement !== titleEl) {
    titleEl.value = note.title || '';
  }
  titleEl.placeholder = 'Untitled';

  // Favorite star
  const favBtn = document.getElementById('favorite-btn');
  favBtn.textContent = note.isFavorite ? '★' : '☆';
  favBtn.classList.toggle('favorite-active', !!note.isFavorite);

  // Mode toggle label
  const modeBtn = document.getElementById('mode-toggle');
  modeBtn.textContent = state.mode === 'markdown' ? 'Rich' : 'M↓';
  modeBtn.title = state.mode === 'markdown' ? 'Switch to rich text mode' : 'Switch to Markdown mode';

  // Folder select
  renderFolderSelect(state, note);

  // Tag chips
  renderTagChips(state, note, handlers);

  // Tag autocomplete suggestions
  renderTagSuggestions(state);

  // Timestamps
  document.getElementById('timestamps').textContent =
    `Created ${formatDateFull(note.createdAt)} · Modified ${formatDateFull(note.modifiedAt)}`;

  // Trash-specific UI
  if (note.isDeleted) {
    trashActions.classList.remove('hidden');
  } else {
    trashActions.classList.add('hidden');
  }
}

/**
 * Build the folder dropdown shown in the editor's meta row. Indents
 * nested folders with "— " prefixes since `<option>` doesn't honor CSS
 * padding — this is the cheapest way to show hierarchy.
 */
function renderFolderSelect(state, note) {
  const sel = document.getElementById('folder-select');
  sel.innerHTML = '';

  // Empty value is "no folder"; matches `note.folderId === null`.
  const noneOpt = document.createElement('option');
  noneOpt.value = '';
  noneOpt.textContent = '— No folder —';
  sel.appendChild(noneOpt);

  const byParent = new Map();
  for (const f of state.folders) {
    const k = f.parentId || '__root__';
    if (!byParent.has(k)) byParent.set(k, []);
    byParent.get(k).push(f);
  }

  const walk = (parentId, depth) => {
    const kids = (byParent.get(parentId || '__root__') || []).sort((a, b) => a.name.localeCompare(b.name));
    for (const f of kids) {
      const opt = document.createElement('option');
      opt.value = f.id;
      opt.textContent = `${'— '.repeat(depth)}${f.name}`;
      sel.appendChild(opt);
      walk(f.id, depth + 1);
    }
  };
  walk(null, 0);

  sel.value = note.folderId || '';
}

function renderTagChips(state, note, handlers) {
  const container = document.getElementById('tags-chips');
  container.innerHTML = '';
  for (const t of note.tags || []) {
    const chip = document.createElement('span');
    chip.className = 'tag-chip-removable';
    chip.innerHTML = `#${escapeHtml(t)}<button aria-label="Remove tag" type="button">×</button>`;
    chip.querySelector('button').addEventListener('click', () => handlers.onRemoveTag(t));
    container.appendChild(chip);
  }
}

function renderTagSuggestions(state) {
  const datalist = document.getElementById('tag-suggestions');
  datalist.innerHTML = '';
  const set = new Set();
  for (const n of state.notes) {
    if (n.isDeleted) continue;
    for (const t of n.tags || []) set.add(t);
  }
  for (const t of [...set].sort()) {
    const opt = document.createElement('option');
    opt.value = t;
    datalist.appendChild(opt);
  }
}

export function updateSaveStatus(text) {
  const el = document.getElementById('save-status');
  if (el) el.textContent = text;
}

export function updateWordCount(stats) {
  const el = document.getElementById('word-count');
  if (!el || !stats) return;
  el.textContent = `${stats.words} words · ${stats.chars} chars · ${stats.minutes} min read`;
}

/**
 * Apply a theme by setting the `data-theme` body attribute. CSS in
 * styles.css scopes color variables under `[data-theme="dark"]`, so
 * the change propagates without us touching individual elements.
 */
export function applyTheme(theme) {
  document.body.setAttribute('data-theme', theme);
  const btn = document.getElementById('theme-toggle');
  if (btn) btn.textContent = theme === 'dark' ? '☀️' : '🌙';
}
