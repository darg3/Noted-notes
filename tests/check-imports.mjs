// Import-resolution check: every file's named imports must resolve to actual
// exports of the target module. Failure means a refactor left a dangling symbol.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const jsDir = path.resolve(__dirname, '..', 'js');

// Provide a DOM/window stub so utils.js / ui.js don't crash at module load time.
if (typeof document === 'undefined') {
  globalThis.document = {
    createElement() {
      let html = '';
      return {
        set innerHTML(v) { html = String(v == null ? '' : v); },
        get innerHTML() { return html; },
        get textContent() { return html.replace(/<[^>]*>/g, ''); },
        get innerText() { return this.textContent; },
        getElementById() { return null; },
      };
    },
    getElementById: () => null,
    querySelectorAll: () => [],
    querySelector: () => null,
    addEventListener: () => {},
    body: { setAttribute: () => {}, getAttribute: () => null, classList: { toggle: () => {} } },
  };
}
if (typeof window === 'undefined') {
  globalThis.window = {
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
    addEventListener: () => {},
    localStorage: { getItem: () => null, setItem: () => {} },
  };
  globalThis.matchMedia = globalThis.window.matchMedia;
  globalThis.localStorage = globalThis.window.localStorage;
}
if (typeof indexedDB === 'undefined') {
  globalThis.indexedDB = { open: () => ({ onsuccess: null, onerror: null, onupgradeneeded: null, result: null }) };
}

const files = fs.readdirSync(jsDir).filter((f) => f.endsWith('.js'));
const importRe = /^\s*import\s+(?:(\*\s+as\s+\w+)|(\{[^}]+\}))\s+from\s+['"]([^'"]+)['"]/gm;

let errors = 0;

for (const file of files) {
  const src = fs.readFileSync(path.join(jsDir, file), 'utf8');
  const matches = [...src.matchAll(importRe)];
  for (const m of matches) {
    const [, starForm, namedForm, specifier] = m;
    if (!specifier.startsWith('./')) continue; // skip externals (Quill from CDN etc.)
    const targetPath = path.resolve(jsDir, specifier);
    const url = pathToFileURL(targetPath).href;
    const mod = await import(url);
    if (starForm) continue; // * as ns always resolves
    const names = namedForm
      .replace(/[{}]/g, '')
      .split(',')
      .map((s) => s.trim().split(/\s+as\s+/)[0].trim())
      .filter(Boolean);
    for (const name of names) {
      if (!(name in mod)) {
        console.log(`  ✗ ${file} imports { ${name} } from '${specifier}' — NOT EXPORTED`);
        errors += 1;
      } else {
        console.log(`  ✓ ${file} : ${name} ← ${specifier}`);
      }
    }
  }
}

console.log(`\n${errors === 0 ? 'ALL IMPORTS RESOLVE' : errors + ' UNRESOLVED IMPORTS'}`);
process.exit(errors > 0 ? 1 : 0);
