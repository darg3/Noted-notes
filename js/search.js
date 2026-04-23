import { stripHtml } from './utils.js';

// Simple in-memory full-text search. Indexes notes by tokenized title + plain text content.
// This is recomputed from the notes list; for Phase 1 sizes (up to a few thousand notes)
// it is comfortably under 100ms.

export function buildSearchIndex(notes) {
  const index = new Map(); // id -> { titleLower, textLower }
  for (const note of notes) {
    if (note.isDeleted) continue;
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

export function matchesQuery(note, index, query) {
  if (!query) return true;
  const entry = index.get(note.id);
  if (!entry) return false;
  const q = query.toLowerCase();
  return entry.titleLower.includes(q) || entry.textLower.includes(q);
}

export function filterNotes(notes, { view, folderId, tag, query, dateFrom, dateTo, searchIndex }) {
  return notes.filter((n) => {
    if (view === 'trash') {
      if (!n.isDeleted) return false;
    } else {
      if (n.isDeleted) return false;
    }

    if (view === 'favorites' && !n.isFavorite) return false;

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
        if ((b.isFavorite ? 1 : 0) !== (a.isFavorite ? 1 : 0)) return (b.isFavorite ? 1 : 0) - (a.isFavorite ? 1 : 0);
        return b.modifiedAt - a.modifiedAt;
      });
      break;
    case 'modifiedDesc':
    default:
      sorted.sort((a, b) => b.modifiedAt - a.modifiedAt);
  }
  return sorted;
}
