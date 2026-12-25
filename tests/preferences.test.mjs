import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePreferences, parseQuestions, whyRequest, removeRequest } from '../lib/preferences.mjs';

const PREFS = `# Preferences

%% Read by every schedule run. One rule per line. %%
- 2026-12-08: Home training day: dinner right after school. Why: cannot run on a full stomach. %% id:p1 %%
- 2026-12-09: No study after 20:00. Why: sleep. %% id:p2 source: [[.raw/schedule/2026/12/x]] removed:2026-12-10 %%
- a line without an id
`;

const QUESTIONS = `# Questions

- [x] moved "Gym" from Mon 7.12 16:00 to 17:00 %% id:q1 asked:2026-12-07 %%
- [ ] removed "Stretching" on Sat 12.12 15:00 %% id:q2 asked:2026-12-08 %%
- [-] removed "Reading" on Sun 6.12 22:00 %% id:q3 asked:2026-12-01 %%
- [ ] moved "Linear algebra: lecture 1" from Tue 8.12 19:30 to 20:15 %% id:q4 asked:2026-12-08 %%
- [ ] something else entirely %% id:q5 asked:2026-12-08 %%
`;

test('parsePreferences reads rules, their date and whether they were removed', () => {
  assert.deepEqual(parsePreferences(PREFS), [
    { id: 'p1', date: '2026-12-08', rule: 'Home training day: dinner right after school. Why: cannot run on a full stomach.', removed: false },
    { id: 'p2', date: '2026-12-09', rule: 'No study after 20:00. Why: sleep.', removed: true },
  ]);
});

test('parsePreferences works with Windows line endings and a rule without a date', () => {
  assert.deepEqual(parsePreferences('- Always stretch. %% id:p7 %%\r\n'), [{ id: 'p7', date: '', rule: 'Always stretch.', removed: false }]);
});

test('parseQuestions returns the open moved and removed questions in file order', () => {
  assert.deepEqual(parseQuestions(QUESTIONS.replace(/\n/g, '\r\n')), [
    { id: 'q2', kind: 'removed', text: 'removed "Stretching" on Sat 12.12 15:00' },
    { id: 'q4', kind: 'moved', text: 'moved "Linear algebra: lecture 1" from Tue 8.12 19:30 to 20:15' },
  ]);
});

test('a missing or empty file means nothing to show', () => {
  for (const input of [null, undefined, '', '# Questions\n']) {
    assert.deepEqual(parsePreferences(input), []);
    assert.deepEqual(parseQuestions(input), []);
  }
});

test('the request texts are one clean line', () => {
  assert.equal(
    whyRequest({ id: 'q2', text: 'removed "Stretching" on Sat 12.12 15:00' }, '  my back\nhurts '),
    'why q2 (removed "Stretching" on Sat 12.12 15:00): my back hurts',
  );
  assert.equal(removeRequest({ id: 'p1', rule: 'Dinner   first.\nWhy: x.' }), 'remove preference p1: Dinner first. Why: x.');
});

test('parseQuestions reads a skipped question', () => {
  const line = '- [ ] skipped "Reading" 7 of 12 times since 30.11 %% id:q6 asked:2026-12-15 kind:pattern routine:reading %%';
  assert.deepEqual(parseQuestions(line), [{ id: 'q6', kind: 'skipped', text: 'skipped "Reading" 7 of 12 times since 30.11' }]);
});

test('questions about times are read too, whatever they begin with', () => {
  assert.deepEqual(parseQuestions('- [ ] Gym took longer. Why? %% id:q7 asked:2026-12-10 kind:times about:"gym:Legs" %%\n- [ ] skipped blocks for free time 7 times %% id:q8 kind:free-time %%\n- [ ] Anything else %% id:q9 %%'), [
    { id: 'q7', kind: 'times', text: 'Gym took longer. Why?' },
    { id: 'q8', kind: 'free-time', text: 'skipped blocks for free time 7 times' },
  ]);
});
