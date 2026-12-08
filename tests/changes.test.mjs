import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shiftBlock, changeRequest } from '../lib/changes.mjs';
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
