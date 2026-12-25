import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

/** Every module the app loads, from app.js on: 'app.js', 'shell.mjs', 'lib/day.mjs' … */
function loaded(file = 'app.js', found = new Set()) {
  if (found.has(file)) return found;
  found.add(file);
  for (const [, from] of read(file).matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)) loaded(new URL(from, `http://x/${file}`).pathname.slice(1), found);
  return found;
}

test('manifest has the three app shortcuts', () => {
  const m = JSON.parse(read('manifest.webmanifest'));
  const byName = Object.fromEntries((m.shortcuts || []).map((s) => [s.name, s]));
  assert.equal(m.shortcuts.length, 3);
  assert.equal(byName['Schedule: type']?.url, './?tab=schedule&focus=1');
  assert.equal(byName['Skipped anything?']?.url, './?tab=schedule');
  assert.equal(byName['Capture']?.url, './?tab=ingest&focus=1');
  for (const s of m.shortcuts) assert.equal(s.icons?.[0]?.src, 'icons/icon-192.png');
  assert.equal(m.description, 'Capture thoughts into Obsidian and plan your day.');
});

test('service worker precaches every module', () => {
  const sw = read('sw.js');
  const shell = sw.slice(sw.indexOf('const SHELL'), sw.indexOf('];', sw.indexOf('const SHELL')));
  const files = readdirSync(new URL('lib/', root)).filter((f) => f.endsWith('.mjs')).map((f) => `./lib/${f}`);
  files.push(...[...loaded()].map((f) => `./${f}`));
  for (const f of files) assert.ok(shell.includes(`'${f}'`), `${f} missing from SHELL`);
});

test('publish.sh ships the privacy page that Google links to', () => {
  const m = read('scripts/publish.sh').match(/^FILES="([^"]*)"/m);
  assert.ok(m[1].split(/\s+/).includes('privacy.html'), 'privacy.html is not shipped by publish.sh');
  const page = read('privacy.html');
  assert.match(page, /<title>Ingesture privacy<\/title>/);
  assert.match(page, /Limited Use/);
});

test('publish.sh ships every module the app imports', () => {
  const m = read('scripts/publish.sh').match(/^FILES="([^"]*)"/m);
  assert.ok(m, 'FILES not found in publish.sh');
  const listed = m[1].split(/\s+/).filter(Boolean);
  const sources = [...loaded(), ...readdirSync(new URL('lib/', root)).filter((f) => f.endsWith('.mjs')).map((f) => `lib/${f}`)];
  for (const src of sources) {
    const dir = src.includes('/') ? src.slice(0, src.lastIndexOf('/') + 1) : '';
    for (const imp of read(src).matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
      const target = new URL(imp[1], `http://x/${dir}`).pathname.slice(1);
      const ok = listed.some((f) => target === f || target.startsWith(`${f}/`));
      assert.ok(ok, `${target} (imported by ${src}) is not shipped by publish.sh`);
    }
  }
});
