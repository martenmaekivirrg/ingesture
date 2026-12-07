import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSplit, prefillSets, formatSets, parseLogLine, lastCells, logWorkout, parseWeight } from '../lib/gym.mjs';
import { upsertLogLine } from '../lib/notefile.mjs';

const RAW = readFileSync(new URL('../fixtures/routines/gym/Chest and triceps.md', import.meta.url), 'utf8');
const CHEST = RAW.replace(/\r\n/g, '\n');
const LEGS = readFileSync(new URL('../fixtures/routines/gym/Legs.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const ex = (text, name) => parseSplit(text).exercises.find((e) => e.name === name);
const s = (weight, reps) => ({ weight, reps });

test('parseSplit reads the table and the log', () => {
  const p = parseSplit(CHEST);
  assert.equal(p.exercises.length, 6);
  assert.deepEqual(p.exercises[0], {
    name: 'Bench press', scheme: 'ramp to a top set, then 2 back-off sets',
    lastWeight: '50 / 80 / 100 / 90 / 80 kg', lastReps: '15, 12, 4, 7, 11', lastDone: '2026-11-30',
  });
  assert.equal(p.log.length, 1);
  assert.equal(p.log[0].date, '2026-11-30');
  assert.match(p.log[0].line, /^- 2026-11-30: Bench press 50 kg × 15/);
});

test('parseSplit reads empty cells and an empty log', () => {
  const p = parseSplit(LEGS);
  assert.equal(p.exercises.length, 2);
  assert.deepEqual(p.exercises[0], { name: 'Bulgarian split squat', scheme: '3 × 8–10 each leg', lastWeight: '', lastReps: '', lastDone: '' });
  assert.deepEqual(p.log, []);
});

test('prefillSets: one weight per set', () => {
  assert.deepEqual(prefillSets(ex(CHEST, 'Bench press')), [s(50, 15), s(80, 12), s(100, 4), s(90, 7), s(80, 11)]);
});

test('prefillSets: one weight for every set', () => {
  assert.deepEqual(prefillSets(ex(CHEST, 'Incline DB press')), [s(27.5, 10), s(27.5, 9), s(27.5, 9)]);
});

test('prefillSets: bodyweight', () => {
  assert.deepEqual(prefillSets(ex(CHEST, 'Elevated deep push-up')), [s(null, 12)]);
});

test('prefillSets: no last values uses the scheme', () => {
  assert.deepEqual(prefillSets(ex(LEGS, 'Bulgarian split squat')), [s(null, null), s(null, null), s(null, null)]);
  assert.deepEqual(prefillSets({ name: 'X', scheme: 'whatever', lastWeight: '', lastReps: '', lastDone: '' }), [s(null, null)]);
});

test('prefillSets: weights that do not match the reps fall back to the first', () => {
  assert.deepEqual(prefillSets(ex(CHEST, 'Pec deck')), [s(40, 13), s(45, 9)]);
  assert.deepEqual(prefillSets({ name: 'X', scheme: '3 × 8', lastWeight: '60 / 70 kg', lastReps: '8, 8, 8', lastDone: '2026-12-01' }), [s(60, 8), s(60, 8), s(60, 8)]);
});

test('formatSets groups by weight', () => {
  assert.equal(formatSets([s(27.5, 10), s(27.5, 9), s(27.5, 9)]), '27.5 kg × 10, 9, 9');
  assert.equal(formatSets([s(40, 13), s(45, 9)]), '40 kg × 13, 45 kg × 9');
  assert.equal(formatSets([s(40, 13), s(40, 12), s(45, 9)]), '40 kg × 13, 12, 45 kg × 9');
  assert.equal(formatSets([s(null, 12)]), 'BW × 12');
});

test('parseLogLine reads the fixture line and formats it back', () => {
  const line = parseSplit(CHEST).log[0].line;
  const p = parseLogLine(line);
  assert.equal(p.date, '2026-11-30');
  assert.equal(p.entries.length, 6);
  assert.deepEqual(p.entries.find((e) => e.name === 'Pec deck').sets, [s(40, 13), s(45, 9)]);
  assert.deepEqual(p.entries.find((e) => e.name === 'Elevated deep push-up').sets, [s(null, 12)]);
  const again = `- ${p.date}: ${p.entries.map((e) => `${e.name} ${formatSets(e.sets)}`).join('; ')}`;
  assert.equal(again, line);
  assert.equal(parseLogLine('not a log line'), null);
});

test('lastCells', () => {
  assert.deepEqual(lastCells([s(27.5, 10), s(27.5, 9), s(27.5, 9)]), { weight: '27.5 kg', reps: '10, 9, 9' });
  assert.deepEqual(lastCells([s(40, 13), s(45, 9)]), { weight: '40 / 45 kg', reps: '13, 9' });
  assert.deepEqual(lastCells([s(null, 12), s(null, 10)]), { weight: 'BW', reps: '12, 10' });
});

test('parseWeight', () => {
  assert.equal(parseWeight('27,5'), 27.5);
  assert.equal(parseWeight('27.5 kg'), 27.5);
  assert.equal(parseWeight(' 100 '), 100);
  assert.equal(parseWeight(''), null);
  assert.equal(parseWeight('BW'), null);
  assert.equal(parseWeight('abc'), undefined);
  assert.equal(parseWeight('-5'), undefined);
});

const SESSION = {
  date: '2026-12-07',
  entries: [
    { name: 'Pec deck', sets: [s(45, 12)] },
    { name: 'Bench press', sets: [s(100, 5)] },
  ],
};

test('logWorkout appends the line in table order and updates the Last cells', () => {
  const out = logWorkout(CHEST, SESSION);
  const lines = out.trimEnd().split('\n');
  assert.equal(lines.at(-1), '- 2026-12-07: Bench press 100 kg × 5; Pec deck 45 kg × 12');
  assert.match(out, /^\| Bench press \| ramp to a top set, then 2 back-off sets \| 100 kg \| 5 \| 2026-12-07 \|$/m);
  assert.match(out, /^\| Pec deck \| 2 × 10–15 \| 45 kg \| 12 \| 2026-12-07 \|$/m);
  assert.match(out, /^\| Incline DB press \| 3 × 8–12 \| 27\.5 kg \| 10, 9, 9 \| 2026-11-30 \|$/m);
  assert.ok(out.includes(parseSplit(CHEST).log[0].line), 'the old log line stays');
  assert.ok(out.includes('## Changes\n- 2026-11-30: Set up'), 'changes untouched');
});

test("logWorkout replaces the date's line", () => {
  const twice = logWorkout(logWorkout(CHEST, SESSION), { date: '2026-12-07', entries: [{ name: 'Bench press', sets: [s(102.5, 3)] }] });
  const dated = twice.split('\n').filter((l) => l.startsWith('- 2026-12-07:'));
  assert.deepEqual(dated, ['- 2026-12-07: Bench press 102.5 kg × 3']);
});

test('logWorkout never moves the Last cells back in time', () => {
  const out = logWorkout(CHEST, { date: '2026-11-29', entries: [{ name: 'Bench press', sets: [s(60, 10)] }] });
  assert.match(out, /^\| Bench press \| .* \| 50 \/ 80 \/ 100 \/ 90 \/ 80 kg \| 15, 12, 4, 7, 11 \| 2026-11-30 \|$/m);
  assert.ok(out.includes('- 2026-11-29: Bench press 60 kg × 10'));
});

test('logWorkout fills empty cells', () => {
  const out = logWorkout(LEGS, { date: '2026-12-07', entries: [{ name: 'Bulgarian split squat', sets: [s(20, 10), s(20, 10), s(20, 9)] }] });
  assert.match(out, /^\| Bulgarian split squat \| 3 × 8–10 each leg \| 20 kg \| 10, 10, 9 \| 2026-12-07 \|$/m);
  assert.ok(out.endsWith('## Log\n- 2026-12-07: Bulgarian split squat 20 kg × 10, 10, 9\n'));
});

test('logWorkout creates ## Log when it is missing', () => {
  const noLog = LEGS.replace(/\n## Log\n?$/, '\n');
  assert.ok(!noLog.includes('## Log'));
  const out = logWorkout(noLog, { date: '2026-12-07', entries: [{ name: 'Bulgarian split squat', sets: [s(20, 10)] }] });
  assert.ok(out.endsWith('\n\n## Log\n- 2026-12-07: Bulgarian split squat 20 kg × 10\n'), JSON.stringify(out.slice(-80)));
});

test('logWorkout keeps CRLF line endings', () => {
  const crlf = CHEST.replace(/\n/g, '\r\n');
  const out = logWorkout(crlf, SESSION);
  assert.ok(!/[^\r]\n/.test(out), 'no bare LF');
  assert.equal(out.replace(/\r\n/g, '\n'), logWorkout(CHEST, SESSION));
});

test('upsertLogLine appends before the next section and replaces a matching line', () => {
  const text = '## Log\n- 2026-12-01: a\n\n## Other\nx\n';
  const appended = upsertLogLine(text, '- 2026-12-02: b', (l) => l.startsWith('- 2026-12-02:'));
  assert.equal(appended, '## Log\n- 2026-12-01: a\n- 2026-12-02: b\n\n## Other\nx\n');
  const replaced = upsertLogLine(appended, '- 2026-12-01: c', (l) => l.startsWith('- 2026-12-01:'));
  assert.equal(replaced, '## Log\n- 2026-12-01: c\n- 2026-12-02: b\n\n## Other\nx\n');
});
