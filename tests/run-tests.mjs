// Minimal runner for the pure-function modules (utils + search).
// These don't need a browser — no DOM, no IndexedDB access.
// Run with: node tests/run-tests.mjs

// stripHtml relies on document.createElement(); provide a minimal stand-in.
if (typeof document === 'undefined') {
  globalThis.document = {
    createElement() {
      let html = '';
      const el = {
        set innerHTML(v) { html = String(v == null ? '' : v); },
        get innerHTML() { return html; },
        get textContent() {
          // Decode basic entities then strip tags.
          return html
            .replace(/<[^>]*>/g, '')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'")
            .replace(/&nbsp;/g, ' ');
        },
        get innerText() { return this.textContent; },
      };
      return el;
    },
  };
}

const { formatDate, stripHtml, escapeHtml, highlight, debounce, readingTime } = await import('../js/utils.js');
const { buildSearchIndex, matchesQuery, filterNotes, sortNotes } = await import('../js/search.js');

let passed = 0;
let failed = 0;
const failures = [];

function t(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed += 1;
    failures.push({ name, error: e });
    console.log(`  ✗ ${name}\n    ${e.message}`);
  }
}

function eq(a, b, msg) {
  const ja = JSON.stringify(a);
  const jb = JSON.stringify(b);
  if (ja !== jb) throw new Error(`${msg || 'expected equal'}: got ${ja}, want ${jb}`);
}

function truthy(v, msg) {
  if (!v) throw new Error(msg || 'expected truthy');
}

// ---- utils ----
console.log('\nutils.js');

t('escapeHtml escapes all HTML entities', () => {
  eq(escapeHtml('<a href="x">&\'"</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&quot;&lt;/a&gt;');
});

t('escapeHtml handles null/undefined', () => {
  eq(escapeHtml(null), '');
  eq(escapeHtml(undefined), '');
});

t('stripHtml removes tags', () => {
  // stripHtml uses DOM in browsers; node-mock below stands in for that.
  // Provide a minimal DOM polyfill: document.createElement().
  eq(stripHtml('<p>hello <b>world</b></p>'), 'hello world');
});

t('highlight wraps matches in <mark>', () => {
  eq(highlight('hello world', 'world'), 'hello <mark>world</mark>');
});

t('highlight is case-insensitive', () => {
  eq(highlight('Hello World', 'hello'), '<mark>Hello</mark> World');
});

t('highlight escapes HTML before highlighting', () => {
  eq(highlight('<b>bold</b>', 'b'), '&lt;<mark>b</mark>&gt;<mark>b</mark>old&lt;/<mark>b</mark>&gt;');
});

t('highlight escapes regex-special query characters', () => {
  eq(highlight('2+2=4', '2+2'), '<mark>2+2</mark>=4');
});

t('readingTime counts words and estimates minutes', () => {
  const r = readingTime('one two three four five');
  eq(r.words, 5);
  truthy(r.minutes >= 1, 'minutes >= 1');
});

t('readingTime on empty text returns 0 words, 1 min minimum', () => {
  const r = readingTime('');
  eq(r.words, 0);
  eq(r.minutes, 1);
});

t('formatDate returns "just now" for < 60s', () => {
  const ts = Date.now() - 10_000;
  eq(formatDate(ts), 'just now');
});

t('formatDate returns Xm ago for minutes', () => {
  const ts = Date.now() - 5 * 60_000;
  truthy(formatDate(ts).endsWith('m ago'), 'ends with "m ago"');
});

t('debounce coalesces rapid calls', async () => {
  let count = 0;
  const fn = debounce(() => { count += 1; }, 20);
  fn(); fn(); fn();
  await new Promise((r) => setTimeout(r, 50));
  eq(count, 1);
});

t('debounce.flush cancels pending invocation', async () => {
  let count = 0;
  const fn = debounce(() => { count += 1; }, 30);
  fn();
  fn.flush();
  await new Promise((r) => setTimeout(r, 50));
  eq(count, 0);
});

// ---- search ----
console.log('\nsearch.js');

const mkNote = (o) => ({
  id: o.id,
  title: o.title || '',
  content: o.content || '',
  contentMarkdown: o.contentMarkdown || '',
  folderId: o.folderId ?? null,
  tags: o.tags || [],
  isFavorite: !!o.isFavorite,
  isDeleted: o.isDeleted ? 1 : 0,
  createdAt: o.createdAt ?? 1000,
  modifiedAt: o.modifiedAt ?? 1000,
  deletedAt: o.deletedAt ?? null,
});

const notes = [
  mkNote({ id: '1', title: 'Grocery list', content: '<p>Milk, eggs, bread</p>', tags: ['home'], modifiedAt: 3000 }),
  mkNote({ id: '2', title: 'Work ideas', content: '<p>Refactor auth module</p>', tags: ['work'], folderId: 'f1', isFavorite: true, modifiedAt: 5000 }),
  mkNote({ id: '3', title: 'Old draft', content: '', tags: [], isDeleted: true, deletedAt: 100, modifiedAt: 500 }),
  mkNote({ id: '4', title: 'Recipe', content: '<h2>Bread</h2>', tags: ['home', 'food'], modifiedAt: 4000 }),
];

const idx = buildSearchIndex(notes);

t('buildSearchIndex excludes deleted notes', () => {
  truthy(!idx.has('3'), 'deleted note excluded');
  truthy(idx.has('1'), '#1 present');
});

t('matchesQuery finds title matches', () => {
  truthy(matchesQuery(notes[0], idx, 'grocery'), 'grocery matches note 1');
});

t('matchesQuery finds content matches (HTML stripped)', () => {
  truthy(matchesQuery(notes[0], idx, 'eggs'), 'content "eggs" matches');
  truthy(!matchesQuery(notes[0], idx, '<p>'), 'HTML tags should NOT match');
});

t('matchesQuery is case-insensitive', () => {
  truthy(matchesQuery(notes[1], idx, 'AUTH'));
});

t('filterNotes excludes deleted in "all" view', () => {
  const r = filterNotes(notes, { view: 'all', searchIndex: idx });
  eq(r.map((n) => n.id), ['1', '2', '4']);
});

t('filterNotes shows only trash in "trash" view', () => {
  const r = filterNotes(notes, { view: 'trash', searchIndex: idx });
  eq(r.map((n) => n.id), ['3']);
});

t('filterNotes shows only favorites in "favorites" view', () => {
  const r = filterNotes(notes, { view: 'favorites', searchIndex: idx });
  eq(r.map((n) => n.id), ['2']);
});

t('filterNotes by folder includes only that folder', () => {
  const r = filterNotes(notes, { view: 'folder', folderId: 'f1', searchIndex: idx });
  eq(r.map((n) => n.id), ['2']);
});

t('filterNotes by tag includes only tagged notes', () => {
  const r = filterNotes(notes, { view: 'tag', tag: 'home', searchIndex: idx });
  eq(r.map((n) => n.id), ['1', '4']);
});

t('filterNotes with query filters further', () => {
  const r = filterNotes(notes, { view: 'all', query: 'bread', searchIndex: idx });
  const ids = r.map((n) => n.id).sort();
  eq(ids, ['1', '4']);
});

t('sortNotes by modifiedDesc', () => {
  const r = sortNotes(notes.filter((n) => !n.isDeleted), 'modifiedDesc');
  eq(r.map((n) => n.id), ['2', '4', '1']);
});

t('sortNotes by modifiedAsc', () => {
  const r = sortNotes(notes.filter((n) => !n.isDeleted), 'modifiedAsc');
  eq(r.map((n) => n.id), ['1', '4', '2']);
});

t('sortNotes by titleAsc', () => {
  const r = sortNotes(notes.filter((n) => !n.isDeleted), 'titleAsc');
  eq(r.map((n) => n.id), ['1', '4', '2']);
});

t('sortNotes favorites-first puts favorite ahead of newer non-favorite', () => {
  const r = sortNotes(notes.filter((n) => !n.isDeleted), 'favorites');
  eq(r[0].id, '2');
});

// ---- Report ----
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
