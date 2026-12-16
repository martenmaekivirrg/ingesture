import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMarkdown } from '../lib/capture.mjs';
import { MODES, modeOf, plainText, captureFor, drain } from '../relay/core.mjs';

const CREATED = '2026-12-16T15:04:05.000Z'; // Tallinn 17:04:05
const ev = (over = {}) => ({
  id: 'e1',
  summary: 'ingest',
  description: 'Osta piim',
  created: CREATED,
  start: { dateTime: '2026-12-16T17:04:05+02:00' },
  ...over,
});
const decode = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));

test('MODES maps each mode to its source, folder and commit kind', () => {
  assert.deepEqual(MODES.ingest, { source: 'text', folder: 'inbox', kind: 'capture' });
  assert.deepEqual(MODES.schedule, { source: 'schedule', folder: 'schedule/inbox', kind: 'schedule' });
  assert.deepEqual(MODES.ask, { source: 'ask', folder: 'inbox', kind: 'capture' });
});

test('modeOf trims and lower-cases, anything else is null', () => {
  assert.equal(modeOf(' Ingest '), 'ingest');
  assert.equal(modeOf('schedule'), 'schedule');
  assert.equal(modeOf('ASK'), 'ask');
  assert.equal(modeOf('meeting'), null);
  assert.equal(modeOf(''), null);
  assert.equal(modeOf(undefined), null);
});

test('plainText turns <br> into newlines, drops tags and decodes entities', () => {
  assert.equal(plainText('Osta piim<br>ja leib &amp; või'), 'Osta piim\nja leib & või');
  assert.equal(plainText(undefined), '');
  assert.equal(plainText('<p>a</p><p>b</p>'), 'a\nb');
  assert.equal(plainText('&lt;x&gt; &quot;q&quot; it&#39;s&nbsp;ok &#228; &#x00F5;'), '<x> "q" it\'s ok ä õ');
  assert.equal(plainText('See <a href="https://e.ee/x?a=1&amp;b=2">https://e.ee/x?a=1&amp;b=2</a>'), 'See https://e.ee/x?a=1&b=2');
});

test('captureFor builds a schedule capture exactly as the app would', () => {
  const c = captureFor(ev({ summary: 'schedule', description: 'Move gym to 18:00' }));
  assert.equal(c.path, 'schedule/inbox/2026-12-16-170405-schedule.md');
  assert.equal(c.message, 'ingesture: schedule 2026-12-16-170405-schedule');
  assert.equal(
    decode(c.contentB64),
    buildMarkdown({ date: new Date('2026-12-16T15:04:05Z'), source: 'schedule', text: 'Move gym to 18:00' }),
  );
});

test('captureFor builds ask and ingest captures in inbox/', () => {
  const ask = captureFor(ev({ summary: 'ask' }));
  assert.equal(ask.path, 'inbox/2026-12-16-170405-ask.md');
  assert.equal(ask.message, 'ingesture: capture 2026-12-16-170405-ask');
  const ing = captureFor(ev());
  assert.equal(ing.path, 'inbox/2026-12-16-170405-text.md');
  assert.equal(ing.message, 'ingesture: capture 2026-12-16-170405-text');
});

test('captureFor keeps Estonian text and strips HTML to plain UTF-8', () => {
  const c = captureFor(ev({ description: 'Osta piim<br>ja leib &amp; või, äge &lt;3' }));
  assert.match(decode(c.contentB64), /\nOsta piim\nja leib & või, äge <3\n$/);
});

test('captureFor ignores events the widget did not make', () => {
  assert.equal(captureFor(ev({ summary: 'meeting' })), null);
  assert.equal(captureFor(ev({ description: '' })), null);
  assert.equal(captureFor(ev({ description: '<br>  ' })), null);
  assert.equal(captureFor(ev({ start: { date: '2026-12-16' } })), null);
  assert.equal(captureFor(ev({ recurringEventId: 'r1' })), null);
});

test('captureFor ignores an event with guests: the widget never adds attendees', () => {
  assert.equal(captureFor(ev({ attendees: [{ email: 'someone@example.com' }] })), null);
  assert.ok(captureFor(ev({ attendees: [] })), 'an empty list is not a guest');
});

test('captureFor returns null when created is missing or invalid', () => {
  assert.equal(captureFor(ev({ created: undefined })), null);
  assert.equal(captureFor(ev({ created: 'not a date' })), null);
});

const three = () => [ev({ id: 'a' }), ev({ id: 'b', description: 'Teine' }), ev({ id: 'c', description: 'Kolmas' })];

test('drain sends every event and removes each after its put succeeded', async () => {
  const log = [];
  const r = await drain({
    events: three(),
    put: async (c) => { log.push(['put', c.path]); return { ok: true }; },
    remove: async (id) => { log.push(['remove', id]); },
  });
  assert.deepEqual(r, { sent: 3, skipped: 0, failed: null });
  assert.deepEqual(log.filter((l) => l[0] === 'remove').map((l) => l[1]), ['a', 'b', 'c']);
  // The remove for an event comes right after its own put, never before.
  assert.deepEqual(log.map((l) => l[0]), ['put', 'remove', 'put', 'remove', 'put', 'remove']);
});

test('drain stops at the first failed put and keeps that event', async () => {
  const removed = [];
  let n = 0;
  const r = await drain({
    events: three(),
    put: async () => (++n === 2 ? { ok: false, kind: 'auth', status: 401 } : { ok: true }),
    remove: async (id) => { removed.push(id); },
  });
  assert.deepEqual(r, { sent: 1, skipped: 0, failed: { kind: 'auth', status: 401 } });
  assert.deepEqual(removed, ['a']);
  assert.equal(n, 2);
});

test('drain skips unknown events without put or remove', async () => {
  let puts = 0;
  const removed = [];
  const r = await drain({
    events: [ev({ id: 'x', summary: 'meeting' })],
    put: async () => { puts++; return { ok: true }; },
    remove: async (id) => { removed.push(id); },
  });
  assert.deepEqual(r, { sent: 0, skipped: 1, failed: null });
  assert.equal(puts, 0);
  assert.deepEqual(removed, []);
});

test('drain counts a capture as sent even when remove throws, and goes on', async () => {
  const removed = [];
  const r = await drain({
    events: three(),
    put: async () => ({ ok: true }),
    remove: async (id) => {
      if (id === 'a') throw new Error('network');
      removed.push(id);
    },
  });
  assert.deepEqual(r, { sent: 3, skipped: 0, failed: null });
  assert.deepEqual(removed, ['b', 'c']);
});
