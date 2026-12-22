import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shiftBlock, changeRequest, stillWanted, nextQuarter, freeStart } from '../lib/changes.mjs';
import { askCheckMs } from '../lib/ask.mjs';
import { requestCheckMs } from '../lib/requests.mjs';

test('shiftBlock keeps the length of the block', () => {
  assert.deepEqual(shiftBlock('16:30', '18:00', '19:00'), { start: '19:00', end: '20:30' });
  assert.deepEqual(shiftBlock('09:05', '09:15', '00:00'), { start: '00:00', end: '00:10' });
});

test('shiftBlock refuses a time it cannot use', () => {
  assert.equal(shiftBlock('16:30', '18:00', '23:00'), null); // would end past 23:59
  assert.equal(shiftBlock('16:30', '18:00', ''), null);
  assert.equal(shiftBlock('16:30', '18:00', '25:00'), null);
});

test('freeStart is the first quarter hour the block fits in, clear of what is fixed', () => {
  const busy = [{ start: '18:30', end: '23:00' }, { start: '15:00', end: '15:20' }];
  assert.equal(freeStart('12:00', '09:00', '09:30', busy), '12:15');
  assert.equal(freeStart('14:20', '09:00', '09:30', busy), '15:30'); // 14:45 would run into 15:00
  assert.equal(freeStart('18:00', '09:00', '09:15', busy), '18:15'); // ends as the next begins
  assert.equal(freeStart('18:00', '09:00', '09:30', busy), '23:00');
  assert.equal(freeStart('18:00', '09:00', '10:15', busy), null); // nothing left before midnight
  assert.equal(freeStart('23:50', '09:00', '09:05', []), null);
});

test('changeRequest is one line naming every change', () => {
  assert.equal(
    changeRequest([
      { type: 'skip', title: 'Gym – Legs', start: '16:30', reason: 'sore\nknee' },
      { type: 'move', title: 'Say "hi" %% now', start: '15:00', to: '18:00' },
      { type: 'skip', title: 'Reading', start: '21:00' },
    ]),
    'changed in the app today: skipped "Gym – Legs" (16:30), reason: sore knee; moved "Say \'hi\' % now" from 15:00 to 18:00; skipped "Reading" (21:00). Rebuild the rest of today.',
  );
});

test('changeRequest says when a skipped block is wanted again', () => {
  assert.equal(
    changeRequest([{ type: 'back', title: 'Reading', start: '21:00' }]),
    'changed in the app today: put back "Reading" (21:00). Rebuild the rest of today.',
  );
});

test('askCheckMs is quick for 3 minutes after a question is sent', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');
  const sent = (ago) => ({ sent: true, sentAt: new Date(now - ago).toISOString() });
  assert.equal(askCheckMs([sent(10_000)], now), 5000);
  assert.equal(askCheckMs([sent(10 * 60_000), sent(179_000)], now), 5000);
  assert.equal(askCheckMs([sent(181_000)], now), 60000);
  assert.equal(askCheckMs([], now), 60000);
});

test('requestCheckMs is quick for 5 minutes after a request starts waiting', () => {
  assert.equal(requestCheckMs(1000, 1000 + 4 * 60_000), 8000);
  assert.equal(requestCheckMs(1000, 1000 + 6 * 60_000), 60000);
});

test('changeRequest names both days of a move to another day, and the time when he gave one', () => {
  const later = { type: 'later', title: 'Booker testing', day: '2026-12-21', start: '16:30', to: '2026-12-22' };
  assert.equal(
    changeRequest([{ ...later, at: '19:00' }, { ...later, at: null }]),
    'changed in the app today: moved "Booker testing" (2026-12-21 16:30) to 2026-12-22 at 19:00; moved "Booker testing" (2026-12-21 16:30) to 2026-12-22. Rebuild the rest of today.',
  );
});

test('changeRequest takes back a move that was sent already', () => {
  const stay = { type: 'stay', title: 'Reading', day: '2026-12-21', start: '21:00', to: '2026-12-22' };
  assert.equal(changeRequest([stay]), 'changed in the app today: kept "Reading" (2026-12-21 21:00) on its day, not on 2026-12-22. Rebuild the rest of today.');
  assert.deepEqual(stillWanted({ a: stay }, '2026-12-22'), { a: stay });
  assert.deepEqual(stillWanted({ a: stay }, '2026-12-23'), {});
});

test('stillWanted keeps the moves to a day that has not passed, and no other old tap', () => {
  const items = {
    'skip e1': { type: 'skip', title: 'A', start: '10:00' },
    'move e2': { type: 'move', title: 'B', start: '10:00', to: '12:00' },
    'move e3': { type: 'later', title: 'C', to: '2026-12-22' },
    'move e4': { type: 'later', title: 'D', to: '2026-12-21' },
  };
  assert.deepEqual(Object.keys(stillWanted(items, '2026-12-22')), ['move e3']);
  assert.deepEqual(stillWanted(undefined, '2026-12-22'), {});
});

test('nextQuarter leaves at least 15 minutes, and gives nothing too late in the day', () => {
  assert.equal(nextQuarter('16:31'), '17:00');
  assert.equal(nextQuarter('16:30'), '16:45');
  assert.equal(nextQuarter('23:30'), '23:45');
  assert.equal(nextQuarter('23:31'), null);
});
