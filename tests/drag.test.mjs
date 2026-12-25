import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIRST, LAST, QUARTER_PX, isHour, lying, moveTo, resizeTo, segments, timeAt, yOf } from '../lib/drag.mjs';

const clock = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const entry = (id, start, end, more = {}) => ({ id, start, end, state: 'open', allDay: false, ...more });
const high = (list, px = 40) => new Map(list.map((e) => [e.id, px]));

const ONE = [entry('a', '10:00', '11:30')];
const TWENTY = Array.from({ length: 20 }, (_, i) => entry(`b${i}`, clock(420 + i * 45), clock(420 + i * 45 + 30)));
// b lies wholly inside a, c begins inside a, d and e have the same time.
const OVERLAPPING = [
  entry('a', '09:00', '12:00'), entry('b', '10:00', '11:00'), entry('c', '11:30', '13:00'),
  entry('d', '18:00', '19:00'), entry('e', '18:00', '19:00'),
];
const DAYS = { 'no blocks': [], 'one block': ONE, '20 blocks': TWENTY, 'overlapping blocks': OVERLAPPING };

for (const [name, list] of Object.entries(DAYS)) {
  test(`yOf and timeAt are each other's reverse: ${name}`, () => {
    const s = segments(list, high(list));
    for (let m = FIRST; m <= LAST; m += 15) assert.equal(timeAt(s, yOf(s, m)), m, clock(m));
  });

  test(`the segments have no gaps, and never a negative height: ${name}`, () => {
    const s = segments(list, high(list));
    assert.equal(s[0].from, FIRST);
    assert.equal(s.at(-1).to, LAST);
    s.forEach((p, i) => {
      assert.ok(p.to >= p.from && p.high >= 0);
      if (i) assert.equal(p.from, s[i - 1].to);
    });
    assert.deepEqual(s.filter((p) => p.id !== null).map((p) => p.id), list.map((e) => e.id));
  });
}

test('free time is 12 px for each quarter hour, a block as high as its row', () => {
  assert.equal(QUARTER_PX, 12);
  assert.deepEqual(segments(ONE, high(ONE, 72)), [
    { from: 420, to: 600, high: 144, id: null },
    { from: 600, to: 690, high: 72, id: 'a' },
    { from: 690, to: 1425, high: 588, id: null },
  ]);
});

test('overlapping blocks share what is left of their time', () => {
  const s = segments(OVERLAPPING, high(OVERLAPPING));
  const of = (id) => { const p = s.find((q) => q.id === id); return [p.from, p.to, p.high]; };
  assert.deepEqual(of('a'), [540, 720, 40]);
  assert.deepEqual(of('b'), [720, 720, 40]);
  assert.deepEqual(of('c'), [720, 780, 40]);
  assert.deepEqual(of('e'), [1140, 1140, 40]);
});

test('a day that begins early or ends at midnight is longer', () => {
  const list = [entry('z', '22:30', '24:00'), entry('a', '05:40', '06:10')];
  const s = segments(list, high(list));
  assert.equal(s[0].from, 340);
  assert.equal(s[0].id, 'a');
  assert.equal(s.at(-1).to, 1440);
  assert.equal(s.at(-1).id, 'z');
});

test('whole days, skipped blocks and blocks without a time take no place', () => {
  const list = [
    { id: 'w', start: null, end: null, state: 'open', allDay: true }, entry('x', '00:00', '24:00', { allDay: true }),
    { id: 'n', state: 'open' }, entry('s', '12:00', '13:00', { state: 'skipped' }),
  ];
  assert.deepEqual(segments(list, high(list)), segments([], new Map()));
  assert.deepEqual(lying(list, 'other', { start: '12:00', end: '13:00' }), []);
});

test('never outside the day', () => {
  for (const list of Object.values(DAYS)) {
    const s = segments(list, high(list));
    assert.equal(timeAt(s, -500), FIRST);
    assert.equal(timeAt(s, 99999), LAST);
    assert.equal(yOf(s, 0), 0);
    assert.equal(yOf(s, 2000), s.reduce((sum, p) => sum + p.high, 0));
  }
  assert.deepEqual(moveTo(entry('a', '10:00', '11:00'), -500), { start: '00:00', end: '01:00' });
  assert.deepEqual(moveTo(entry('a', '10:00', '11:00'), 99999), { start: '22:45', end: '23:45' });
  assert.deepEqual(resizeTo(entry('a', '10:00', '11:00'), 99999), { start: '10:00', end: '23:45' });
});

test('keeps the length', () => {
  assert.deepEqual(moveTo(entry('a', '10:00', '11:35'), 16 * 60 + 4), { start: '16:00', end: '17:35' });
  // The last start on a quarter that still ends in time.
  assert.deepEqual(moveTo(entry('a', '10:00', '10:50'), LAST), { start: '22:45', end: '23:35' });
  // Also one of five minutes: only a new end has to be a quarter hour away, not a new place.
  assert.deepEqual(moveTo(entry('a', '10:00', '10:05'), 16 * 60), { start: '16:00', end: '16:05' });
});

test("a block at 17:50 snaps to the clock's quarters", () => {
  const e = entry('a', '17:50', '18:20');
  assert.deepEqual(moveTo(e, 17 * 60 + 50), { start: '17:45', end: '18:15' });
  assert.deepEqual(moveTo(e, 17 * 60 + 53), { start: '18:00', end: '18:30' });
  assert.deepEqual(resizeTo(e, 18 * 60 + 50), { start: '17:50', end: '18:45' });
});

test('at least a quarter hour long', () => {
  assert.deepEqual(resizeTo(entry('a', '10:00', '11:00'), 0), { start: '10:00', end: '10:15' });
  assert.deepEqual(resizeTo(entry('a', '17:50', '18:20'), 0), { start: '17:50', end: '18:15' });
});

test('past 23:45 only when it already ends later', () => {
  const late = entry('a', '22:00', '24:00');
  assert.deepEqual(moveTo(late, 23 * 60), { start: '22:00', end: '24:00' });
  assert.deepEqual(resizeTo(late, 99999), { start: '22:00', end: '24:00' });
  assert.deepEqual(resizeTo(entry('a', '22:00', '23:59'), 99999), { start: '22:00', end: '23:59' });
  assert.deepEqual(resizeTo(entry('a', '23:50', '24:00'), 0), { start: '23:50', end: '24:00' });
});

test('what lies under it', () => {
  const list = [...OVERLAPPING, entry('s', '12:00', '15:00', { state: 'skipped' })];
  const ids = (id, start, end) => lying(list, id, { start, end }).map((e) => e.id);
  assert.deepEqual(ids('x', '10:30', '11:45'), ['a', 'b', 'c']);
  assert.deepEqual(ids('a', '10:30', '11:45'), ['b', 'c']);
  assert.deepEqual(ids('x', '13:00', '18:00'), []); // touching is not lying on
  assert.deepEqual(ids('x', '18:45', '24:00'), ['d', 'e']);
});

test('an event that goes on past midnight can start until 23:45', () => {
  const party = entry('p', '22:00', '24:00', { after: true });
  assert.deepEqual(moveTo(party, 23 * 60), { start: '23:00', end: '24:00' });
  assert.deepEqual(moveTo(party, 20 * 60), { start: '20:00', end: '24:00' });
  assert.deepEqual(moveTo(party, 99999), { start: '23:45', end: '24:00' });
});

test('an event that began the day before stays where it is', () => {
  assert.deepEqual(moveTo(entry('p', '00:00', '01:30', { before: true }), 600), { start: '00:00', end: '01:30' });
  assert.deepEqual(moveTo(entry('p', '00:00', '24:00', { before: true, after: true }), 600), { start: '00:00', end: '24:00' });
});

const MARCH = '2027-03-28'; // the clock goes from 03:00 to 04:00
const at = (h, m = 0) => h * 60 + m;

test('the hour that does not exist in March', () => {
  assert.equal(isHour(MARCH, '02:45'), true);
  assert.equal(isHour(MARCH, '03:00'), false);
  assert.equal(isHour(MARCH, '03:59'), false);
  assert.equal(isHour(MARCH, '04:00'), true);
  assert.deepEqual(moveTo(entry('a', '01:00', '02:00'), at(3, 15), MARCH), { start: '04:00', end: '05:00' });
  assert.deepEqual(resizeTo(entry('a', '02:00', '02:30'), at(3, 15), MARCH), { start: '02:00', end: '04:00' });
  // On any other day, and when the day is not given, 03:15 is a time like any other.
  assert.deepEqual(moveTo(entry('a', '01:00', '02:00'), at(3, 15), '2027-03-27'), { start: '03:15', end: '04:15' });
  assert.deepEqual(moveTo(entry('a', '01:00', '02:00'), at(3, 15)), { start: '03:15', end: '04:15' });
});

test('a block over the missing hour lasts as long as before', () => {
  const over = (end) => moveTo(entry('a', '10:00', end), at(2, 30), MARCH);
  assert.deepEqual(over('10:30'), { start: '02:30', end: '04:00' });
  assert.deepEqual(over('11:00'), { start: '02:30', end: '04:30' });
  assert.deepEqual(over('11:30'), { start: '02:30', end: '05:00' });
  assert.deepEqual(over('12:00'), { start: '02:30', end: '05:30' });
  assert.deepEqual(moveTo(entry('a', '10:00', '10:15'), at(2, 30), MARCH), { start: '02:30', end: '02:45' });
  // And back: from 02:30 to 04:30 that night is one hour.
  assert.deepEqual(moveTo(entry('a', '02:30', '04:30'), at(10), MARCH), { start: '10:00', end: '11:00' });
  // A block as long as that short day still fits in it.
  assert.deepEqual(moveTo(entry('a', '00:00', '23:45'), 99999, MARCH), { start: '00:00', end: '23:45' });
});

test('a step goes over the missing hour, both ways', () => {
  assert.deepEqual(moveTo(entry('a', '04:00', '05:00'), at(3, 45), MARCH), { start: '02:45', end: '04:45' });
  assert.deepEqual(moveTo(entry('a', '02:45', '04:45'), at(3), MARCH), { start: '04:00', end: '05:00' });
  assert.deepEqual(resizeTo(entry('a', '02:00', '04:00'), at(3, 45), MARCH), { start: '02:00', end: '02:45' });
  assert.deepEqual(resizeTo(entry('a', '02:00', '02:45'), at(3), MARCH), { start: '02:00', end: '04:00' });
  // Shorter than a quarter hour it does not get.
  assert.deepEqual(resizeTo(entry('a', '02:45', '04:00'), at(3, 45), MARCH), { start: '02:45', end: '04:00' });
  assert.deepEqual(resizeTo(entry('a', '02:40', '04:00'), at(3, 45), MARCH), { start: '02:40', end: '04:00' });
});

test('several steps in a row count from where the last one led', () => {
  const e = entry('a', '10:00', '11:00');
  assert.equal(moveTo(e, at(3, 45), MARCH, at(4)).start, '02:45');
  assert.equal(moveTo(e, at(3), MARCH, at(2, 45)).start, '04:00');
  const long = entry('a', '02:00', '10:00');
  assert.equal(resizeTo(long, at(3, 45), MARCH, at(4)).end, '02:45');
  assert.equal(resizeTo(long, at(3), MARCH, at(2, 45)).end, '04:00');
});

test('every year has its own missing hour, and October has none', () => {
  for (const day of ['2025-03-30', '2026-03-29', '2028-03-26', '2031-03-30']) {
    assert.equal(isHour(day, '03:30'), false, day);
    assert.equal(isHour(day, '02:59'), true, day);
    assert.equal(isHour(day, '04:00'), true, day);
  }
  for (const day of ['2026-10-25', '2027-10-31', '2026-03-28', '2026-12-23']) {
    for (const time of ['00:00', '02:30', '03:00', '03:30', '04:00', '23:45', '24:00']) assert.equal(isHour(day, time), true, `${day} ${time}`);
  }
});
