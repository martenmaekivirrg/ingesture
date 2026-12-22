import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitNotes, summaryText } from '../lib/daysummary.mjs';

const NOTES = 'The gym moved after dinner.\nHerman: when does it end?\n\nMath stays on Tuesday.';

test('splitNotes keeps a question that needs an answer apart', () => {
  assert.deepEqual(splitNotes(NOTES, { past: false }), {
    questions: ['Herman: when does it end?'],
    rest: 'The gym moved after dinner.\n\nMath stays on Tuesday.',
  });
});

test('splitNotes: on a past day no question needs an answer any more', () => {
  assert.deepEqual(splitNotes(NOTES, { past: true }), { questions: [], rest: NOTES });
  assert.deepEqual(splitNotes('', { past: false }), { questions: [], rest: '' });
});

test('splitNotes: a question mark inside a link is not a question', () => {
  assert.deepEqual(splitNotes('See https://example.com/?a=1 for it.', { past: false }).questions, []);
});

test('summaryText is one short line, and nothing when there is nothing', () => {
  assert.equal(summaryText({ moved: 2, unplaced: 8, notes: true, receipt: true }), '2 moved · 8 not placed · Notes');
  assert.equal(summaryText({ moved: 0, unplaced: 1, notes: false, receipt: false }), '1 not placed');
  assert.equal(summaryText({ moved: 0, unplaced: 0, notes: true, receipt: true }), 'Notes');
  assert.equal(summaryText({ moved: 0, unplaced: 0, notes: false, receipt: true }), 'Last change');
  assert.equal(summaryText({ moved: 0, unplaced: 0, notes: false, receipt: false }), '');
});
