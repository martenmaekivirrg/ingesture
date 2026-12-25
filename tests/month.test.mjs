import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monthDays, notEveryWeek, stepMonth } from '../lib/month.mjs';
import { parseGoal } from '../lib/goals.mjs';

const event = (title, start, end, more = {}) => ({ calendar: 'main', id: title, title, start, end, block: null, repeats: false, gone: false, ...more });
const goal = (name, front, milestones = []) => parseGoal(name, `---\ntype: goal\n${front}\n---\n## Milestones\n${milestones.join('\n')}\n`);

test('monthDays gives whole weeks, Monday first', () => {
  const december = monthDays('2026-12');
  assert.equal(december.length, 35);
  assert.equal(december[0], '2026-11-30');
  assert.equal(december.at(-1), '2027-01-03');
  const february = monthDays('2027-02');
  assert.equal(february.length, 28);
  assert.deepEqual([february[0], february.at(-1)], ['2027-02-01', '2027-02-28']);
  assert.equal(monthDays('2026-08').length, 42);
});

test('stepMonth goes over the end of a year', () => {
  assert.equal(stepMonth('2026-12', 1), '2027-01');
  assert.equal(stepMonth('2027-01', -1), '2026-12');
  assert.equal(stepMonth('2026-12', 0), '2026-12');
  assert.equal(stepMonth('2026-12', -24), '2024-12');
});

test('notEveryWeek leaves out what repeats, what the planner made and what is done', () => {
  const events = [
    event('Dentist', '2026-12-10T15:00', '2026-12-10T15:30'),
    event('Maths', '2026-12-10T09:00', '2026-12-10T10:35', { repeats: true }),
    event('Essay', '2026-12-10T18:00', '2026-12-10T19:00', { block: '2026-12-10/ab' }),
    event('Made in Schedule', '2026-12-11T18:00', '2026-12-11T19:00', { calendar: 'plans' }),
    { calendar: 'main', id: 'x', gone: true },
    event('Next month', '2027-01-02T10:00', '2027-01-02T11:00'),
  ];
  const goals = [
    goal('Language test', 'status: active\ndeadline: 2026-12-18', ['- [ ] Two mock tests · due 2026-12-10', '- [x] Buy the book · due 2026-12-05', '- [ ] Some day']),
    goal('Old goal', 'status: done\ndeadline: 2026-12-20', ['- [ ] Left over · due 2026-12-21']),
    goal('Later', 'status: active\ndeadline: 2027-02-01'),
  ];
  assert.deepEqual(notEveryWeek({ month: '2026-12', events, goals, scheduleId: 'plans' }), [
    { day: '2026-12-10', title: 'Two mock tests', at: 'deadline' },
    { day: '2026-12-10', title: 'Dentist', at: '15:00' },
    { day: '2026-12-18', title: 'Language test', at: 'deadline' },
  ]);
});

test('an event over three days stands once', () => {
  const events = [event('Trip', '2026-12-11', '2026-12-14'), event('Camp', '2026-12-04T10:00', '2026-12-06T16:00')];
  assert.deepEqual(notEveryWeek({ month: '2026-12', events, goals: [] }), [
    { day: '2026-12-04', title: 'Camp', at: '10:00' },
    { day: '2026-12-11', title: 'Trip', at: 'all day' },
  ]);
});

test('an event from the month before stands on the first, when it fills that day', () => {
  const events = [
    event('Trip', '2026-11-29', '2026-12-03'),
    event('Ended in November', '2026-11-29', '2026-12-01'),
    event('Party', '2026-11-30T22:00', '2026-12-01T02:00'),
  ];
  assert.deepEqual(notEveryWeek({ month: '2026-12', events, goals: [] }), [{ day: '2026-12-01', title: 'Trip', at: 'all day' }]);
  assert.deepEqual(notEveryWeek({ month: '2026-11', events, goals: [] }).map((n) => n.title), ['Trip', 'Ended in November', 'Party']);
});

test('one that ends during the first says until when, one that ended in the night is left out', () => {
  const until = (end) => notEveryWeek({ month: '2026-12', events: [event('Camp', '2026-11-29T10:00', end)], goals: [] });
  assert.deepEqual(until('2026-12-01T16:00'), [{ day: '2026-12-01', title: 'Camp', at: 'until 16:00' }]);
  assert.deepEqual(until('2026-12-01T06:00'), [{ day: '2026-12-01', title: 'Camp', at: 'until 06:00' }]);
  assert.deepEqual(until('2026-12-01T05:59'), []);
  assert.deepEqual(until('2026-12-02T00:00'), [{ day: '2026-12-01', title: 'Camp', at: 'all day' }]);
});

test('signed out there are still the deadlines, and no title is said', () => {
  const goals = [goal('Language test', 'status: active\ndeadline: 2026-12-18')];
  assert.deepEqual(notEveryWeek({ month: '2026-12', events: null, goals }), [{ day: '2026-12-18', title: 'Language test', at: 'deadline' }]);
  assert.equal(notEveryWeek({ month: '2026-12', events: [event('', '2026-12-10', '2026-12-11')], goals: [] })[0].title, '(no title)');
});
