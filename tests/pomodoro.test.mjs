import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitPomodoro } from '../lib/pomodoro.mjs';

const short = (pieces) => pieces.map((p) => `${p.kind === 'work' ? 'W' : 'B'} ${p.start}-${p.end}`);

test('splitPomodoro 60 min → W25 B5 W25 B5', () => {
  assert.deepEqual(short(splitPomodoro('09:00', '10:00')), [
    'W 09:00-09:25', 'B 09:25-09:30', 'W 09:30-09:55', 'B 09:55-10:00',
  ]);
});

test('splitPomodoro 120 min ends with a 5 min break at 115–120', () => {
  const pieces = splitPomodoro('09:00', '11:00');
  assert.equal(pieces.length, 8);
  assert.deepEqual(pieces.at(-1), { start: '10:55', end: '11:00', kind: 'break' });
});

test('splitPomodoro 45 min stays one work block', () => {
  assert.deepEqual(splitPomodoro('09:00', '09:45'), [{ start: '09:00', end: '09:45', kind: 'work' }]);
});

test('splitPomodoro 70 min ends with a 10 min work piece', () => {
  assert.deepEqual(short(splitPomodoro('09:00', '10:10')), [
    'W 09:00-09:25', 'B 09:25-09:30', 'W 09:30-09:55', 'B 09:55-10:00', 'W 10:00-10:10',
  ]);
});

test('splitPomodoro 140 min uses a 15 min break after the 4th work piece', () => {
  assert.deepEqual(short(splitPomodoro('09:00', '11:20')), [
    'W 09:00-09:25', 'B 09:25-09:30', 'W 09:30-09:55', 'B 09:55-10:00',
    'W 10:00-10:25', 'B 10:25-10:30', 'W 10:30-10:55', 'B 10:55-11:10',
    'W 11:10-11:20',
  ]);
});

test('splitPomodoro adds a leftover under 10 min to the last break', () => {
  // 63 min: W25 B5 W25 B5 leaves 3 min, which joins the last break.
  assert.deepEqual(short(splitPomodoro('09:00', '10:03')), [
    'W 09:00-09:25', 'B 09:25-09:30', 'W 09:30-09:55', 'B 09:55-10:03',
  ]);
});

test('splitPomodoro refuses an end that is not after the start', () => {
  assert.throws(() => splitPomodoro('10:00', '09:00'), /after/);
  assert.throws(() => splitPomodoro('9:00', '10:00'), /HH:MM/);
});
