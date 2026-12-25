import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../scripts/check-copies.mjs', import.meta.url));
const app = (name) => readFileSync(new URL(`../lib/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

/** What the script says of a vault whose copies are the app's own files, changed by `change`: [exit code, one word for each file]. */
function check(change = {}) {
  const vault = mkdtempSync(join(tmpdir(), 'copies-'));
  try {
    const folder = join(vault, '.claude/skills/schedule-day');
    mkdirSync(folder, { recursive: true });
    for (const name of ['replan.mjs', 'pomodoro.mjs']) {
      const text = (change[name] ?? ((t) => t))(app(name));
      if (text !== null) writeFileSync(join(folder, name), text);
    }
    const { status, stdout } = spawnSync(process.execPath, [SCRIPT, vault], { encoding: 'utf8' });
    return [status, ...stdout.trim().split('\n').map((line) => line.split(':')[0])];
  } finally { rmSync(vault, { recursive: true, force: true }); }
}

test("the vault's copies are the same, also with other line endings", () => {
  assert.deepEqual(check(), [0, 'same', 'same']);
  assert.deepEqual(check({ 'replan.mjs': (t) => t.replace(/\n/g, '\r\n') }), [0, 'same', 'same']);
});

test('one line that differs, or a file that is missing, is told and exits 1', () => {
  assert.deepEqual(check({ 'replan.mjs': (t) => t.replace('\n', ' // changed\n') }), [1, 'differs', 'same']);
  assert.deepEqual(check({ 'pomodoro.mjs': () => null }), [1, 'same', 'missing']);
});
