import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { replan, ownBreaks, DEFAULTS } from '../lib/replan.mjs';

const min = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const DAY = { now: '15:30', until: '23:00', wake: '08:00', bar: false, home: null, away: null };

/** `b('Essay', '18:00', '19:00', { pr: 4 })`: an open block that can move; the title is the id. */
const b = (id, start, end, more = {}) => ({ id, title: id, start, end, long: min(end) - min(start), movable: true, state: 'open', ...more });
const fixed = (id, start, end, more = {}) => b(id, start, end, { movable: false, ...more });
const done = (id, start, end, long, more = {}) => fixed(id, start, end, { state: 'done', long, ...more });
const waiting = (id, long, more = {}) => ({ id, title: id, long, movable: true, state: 'unplaced', ...more });
const EVENING = [fixed('Meditation', '23:10', '23:15'), fixed('Reading', '23:15', '23:45', { reading: true }), fixed('Journaling', '23:45', '23:55')];
const night = { ...DAY, until: '23:55' };

/** The whole day after the repair, one line for each block that is still in it. */
function dayAfter({ day = DAY, blocks, busy = [], ...change }) {
  const r = replan({ day, blocks, busy, ...change });
  const at = new Map([...r.moved, ...r.placed].map((x) => [x.id, x]));
  const gone = new Set(r.out.map((x) => x.id));
  return blocks.filter((x) => !gone.has(x.id) && x.state !== 'skipped')
    .map((x) => ({ ...x, ...at.get(x.id) })).filter((x) => x.start && (x.state !== 'unplaced' || at.has(x.id)))
    .concat(r.filled.map((x) => ({ ...x, title: '+ reading' })), busy.map((x) => ({ ...x, title: x.title ?? 'event' })))
    .sort((x, y) => x.start.localeCompare(y.start) || x.end.localeCompare(y.end))
    .map((x) => `${x.start}-${x.end} ${x.title}`);
}
const LATE = [fixed('Meditation', '21:55', '22:00'), fixed('Reading', '22:00', '22:30', { reading: true }), fixed('Journaling', '22:30', '22:40')];
const late = ['21:55-22:00 Meditation', '22:00-22:30 Reading', '22:30-22:40 Journaling'];
const nothing = { moved: [], placed: [], out: [], filled: [], breaks: [] };

test('the numbers the planner and the app share', () => {
  assert.deepEqual(DEFAULTS, { until: '23:00', pr: 3, pcStop: '20:45', buffer: 15, gap: 30, reading: 30, digest: 90 });
});

test('it imports nothing and asks no clock, so that a copy works anywhere', () => {
  const code = readFileSync(new URL('../lib/replan.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(code, /^\s*import\b|\bimport\(|\bDate\b|Math\.random/m);
});

// ---------- a move ----------

test('the gym is moved onto the essay: the essay takes the place the gym left, whatever ended before it', () => {
  for (const [start, end] of [['13:00', '14:00'], ['13:30', '14:30'], ['14:00', '15:00'], ['14:45', '15:45']]) {
    const blocks = [b('Lunch', start, end), b('Essay', '18:00', '19:00'), b('Dinner', '19:45', '20:15', { meal: true, dinner: true }), fixed('Gym', '18:00', '19:30')];
    assert.deepEqual(dayAfter({ day: { ...DAY, now: '11:00' }, blocks, own: 'Gym', was: { start: '16:00', end: '17:30' }, fill: false }), [
      `${start}-${end} Lunch`, '16:00-17:00 Essay', '18:00-19:30 Gym', '19:45-20:15 Dinner',
    ]);
  }
});

test('two blocks in the way share the place the gym left', () => {
  const blocks = [fixed('Gym', '18:00', '19:30'), b('Essay', '18:00', '18:45', { pr: 4 }), b('Walk', '19:00', '19:30'), b('Film', '19:45', '22:30')];
  assert.deepEqual(dayAfter({ blocks, own: 'Gym', was: { start: '16:00', end: '17:30' }, fill: false }), ['16:00-16:45 Essay', '17:00-17:30 Walk', '18:00-19:30 Gym', '19:45-22:30 Film']);
});

test('the essay does not go far away to the place the gym left when a small push is enough', () => {
  const blocks = [b('Lunch', '12:00', '12:30', { meal: true }), fixed('Gym', '18:00', '19:30'), b('Essay', '19:15', '20:15')];
  assert.deepEqual(dayAfter({ day: { ...DAY, now: '09:00' }, blocks, own: 'Gym', was: { start: '10:00', end: '11:30' }, fill: false }), ['12:00-12:30 Lunch', '18:00-19:30 Gym', '19:45-20:45 Essay']);
});

test('without room where the gym was, the essay stays as near to its old time as it can', () => {
  const change = { day: { ...DAY, now: '11:00' }, own: 'Gym', fill: false, blocks: [b('Lunch', '13:00', '14:00'), b('Essay', '18:00', '19:00'), fixed('Gym', '18:00', '19:30')] };
  const near = ['13:00-14:00 Lunch', '16:45-17:45 Essay', '18:00-19:30 Gym'];
  assert.deepEqual(dayAfter(change), near);
  assert.deepEqual(dayAfter({ ...change, was: { start: '15:00', end: '15:45' } }), near);
});

test('the gym is moved onto a long essay: the essay goes behind the gym', () => {
  const blocks = [done('Lunch', '12:00', '15:45', 225), b('Essay', '18:00', '20:30'), fixed('Gym', '18:00', '19:30')];
  assert.deepEqual(dayAfter({ blocks, own: 'Gym', fill: false }), ['12:00-15:45 Lunch', '18:00-19:30 Gym', '19:45-22:15 Essay']);
});

test('several blocks are pushed in the same order, with the pauses they had', () => {
  const blocks = [fixed('Gym', '17:30', '19:00'), b('Walk', '18:00', '18:45'), b('Shower', '18:45', '19:00'), b('Guitar', '19:15', '20:15'), ...EVENING];
  assert.deepEqual(dayAfter({ day: { ...night, now: '17:25' }, blocks, own: 'Gym', fill: false }), [
    '17:30-19:00 Gym', '19:15-20:00 Walk', '20:00-20:15 Shower', '20:30-21:30 Guitar',
    '23:10-23:15 Meditation', '23:15-23:45 Reading', '23:45-23:55 Journaling',
  ]);
});

test('dinner follows the gym to its new end, and what stood there makes room', () => {
  const dinner = { meal: true, dinner: true, after: 'Gym' };
  const blocks = [fixed('Gym', '18:00', '19:30'), b('Dinner', '17:30', '18:00', dinner), b('Essay', '19:30', '20:30')];
  assert.deepEqual(dayAfter({ day: { ...DAY, now: '17:20' }, blocks, own: 'Gym', fill: false }), ['18:00-19:30 Gym', '19:30-20:00 Dinner', '20:15-21:15 Essay']);
  const earlier = [fixed('Gym', '16:00', '17:30'), b('Dinner', '19:30', '20:00', dinner), b('Walk', '20:15', '21:00')];
  assert.deepEqual(dayAfter({ blocks: earlier, own: 'Gym', fill: false }), ['16:00-17:30 Gym', '17:30-18:00 Dinner', '20:15-21:00 Walk']);
});

test('dinner follows the gym although the essay is in the way: the essay makes room', () => {
  const blocks = [fixed('Gym', '15:00', '16:30'), b('Essay', '16:00', '17:00'), b('Dinner', '19:30', '20:00', { meal: true, dinner: true, after: 'Gym' }), ...LATE];
  const change = { day: { ...DAY, now: '13:00' }, blocks, own: 'Gym', fill: false };
  assert.deepEqual(dayAfter(change), ['15:00-16:30 Gym', '16:30-17:00 Dinner', '17:15-18:15 Essay', ...late]);
  assert.deepEqual(dayAfter({ ...change, was: { start: '18:00', end: '19:30' } }), ['15:00-16:30 Gym', '16:30-17:00 Dinner', '18:00-19:00 Essay', ...late]);
});

test('a whole chain follows the gym although the essay is in the way', () => {
  const blocks = [fixed('Gym', '16:00', '17:30'), b('Essay', '17:00', '18:00'), b('Shower', '19:30', '19:45', { after: 'Gym' }), b('Dinner', '19:45', '20:15', { meal: true, dinner: true, after: 'Shower' }), ...LATE];
  assert.deepEqual(dayAfter({ day: { ...DAY, now: '13:00' }, blocks, own: 'Gym', fill: false }), ['16:00-17:30 Gym', '17:30-17:45 Shower', '17:45-18:15 Dinner', '18:30-19:30 Essay', ...late]);
});

test('dinner does not follow the gym onto skipped time while another place is free', () => {
  const blocks = [fixed('Gym', '14:00', '15:30'), b('Run', '15:30', '16:15', { state: 'skipped', movable: false }), b('Dinner', '19:30', '20:00', { meal: true, after: 'Gym' }), ...LATE];
  assert.deepEqual(dayAfter({ day: { ...DAY, now: '13:00' }, blocks, own: 'Gym', fill: false }), ['14:00-15:30 Gym', '16:15-16:45 Dinner', ...late]);
});

test('dinner that he has put away from the gym himself stays there', () => {
  const blocks = [fixed('Gym', '16:15', '17:45'), b('Dinner', '19:30', '20:00', { meal: true, after: 'Gym', asked: '19:30' })];
  assert.deepEqual(replan({ day: DAY, blocks, busy: [], own: 'Gym', was: { start: '16:00', end: '17:30' }, fill: false }), nothing);
});

test('dinner that cannot follow the gym stays in the day', () => {
  const blocks = [fixed('Gym', '18:00', '19:30'), b('Dinner', '18:00', '18:30', { meal: true, after: 'Gym' })];
  assert.deepEqual(dayAfter({ blocks, busy: [{ start: '19:30', end: '21:00', title: 'Concert' }], own: 'Gym', fill: false }), [
    '17:30-18:00 Dinner', '18:00-19:30 Gym', '19:30-21:00 Concert',
  ]);
});

test('what follows a block that was pushed goes with it', () => {
  const blocks = [fixed('Gym', '17:00', '18:30'), b('Legs', '18:00', '18:30'), b('Bike', '18:30', '19:15', { after: 'Legs' })];
  assert.deepEqual(dayAfter({ day: { ...DAY, now: '16:55' }, blocks, own: 'Gym' }), ['17:00-18:30 Gym', '18:45-19:15 Legs', '19:15-20:00 Bike']);
});

test('a day without a conflict comes back as it was', () => {
  const blocks = [fixed('Gym', '16:00', '17:30'), b('Essay', '17:30', '18:30'), b('Dinner', '18:40', '19:10', { meal: true }), ...EVENING.slice(0, 1)];
  assert.deepEqual(replan({ day: DAY, blocks, busy: [], own: 'Gym', fill: false }), nothing);
});

test('a gap that was there is filled, not closed', () => {
  const blocks = [fixed('Gym', '15:45', '17:00'), b('Essay', '18:00', '19:00'), b('Walk', '19:15', '20:00')];
  assert.deepEqual(replan({ day: DAY, blocks, busy: [], own: 'Gym' }), { ...nothing, filled: [{ start: '17:15', end: '17:45' }] });
});

test('a day with nothing that can move gives nothing to do', () => {
  assert.deepEqual(replan({ day: night, blocks: EVENING, busy: [] }), nothing);
  assert.deepEqual(replan({ day: night, blocks: [], busy: [] }), nothing);
});

test('he drops a block on meditation: both stay, and the others keep clear of them', () => {
  const blocks = [fixed('Film', '22:00', '23:15'), b('Guitar', '22:15', '22:45'), ...EVENING];
  assert.deepEqual(dayAfter({ day: { ...night, now: '20:55' }, blocks, own: 'Film', fill: false }), [
    '21:15-21:45 Guitar', '22:00-23:15 Film', '23:10-23:15 Meditation', '23:15-23:45 Reading', '23:45-23:55 Journaling',
  ]);
});

test('a block he put somewhere keeps its place before another one does', () => {
  const blocks = [fixed('Gym', '18:00', '19:00'), b('Guitar', '19:15', '20:15'), b('Walk', '19:15', '20:15', { asked: '19:15' })];
  assert.deepEqual(dayAfter({ day: { ...DAY, now: '17:55' }, blocks, own: 'Gym' }), ['18:00-19:00 Gym', '19:15-20:15 Walk', '20:30-21:30 Guitar']);
});

test('a calendar event in the way is gone around', () => {
  const blocks = [fixed('Gym', '17:00', '18:30'), b('Essay', '17:30', '18:30')];
  const busy = [{ start: '19:00', end: '20:00', title: 'Dentist' }];
  assert.deepEqual(dayAfter({ day: { ...DAY, now: '16:55' }, blocks, busy, own: 'Gym', fill: false }), ['17:00-18:30 Gym', '19:00-20:00 Dentist', '20:15-21:15 Essay']);
});

test('another day than today is repaired from its morning on', () => {
  const blocks = [b('Breakfast', '08:30', '09:00', { meal: true }), fixed('Gym', '09:15', '10:45'), b('Essay', '10:00', '11:00'), b('Lunch', '12:15', '12:45', { meal: true })];
  assert.deepEqual(dayAfter({ day: { ...DAY, now: null }, blocks, own: 'Gym' }), ['08:30-09:00 Breakfast', '09:15-10:45 Gym', '11:00-12:00 Essay', '12:15-12:45 Lunch']);
});

test('a block whose old place is free at the end is there', () => {
  const blocks = [
    b('Dinner', '11:00', '11:30', { meal: true, dinner: true }), b('Call', '12:15', '12:30'), fixed('Run', '16:00', '16:45', { run: true }), b('Goal', '13:15', '14:15', { after: 'Run' }),
    b('Tidy', '14:15', '14:30', { after: 'Goal' }), b('Snack', '14:45', '15:15', { meal: true, pr: 4 }), b('Bike', '15:45', '16:30', { run: true }), b('Shower', '16:30', '16:45', { after: 'Bike' }),
    b('Row', '17:30', '18:15', { run: true }), b('Soup', '18:30', '19:00', { meal: true, pr: 4 }), b('Swim', '19:30', '20:15', { run: true }), ...LATE,
  ];
  const after = dayAfter({ day: { ...DAY, now: '10:45', until: '23:55', home: '14:45' }, blocks, own: 'Run', fill: false });
  for (const line of ['14:45-15:15 Snack', '16:00-16:45 Run', '16:45-17:45 Goal', '17:45-18:00 Tidy', ...late]) assert.ok(after.includes(line), `${line} in ${after.join(', ')}`);
});

// ---------- after midnight ----------

test('a Done after midnight: what has no place left goes out, never to the morning', () => {
  const blocks = [done('Film', '22:00', '00:10', 90), b('Smoothie', '23:00', '23:10', { meal: true }), fixed('Meditation', '23:40', '23:45')];
  assert.deepEqual(replan({ day: { ...night, now: '00:10' }, next: '00:10', blocks, busy: [] }), { ...nothing, out: [{ id: 'Smoothie' }] });
});

test('what stands after midnight stays there while nothing is in its way', () => {
  const smoothie = b('Smoothie', '00:10', '00:20', { meal: true });
  const day = { ...DAY, now: '20:00', until: '00:30' };
  assert.deepEqual(replan({ day, blocks: [b('Guitar', '20:15', '21:00'), fixed('Reading', '23:30', '23:55'), smoothie], busy: [], fill: false }), nothing);
  assert.deepEqual(dayAfter({ day, blocks: [fixed('Film', '21:00', '23:00'), smoothie], busy: [{ start: '23:30', end: '00:30' }], own: 'Film', fill: false }), ['21:00-23:00 Film', '23:15-23:25 Smoothie', '23:30-00:30 event']);
});

test('his film over the evening after midnight is named', () => {
  const blocks = [fixed('Film', '22:30', '01:00'), fixed('Meditation', '00:10', '00:15'), fixed('Reading', '00:15', '00:45')];
  assert.deepEqual(ownBreaks({ day: { ...DAY, now: '20:00', until: '01:00' }, blocks, busy: [], own: 'Film' }), ['on top of Meditation', 'on top of Reading']);
});

test('a new place ends at midnight at the latest', () => {
  const blocks = [fixed('Film', '22:00', '23:00'), b('Guitar', '22:30', '23:15')];
  assert.deepEqual(replan({ day: { ...DAY, now: '21:55', until: '00:30' }, blocks, busy: [], own: 'Film' }).moved, [{ id: 'Guitar', start: '23:15', end: '00:00' }]);
});

test('a day he starts before five begins when he is up', () => {
  const blocks = [fixed('Drive', '05:00', '06:00'), b('Swim', '04:45', '05:30'), fixed('Work', '09:00', '10:00')];
  assert.deepEqual(dayAfter({ day: { ...DAY, now: null, wake: '04:30' }, blocks, own: 'Drive', fill: false }), ['05:00-06:00 Drive', '06:15-07:00 Swim', '09:00-10:00 Work']);
});

// ---------- no room ----------

test('an overfull evening: the least important block goes out, all others have a place', () => {
  const blocks = [
    fixed('Gym', '18:00', '19:30'), b('Dinner', '18:00', '18:30', { pr: 5, meal: true }), b('Essay', '18:45', '19:45', { pr: 4 }),
    b('Guitar', '20:00', '20:45', { pr: 2 }), b('Walk', '21:00', '21:45'), fixed('Meditation', '22:00', '22:15'),
  ];
  assert.deepEqual(dayAfter({ day: { ...DAY, now: '17:55', until: '22:15' }, blocks, own: 'Gym' }), [
    '18:00-19:30 Gym', '19:30-20:00 Dinner', '20:00-21:00 Essay', '21:00-21:45 Walk', '22:00-22:15 Meditation',
  ]);
  assert.deepEqual(replan({ day: { ...DAY, now: '17:55', until: '22:15' }, blocks, busy: [], own: 'Gym' }).out, [{ id: 'Guitar' }]);
});

test('the least important block goes out, also when a more important one follows it', () => {
  const blocks = [
    fixed('Walk', '14:30', '16:15'), fixed('Run', '16:30', '17:15'), b('Sorting', '16:15', '17:45', { pr: 2 }), b('Report', '17:45', '18:45', { pr: 5, after: 'Sorting' }),
    b('Exam', '19:00', '20:15', { pr: 4, pc: true }), b('Gym', '20:15', '21:45', { pr: 4 }), ...LATE,
  ];
  const change = { day: { ...DAY, now: '14:45' }, blocks, own: 'Run', fill: false };
  assert.deepEqual(dayAfter(change), ['14:30-16:15 Walk', '16:30-17:15 Run', '17:45-18:45 Report', '19:00-20:15 Exam', '20:15-21:45 Gym', ...late]);
});

test('a skipped block\'s time is used only when there is no other', () => {
  const blocks = [fixed('Gym', '18:00', '19:30'), b('Essay', '18:00', '19:00'), b('Run', '16:15', '17:15', { state: 'skipped' })];
  assert.deepEqual(dayAfter({ blocks, own: 'Gym', fill: false }), ['18:00-19:30 Gym', '19:45-20:45 Essay']);
  assert.deepEqual(dayAfter({ day: { ...DAY, until: '20:00' }, blocks, own: 'Gym', fill: false }), ['16:45-17:45 Essay', '18:00-19:30 Gym']);
});

// ---------- Done ----------

test('a late Done: the next block starts at the tap', () => {
  const day = { ...night, now: '20:25' };
  const dinner = done('Dinner', '19:30', '20:25', 30, { meal: true, dinner: true });
  assert.deepEqual(dayAfter({ day, next: '20:25', blocks: [dinner, b('Math', '20:15', '21:15'), b('Guitar', '21:30', '22:00'), ...EVENING], fill: false }), [
    '19:30-20:25 Dinner', '20:25-21:25 Math', '21:30-22:00 Guitar', '23:10-23:15 Meditation', '23:15-23:45 Reading', '23:45-23:55 Journaling',
  ]);
  assert.deepEqual(replan({ day, next: '20:25', busy: [], blocks: [dinner, b('Math', '20:15', '21:15', { pc: true }), ...EVENING] }), {
    ...nothing, out: [{ id: 'Math' }], filled: [{ start: '20:25', end: '20:55' }],
  });
});

test('a Done that is sent later places nothing before now, and starts on a 5-minute mark', () => {
  const blocks = [done('Dinner', '19:30', '20:25', 30), b('Guitar', '20:15', '21:00'), ...EVENING];
  assert.deepEqual(replan({ day: { ...night, now: '21:38' }, next: '20:25', blocks, busy: [], fill: false }).moved, [{ id: 'Guitar', start: '21:40', end: '22:25' }]);
});

test('an early Done: the next one starts at once, and lunch at most 30 minutes earlier', () => {
  const blocks = [done('Booker', '10:00', '10:20', 60), b('Essay', '11:15', '12:15'), b('Lunch', '12:30', '13:00', { meal: true }), b('Guitar', '13:15', '14:00'), b('Gym', '16:00', '17:30')];
  assert.deepEqual(dayAfter({ day: { ...DAY, now: '10:20' }, next: '10:20', blocks, fill: false }), [
    '10:00-10:20 Booker', '10:20-11:20 Essay', '12:00-12:30 Lunch', '12:45-13:30 Guitar', '16:00-17:30 Gym',
  ]);
});

test('an early Done does not pull a block out of its preferred time, from where he put it, or over an event', () => {
  const day = { ...DAY, now: '16:20' };
  const early = done('Essay', '16:00', '16:20', 60);
  for (const [gym, busy] of [[{ win: [{ start: '17:00', end: '20:00' }] }, []], [{ asked: '17:15' }, []], [{}, [{ start: '16:40', end: '17:10' }]]]) {
    assert.deepEqual(replan({ day, next: '16:20', blocks: [early, b('Gym', '17:15', '18:30', gym)], busy, fill: false }).moved, gym.win ? [{ id: 'Gym', start: '17:00', end: '18:15' }] : []);
  }
});

test('the gym is done an hour early: dinner after it comes 30 minutes earlier, and what follows dinner goes with it', () => {
  const dinner = { meal: true, dinner: true, after: 'Gym' };
  const blocks = [done('Gym', '16:00', '16:30', 90), b('Dinner', '17:30', '18:00', dinner), b('Tea', '18:00', '18:15', { after: 'Dinner' }), b('Math', '18:30', '19:30'), ...EVENING];
  assert.deepEqual(dayAfter({ day: { ...night, now: '16:30' }, next: '16:30', blocks }), [
    '16:00-16:30 Gym', '16:30-17:00 + reading', '17:00-17:30 Dinner', '17:30-17:45 Tea', '18:00-19:00 Math', '19:15-19:45 + reading',
    '23:10-23:15 Meditation', '23:15-23:45 Reading', '23:45-23:55 Journaling',
  ]);
});

test('an early Done pulls the gym all the way, dinner after it 30 minutes', () => {
  const blocks = [done('Essay', '14:00', '14:30', 90), b('Gym', '15:30', '17:00'), b('Dinner', '17:00', '17:30', { meal: true, after: 'Gym' }), ...EVENING];
  assert.deepEqual(dayAfter({ day: { ...night, now: '14:30' }, next: '14:30', blocks, fill: false }), [
    '14:00-14:30 Essay', '14:30-16:00 Gym', '16:30-17:00 Dinner', '23:10-23:15 Meditation', '23:15-23:45 Reading', '23:45-23:55 Journaling',
  ]);
});

test('a Done on time pulls nothing', () => {
  const blocks = [done('Essay', '16:00', '17:00', 60), b('Gym', '18:00', '19:30')];
  assert.deepEqual(replan({ day: { ...DAY, now: '17:00' }, next: '17:00', blocks, busy: [], fill: false }), nothing);
});

test('meditation, reading and journaling stand after an early Done, a late Done and a push', () => {
  const guitar = b('Guitar', '21:00', '22:00');
  const cases = [
    { day: { ...night, now: '20:00' }, next: '20:00', blocks: [done('Essay', '19:45', '20:00', 60), guitar] },
    { day: { ...night, now: '23:00' }, next: '23:00', blocks: [done('Essay', '19:45', '23:00', 60), guitar] },
    { day: { ...night, now: '20:55' }, own: 'Film', blocks: [fixed('Film', '21:00', '23:00'), guitar] },
  ];
  for (const { blocks, ...change } of cases) {
    const after = dayAfter({ ...change, blocks: [...blocks, ...EVENING] });
    assert.deepEqual(after.slice(-3), ['23:10-23:15 Meditation', '23:15-23:45 Reading', '23:45-23:55 Journaling']);
  }
});

// ---------- gaps ----------

const gapDay = (more = {}) => ({ day: { ...DAY, now: '15:00', ...more.day }, busy: more.busy ?? [], blocks: [more.before ?? b('Essay', '16:00', '17:00'), b('Walk', '17:45', '18:30'), ...(more.blocks ?? [])] });

test('a gap of 45 minutes gets 30 minutes of reading, a shorter one than 30 nothing', () => {
  assert.deepEqual(replan(gapDay()), { ...nothing, filled: [{ start: '17:00', end: '17:30' }] });
  assert.deepEqual(replan({ ...gapDay(), fill: false }), nothing);
  assert.deepEqual(replan(gapDay({ before: b('Essay', '16:00', '17:20') })), nothing);
});

test('no reading beside a lesson, in a skipped span, while he is away, next to reading or after the last block', () => {
  const lesson = { start: '16:00', end: '17:00' };
  for (const more of [
    { before: b('Essay', '15:00', '16:00'), busy: [lesson] },
    { blocks: [b('Run', '17:00', '17:45', { state: 'skipped' })] },
    { day: { away: { start: '16:30', end: '18:00' } } },
    { before: b('Extra reading', '16:00', '17:00', { reading: true }) },
  ]) assert.deepEqual(replan(gapDay(more)), nothing);
});

test('a block of today that had no place comes before reading, the most important first', () => {
  const blocks = [waiting('Guitar', 45, { pr: 2 }), waiting('Math', 45, { pr: 4 }), waiting('Long', 90, { pr: 5 }), waiting('His', 30, { pr: 5, movable: false })];
  assert.deepEqual(replan(gapDay({ blocks })), { ...nothing, placed: [{ id: 'Math', start: '17:00', end: '17:45' }] });
});

test('blocks without a start get a place, what follows another one right after it', () => {
  const blocks = [
    { ...waiting('Dinner', 30, { after: 'Gym', pr: 5 }), state: 'open' }, { ...waiting('Gym', 90, { win: [{ start: '16:00', end: '20:00' }] }), state: 'open' },
    { ...waiting('Opera', 600), state: 'open' }, fixed('Party', '20:00', '23:00'),
  ];
  const r = replan({ day: { ...DAY, now: null, wake: '14:00' }, blocks, busy: [], fill: false });
  assert.deepEqual(r.placed.map((x) => x.id), ['Gym', 'Dinner']);
  assert.equal(r.placed[0].end, r.placed[1].start);
  assert.deepEqual(r.out, [{ id: 'Opera' }]);
});

// ---------- the strict rules ----------

const RULES = [
  { name: 'a run waits 90 minutes after dinner', block: { run: true }, others: [fixed('Dinner', '18:00', '18:30', { dinner: true })], broken: '19:00', says: '30 minutes after dinner', ok: (s, e) => s >= '20:00' || e <= '18:00' },
  { name: 'nothing before he is up', day: { now: null, wake: '09:30' }, broken: '08:00', says: 'before you are up', ok: (s) => s >= '09:30' },
  { name: 'nothing before he is home', day: { home: '17:30' }, broken: '16:00', says: 'before you are home', ok: (s) => s >= '17:30' },
  { name: 'nothing tied to home while he is away', block: { atHome: true }, day: { away: { start: '17:00', end: '20:00' } }, broken: '18:00', says: 'while you are away', ok: (s, e) => e <= '17:00' || s >= '20:00' },
  { name: 'no training after a bar night', block: { training: true }, day: { bar: true }, broken: '18:00', says: 'after a bar night', ok: () => false },
  { name: 'the computer is off by 20:45', block: { pc: true }, broken: '20:15', says: 'past 20:45', ok: (s, e) => e <= '20:45' },
  { name: 'nothing after the end of the day', broken: '22:30', says: 'past 23:00', ok: (s, e) => e <= '23:00' },
  { name: 'nothing on a calendar event', busy: [{ start: '18:00', end: '19:00', title: 'Dentist' }], broken: '18:30', says: 'on top of Dentist', ok: (s, e) => e <= '18:00' || s >= '19:00' },
  { name: 'nothing on what cannot move', others: [fixed('Party', '18:00', '19:00')], broken: '18:30', says: 'on top of Party', ok: (s, e) => e <= '18:00' || s >= '19:00' },
];

for (const { name, block = {}, day = {}, others = [], busy = [], broken, says, ok } of RULES) {
  test(`${name}: a repair keeps to it, his own move may break it`, () => {
    const its = { day: { ...DAY, ...day }, busy };
    const end = `${String(Math.floor((min(broken) + 60) / 60)).padStart(2, '0')}:${broken.slice(3)}`;
    const his = [...others, fixed('It', broken, end, block)];
    assert.deepEqual(ownBreaks({ ...its, blocks: his, own: 'It' }), [says]);
    const r = replan({ ...its, blocks: his, own: 'It', fill: false });
    assert.deepEqual(r, { ...nothing, breaks: [says] });
    // The same block without a place, wherever the wish draws it.
    const wish = { ...waiting('It', 60, { ...block, win: [{ start: broken, end }] }), state: 'open' };
    const own = replan({ ...its, blocks: [...others, wish], fill: false });
    assert.deepEqual(own.breaks, []);
    const [placed] = own.placed;
    if (!placed) assert.deepEqual(own.out, [{ id: 'It' }]);
    else assert.ok(ok(placed.start, placed.end), `${placed.start}-${placed.end}`);
    assert.equal(Boolean(placed), !block.training);
  });
}

test('his move breaks nothing when it is fine, or when only movable blocks are under it', () => {
  const blocks = [b('Essay', '18:00', '19:00'), fixed('Gym', '18:00', '19:30'), fixed('Run', '10:00', '11:00', { state: 'skipped' })];
  assert.deepEqual(ownBreaks({ day: DAY, blocks, busy: [], own: 'Gym' }), []);
  assert.deepEqual(ownBreaks({ day: DAY, blocks, busy: [], own: null }), []);
});

test('a day that ends after midnight: he may go on until then, a repair stops at midnight', () => {
  const day = { ...DAY, now: '21:55', until: '00:30' };
  const at = (end) => ownBreaks({ day, blocks: [fixed('Film', '23:00', end)], busy: [], own: 'Film' });
  assert.deepEqual([at('00:15'), at('00:45')], [[], ['past 00:30']]);
  assert.deepEqual(replan({ day, blocks: [fixed('Film', '22:00', '23:00'), b('Guitar', '22:15', '22:45')], busy: [], own: 'Film' }).moved, [{ id: 'Guitar', start: '23:15', end: '23:45' }]);
});

test('a run makes way for a dinner that has moved, not for one that stood there before', () => {
  const run = b('Run', '19:00', '19:45', { run: true });
  assert.deepEqual(dayAfter({ day: { ...DAY, now: '17:55' }, blocks: [fixed('Dinner', '18:00', '18:30', { dinner: true }), run], own: 'Dinner', fill: false }), ['18:00-18:30 Dinner', '20:00-20:45 Run']);
  assert.deepEqual(replan({ day: DAY, blocks: [fixed('Dinner', '18:00', '18:30', { dinner: true }), run], busy: [], fill: false }), nothing);
});

test('a run he put close to dinner stays when dinner comes earlier: its wait got longer', () => {
  const blocks = [
    done('Gym', '16:00', '17:15', 90), b('Dinner', '17:30', '18:00', { meal: true, dinner: true, after: 'Gym' }), b('Run', '18:30', '19:15', { run: true, asked: '18:30' }),
    b('Math', '19:45', '20:30', { pc: true }), ...EVENING,
  ];
  assert.deepEqual(dayAfter({ day: { ...night, now: '17:15' }, next: '17:15', blocks, fill: false }), [
    '16:00-17:15 Gym', '17:15-17:45 Dinner', '18:30-19:15 Run', '19:45-20:30 Math', '23:10-23:15 Meditation', '23:15-23:45 Reading', '23:45-23:55 Journaling',
  ]);
});

test('an early breakfast pulls the morning; the run and the shower after lunch stay', () => {
  const blocks = [
    done('Breakfast', '10:00', '10:15', 30, { meal: true }), b('Goal', '10:45', '12:30'), b('Extra', '12:45', '13:15'), b('Lunch', '13:15', '13:45', { meal: true, dinner: true, after: 'Extra' }),
    b('Run', '14:00', '14:45', { run: true }), b('Shower', '14:45', '15:00', { after: 'Run' }), b('Snack', '15:30', '16:00', { meal: true }), b('Gym', '16:15', '17:45'), ...EVENING,
  ];
  assert.deepEqual(dayAfter({ day: { ...night, now: '10:15' }, next: '10:15', blocks, fill: false }), [
    '10:00-10:15 Breakfast', '10:15-12:00 Goal', '12:15-12:45 Extra', '12:45-13:15 Lunch', '14:00-14:45 Run', '14:45-15:00 Shower', '15:30-16:00 Snack', '16:15-17:45 Gym',
    '23:10-23:15 Meditation', '23:15-23:45 Reading', '23:45-23:55 Journaling',
  ]);
});

test('dinner moved later: the run goes to the nearest place and the shower follows, not in its way', () => {
  const blocks = [fixed('Dinner', '18:00', '18:30', { meal: true, dinner: true }), b('Essay', '17:30', '19:00'), b('Run', '19:15', '20:00', { run: true }), b('Shower', '20:00', '20:15', { after: 'Run' }), ...LATE];
  const change = { day: { ...DAY, now: '13:00' }, own: 'Dinner', was: { start: '17:00', end: '17:30' }, fill: false };
  const run = ['18:00-18:30 Dinner', '20:00-20:45 Run', '20:45-21:00 Shower', ...late];
  assert.deepEqual(dayAfter({ ...change, blocks: blocks.filter((x) => x.id !== 'Essay') }), run);
  assert.deepEqual(dayAfter({ ...change, blocks }), ['16:15-17:45 Essay', ...run]);
});

test('dinner ends late: the run waits 90 minutes from its real end, and the shower follows', () => {
  for (const [end, run, shower, last] of [['18:35', '20:15', '21:00', '21:15'], ['18:50', '20:30', '21:15', '21:30'], ['19:15', '20:45', '21:30', '21:45'], ['19:45', '21:15', '22:00', '22:15']]) {
    const blocks = [done('Dinner', '18:00', end, 30, { meal: true, dinner: true }), b('Run', '20:00', '20:45', { run: true }), b('Shower', '20:45', '21:00', { after: 'Run' }), ...EVENING];
    assert.deepEqual(dayAfter({ day: { ...night, now: end }, next: end, blocks, fill: false }), [
      `18:00-${end} Dinner`, `${run}-${shower} Run`, `${shower}-${last} Shower`, '23:10-23:15 Meditation', '23:15-23:45 Reading', '23:45-23:55 Journaling',
    ]);
  }
});

test('a run that stood an hour after dinner moves when dinner ends late, not when it ends on time or early', () => {
  const day = (end) => dayAfter({ day: { ...night, now: end }, next: end, fill: false, blocks: [
    done('Dinner', '14:30', end, 30, { meal: true, dinner: true }), b('Run', '16:00', '16:45', { run: true }), b('Essay', '18:30', '20:00'),
  ] });
  assert.deepEqual(day('15:12'), ['14:30-15:12 Dinner', '16:45-17:30 Run', '18:30-20:00 Essay']);
  assert.deepEqual(day('15:00'), ['14:30-15:00 Dinner', '16:00-16:45 Run', '18:30-20:00 Essay']);
});

test('a later Done of something else does not move the run for a dinner that ended late before', () => {
  const blocks = [done('Dinner', '18:00', '18:50', 30, { dinner: true }), done('Tea', '18:50', '19:20', 15), b('Run', '20:15', '21:00', { run: true })];
  assert.deepEqual(replan({ day: { ...night, now: '19:20' }, next: '19:20', blocks, busy: [], fill: false }), nothing);
});

test('Done out of order: what he ended now counts, not the finished block that started last', () => {
  const day = (smoothie, more = {}) => dayAfter({ day: { ...night, now: '18:50' }, next: '18:50', fill: false, ...more, blocks: [
    done('Dinner', '18:00', '18:50', 30, { meal: true, dinner: true }), done('Smoothie', ...smoothie, 10, { meal: true }), b('Run', '20:00', '20:45', { run: true }),
  ] });
  const first = ['18:00-18:50 Dinner', '18:30-18:40 Smoothie', '20:30-21:15 Run'];
  assert.deepEqual(day(['18:30', '18:40'], { ended: 'Dinner' }), first);
  assert.deepEqual(day(['18:30', '18:40']), first, 'a guess prefers the block that ends at the Done');
  // Both end at the Done: only `ended` can tell.
  assert.deepEqual(day(['18:40', '18:50'], { ended: 'Dinner' }), ['18:00-18:50 Dinner', '18:40-18:50 Smoothie', '20:30-21:15 Run']);
  assert.deepEqual(day(['18:40', '18:50'], { ended: 'Smoothie' }), ['18:00-18:50 Dinner', '18:40-18:50 Smoothie', '20:00-20:45 Run']);
});

test('the Done is on a 5-minute mark, the real end is not: the guess still finds the block', () => {
  const blocks = [done('Dinner', '18:00', '18:48', 30, { dinner: true }), done('Smoothie', '18:30', '18:40', 10), b('Run', '20:00', '20:45', { run: true })];
  assert.deepEqual(replan({ day: { ...night, now: '18:48' }, next: '18:50', blocks, busy: [], fill: false }).moved, [{ id: 'Run', start: '20:30', end: '21:15' }]);
});

test('a block without a place gets the room that an early Done makes', () => {
  const blocks = [done('Call', '10:30', '10:50', 40), b('Snack', '11:15', '11:45', { meal: true }), b('Essay', '14:00', '14:30', { pr: 2 }), fixed('Work', '14:15', '23:00')];
  assert.deepEqual(dayAfter({ day: { ...DAY, now: '10:50' }, next: '10:50', blocks, busy: [{ start: '12:00', end: '14:15', title: 'Lesson' }], fill: false }), [
    '10:30-10:50 Call', '10:50-11:20 Snack', '11:30-12:00 Essay', '12:00-14:15 Lesson', '14:15-23:00 Work',
  ]);
});

test('he puts the run 30 minutes after dinner: dinner stays, and the line says so', () => {
  const blocks = [b('Dinner', '19:00', '19:30', { meal: true, dinner: true }), fixed('Run', '20:00', '20:45', { run: true })];
  assert.deepEqual(replan({ day: DAY, blocks, busy: [], own: 'Run', was: { start: '21:15', end: '22:00' }, fill: false }), { ...nothing, breaks: ['30 minutes after dinner'] });
});

test('a block that stood against a rule before the change stays', () => {
  const blocks = [fixed('Gym', '16:00', '17:30'), b('Essay', '21:00', '22:00', { pc: true })];
  assert.deepEqual(replan({ day: DAY, blocks, busy: [], own: 'Gym', fill: false }), nothing);
});

// ---------- many days ----------

/** Small seeded generator (mulberry32), so that a failure can be repeated. */
function random(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clock = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

function randomDay(seed, count) {
  const next = random(seed);
  const int = (n) => Math.floor(next() * n);
  const chance = (p) => next() < p;
  const now = chance(0.2) ? null : 8 * 60 + int(150) * 5;
  const day = { now: now === null ? null : clock(now), until: chance(0.5) ? '23:00' : '23:55', wake: '08:00', bar: chance(0.1), home: chance(0.2) ? '15:30' : null, away: chance(0.2) ? { start: '14:00', end: '20:00' } : null };
  const blocks = [];
  let at = 8 * 60 + int(4) * 15;
  for (let i = 0; i < (count ?? 3 + int(14)); i++) {
    const long = 15 * (1 + int(6));
    if (at + long > 22 * 60 + 45) break;
    const passed = now !== null && at <= now;
    const state = passed && chance(0.7) ? 'done' : chance(0.1) ? 'skipped' : 'open';
    blocks.push(b(`b${i}`, clock(at), clock(at + long), {
      state, movable: state === 'open' && !passed && chance(0.85), pr: 1 + int(9) / 2, pc: chance(0.3), meal: chance(0.2), dinner: chance(0.1), run: chance(0.1), training: chance(0.1),
      atHome: chance(0.1), reading: chance(0.1), ...(chance(0.15) && i ? { after: `b${i - 1}` } : {}), ...(chance(0.1) ? { asked: clock(at) } : {}), ...(chance(0.2) ? { win: [{ start: '16:00', end: '20:00' }] } : {}),
    }));
    at += long + 15 * int(count ? 1 : 5);
  }
  for (let i = int(3); i > 0; i--) blocks.push(waiting(`u${i}`, 15 * (1 + int(6)), { pr: 1 + int(5) }));
  const midnight = chance(0.3); // the evening routines after midnight, with a smoothie that can move
  if (midnight) { day.until = '00:30'; blocks.push(b('Smoothie', '00:00', '00:10', { meal: true }), fixed('Meditation', '00:10', '00:15'), fixed('Reading', '00:15', '00:45', { reading: true })); }
  else blocks.push(...EVENING);
  const busy = chance(0.4) ? [{ start: clock(12 * 60 + int(20) * 15), end: '17:30' }] : [];
  const change = { day, blocks, busy };
  if (midnight && !count && chance(0.2)) { // Done after midnight: everything else is over
    for (const x of blocks) if (x.state === 'open' && !['Meditation', 'Reading'].includes(x.id) && chance(0.8)) Object.assign(x, { state: 'done', movable: false });
    day.now = '00:05';
    blocks.push(done('Film', '22:50', '00:05', 60));
    return { ...change, next: '00:05' };
  }
  const open = blocks.filter((x) => x.movable && x.state === 'open');
  if (chance(0.6) && open.length) {
    const own = open[int(open.length)];
    const start = Math.max(now ?? 0, 8 * 60) + int(20) * 15;
    if (start + own.long < 24 * 60) { change.was = { start: own.start, end: own.end }; Object.assign(own, { start: clock(start), end: clock(start + own.long), movable: false }); change.own = own.id; }
  } else if (now !== null) {
    const last = blocks.filter((x) => x.state === 'done' && x.start < day.now).at(-1);
    if (last) {
      last.end = day.now;
      change.next = day.now;
      if (chance(0.3) && open.length) { last.dinner = true; open[0].run = true; } // a run soon after a dinner that ends now
    }
  }
  return change;
}

/** Minutes of the day that runs from five to five. */
const at5 = (t) => (min(t) < 300 ? min(t) + 1440 : min(t));
const lies = (x, y) => at5(x.start) < at5(y.end) && at5(y.start) < at5(x.end);

/** Pairs that lie on each other, as `a b`. A skipped block is no longer there. */
function pairs(list) {
  const out = new Set();
  list.forEach((x, i) => list.slice(i + 1).forEach((y) => { if (lies(x, y)) out.add([x.id, y.id].sort().join(' ')); }));
  return out;
}

test('2000 days: nothing lost, nothing on top of another, nothing moved that is not to be moved', () => {
  let repaired = 0;
  for (let seed = 1; seed <= 2000; seed++) {
    const input = randomDay(seed);
    const before = structuredClone(input);
    const r = replan(input);
    const say = `day ${seed}`;
    assert.deepEqual(input, before, say);
    assert.deepEqual(replan(before), r, say);
    const byId = new Map(input.blocks.map((x) => [x.id, x]));
    const changed = [...r.moved, ...r.placed];
    const named = [...changed, ...r.out].map((x) => x.id);
    assert.equal(new Set(named).size, named.length, say);
    for (const id of named) assert.equal(byId.get(id)?.movable, true, `${say} ${id}`);
    // After a Done with nothing in the way, a meal is only pulled, and by 30 minutes at most.
    // A run too soon after a dinner that ended late has to move, so that is something in the way.
    const late = input.blocks.some((x) => x.dinner && x.state === 'done' && x.end === input.next && at5(x.end) > at5(x.start) + x.long)
      && input.blocks.some((x) => x.run && x.start && at5(x.start) >= at5(input.next) && at5(x.start) < at5(input.next) + DEFAULTS.digest);
    const clear = input.next && !late && input.blocks.every((x) => !x.movable || !x.start || (at5(x.start) >= at5(input.next)
      && !input.blocks.concat(input.busy).some((y) => y !== x && y.start && y.state !== 'skipped' && lies(x, y))));
    for (const x of r.moved) {
      const from = byId.get(x.id);
      assert.notEqual(x.start, from.start, say);
      if (clear && from.meal) assert.ok(at5(x.start) >= at5(from.start) - 30, `${say}: ${x.id} ${from.start} to ${x.start}`);
    }
    const there = input.blocks.filter((x) => x.start && x.state !== 'skipped').concat(input.busy.map((x, i) => ({ ...x, id: `busy${i}` })));
    const gone = new Set(r.out.map((x) => x.id));
    const at = new Map(changed.map((x) => [x.id, x]));
    const after = there.filter((x) => !gone.has(x.id)).map((x) => ({ ...x, ...at.get(x.id) })).concat(r.placed, r.filled.map((x, i) => ({ ...x, id: `fill${i}` })));
    const { until, wake, now, home, away, bar } = input.day;
    for (const x of [...changed, ...r.filled]) {
      const block = byId.get(x.id) ?? { long: DEFAULTS.reading };
      assert.equal(at5(x.end) - at5(x.start), block.long, say);
      assert.ok(at5(x.end) <= Math.min(1440, at5(until)) && x.start >= wake && x.start >= (home ?? '') && at5(x.start) >= at5(now ?? wake), `${say} ${x.id} ${x.start}`);
      const lead = after.find((y) => y.id === block.after);
      assert.ok(min(x.start) % 15 === 0 || x.start === input.next || x.start === lead?.end, `${say} ${x.id} ${x.start} off the quarter hour`);
      assert.ok(!(block.pc && at5(x.end) > at5(DEFAULTS.pcStop)) && !(block.training && bar), `${say} ${x.id}`);
      assert.ok(!((block.atHome || !x.id) && away && x.start < away.end && x.end > away.start), `${say} ${x.id}`);
    }
    const isNew = (x) => at.has(x.id) || x.id === input.own || (input.next && x.end === input.next && x.state === 'done');
    for (const run of after.filter((x) => x.run)) {
      for (const dinner of after.filter((x) => x.dinner && x !== run && (isNew(x) || isNew(run)) && (x.movable || run.movable))) {
        const wait = at5(run.start) - at5(dinner.end);
        if (run.id === input.own && !at.has(dinner.id)) continue; // he put it there
        const old = byId.get(dinner.id);
        const ended = dinner.id === input.own ? at5(input.was.end) : old.start && (dinner.end !== input.next || old.state !== 'done') ? at5(old.end) : at5(old.start ?? '05:00') + old.long; // for a Done now, the planned end
        const waited = at.has(run.id) || !old.start ? -1 : at5(run.start) - ended;
        if (waited >= 0 && wait >= waited) continue; // it stood as close before
        assert.ok(at5(run.start) < at5(dinner.start) || wait >= DEFAULTS.digest, `${say}: ${run.id} ${wait} minutes after ${dinner.id}`);
      }
    }
    // Whoever follows a block that moved stands right after it, unless something that cannot move is there.
    const follower = (x) => after.some((y) => y.id === x.after && y.end === x.start);
    const leads = (x) => after.some((y) => y.movable && y.after === x.id && y.start === x.end);
    for (const x of after.filter((y) => y.movable && y.after && !y.asked)) {
      const lead = after.find((y) => y.id === x.after);
      if (input.next && x.meal && at5(byId.get(x.id).start) - 30 > at5(lead?.end ?? '05:00')) continue; // not pulled further
      if (!lead || x.start === lead.end || !(lead.id === input.own || at.has(lead.id))) continue;
      const place = { start: lead.end, end: clock((min(lead.end) + x.long) % 1440) };
      const [s, e] = [at5(place.start), at5(place.start) + x.long];
      const legal = e <= Math.min(1440, at5(until)) && s >= at5(now ? input.next ?? clock(min(now) + 5) : wake) && place.start >= (home ?? '') && !(x.pc && e > at5(DEFAULTS.pcStop)) && !(x.training && bar)
        && !(x.atHome && away && lies(place, away)) && !input.blocks.some((y) => y.state === 'skipped' && lies(place, y));
      const close = (y) => (x.run && y.dinner && s >= at5(y.start) && s < at5(y.end) + DEFAULTS.digest) || (x.dinner && y.run && at5(y.start) >= s && at5(y.start) < e + DEFAULTS.digest);
      const held = after.some((y) => y !== x && (!y.movable || y === lead || (follower(y) || leads(y))) && (lies(place, y) || close(y)));
      assert.ok(!legal || held, `${say}: ${x.id} at ${x.start}, ${lead.id} ends ${lead.end}`);
    }
    const old = pairs(there);
    for (const pair of pairs(after)) assert.ok(old.has(pair) && pair.split(' ').every((id) => !byId.get(id)?.movable), `${say}: ${pair}`);
    // Nothing in the way and nothing just changed: only gaps may be filled.
    if (!input.own && !input.next && [...old].every((pair) => pair.split(' ').every((id) => !byId.get(id)?.movable))) assert.deepEqual([r.moved, r.out], [[], []], say);
    if (r.moved.length || r.out.length) repaired += 1;
  }
  assert.ok(repaired > 500, `${repaired} days had something to repair`);
});

test('a block that goes back does not put its follower on skipped time while another place is free', () => {
  const skipped = (id, start, end) => fixed(id, start, end, { state: 'skipped' });
  const day = { ...DAY, now: null };
  // His move of the call: the walk stands on the run he skipped only as long as it has not moved.
  const blocks = [fixed('Call', '13:30', '14:00'), b('Tea', '17:15', '17:30', { pr: 1 }), b('Walk', '16:45', '18:15', { after: 'Tea' }), skipped('Run', '16:45', '18:30')];
  assert.deepEqual(dayAfter({ day, blocks, own: 'Call', was: { start: '16:15', end: '16:45' }, fill: false }), ['13:30-14:00 Call', '15:15-16:45 Walk', '17:15-17:30 Tea']);
  // A plan with blocks on top of each other.
  const plan = [b('Gym', '08:55', '10:25', { pr: 1, asked: '08:55' }), b('A', '16:20', '16:50', { pr: 2, asked: '16:20' }), b('B', '15:40', '16:55', { pr: 1, after: 'A' }),
    b('Essay', '09:15', '10:55', { pr: 2 }), skipped('Run', '17:00', '18:30'), skipped('Math', '11:30', '12:45')];
  assert.deepEqual(dayAfter({ day: { ...day, wake: '09:00' }, blocks: plan, fill: false }), ['08:55-10:25 Gym', '12:45-14:25 Essay', '16:20-16:50 A', '19:00-20:15 B']);
});

test('a block without a start that follows nothing does not go to the end of a calendar event', () => {
  const day = { ...DAY, now: null };
  const busy = [{ start: '12:00', end: '13:10' }];
  for (const more of [{}, { after: undefined }, { after: null }]) {
    const { placed } = replan({ day, busy, fill: false, blocks: [{ id: 'Essay', title: 'Essay', long: 60, movable: true, state: 'open', ...more }] });
    assert.deepEqual(placed, [{ id: 'Essay', start: '08:00', end: '09:00' }]);
  }
});

test('a full day of 25 blocks is repaired at once', () => {
  assert.ok(randomDay(1, 25).blocks.length >= 15);
  const days = Array.from({ length: 40 }, (_, i) => randomDay(i + 1, 25));
  let worst = 0;
  for (const day of days) {
    const from = performance.now();
    replan(day);
    worst = Math.max(worst, performance.now() - from);
  }
  assert.ok(worst < 200, `${worst.toFixed(0)} ms`);
});

test('dinner is not pulled hours forward so that more fits: the gym keeps a place after the visit', () => {
  const day = { ...DAY, now: '13:00', wake: null, home: '15:05' };
  const blocks = [b('Gym', '15:15', '16:45', { pr: 5, training: true, win: [{ start: '14:45', end: '19:00' }] }), b('Dinner', '17:00', '17:30', { pr: 3, meal: true, dinner: true, after: 'Gym' }),
    b('Letter', '17:45', '18:15', { pr: 3, pc: true }), b('Code', '18:30', '19:15', { pr: 3, pc: true }), b('Maths', '19:30', '20:30', { pr: 5, win: [{ start: '18:30', end: '20:45' }] }),
    fixed('Smoothie', '20:45', '20:55'), b('Extra reading', '21:10', '21:40', { pr: 5, reading: true }), ...LATE];
  assert.deepEqual(dayAfter({ day, blocks, busy: [{ start: '16:00', end: '17:30', title: 'Visit' }], own: 'Visit' }).slice(0, 5),
    ['16:00-17:30 Visit', '17:30-19:00 Gym', '19:00-19:30 Dinner', '19:30-20:00 Letter', '20:00-20:45 Code']);
});
