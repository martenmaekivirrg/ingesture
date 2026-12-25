import test from 'node:test';
import assert from 'node:assert/strict';
import { duration, shortTitle, titleDetail, endOf, headline, gaps, freeTimes, isOver, matters, later, nextFree, eventTimes } from '../lib/day.mjs';

const b = (id, start, end, state = 'open', title = id) => ({ id, start, end, state, title });
const DAY = [b('Lunch', '11:15', '11:45', 'done'), b('Gym', '16:30', '18:00'), b('Dinner', '19:10', '19:40'), b('Party', '20:00', '23:59', 'open', 'Party (until 02:00)')];

test('durations read like a person says them', () => {
  assert.equal(duration(90), '1 h 30 min');
  assert.equal(duration(60), '1 h');
  assert.equal(duration(5), '5 min');
  assert.equal(duration(0), '0 min');
});

test('a title drops what stands in brackets at its end; the real end stays known', () => {
  assert.equal(shortTitle('Party (until 02:00)'), 'Party');
  assert.equal(shortTitle('(only this)'), '(only this)');
  assert.equal(endOf(DAY[3]), '02:00');
  assert.equal(endOf(DAY[1]), '18:00');
});

test('before a block: what is next, and how long until then', () => {
  assert.deepEqual(headline(DAY, '15:00'), { lead: 'Free now, next is', big: '16:30', title: 'Gym', sub: 'in 1 h 30 min, until 18:00', id: 'Gym' });
});

test('during a block: when it ends and how much is left', () => {
  assert.deepEqual(headline(DAY, '17:00'), { lead: 'Now, until', big: '18:00', title: 'Gym', sub: 'since 16:30, 1 h left', id: 'Gym' });
  assert.equal(headline(DAY, '16:30').lead, 'Now, until');
});

test('a block that ends after midnight does not count down to 23:59', () => {
  const h = headline(DAY, '21:00');
  assert.equal(h.big, '02:00');
  assert.equal(h.sub, 'since 20:00, 5 h left');
});

test('skipped, ticked and all-day entries are never next', () => {
  const list = [{ id: 'x', title: 'Holiday', allDay: true, state: 'open' }, b('Gym', '16:30', '18:00', 'skipped'), b('Bike', '18:15', '18:55', 'done'), b('Dinner', '19:10', '19:40')];
  assert.equal(headline(list, '15:00').title, 'Dinner');
});

test('nothing left is said plainly', () => {
  assert.deepEqual(headline([DAY[0]], '15:00'), { lead: 'Free now', big: '', title: 'Nothing more today', sub: '', id: null });
});

test('free time is shown from now on, from half an hour', () => {
  assert.deepEqual(gaps(DAY, '15:00'), [{ start: '15:00', end: '16:30', min: 90 }, { start: '18:00', end: '19:10', min: 70 }]);
  assert.deepEqual(gaps([DAY[1], b('x', '18:20', '19:00')], '16:00'), [{ start: '16:00', end: '16:30', min: 30 }]);
});

test('a skipped block leaves its time free', () => {
  assert.deepEqual(gaps([b('Gym', '16:30', '18:00', 'skipped'), b('Dinner', '19:00', '19:30')], '16:00'), [{ start: '16:00', end: '19:00', min: 180 }]);
});

test('free times: quarter hours ahead where it fits, not where it already is', () => {
  const t = freeTimes(DAY, DAY[2], '15:00');
  assert.deepEqual(t.slice(0, 3), ['15:15', '15:30', '15:45']);
  assert.ok(t.includes('16:00'));
  assert.ok(!t.includes('16:15')); // it would run into the gym
  assert.ok(!t.includes('20:00'));
  assert.deepEqual(freeTimes(DAY, DAY[2], '23:50'), []);
});

test('the day is over late in the evening, or when nothing is left', () => {
  assert.equal(isOver(DAY, '20:00'), false);
  assert.equal(isOver(DAY, '21:30'), true);
  assert.equal(isOver([DAY[0]], '18:00'), true);
  assert.equal(isOver([DAY[0]], '12:00'), false); // an empty afternoon is not the evening
});

test('what matters: the steps due first, with their time today or their date', () => {
  const goals = [
    { id: 't2', text: 'Lecture · due 2026-12-13', goal: 'CS50', state: 'open' },
    { id: 't1', text: 'Feedback · due 2026-12-10', goal: 'Cambridge', state: 'open' },
    { id: 't3', text: 'Old · due 2026-12-01', goal: 'x', state: 'done' },
    { id: 't4', text: 'No date', goal: 'y', state: 'open' },
    { id: 't5', text: 'Later · due 2026-12-20', goal: 'z', state: 'open' },
  ];
  const blocks = [{ ...b('e7', '20:20', '20:45'), goal: 'Cambridge' }];
  assert.deepEqual(matters(goals, blocks), [
    { id: 't1', text: 'Feedback', when: '20:20' }, { id: 't2', text: 'Lecture', when: 'by 13.12' }, { id: 't5', text: 'Later', when: 'by 20.12' },
  ]);
});

test('what stands in brackets is kept for the block in focus, except an end the time already says', () => {
  assert.equal(titleDetail('Meeting (room 204)'), 'room 204');
  assert.equal(titleDetail('Party (until 02:00)'), '');
  assert.equal(titleDetail('Meeting'), '');
  assert.equal(titleDetail('(only this)'), '');
});

test('a block that is not in the day can go back to its own time', () => {
  const out = { id: 'Walk', start: '15:30', end: '16:00' };
  assert.ok(!freeTimes(DAY, out, '15:00').includes('15:30'));
  assert.ok(freeTimes(DAY, { ...out, out: true }, '15:00').includes('15:30'));
});

test('an event that goes on past midnight says when it really ends', () => {
  const party = { ...b('Party', '22:00', '24:00'), until: '02:00' };
  assert.equal(endOf(party), '02:00');
  assert.deepEqual(headline([party], '23:00'), { lead: 'Now, until', big: '02:00', title: 'Party', sub: 'since 22:00, 3 h left', id: 'Party' });
});

test('a time so many minutes later goes on past midnight', () => {
  assert.equal(later('09:50', 25), '10:15');
  assert.equal(later('23:30', 60), '00:30');
  assert.equal(later('', 60), '');
});

test('a new event is offered the next free quarter hour that has room for an hour', () => {
  assert.equal(nextFree([], '12:00'), '12:15');
  assert.equal(nextFree([b('Lunch', '12:00', '13:10')], '12:00'), '13:15');
  assert.equal(nextFree([b('a', '13:00', '14:00')], '12:00'), '14:00'); // 45 minutes are too short
  assert.equal(nextFree([{ id: 'trip', allDay: true }], '12:00'), '12:15');
});

test('late in the evening a new event is offered the next quarter hour all the same', () => {
  assert.equal(nextFree([], '22:50'), '23:00');
  assert.equal(nextFree([], '23:50'), '23:45');
});

test('the times of a new event: only an end that followed the start goes past midnight', () => {
  const day = '2026-12-31';
  assert.deepEqual(eventTimes(day, { start: '15:00', end: '16:00' }), { start: '2026-12-31T15:00', end: '2026-12-31T16:00' });
  assert.deepEqual(eventTimes(day, { start: '23:30', end: '00:30', follows: true }), { start: '2026-12-31T23:30', end: '2027-01-01T00:30' });
  assert.deepEqual(eventTimes(day, { start: '23:30', end: '00:30' }), { start: '2026-12-31T23:30', end: '2026-12-31T00:30' });
  assert.deepEqual(eventTimes(day, { start: '22:00', end: '00:00' }), { start: '2026-12-31T22:00', end: '2027-01-01T00:00' });
});

test('what matters, as the planner ordered it: blocks or goals, three at most, without the done ones', () => {
  const goals = [{ id: 't1', text: 'Feedback · due 2026-12-10', goal: 'Cambridge', state: 'open' }, { id: 't2', text: 'Lecture', goal: 'CS50', state: 'open' }];
  const blocks = [b('e1', '10:00', '11:00', 'done', 'Run'), { ...b('e2', '18:00', '19:00', 'open', 'Essay (2×25)'), goal: 'Cambridge' }, b('e3', '19:00', '19:30', 'unplaced', 'Math'), b('e4', '20:00', '21:00', 'open', 'Read')];
  assert.deepEqual(matters(goals, blocks, ['e1', 'e3', 't1', 'e2', 'e4']), [
    { id: 'e3', text: 'Math', when: '' }, { id: 't1', text: 'Feedback', when: '18:00' }, { id: 'e2', text: 'Essay', when: '18:00' },
  ]);
  assert.deepEqual(matters(goals, blocks, ['t2']), [{ id: 't2', text: 'Lecture', when: '' }]);
  assert.deepEqual(matters(goals, blocks, []).map((m) => m.id), ['t1']); // no section: as before
});
