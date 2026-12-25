import { test } from 'node:test';
import assert from 'node:assert/strict';
import { joinDay } from '../lib/events.mjs';

// In a file of its own: it has to be the first list of events that the module sees.
test('a calendar with nothing in it is the first that is drawn', () => {
  assert.deepEqual(joinDay({ day: '2026-12-23', blocks: [], fileEvents: [], events: [], setAside: [] }), []);
});
