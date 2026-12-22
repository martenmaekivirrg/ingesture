import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setBlock, setTitle, skipLine, sendAway, addLine, comeBack, putBack, lineOf, newDay, eventLine, swapEvents } from '../calendar/dayfile.mjs';
import { parseDay } from '../lib/schedule.mjs';

const DAY = `---
date: 2026-12-28
revision: 2
planned: 2026-12-27
---
- [ ] 10:00–10:30 Breakfast %%id:e1 routine:meal-prep%%
- [ ] 14:00–15:30 Gym – Legs %%id:e2 routine:gym split:Legs%%
- [ ] 19:00–20:30 Essay: 50% done · 3×25 %%id:e3 goal:"Test" step:"Write %, then id:e9"%%

## Events
- all day: Trip
- 08:00–09:00 Math
- 16:00–17:00 Lesson

## Notes
Keep me.

## Evening
energy: 3
`;
const item = (text, id) => parseDay(text).items.find((i) => i.id === id);
const others = (text, id) => text.split('\n').filter((l) => !l.includes(`id:${id}`)).join('\n');

test('a new time is his: fixed, with the first time kept, and in its place of the day', () => {
  const out = setBlock(DAY, 'e2', { start: '20:45', end: '22:15' });
  assert.match(out, /^- \[ \] 20:45–22:15 Gym – Legs %%id:e2 routine:gym split:Legs fixed:yes was:14:00%%$/m);
  assert.deepEqual(parseDay(out).items.map((i) => i.id), ['e1', 'e3', 'e2']);
  assert.equal(others(out, 'e2'), others(DAY, 'e2'));
});

test('moved again it keeps its first time; back at the first time it has none', () => {
  const once = setBlock(DAY, 'e2', { start: '16:00', end: '17:30' });
  const twice = setBlock(once, 'e2', { start: '17:00', end: '18:30' });
  assert.equal(item(twice, 'e2').was, '14:00');
  const back = setBlock(twice, 'e2', { start: '14:00', end: '15:30' });
  assert.equal(item(back, 'e2').was, undefined);
  assert.equal(back.match(/fixed:yes/g).length, 1);
});

test('nothing to change leaves the file byte for byte', () => {
  assert.equal(setBlock(DAY, 'e2', { start: '14:00', end: '15:30' }), DAY);
  assert.equal(setBlock(DAY, 'nope', { start: '14:00', end: '15:30' }), DAY);
  assert.equal(setTitle(DAY, 'e2', 'Gym – Legs'), DAY);
  const windows = DAY.replaceAll('\n', '\r\n');
  assert.equal(setBlock(windows, 'e2', { start: '16:00', end: '17:30' }).replaceAll('\r\n', '\n'), setBlock(DAY, 'e2', { start: '16:00', end: '17:30' }));
});

test('a skipped or moved block that gets a time is planned again', () => {
  const skipped = DAY.replace('- [ ] 14:00', '- [-] 14:00').replace('split:Legs', 'split:Legs skip:"tired"');
  assert.match(setBlock(skipped, 'e2', { start: '16:00', end: '17:30' }), /^- \[ \] 16:00–17:30 Gym – Legs %%id:e2 routine:gym split:Legs fixed:yes was:14:00%%$/m);
  const moved = sendAway(DAY, 'e2', '2026-12-29');
  assert.equal(item(setBlock(moved, 'e2', { start: '14:00', end: '15:30' }), 'e2').state, 'open');
});

test('a new title keeps the Pomodoro count, the marks and the tick', () => {
  const out = setTitle(DAY.replace('- [ ] 19:00', '- [x] 19:00'), 'e3', 'Essay  100%% done');
  assert.match(out, /^- \[x\] 19:00–20:30 Essay 100% done · 3×25 %%id:e3 goal:"Test" step:"Write %, then id:e9"%%$/m);
});

test('a deleted block is his skip, and one that is settled already stays', () => {
  assert.match(skipLine(DAY, 'e2'), /^- \[-\] 14:00–15:30 Gym – Legs %%id:e2 routine:gym split:Legs skip:"removed in the app"%%$/m);
  const away = sendAway(DAY, 'e2', '2026-12-29');
  assert.equal(skipLine(away, 'e2'), away);
});

test('a block sent to another day keeps its line, with the day and the reason', () => {
  assert.match(sendAway(DAY, 'e3', '2026-12-29'), /^- \[>\] 19:00–20:30 Essay: 50% done · 3×25 %%id:e3 goal:"Test" step:"Write %, then id:e9" to:2026-12-29 why:"moved in the app"%%$/m);
});

test('the other day gets a line with what the block is, but not what happened to it', () => {
  const from = lineOf(setBlock(DAY, 'e3', { start: '18:00', end: '19:30' }), 'e3');
  const out = addLine(DAY, { id: 'cabc123', start: '12:00', end: '13:30', from });
  assert.match(out, /^- \[ \] 12:00–13:30 Essay: 50% done · 3×25 %%id:cabc123 goal:"Test" step:"Write %, then id:e9" fixed:yes%%$/m);
  assert.deepEqual(parseDay(out).items.map((i) => i.id), ['e1', 'cabc123', 'e2', 'e3']);
  assert.equal(addLine(out, { id: 'cabc123', start: '12:00', end: '13:30', from }), out); // once only
});

test('a block that comes back to its day takes its own line again', () => {
  const away = sendAway(DAY, 'e2', '2026-12-29');
  const line = { start: '18:00', end: '19:30', title: 'Gym – Legs' };
  assert.equal(comeBack(away, '2026-12-29', line), 'e2');
  assert.equal(comeBack(away, '2026-12-30', line), null);
  assert.equal(comeBack(away, '2026-12-29', { ...line, title: 'Reading' }), null);
  assert.equal(comeBack(DAY, '2026-12-29', line), null);
});

test('a day without a file gets a small one that the planner still fills', () => {
  const text = newDay('2027-01-22', new Date('2026-12-23T10:00:00Z'), { id: 'cabc123', start: '10:00', end: '11:00', title: 'Dentist' });
  assert.equal(text, '---\ndate: 2027-01-22\ngenerated: 2026-12-23T12:00:00+02:00\nrevision: 1\n---\n- [ ] 10:00–11:00 Dentist %%id:cabc123 fixed:yes%%\n');
  // On the day itself `generated` would say that the day is planned already.
  assert.doesNotMatch(newDay('2026-12-23', new Date('2026-12-23T10:00:00Z'), { id: 'c1', start: '10:00', end: '11:00', title: 'x' }), /generated/);
});

test('taking back puts the very same line in the very same place', () => {
  const same = DAY.replace('- [ ] 14:00–15:30', '- [ ] 10:00–10:15'); // two blocks at one time, in an order of their own
  for (const change of [(t) => setBlock(t, 'e2', { start: '21:00', end: '22:00' }), (t) => skipLine(t, 'e2'), (t) => sendAway(t, 'e2', '2026-12-29'), (t) => setTitle(t, 'e2', 'New')]) {
    const was = lineOf(same, 'e2');
    const out = change(same);
    assert.notEqual(out, same);
    assert.equal(putBack(out, { id: 'e2', was, now: lineOf(out, 'e2') }), same);
  }
  const added = addLine(DAY, { id: 'c1', start: '12:00', end: '13:00', title: 'Dentist' });
  assert.equal(putBack(added, { id: 'c1', was: null, now: lineOf(added, 'c1') }), DAY);
});

test('taking back leaves a line alone that changed since', () => {
  const out = setBlock(DAY, 'e2', { start: '21:00', end: '22:00' });
  const record = { id: 'e2', was: lineOf(DAY, 'e2'), now: lineOf(out, 'e2') };
  const ticked = out.replace('- [ ] 21:00', '- [x] 21:00');
  assert.equal(putBack(ticked, record), null);
});

// ---------- his other calendars ----------

const lesson = (more = {}) => ({ status: 'confirmed', summary: 'Lesson', start: { dateTime: '2026-12-28T16:00:00+02:00' }, end: { dateTime: '2026-12-28T17:00:00+02:00' }, ...more });

test('an event is shown on every day it touches, as the planner writes it', () => {
  assert.equal(eventLine(lesson(), '2026-12-28'), '- 16:00–17:00 Lesson');
  assert.equal(eventLine(lesson(), '2026-12-29'), null);
  const night = lesson({ summary: ' Party  100%% ', end: { dateTime: '2026-12-29T02:00:00+02:00' } });
  assert.equal(eventLine(night, '2026-12-28'), '- 16:00–24:00 Party 100%');
  assert.equal(eventLine(night, '2026-12-29'), '- 00:00–02:00 Party 100%');
  assert.equal(eventLine(lesson({ end: { dateTime: '2026-12-29T00:00:00+02:00' } }), '2026-12-29'), null);
  const trip = lesson({ summary: undefined, start: { date: '2026-12-28' }, end: { date: '2026-12-30' } });
  assert.deepEqual(['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30'].map((d) => eventLine(trip, d)), [null, '- all day: (no title)', '- all day: (no title)', null]);
});

test('a cancelled event, and one he declined, are not shown', () => {
  assert.equal(eventLine(lesson({ status: 'cancelled' }), '2026-12-28'), null);
  assert.equal(eventLine(null, '2026-12-28'), null);
  assert.equal(eventLine(lesson({ attendees: [{ self: true, responseStatus: 'declined' }] }), '2026-12-28'), null);
});

test('the changed event takes its place among the others', () => {
  const out = swapEvents(DAY, ['- 16:00–17:00 Lesson'], ['- 07:00–08:00 Lesson']);
  assert.equal(out, DAY.replace('- 08:00–09:00 Math\n- 16:00–17:00 Lesson', '- 07:00–08:00 Lesson\n- 08:00–09:00 Math'));
  assert.equal(swapEvents(out, ['- 07:00–08:00 Lesson'], ['- 16:00–17:00 Lesson']), DAY);
});

test('an event the file does not have is not put there twice, nor half', () => {
  assert.equal(swapEvents(DAY, ['- 12:00–13:00 Other'], ['- 13:00–14:00 Other']), DAY); // the half-hourly check settles this
  assert.equal(swapEvents(DAY, [], ['- 08:00–09:00 Math'], { once: true }), DAY); // sent again
});

test('the section comes and goes with its lines', () => {
  const none = swapEvents(DAY, ['- all day: Trip', '- 08:00–09:00 Math', '- 16:00–17:00 Lesson'], []);
  assert.doesNotMatch(none, /## Events/);
  assert.match(none, /e9"%%\n\n## Notes\nKeep me\.\n\n## Evening\nenergy: 3\n$/);
  assert.equal(swapEvents(none, [], ['- 08:00–09:00 Math', '- 16:00–17:00 Lesson', '- all day: Trip']), DAY);
});

test('a day that is not planned yet, or is a record already, is left alone', () => {
  const unplanned = DAY.replace('planned: 2026-12-27\n', '');
  assert.equal(swapEvents(unplanned, ['- 16:00–17:00 Lesson'], []), unplanned);
  const record = DAY.replace('## Evening', '## Calendar\n- 16:00–17:00 Lesson\n\n## Evening');
  assert.equal(swapEvents(record, ['- 16:00–17:00 Lesson'], []), record);
});
