import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLog, requestBody, recentRequests, requestSummary, requestLabel } from '../lib/requests.mjs';

// Lines in the format of the vault's schedule/log.md, plus a stopped run.
const LOG = `%% One line per routine run. %%
- 2026-11-29 21:36 morning → [[2026-11-29]] rev 1: no blocks; notices set
- 2026-11-30 11:40 request → [[2026-11-30]] rev 3: 2026-11-30-113945-schedule "dentist 6-7:30pm" → Dentist 18:00–19:30 added, dinner moved to 19:45–20:30; no task changes
- 2026-11-30 13:57 request → [[2026-11-30]] rev 5: 2026-11-30-135655-schedule "homework: chapter 4" → Homework: chapter 4 15:30–16:30 (2×25); 2026-11-30-135726-schedule "homework: essay draft" → Homework: essay draft 16:45–17:45 (2×25); no task changes
- 2026-12-02 06:32 request → [[2026-12-02]] rev 1, [[2026-12-03]] rev 1: 2026-12-01-215445-schedule "thursday: trip" → two events on Thursday
- 2026-12-03 06:33 stopped: GOOGLE_AUTH_EXPIRED. Nothing planned; requests stay in the inbox.`;

const byStem = (entries) => Object.fromEntries(entries.map((e) => [e.stem, e]));

test('parseLog gives one entry per request stem; morning and stopped lines give none', () => {
  const entries = parseLog(LOG);
  assert.deepEqual(entries.map((e) => e.stem), [
    '2026-11-30-113945-schedule',
    '2026-11-30-135655-schedule',
    '2026-11-30-135726-schedule',
    '2026-12-01-215445-schedule',
  ]);
});

test('parseLog reads the gist, what changed, when and which revision', () => {
  const e = byStem(parseLog(LOG))['2026-11-30-113945-schedule'];
  assert.equal(e.gist, 'dentist 6-7:30pm');
  assert.equal(e.changed, 'Dentist 18:00–19:30 added, dinner moved to 19:45–20:30; no task changes');
  assert.equal(e.handledAt, '2026-11-30 11:40');
  assert.deepEqual(e.days, [{ day: '2026-11-30', rev: 3 }]);
});

test('parseLog: with two stems on one line, each gets only its own change', () => {
  const all = byStem(parseLog(LOG));
  assert.equal(all['2026-11-30-135655-schedule'].changed, 'Homework: chapter 4 15:30–16:30 (2×25)');
  assert.equal(all['2026-11-30-135726-schedule'].changed, 'Homework: essay draft 16:45–17:45 (2×25); no task changes');
  assert.deepEqual(all['2026-11-30-135726-schedule'].days, [{ day: '2026-11-30', rev: 5 }]);
});

test('parseLog keeps every day a line wrote', () => {
  const e = byStem(parseLog(LOG))['2026-12-01-215445-schedule'];
  assert.deepEqual(e.days, [{ day: '2026-12-02', rev: 1 }, { day: '2026-12-03', rev: 1 }]);
});

test('parseLog reads suffixed and forwarded stems, and keeps the last entry of a stem logged twice', () => {
  const log = [
    '- 2026-12-04 08:01 request → [[2026-12-04]] rev 2: 2026-12-04-080000-schedule-2 "a" → first',
    '- 2026-12-04 08:05 request → [[2026-12-04]] rev 3: 2026-12-04-080100-text "b" → forwarded',
    '- 2026-12-04 08:09 request → [[2026-12-04]] rev 4: 2026-12-04-080000-schedule-2 "a" → second',
  ].join('\r\n');
  const all = parseLog(log);
  assert.equal(all.length, 2);
  const s = byStem(all);
  assert.equal(s['2026-12-04-080000-schedule-2'].changed, 'second');
  assert.equal(s['2026-12-04-080100-text'].changed, 'forwarded');
});

test('requestBody is the text after the front matter', () => {
  assert.equal(requestBody('---\ncaptured: x\nsource: schedule\n---\nno gym today\n'), 'no gym today');
  assert.equal(requestBody('---\r\ncaptured: x\r\n---\r\nno gym\r\ntoday\r\n'), 'no gym\ntoday');
  assert.equal(requestBody('  just text \n'), 'just text');
});

test('recentRequests lists the newest 5, newest first', () => {
  const log = parseLog(Array.from({ length: 7 }, (_, i) =>
    `- 2026-12-0${i + 1} 10:00 request → [[2026-12-0${i + 1}]] rev ${i + 1}: 2026-12-0${i + 1}-100000-schedule "r${i + 1}" → c${i + 1}`).join('\n'));
  const list = recentRequests({ log, waiting: [{ stem: '2026-12-08-090000-schedule', text: 'new one' }] });
  assert.deepEqual(list.map((r) => r.stem.slice(0, 10)), ['2026-12-08', '2026-12-07', '2026-12-06', '2026-12-05', '2026-12-04']);
  assert.deepEqual(list[0], { stem: '2026-12-08-090000-schedule', state: 'waiting', text: 'new one' });
  assert.deepEqual(list[1], { stem: '2026-12-07-100000-schedule', state: 'handled', text: 'r7', changed: 'c7', day: '2026-12-07', rev: 7 });
});

test('recentRequests: a request still in the inbox is waiting, even if a log line names it', () => {
  const list = recentRequests({
    log: parseLog(LOG),
    waiting: [{ stem: '2026-11-30-113945-schedule', text: 'dentist 6-7:30pm, full text' }],

  });
  const dentist = list.find((r) => r.stem === '2026-11-30-113945-schedule');
  assert.deepEqual(dentist, { stem: '2026-11-30-113945-schedule', state: 'waiting', text: 'dentist 6-7:30pm, full text' });
});

test('requestSummary says what is waiting and what was newly answered', () => {
  const w = (stem) => ({ stem, state: 'waiting' });
  const h = (stem) => ({ stem, state: 'handled' });
  assert.equal(requestSummary([h('a')], ['a']).label, 'Requests');
  assert.equal(requestSummary([w('b'), h('a')], ['a']).label, 'Requests · 1 waiting');
  assert.equal(requestSummary([h('b'), h('a')], ['a']).label, 'Requests · 1 new answer');
  assert.equal(requestSummary([h('c'), h('b'), h('a')], ['a']).label, 'Requests · 2 new answers');
  assert.deepEqual(requestSummary([w('c'), h('b')], []), { label: 'Requests · 1 waiting · 1 new', waiting: 1, fresh: 1 });
});

test('requestSummary calls nothing new before the phone has seen any list', () => {
  assert.equal(requestSummary([{ stem: 'a', state: 'handled' }], null).label, 'Requests');
});

test('requestLabel shows an automatic Calendar check as "Calendar changed", other text as it is', () => {
  assert.equal(requestLabel('re-plan from my calendar (automatic check: 2 moved, events changed on 2026-12-15)'),
    'Calendar changed (2 moved, events changed on 2026-12-15)');
  assert.equal(requestLabel('Re-plan from my calendar (automatic check)'), 'Calendar changed');
  assert.equal(requestLabel('re-plan from my calendar (automatic check: 1 moved, 2 del…'), 'Calendar changed (1 moved, 2 del…)');
  assert.equal(requestLabel('re-plan from my calendar'), 're-plan from my calendar');
  assert.equal(requestLabel('no gym today'), 'no gym today');
});

test('recentRequests labels automatic Calendar checks, waiting or handled', () => {
  const log = parseLog('- 2026-12-15 10:40 request → [[2026-12-15]] rev 4: 2026-12-15-103707-schedule "re-plan from my calendar (automatic check: 1 deleted)" → e4 removed in Calendar');
  const list = recentRequests({ log, waiting: [{ stem: '2026-12-15-110707-schedule', text: 're-plan from my calendar (automatic check: 1 moved)' }] });
  assert.deepEqual(list.map((r) => r.text), ['Calendar changed (1 moved)', 'Calendar changed (1 deleted)']);
});

test('his taps read as what he did, also when the log cut them short', () => {
  assert.equal(requestLabel('changed in the app today: skipped "Gym" (16:30), reason: ill. Rebuild the rest of today.'), 'Skipped "Gym" (16:30), reason: ill');
  assert.equal(requestLabel('changed in the app today: moved "Gym" from 16:30 to 18:15; skipped "Bi'), 'Moved "Gym" from 16:30 to 18:15; skipped "Bi');
});
