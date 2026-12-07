import { test } from 'node:test';
import assert from 'node:assert/strict';
import { swipeTarget } from '../schedule-tab.mjs';

test('a long swipe left on Ingest opens Schedule', () => {
  assert.equal(swipeTarget({ dx: -120, dy: 10, current: 'ingest' }), 'schedule');
});

test('a long swipe right on Schedule opens Ingest', () => {
  assert.equal(swipeTarget({ dx: 90, dy: -20, current: 'schedule' }), 'ingest');
});

test('a swipe towards a side with no tab does nothing', () => {
  assert.equal(swipeTarget({ dx: 120, dy: 0, current: 'ingest' }), null);
  assert.equal(swipeTarget({ dx: -120, dy: 0, current: 'ask' }), null);
});

test('Ask is the third tab: left from Schedule, right back to Schedule', () => {
  assert.equal(swipeTarget({ dx: -120, dy: 0, current: 'schedule' }), 'ask');
  assert.equal(swipeTarget({ dx: 120, dy: 0, current: 'ask' }), 'schedule');
});

test('a short swipe does nothing', () => {
  assert.equal(swipeTarget({ dx: -59, dy: 0, current: 'ingest' }), null);
  assert.equal(swipeTarget({ dx: -60, dy: 0, current: 'ingest' }), 'schedule');
});

test('a mostly vertical move (scrolling) does nothing', () => {
  assert.equal(swipeTarget({ dx: -100, dy: 50, current: 'ingest' }), null);
  assert.equal(swipeTarget({ dx: -101, dy: 50, current: 'ingest' }), 'schedule');
});
