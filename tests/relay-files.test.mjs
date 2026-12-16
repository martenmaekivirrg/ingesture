import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { bundleFiles } from '../scripts/relay-files.mjs';

const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const files = bundleFiles();
const byName = Object.fromEntries(files.map((f) => [f.name, f.content]));

test('the bundle holds exactly the six files, all in one folder', () => {
  assert.deepEqual(
    Object.keys(byName).sort(),
    ['capture.mjs', 'core.mjs', 'github.mjs', 'google.mjs', 'handler.mjs', 'index.ts'],
  );
  for (const f of files) assert.equal(typeof f.content, 'string');
});

test('every relative import in the bundle resolves to a file in the bundle', () => {
  const re = /(?:from\s+|import\s*\(\s*|import\s+)['"](\.{1,2}\/[^'"]+)['"]/g;
  for (const [name, content] of Object.entries(byName)) {
    for (const m of content.matchAll(re)) {
      assert.match(m[1], /^\.\/[^/]+$/, `${name} imports ${m[1]}, which is not in the same folder`);
      assert.ok(m[1].slice(2) in byName, `${name} imports ${m[1]}, which is not in the bundle`);
    }
  }
});

test('lib copies are byte-identical to the repo files (no drift)', () => {
  assert.equal(byName['capture.mjs'], read('lib/capture.mjs'));
  assert.equal(byName['github.mjs'], read('lib/github.mjs'));
});

test('relay files differ from the repo only in the two rewritten import paths', () => {
  for (const n of ['core.mjs', 'google.mjs', 'handler.mjs']) {
    const repo = read('relay/' + n);
    assert.equal(byName[n], repo.replaceAll("'../lib/", "'./"));
    assert.ok(!byName[n].includes('../lib/'));
  }
});

test('index.ts serves handler.handle with Deno env, fetch and a random id', () => {
  const src = byName['index.ts'];
  assert.match(src, /from '\.\/handler\.mjs'/);
  assert.match(src, /Deno\.serve/);
  assert.match(src, /Deno\.env\.toObject\(\)/);
  assert.match(src, /crypto\.randomUUID\(\)/);
});
