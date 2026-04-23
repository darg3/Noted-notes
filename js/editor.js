// =====================================================================
// editor.js
// ---------------------------------------------------------------------
// Wraps the Quill rich-text editor and a sibling <textarea> for
// markdown editing. Exposes a small, mode-agnostic API to main.js so
// the rest of the app doesn't need to know which editor is currently
// active. Only one mode is visible at a time — toggling swaps which
// element is shown and pours content over.
//
// Why two buffers (HTML + Markdown) per note: WYSIWYG and Markdown are
// not lossless round-trippable, so we persist them independently. The
// user toggles between them; whichever buffer they edit becomes the
// canonical source until they edit the other one.
// =====================================================================

import { stripHtml, readingTime } from './utils.js';
import { isMobile } from './mobile.js';

// Module-level singletons — there's only one editor in the page.
let quill = null;
let mode = 'wysiwyg'; // 'wysiwyg' | 'markdown'
let changeHandler = null;

// Quill toolbar layout. Kept minimal on purpose: every additional
// button competes for space in the mobile bubble theme.
const toolbar = [
  [{ header: [1, 2, 3, 4, false] }],
  ['bold', 'italic', 'underline', 'strike'],
  [{ list: 'ordered' }, { list: 'bullet' }],
  ['blockquote', 'code-block'],
  ['link'],
  [{ indent: '-1' }, { indent: '+1' }],
  ['clean'],
];

/**
 * Construct the Quill instance and wire change handlers for both
 * editor surfaces (rich text + markdown textarea). Called once at app
 * startup; subsequent renders reuse the same instance.
 */
export function initEditor(onChange) {
  changeHandler = onChange;
  // 'bubble' theme floats the toolbar near the selection — better use
  // of vertical space on phones. Desktop uses the persistent 'snow'
  // toolbar above the content.
  quill = new Quill('#editor-wysiwyg', {
    theme: isMobile() ? 'bubble' : 'snow',
    placeholder: 'Start writing…',
    modules: { toolbar },
  });

  // Only fire on user-originated edits. Programmatic content updates
  // (e.g. when loading a note) come through with `source === 'api'`
  // and would otherwise trigger a save loop.
  quill.on('text-change', (_delta, _old, source) => {
    if (source === 'user' && changeHandler) changeHandler({ source: 'wysiwyg' });
  });

  const mdInput = document.getElementById('editor-markdown');
  mdInput.addEventListener('input', () => {
    if (changeHandler) changeHandler({ source: 'markdown' });
  });
}

export function getMode() { return mode; }

/**
 * Switch between WYSIWYG and Markdown surfaces. The caller passes both
 * buffers (`html` and `markdown`) so the editor can populate whichever
 * one becomes active without needing to reach into application state.
 */
export function setMode(nextMode, { html, markdown }) {
  const wysEl = document.getElementById('editor-wysiwyg');
  const mdEl = document.getElementById('editor-markdown');
  const previewEl = document.getElementById('markdown-preview');

  mode = nextMode;
  if (mode === 'wysiwyg') {
    wysEl.classList.remove('hidden');
    mdEl.classList.add('hidden');
    previewEl.classList.add('hidden');
    setHtml(html || '');
  } else {
    wysEl.classList.add('hidden');
    mdEl.classList.remove('hidden');
    previewEl.classList.remove('hidden');
    mdEl.value = markdown || '';
    renderMarkdownPreview();
  }
}

/**
 * Replace the editor's HTML. Tries to preserve the user's selection
 * across the swap so re-loading the same note doesn't jump their caret.
 * `dangerouslyPasteHTML` is Quill's official way to insert raw HTML —
 * the name is theatrical; it's the supported API.
 */
export function setHtml(html) {
  if (!quill) return;
  const sel = quill.getSelection();
  quill.setContents([]);
  quill.clipboard.dangerouslyPasteHTML(0, html || '');
  if (sel) {
    try { quill.setSelection(sel.index, sel.length); } catch (_) { /* selection out of range after content change */ }
  }
}

export function getHtml() {
  if (!quill) return '';
  return quill.root.innerHTML;
}

/**
 * Plain-text view of whatever the user is currently editing. Used by
 * computeStats() to count words/characters consistently across both modes.
 */
export function getPlainText() {
  if (mode === 'markdown') {
    return document.getElementById('editor-markdown').value || '';
  }
  return quill ? quill.getText() : '';
}

export function getMarkdown() {
  return document.getElementById('editor-markdown').value || '';
}

export function setMarkdown(md) {
  document.getElementById('editor-markdown').value = md || '';
  renderMarkdownPreview();
}

/**
 * Render the live preview alongside the markdown textarea using the
 * marked library (loaded from CDN in index.html). Falls back to raw
 * text if marked failed to load or threw.
 */
export function renderMarkdownPreview() {
  const md = getMarkdown();
  const previewEl = document.getElementById('markdown-preview');
  if (!previewEl) return;
  try {
    previewEl.innerHTML = window.marked ? window.marked.parse(md, { breaks: true, gfm: true }) : md;
  } catch (_e) {
    previewEl.textContent = md;
  }
}

export function clearEditor() {
  if (quill) quill.setContents([]);
  const mdEl = document.getElementById('editor-markdown');
  if (mdEl) mdEl.value = '';
  renderMarkdownPreview();
}

/** Move focus into whichever editor surface is currently visible. */
export function focusEditor() {
  if (mode === 'wysiwyg' && quill) {
    quill.focus();
  } else {
    const mdEl = document.getElementById('editor-markdown');
    mdEl && mdEl.focus();
  }
}

/**
 * Word/char/reading-time stats for the current buffer. Strips HTML
 * first so WYSIWYG counts don't include markup tokens.
 */
export function computeStats() {
  const text = getPlainText();
  const plain = stripHtml(text);
  const stats = readingTime(plain);
  return { ...stats, chars: plain.length };
}

/**
 * Toggle read-only mode across both surfaces and the title input.
 * Used to lock down trashed notes — the user must restore before editing.
 */
export function setReadOnly(readOnly) {
  if (quill) quill.enable(!readOnly);
  const mdEl = document.getElementById('editor-markdown');
  const titleEl = document.getElementById('note-title');
  if (mdEl) mdEl.readOnly = readOnly;
  if (titleEl) titleEl.readOnly = readOnly;
}
