// =====================================================================
// utils.js
// ---------------------------------------------------------------------
// Stateless helpers used across modules: id generation, time/date
// formatting, HTML escaping/highlighting, debouncing, and the small
// dialog/toast wrappers around the native <dialog> elements declared
// in index.html.
// =====================================================================

/**
 * RFC-4122 v4 UUID. Uses the native crypto API where available (every
 * supported browser); the fallback is here for older runtimes and
 * Node-based test harnesses where `crypto.randomUUID` may be missing.
 */
export function uuid() {
  if (crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/** Wall-clock timestamp in ms. Wrapped so tests can mock it if needed. */
export function now() {
  return Date.now();
}

/**
 * Coalescing debounce: each call resets the timer; the wrapped function
 * runs once, `wait` ms after the last call. Returned function exposes
 * `.flush()` to cancel any pending invocation — used by main.js when
 * forcing a synchronous save before navigation.
 */
export function debounce(fn, wait) {
  let t;
  const debounced = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
  debounced.flush = () => clearTimeout(t);
  return debounced;
}

/**
 * Human-friendly relative timestamp for the notes list. Bands:
 *   < 1m       → "just now"
 *   < 1h       → "Nm ago"
 *   < 1 day    → time only ("3:42 PM")
 *   < 1 week   → weekday ("Tue")
 *   same year  → month + day ("Mar 5")
 *   else       → month + day + year
 *
 * Locale-aware via `toLocaleDateString`/`toLocaleTimeString`.
 */
export function formatDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const today = new Date();
  const diffMs = today - d;
  const day = 24 * 60 * 60 * 1000;

  if (diffMs < 60 * 1000) return 'just now';
  if (diffMs < 60 * 60 * 1000) return `${Math.floor(diffMs / 60000)}m ago`;
  if (diffMs < day && d.getDate() === today.getDate()) {
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }
  if (diffMs < 7 * day) {
    return d.toLocaleDateString(undefined, { weekday: 'short' });
  }
  if (d.getFullYear() === today.getFullYear()) {
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** Full locale-formatted timestamp for the editor footer. */
export function formatDateFull(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString();
}

/**
 * Strip HTML tags by parsing the string into a detached <div> and
 * reading its textContent. Cheap, browser-native, handles entities
 * correctly. The `tests/run-tests.mjs` harness provides a Node-side
 * shim so this still works in the test runner.
 */
export function stripHtml(html) {
  const div = document.createElement('div');
  div.innerHTML = html || '';
  return div.textContent || div.innerText || '';
}

/**
 * Word count + reading-time estimate. 220 wpm is a midpoint of typical
 * adult reading speeds. Minimum 1 minute so very short notes don't show
 * "0 min read".
 */
export function readingTime(text) {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const minutes = Math.max(1, Math.round(words / 220));
  return { words, minutes };
}

export function charCount(text) {
  return (text || '').length;
}

/** HTML-escape a string for safe interpolation into innerHTML. */
export function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * HTML-escape `text`, then wrap any case-insensitive matches of `query`
 * in <mark>. Regex-special characters in the query are escaped so a
 * search for "2+2" doesn't blow up. Used by the search snippet builder
 * and the notes-list title renderer.
 */
export function highlight(text, query) {
  if (!query) return escapeHtml(text);
  const esc = escapeHtml(text);
  const q = query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!q) return esc;
  return esc.replace(new RegExp(q, 'gi'), (m) => `<mark>${m}</mark>`);
}

/**
 * Stable per-browser-profile identifier. Reserved for future cloud sync
 * (Phase 2) so we can distinguish the source of a write during conflict
 * resolution. Generated lazily and persisted to localStorage.
 */
export function getDeviceId() {
  const KEY = 'noted.deviceId';
  let id = localStorage.getItem(KEY);
  if (!id) {
    id = uuid();
    localStorage.setItem(KEY, id);
  }
  return id;
}

/** Show a transient bottom-of-screen message. Auto-hides after `durationMs`. */
export function showToast(message, durationMs = 2000) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.remove('hidden');
  // Single shared timer — calling showToast again resets the countdown
  // so the user sees the latest message for the full duration.
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), durationMs);
}

/**
 * Promise-based wrapper around the native <dialog id="prompt-dialog">.
 * Resolves to the trimmed input value if the user clicked OK, or null
 * if they cancelled.
 */
export function promptDialog({ title = 'Prompt', message = '', defaultValue = '' } = {}) {
  return new Promise((resolve) => {
    const dlg = document.getElementById('prompt-dialog');
    const form = document.getElementById('prompt-form');
    const input = document.getElementById('prompt-input');
    document.getElementById('prompt-title').textContent = title;
    document.getElementById('prompt-message').textContent = message;
    input.value = defaultValue;

    const onClose = () => {
      form.removeEventListener('submit', onSubmit);
      // dialog.returnValue is set to the submit button's `value` attribute.
      resolve(dlg.returnValue === 'ok' ? input.value.trim() : null);
    };
    const onSubmit = (e) => {
      // Defer to next tick so the dialog actually closes (and
      // returnValue is populated) before we read it.
      setTimeout(onClose, 0);
    };
    form.addEventListener('submit', onSubmit, { once: true });
    dlg.showModal();
    input.focus();
    input.select();
  });
}

/**
 * Promise-based confirm dialog. Resolves true if the user confirmed,
 * false otherwise. Same pattern as promptDialog — uses the native
 * <dialog id="confirm-dialog">.
 */
export function confirmDialog({ title = 'Confirm', message = '' } = {}) {
  return new Promise((resolve) => {
    const dlg = document.getElementById('confirm-dialog');
    const form = document.getElementById('confirm-form');
    document.getElementById('confirm-title').textContent = title;
    document.getElementById('confirm-message').textContent = message;

    const onSubmit = () => {
      setTimeout(() => resolve(dlg.returnValue === 'ok'), 0);
    };
    form.addEventListener('submit', onSubmit, { once: true });
    dlg.showModal();
  });
}
