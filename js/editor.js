import { stripHtml, readingTime } from './utils.js';

let quill = null;
let mode = 'wysiwyg'; // 'wysiwyg' | 'markdown'
let changeHandler = null;

const toolbar = [
  [{ header: [1, 2, 3, 4, false] }],
  ['bold', 'italic', 'underline', 'strike'],
  [{ list: 'ordered' }, { list: 'bullet' }],
  ['blockquote', 'code-block'],
  ['link'],
  [{ indent: '-1' }, { indent: '+1' }],
  ['clean'],
];

export function initEditor(onChange) {
  changeHandler = onChange;
  quill = new Quill('#editor-wysiwyg', {
    theme: 'snow',
    placeholder: 'Start writing…',
    modules: { toolbar },
  });

  quill.on('text-change', (_delta, _old, source) => {
    if (source === 'user' && changeHandler) changeHandler({ source: 'wysiwyg' });
  });

  const mdInput = document.getElementById('editor-markdown');
  mdInput.addEventListener('input', () => {
    if (changeHandler) changeHandler({ source: 'markdown' });
  });
}

export function getMode() { return mode; }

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

export function setHtml(html) {
  if (!quill) return;
  const sel = quill.getSelection();
  quill.setContents([]);
  quill.clipboard.dangerouslyPasteHTML(0, html || '');
  if (sel) {
    try { quill.setSelection(sel.index, sel.length); } catch (_) { /* ignore */ }
  }
}

export function getHtml() {
  if (!quill) return '';
  return quill.root.innerHTML;
}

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

export function focusEditor() {
  if (mode === 'wysiwyg' && quill) {
    quill.focus();
  } else {
    const mdEl = document.getElementById('editor-markdown');
    mdEl && mdEl.focus();
  }
}

export function computeStats() {
  const text = getPlainText();
  const plain = stripHtml(text);
  const stats = readingTime(plain);
  return { ...stats, chars: plain.length };
}

export function setReadOnly(readOnly) {
  if (quill) quill.enable(!readOnly);
  const mdEl = document.getElementById('editor-markdown');
  const titleEl = document.getElementById('note-title');
  if (mdEl) mdEl.readOnly = readOnly;
  if (titleEl) titleEl.readOnly = readOnly;
}
