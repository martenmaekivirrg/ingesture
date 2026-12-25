import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hoursPerWeek, weeksByMonth, wide } from '../lib/year.mjs';

const event = (start, end, more = {}) => ({ calendar: 'main', id: start, title: 'Lesson', start, end, block: null, repeats: false, gone: false, ...more });

test('2026 has 53 weeks, all in the twelve months once', () => {
  const months = weeksByMonth(2026);
  assert.deepEqual(months.map((m) => m.month), Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`));
  const weeks = months.flatMap((m) => m.weeks);
  assert.deepEqual(weeks, Array.from({ length: 53 }, (_, i) => `2026-W${String(i + 1).padStart(2, '0')}`));
  assert.equal(weeksByMonth(2027).flatMap((m) => m.weeks).length, 52);
});

test('a week belongs to the month of its Thursday', () => {
  const months = weeksByMonth(2026);
  assert.equal(months[3].weeks[0], '2026-W14'); // 30 March to 5 April
  assert.equal(months[11].weeks.at(-1), '2026-W53'); // 28 December to 3 January
});

test('every week of the year has its hours, also the empty ones', () => {
  const hours = hoursPerWeek([], 2026);
  assert.equal(hours.size, 53);
  assert.ok([...hours.values()].every((h) => h === 0));
});

test('overlapping hours count once', () => {
  const hours = hoursPerWeek([
    event('2026-12-09T10:00', '2026-12-09T11:00'), event('2026-12-09T10:00', '2026-12-09T11:00', { calendar: 'other' }),
    event('2026-12-10T12:00', '2026-12-10T15:00'), event('2026-12-10T13:00', '2026-12-10T14:00'), event('2026-12-10T14:30', '2026-12-10T16:00'),
  ], 2026);
  assert.equal(hours.get('2026-W50'), 5);
});

test('an event over midnight on Sunday counts in both weeks', () => {
  const hours = hoursPerWeek([event('2026-12-13T22:00', '2026-12-14T01:00')], 2026);
  assert.equal(hours.get('2026-W50'), 2);
  assert.equal(hours.get('2026-W51'), 1);
});

test('whole days and what is gone count nothing, the breaks of a Pomodoro block do', () => {
  const hours = hoursPerWeek([
    event('2026-12-07', '2026-12-10'), { calendar: 'main', id: 'x', gone: true },
    event('2026-12-08T10:00', '2026-12-08T10:25', { block: '2026-12-08/ab' }),
    event('2026-12-08T10:25', '2026-12-08T10:35', { block: '2026-12-08/ab', title: 'Break' }),
    event('2026-12-08T10:35', '2026-12-08T11:00', { block: '2026-12-08/ab' }),
  ], 2026);
  assert.equal(hours.get('2026-W50'), 1);
});

test('the ends of the year go by its weeks', () => {
  const hours = hoursPerWeek([
    event('2025-12-28T10:00', '2025-12-28T11:00'), // the Sunday before week 1
    event('2025-12-29T10:00', '2025-12-29T12:00'),
    event('2027-01-03T22:00', '2027-01-04T03:00'),
  ], 2026);
  assert.equal(hours.get('2026-W01'), 2);
  assert.equal(hours.get('2026-W53'), 2);
  assert.equal(hours.size, 53);
});

test('wide goes from 12 to 100', () => {
  assert.equal(wide(0, 0), 12);
  assert.equal(wide(0, 40), 12);
  assert.equal(wide(20, 40), 56);
  assert.equal(wide(40, 40), 100);
  assert.equal(wide(50, 40), 100);
});
