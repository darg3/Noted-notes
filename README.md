# Noted

A fast, offline-first notes app built with vanilla JavaScript. No build step, no backend, no framework — just open `index.html` in a browser. All notes live in the browser's IndexedDB.

## Features

- **Rich text + Markdown** — toggle between Quill WYSIWYG and a Markdown buffer per-note (each note keeps both buffers independently).
- **Folders** with up to 3 levels of nesting, drag-and-drop to reorganize.
- **Tags** with autocomplete and per-tag views.
- **Favorites** view and a dedicated **Trash** with 30-day auto-cleanup.
- **Full-text search** across titles, rich-text content, and Markdown.
- **Sort** by modified date, created date, title, or favorites-first.
- **Auto-save** debounced at ~600ms, with a "Saving…" / "Saved" status pill and a flush-on-unload safety net.
- **Dark mode**, persisted to localStorage; respects the OS preference on first launch.
- **Mobile UI** — three-pane layout collapses to a single foreground pane controlled by a bottom tab bar, plus touch gestures (swipe-to-reveal on note rows, edge-swipe-back from the editor).
- **Keyboard shortcuts**: Ctrl/Cmd-N new note, Ctrl/Cmd-F focus search, Ctrl/Cmd-S force save, Esc clear search.

## Running

No build step. Serve the directory with any static file server, or open `index.html` directly in a modern browser.

```bash
# any static server works; here are a few options
python -m http.server 8000
# or
npx serve .
```

Then visit <http://localhost:8000>.

Browsers tested: Chrome 90+, Firefox 88+, Safari 14+, Edge 90+, plus mobile Safari and Chrome.

## File layout

```
index.html              Single page, three-pane layout + bottom tabs (mobile)
css/
  styles.css            Base layout + dark theme variables
  editor.css            Editor surface tweaks (Quill overrides)
  responsive.css        Mobile breakpoint at 720px
js/
  main.js               Entry point, app state, event wiring, autosave
  db.js                 IndexedDB wrapper (notes + folders)
  ui.js                 DOM rendering (sidebar, list, editor shell)
  editor.js             Quill + Markdown editor wrapper
  search.js             Search index, filter, sort (pure functions)
  mobile.js             Mobile-only: gestures, bottom tabs, view-pane switching
  utils.js              Stateless helpers (uuid, debounce, dialogs, formatting)
tests/
  run-tests.mjs         Unit tests for utils + search (no browser needed)
  check-imports.mjs     Verifies every named import resolves to an actual export
NOTES_APP_REQUIREMENTS.md   Original product spec
```

## Architecture at a glance

State is a single plain object in `main.js`. There is no observable / reactive layer — every state mutation that should appear in the DOM ends with an explicit `renderAll()` call (or the cheaper `renderNotesListOnly()`). Renderers in `ui.js` are pure functions of `(state, handlers, ...)` that replace `innerHTML` on a single container per call.

```
                 user action
                      │
                      ▼
         main.js handler (mutate state)
                      │
                      ├── db.js   (persist to IndexedDB)
                      └── search.js (filter + sort)
                                     │
                                     ▼
                           ui.js / editor.js (render)
```

**Mobile** lives entirely in `mobile.js` — the breakpoint predicate, the `data-mobile-view` body attribute that CSS reads to choose which pane is foregrounded, the bottom tab bar, and the two touch gestures (edge-swipe-back on the editor; swipe-to-reveal on note rows). Other modules call into it; nothing in `main.js` / `ui.js` reaches for `matchMedia` or touches the `data-mobile-view` attribute directly.

**Persistence**: a single IndexedDB database (`noted`) with two object stores. `db.js` wraps the request/event API in promises; everywhere else awaits.

**Auto-save**: every editor or title change calls `triggerAutosave()`, which flips the status pill and arms a 600ms debounced save. Any action that would lose unsaved input (selecting another note, switching mode, navigating away, closing the tab) calls `flushSave()` first to force a synchronous write.

**Editor modes**: each note carries two buffers — `content` (HTML from Quill) and `contentMarkdown` (raw Markdown). They are stored independently and never auto-converted. Toggling modes pours the corresponding buffer into the corresponding surface; whichever buffer the user edits becomes the canonical one for that mode.

**Soft delete**: the trash is a flag (`isDeleted: 1`) on the note record. A retention sweep at startup (`db.cleanupOldTrash(30)`) hard-deletes anything older than 30 days. `isDeleted` is stored as 0/1 rather than a boolean so it can be used as an IndexedDB index key.

## Tests

Two scripts in `tests/`, both pure-Node, no browser:

```bash
node tests/run-tests.mjs       # unit tests for utils + search
node tests/check-imports.mjs   # verifies every named import resolves
```

The unit tests stub a minimal `document` so `stripHtml` works; the import checker spins up DOM/window/indexedDB stubs so the modules can load.

## Data storage

Everything lives in the browser's IndexedDB under database `noted`. There is no cloud sync — clearing site data wipes all notes. Use your browser's DevTools (Application → Storage → IndexedDB) to inspect or export the raw records.

## Roadmap

The original spec (`NOTES_APP_REQUIREMENTS.md`) has Phase 2 cloud sync (Firebase or Supabase, last-write-wins conflict resolution) and Phase 3 polish. The note schema already includes `syncStatus`, `lastSyncedAt`, and `deviceId` placeholders for that future work.
