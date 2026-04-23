export function uuid() {
  if (crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // Fallback
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function now() {
  return Date.now();
}

export function debounce(fn, wait) {
  let t;
  const debounced = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
  debounced.flush = () => clearTimeout(t);
  return debounced;
}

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

export function formatDateFull(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString();
}

export function stripHtml(html) {
  const div = document.createElement('div');
  div.innerHTML = html || '';
  return div.textContent || div.innerText || '';
}

export function readingTime(text) {
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const minutes = Math.max(1, Math.round(words / 220));
  return { words, minutes };
}

export function charCount(text) {
  return (text || '').length;
}

export function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function highlight(text, query) {
  if (!query) return escapeHtml(text);
  const esc = escapeHtml(text);
  const q = query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!q) return esc;
  return esc.replace(new RegExp(q, 'gi'), (m) => `<mark>${m}</mark>`);
}

export function getDeviceId() {
  const KEY = 'noted.deviceId';
  let id = localStorage.getItem(KEY);
  if (!id) {
    id = uuid();
    localStorage.setItem(KEY, id);
  }
  return id;
}

export function showToast(message, durationMs = 2000) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), durationMs);
}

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
      resolve(dlg.returnValue === 'ok' ? input.value.trim() : null);
    };
    const onSubmit = (e) => {
      // returnValue is the button's value; native behavior handles this
      setTimeout(onClose, 0);
    };
    form.addEventListener('submit', onSubmit, { once: true });
    dlg.showModal();
    input.focus();
    input.select();
  });
}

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
