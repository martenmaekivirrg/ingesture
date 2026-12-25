import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bundleFiles } from '../scripts/calendar-files.mjs';

const files = Object.fromEntries(bundleFiles().map((f) => [f.name, f.content]));

test('the calendar bundle holds exactly its files', () => {
  assert.deepEqual(Object.keys(files).sort(), ['actions.mjs', 'asked.mjs', 'capture.mjs', 'dayfile.mjs', 'days.mjs', 'event.mjs', 'google.mjs', 'handler.mjs', 'index.ts', 'login.mjs', 'pomodoro.mjs', 'read.mjs', 'repair.mjs', 'replan.mjs', 'schedule.mjs', 'store.mjs', 'vault.mjs']);
});

test('every import in it is a file of the bundle', () => {
  let imports = 0;
  for (const [name, content] of Object.entries(files)) {
    for (const [, path] of content.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)) {
      imports += 1;
      assert.ok(path.startsWith('./') && path.slice(2) in files, `${name} imports ${path}`);
    }
  }
  assert.ok(imports >= 6);
});

test('the function keeps the Google login between requests', () => {
  assert.match(files['index.ts'], /^const keep = \{\};$/m);
  assert.match(files['index.ts'], /Deno\.serve/);
  assert.match(files['index.ts'], /EdgeRuntime\.waitUntil/); // the day files are written after the answer
});
