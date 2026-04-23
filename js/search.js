// =====================================================================
// search.js
// ---------------------------------------------------------------------
// In-memory full-text search and filter/sort logic for the notes list.
//
// The search index is a Map keyed by note id, holding the lowercased
// title and lowercased plaintext-of-(content + markdown). It is
// recomputed wholesale whenever the notes array changes structurally
// (create / delete / save / tag edit). At the sizes we target (a few
// thousand notes) this is comfortably under 100ms — well under our
// search budget — and avoids the bookkeeping of an incremental index.
//
// Pure functions only — no DOM, no IndexedDB. Easy to unit-test.
// =====================================================================

import { stripHtml } from './utils.js';

/**
 * Build the search index from an array of notes. Trashed notes are
 * skipped — they should never appear in search results from non-trash
 * views, and the trash view doesn't filter by query.
 */
export function buildSearchIndex(notes) {
  const index = new Map(); // id -> { titleLower, textLower }
  for (const note of notes) {
    if (note.isDeleted) continue;
    // Strip HTML so a search for `bold` doesn't match the literal
    // `<b>old` inside `<b>old text</b>`. Markdown is appended raw — its
    // syntax characters are unusual enough that they rarely cause noise.
    const plainContent = stripHtml(note.content || '');
    const md = note.contentMarkdown || '';
    const text = (plainContent + ' ' + md).toLowerCase();
    index.set(note.id, {
      titleLower: (note.title || '').toLowerCase(),
      textLower: text,
    });
  }
  return index;
}

/**
 * True if the note matches the query. Substring match is used (not
 * tokenized) so partial words and punctuation work as users expect.
 */
export function matchesQuery(note, index, query) {
  if (!query) return true;
  const entry = index.get(note.id);
  if (!entry) return false;
  const q = query.toLowerCase();
  return entry.titleLower.includes(q) || entry.textLower.includes(q);
}

/**
 * Filter notes by view, folder, tag, optional date range, and free-text
 * query. The various filter axes compose with AND — every condition
 * supplied must match.
 */
export function filterNotes(notes, { view, folderId, tag, query, dateFrom, dateTo, searchIndex }) {
  return notes.filter((n) => {
    // Trash view shows only trashed notes; every other view excludes them.
    if (view === 'trash') {
      if (!n.isDeleted) return false;
    } else {
      if (n.isDeleted) return false;
    }

    if (view === 'favorites' && !n.isFavorite) return false;

    // folderId === null is meaningful ("no folder"); only undefined
    // means "any folder". Hence the explicit !== undefined check.
    if (folderId !== undefined && folderId !== null) {
      if (n.folderId !== folderId) return false;
    }

    if (tag) {
      if (!n.tags || !n.tags.includes(tag)) return false;
    }

    if (dateFrom && n.modifiedAt < dateFrom) return false;
    if (dateTo && n.modifiedAt > dateTo) return false;

    if (query && searchIndex) {
      if (!matchesQuery(n, searchIndex, query)) return false;
    }

    return true;
  });
}

/**
 * Sort a notes array (returns a new array; does not mutate the input).
 * 'favorites' mode is two-tier: favorites first, then by modified-desc
 * within each tier.
 */
export function sortNotes(notes, sortMode) {
  const sorted = [...notes];
  switch (sortMode) {
    case 'modifiedAsc':
      sorted.sort((a, b) => a.modifiedAt - b.modifiedAt); break;
    case 'createdDesc':
      sorted.sort((a, b) => b.createdAt - a.createdAt); break;
    case 'createdAsc':
      sorted.sort((a, b) => a.createdAt - b.createdAt); break;
    case 'titleAsc':
      sorted.sort((a, b) => (a.title || '').localeCompare(b.title || '')); break;
    case 'titleDesc':
      sorted.sort((a, b) => (b.title || '').localeCompare(a.title || '')); break;
    case 'favorites':
      sorted.sort((a, b) => {
        // Primary: favorites first.
        if ((b.isFavorite ? 1 : 0) !== (a.isFavorite ? 1 : 0)) return (b.isFavorite ? 1 : 0) - (a.isFavorite ? 1 : 0);
        // Secondary: most-recently-modified within each tier.
        return b.modifiedAt - a.modifiedAt;
      });
      break;
    case 'modifiedDesc':
    default:
      sorted.sort((a, b) => b.modifiedAt - a.modifiedAt);
  }
  return sorted;
}
