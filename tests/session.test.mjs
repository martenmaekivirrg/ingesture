import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSplit } from '../lib/gym.mjs';
import { startingDraft, sessionOrder, moveName, lastSets, exerciseSuggestions, checkName } from '../lib/session.mjs';

const CHEST = readFileSync(new URL('../fixtures/routines/gym/Chest and triceps.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const PLAN = ['Bench press', 'Incline DB press', 'JM press', 'Single-arm cable pushdown', 'Pec deck', 'Elevated deep push-up'];
const withLog = (line) => parseSplit(`${CHEST.trimEnd()}\n${line}\n`);

test('startingDraft: the plan in order, nothing skipped, last time prefilled', () => {
  const d = startingDraft(parseSplit(CHEST), '2026-12-07');
  assert.deepEqual(d.order, PLAN);
  assert.deepEqual(d.skipped, []);
  assert.equal(d.sets['Bench press'].length, 5);
  assert.equal(Object.values(d.sets).flat().some((s) => s.done), false);
  assert.equal(d.finished, false);
});

test("startingDraft: today's Log line wins, and an added exercise comes back last, ticked", () => {
  const d = startingDraft(withLog('- 2026-12-07: Bench press 100 kg × 5; Cable fly 15 kg × 12, 12'), '2026-12-07');
  assert.deepEqual(d.sets['Bench press'], [{ w: '100', r: '5', done: true }]);
  assert.equal(d.order.at(-1), 'Cable fly');
  assert.deepEqual(d.sets['Cable fly'], [{ w: '15', r: '12', done: true }, { w: '15', r: '12', done: true }]);
});

test('sessionOrder: no saved order is the plan', () => {
  assert.deepEqual(sessionOrder(['A', 'B', 'C'], { sets: {} }), ['A', 'B', 'C']);
});

test('sessionOrder: keeps an added exercise, appends new plan rows', () => {
  assert.deepEqual(sessionOrder(['A', 'B', 'C'], { order: ['C', 'X', 'A'], sets: { X: [] }, added: ['X'] }), ['C', 'X', 'A', 'B']);
});

test('sessionOrder: a name gone from the plan with no sets drops out', () => {
  assert.deepEqual(sessionOrder(['A', 'B', 'C'], { order: ['C', 'Gone', 'A'], sets: {} }), ['C', 'A', 'B']);
});

test('sessionOrder: a plan row renamed after the draft was made shows once, under its new name', () => {
  const draft = startingDraft(parseSplit(CHEST), '2026-12-07'); // a real draft: every plan row has sets
  const renamed = PLAN.map((n) => (n === 'Pec deck' ? 'Pec fly' : n));
  assert.deepEqual(sessionOrder(renamed, draft), [...PLAN.filter((n) => n !== 'Pec deck'), 'Pec fly']);
});

test('sessionOrder: a name gone from the plan stays while it has a ticked set', () => {
  const draft = { order: ['A', 'Gone'], sets: { A: [], Gone: [{ w: '20', r: '10', done: true }] } };
  assert.deepEqual(sessionOrder(['A'], draft), ['A', 'Gone']);
});

test('startingDraft: exercises added on a logged day are marked added', () => {
  const d = startingDraft(withLog('- 2026-12-07: Bench press 100 kg × 5; Cable fly 15 kg × 12'), '2026-12-07');
  assert.deepEqual(d.added, ['Cable fly']);
  assert.deepEqual(startingDraft(parseSplit(CHEST), '2026-12-07').added, []);
});

test('moveName moves one step and stops at either end', () => {
  assert.deepEqual(moveName(['A', 'B', 'C'], 'B', -1), ['B', 'A', 'C']);
  assert.deepEqual(moveName(['A', 'B', 'C'], 'B', 1), ['A', 'C', 'B']);
  assert.deepEqual(moveName(['A', 'B', 'C'], 'A', -1), ['A', 'B', 'C']);
  assert.deepEqual(moveName(['A', 'B', 'C'], 'C', 1), ['A', 'B', 'C']);
});

test('lastSets: the newest Log line before the day', () => {
  assert.deepEqual(lastSets(parseSplit(CHEST), 'Pec deck', '2026-12-07'), [{ weight: 40, reps: 13 }, { weight: 45, reps: 9 }]);
});

test('lastSets: an exercise found only in the log', () => {
  assert.deepEqual(lastSets(withLog('- 2026-12-01: Cable fly 15 kg × 12'), 'Cable fly', '2026-12-07'), [{ weight: 15, reps: 12 }]);
});

test('lastSets: an unknown exercise has none', () => {
  assert.deepEqual(lastSets(parseSplit(CHEST), 'Face pull', '2026-12-07'), []);
});

test('exerciseSuggestions: the plan first, then names from the log, no duplicates', () => {
  assert.deepEqual(exerciseSuggestions(withLog('- 2026-12-01: Cable fly 15 kg × 12; Pec deck 40 kg × 12')), [...PLAN, 'Cable fly']);
});

test('checkName refuses an empty name', () => {
  assert.deepEqual(checkName('  ', []), { ok: false, reason: 'Type a name.' });
});

test('checkName refuses a ; because it splits the Log line', () => {
  assert.deepEqual(checkName('Fly; cable', []), { ok: false, reason: 'A name can’t contain “;”.' });
});

test('checkName finds one already in the session, in any case', () => {
  assert.deepEqual(checkName('pec DECK', ['Pec deck']), { ok: true, existing: 'Pec deck' });
});

test('checkName trims a new name', () => {
  assert.deepEqual(checkName(' Cable fly ', ['Pec deck']), { ok: true, name: 'Cable fly' });
});

test('checkName takes the spelling of a known exercise, so its history stays one', () => {
  assert.deepEqual(checkName('cable FLY', ['Pec deck'], ['Pec deck', 'Cable fly']), { ok: true, name: 'Cable fly' });
});
