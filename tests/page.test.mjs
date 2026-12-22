import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const page = read('index.html');
const ids = [...page.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
const modules = readdirSync(root).filter((f) => /^[\w-]+\.(mjs|js)$/.test(f) && f !== 'sw.js' && !f.includes('config'));

test('every id is used once', () => {
  assert.deepEqual(ids.filter((id, i) => ids.indexOf(id) !== i), []);
});

test('every element a module looks up is on the page', () => {
  for (const file of modules) {
    const wanted = [...read(file).matchAll(/(?:\$|q|getElementById)\('#?([\w-]+)'\)/g)].map((m) => m[1]);
    for (const id of wanted) assert.ok(ids.includes(id), `${file} looks for #${id}`);
  }
});

test('nothing the security policy would refuse: no inline style, script or handler', () => {
  assert.doesNotMatch(page, /\sstyle="/);
  assert.doesNotMatch(page, /\son\w+="/);
  for (const m of page.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    assert.match(m[1], /src="/);
    assert.equal(m[2].trim(), '');
  }
});

test('every theme in the list has its colours', () => {
  const css = read('app.css');
  for (const [, id] of read('look.mjs').matchAll(/\['(\w+)', '[\w-]+'\]/g)) assert.ok(css.includes(`[data-look="${id}"]`), id);
});
