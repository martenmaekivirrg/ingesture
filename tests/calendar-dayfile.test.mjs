import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setBlock, leaveOut, endBlock, addFill, setTitle, skipLine, sendAway, addLine, comeBack, putBack, orderOf, inOrder, lineOf, newDay, eventLine, swapEvents } from '../calendar/dayfile.mjs';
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

test('a new time is his: asked for, with the first time kept, and in its place of the day', () => {
  const out = setBlock(DAY, 'e2', { start: '20:45', end: '22:15', asked: true });
  assert.match(out, /^- \[ \] 20:45–22:15 Gym – Legs %%id:e2 routine:gym split:Legs asked:20:45 was:14:00%%$/m);
  assert.deepEqual(parseDay(out).items.map((i) => i.id), ['e1', 'e3', 'e2']);
  assert.equal(others(out, 'e2'), others(DAY, 'e2'));
});

test('moved again it keeps its first time; back at the first time it has none', () => {
  const once = setBlock(DAY, 'e2', { start: '16:00', end: '17:30', asked: true });
  const twice = setBlock(once, 'e2', { start: '17:00', end: '18:30', asked: true });
  assert.equal(item(twice, 'e2').was, '14:00');
  const back = setBlock(twice, 'e2', { start: '14:00', end: '15:30', asked: true });
  assert.equal(item(back, 'e2').was, undefined);
  assert.equal(back.match(/asked:/g).length, 1);
  assert.equal(item(back, 'e2').asked, '14:00');
});

test('nothing to change leaves the file byte for byte', () => {
  assert.equal(setBlock(DAY, 'e2', { start: '14:00', end: '15:30', asked: true }), DAY);
  assert.equal(setBlock(DAY, 'nope', { start: '14:00', end: '15:30', asked: true }), DAY);
  assert.equal(setTitle(DAY, 'e2', 'Gym – Legs'), DAY);
  const windows = DAY.replaceAll('\n', '\r\n');
  assert.equal(setBlock(windows, 'e2', { start: '16:00', end: '17:30', asked: true }).replaceAll('\r\n', '\n'), setBlock(DAY, 'e2', { start: '16:00', end: '17:30', asked: true }));
});

test('a skipped or moved block that gets a time is planned again', () => {
  const skipped = DAY.replace('- [ ] 14:00', '- [-] 14:00').replace('split:Legs', 'split:Legs skip:"tired"');
  assert.match(setBlock(skipped, 'e2', { start: '16:00', end: '17:30', asked: true }), /^- \[ \] 16:00–17:30 Gym – Legs %%id:e2 routine:gym split:Legs asked:16:00 was:14:00%%$/m);
  const moved = sendAway(DAY, 'e2', '2026-12-29');
  assert.equal(item(setBlock(moved, 'e2', { start: '14:00', end: '15:30', asked: true }), 'e2').state, 'open');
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
  const from = lineOf(setBlock(DAY, 'e3', { start: '18:00', end: '19:30', asked: true }), 'e3');
  const out = addLine(DAY, { id: 'cabc123', start: '12:00', end: '13:30', from });
  assert.match(out, /^- \[ \] 12:00–13:30 Essay: 50% done · 3×25 %%id:cabc123 goal:"Test" step:"Write %, then id:e9" asked:12:00%%$/m);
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
  for (const change of [(t) => setBlock(t, 'e2', { start: '21:00', end: '22:00', asked: true }), (t) => skipLine(t, 'e2'), (t) => sendAway(t, 'e2', '2026-12-29'), (t) => setTitle(t, 'e2', 'New')]) {
    const was = lineOf(same, 'e2');
    const out = change(same);
    assert.notEqual(out, same);
    assert.equal(putBack(out, { id: 'e2', was, now: lineOf(out, 'e2') }), same);
  }
  const added = addLine(DAY, { id: 'c1', start: '12:00', end: '13:00', title: 'Dentist' });
  assert.equal(putBack(added, { id: 'c1', was: null, now: lineOf(added, 'c1') }), DAY);
});

test('taking back keeps what he changed since, and nothing else of the change', () => {
  const out = setBlock(DAY, 'e2', { start: '21:00', end: '22:00', asked: true });
  const record = { id: 'e2', was: lineOf(DAY, 'e2'), now: lineOf(out, 'e2') };
  const his = (from, to) => { assert.ok(out.includes(from)); return putBack(out.replace(from, to), record); };
  assert.equal(his('- [ ] 21:00', '- [x] 21:00'), DAY.replace('- [ ] 14:00', '- [x] 14:00'));
  assert.equal(his('Gym – Legs', 'Legs'), DAY.replace('Gym – Legs', 'Legs'));
  assert.equal(his('- [ ] 21:00–22:00 Gym – Legs %%id:e2', '- [-] 21:00–22:00 Gym – Legs %%id:e2 skip:"tired"'),
    DAY.replace('- [ ] 14:00–15:30 Gym – Legs %%id:e2 routine:gym split:Legs', '- [-] 14:00–15:30 Gym – Legs %%id:e2 routine:gym split:Legs skip:"tired"'));
  assert.equal(his(record.now + '\n', ''), out.replace(record.now + '\n', '')); // gone is gone
});

test('taking back one that found no room keeps where he let it go meanwhile', () => {
  const out = leaveOut(DAY, 'e2');
  const record = { id: 'e2', was: lineOf(DAY, 'e2'), now: lineOf(out, 'e2') };
  const other = sendAway(out, 'e2', '2026-12-30');
  assert.equal(putBack(other, record), other);
});

test('a line that was new goes, but not when he ticked it', () => {
  const out = addFill(DAY, { id: 'f1', title: 'Extra reading', start: '12:00', end: '12:30' });
  const record = { id: 'f1', was: null, now: lineOf(out, 'f1') };
  assert.equal(putBack(out, record), DAY);
  assert.equal(putBack(out.replace('fill:yes', 'fill:yes pr:2'), record), DAY); // its event is gone, so it must not stand open
  const ticked = out.replace('- [ ] 12:00', '- [x] 12:00');
  assert.equal(putBack(ticked, record), ticked);
});

test('the order of the lines can be given back as well, unless one came or went', () => {
  const text = DAY.replace('- [ ] 14:00–15:30', '- [ ] 10:00–10:30').replace('- [ ] 19:00', '\nPack the bag.\n- [ ] 19:00');
  const lines = text.split('\n');
  const mixed = [...lines.slice(0, 5), lines[6], lines[5], ...lines.slice(7)].join('\n');
  assert.notEqual(mixed, text);
  assert.equal(inOrder(mixed, orderOf(text)), text);
  assert.equal(inOrder(addFill(mixed, { id: 'f1', title: 'x', start: '12:00', end: '12:30' }), orderOf(text)).includes('id:f1'), true);
});

// ---------- the marks of a repair and of Done ----------

test('what he asks for twice has one mark; an event he asked for stays fixed', () => {
  const twice = setBlock(setBlock(DAY, 'e2', { start: '16:00', end: '17:30', asked: true }), 'e2', { start: '17:00', end: '18:30', asked: true });
  assert.match(twice, /17:00–18:30 Gym – Legs %%id:e2 routine:gym split:Legs asked:17:00 was:14:00%%$/m);
  const old = DAY.replace('split:Legs', 'split:Legs fixed:yes');
  assert.match(setBlock(old, 'e2', { start: '17:00', end: '18:30', asked: true }), /split:Legs asked:17:00 was:14:00%%$/m);
  const event = DAY.replace(' routine:gym split:Legs', '');
  assert.match(setBlock(event, 'e2', { start: '17:00', end: '18:30', asked: true }), /%%id:e2 fixed:yes was:14:00%%$/m);
});

test('the repair moves a line without a wish of his, and keeps the wish he had', () => {
  const to = { start: '17:00', end: '18:30' };
  assert.match(setBlock(DAY, 'e2', to), /- \[ \] 17:00–18:30 Gym – Legs %%id:e2 routine:gym split:Legs was:14:00%%$/m);
  assert.match(setBlock(DAY.replace('split:Legs', 'split:Legs asked:14:00'), 'e2', to), /split:Legs asked:14:00 was:14:00%%$/m);
  assert.match(setBlock(DAY.replace('split:Legs', 'split:Legs fixed:yes'), 'e2', to), /split:Legs asked:14:00 was:14:00%%$/m); // the old way to say it
  for (const box of ['x', '-']) { const his = DAY.replace('- [ ] 14:00', `- [${box}] 14:00`); assert.equal(setBlock(his, 'e2', to), his); }
  assert.equal(item(setBlock(leaveOut(DAY, 'e2'), 'e2', to), 'e2').state, 'open');
});

test('no room is not placed, never skipped; what is ticked or skipped stays so', () => {
  const out = leaveOut(DAY, 'e2');
  assert.match(out, /^- \[>\] 14:00–15:30 Gym – Legs %%id:e2 routine:gym split:Legs why:"no room after a change"%%$/m);
  assert.equal(item(out, 'e2').state, 'unplaced');
  assert.equal(leaveOut(out, 'e2'), out);
  for (const box of ['x', '-']) { const his = DAY.replace('- [ ] 14:00', `- [${box}] 14:00`); assert.equal(leaveOut(his, 'e2'), his); }
});

test('Done: ticked with the real times and the planned minutes, and twice is once', () => {
  const out = endBlock(DAY, 'e1', { ended: '10:55', began: '09:50' });
  assert.match(out, /^- \[x\] 10:00–10:55 Breakfast %%id:e1 routine:meal-prep began:09:50 ended:10:55 len:30%%$/m);
  assert.equal(endBlock(out, 'e1', { ended: '10:55', began: '09:50' }), out);
  assert.equal(endBlock(out, 'e1', { ended: '10:55' }), out);
  assert.match(endBlock(DAY, 'e1', { ended: '10:30' }), /10:00–10:30 Breakfast %%id:e1 routine:meal-prep ended:10:30 len:30%%$/m);
  assert.match(endBlock(out, 'e1', { ended: '11:00' }), /began:09:50 ended:11:00 len:30%%$/m); // still what was planned
  const night = DAY.replace('19:00–20:30', '23:30–00:15');
  assert.match(endBlock(night, 'e3', { ended: '00:40' }), /^- \[x\] 23:30–00:40 .* ended:00:40 len:45%%$/m);
});

test('the count is that of the work that was done, or that the new length has', () => {
  for (const [ended, n] of [['19:20', 1], ['19:40', 1], ['19:55', 2], ['20:05', 2], ['20:15', 3], ['21:00', 4]]) {
    assert.ok(endBlock(DAY, 'e3', { ended }).includes(`–${ended} Essay: 50% done · ${n}×25 `), ended);
  }
  assert.match(setBlock(DAY, 'e3', { start: '17:00', end: '18:00', asked: true }), /17:00–18:00 Essay: 50% done · 2×25 /);
  assert.match(setBlock(DAY, 'e3', { start: '17:00', end: '18:30' }), /17:00–18:30 Essay: 50% done · 3×25 /);
  assert.match(addLine(DAY, { id: 'c1', start: '12:00', end: '13:00', from: lineOf(DAY, 'e3') }), /12:00–13:00 Essay: 50% done · 2×25 /);
});

test('reading that fills a gap is marked as such, once', () => {
  const out = addFill(DAY, { id: 'f1', title: 'Extra  reading', start: '12:00', end: '12:30' });
  assert.match(out, /Breakfast.*\n- \[ \] 12:00–12:30 Extra reading %%id:f1 routine:reading fill:yes%%\n/);
  assert.equal(addFill(out, { id: 'f1', title: 'Extra reading', start: '12:00', end: '12:30' }), out);
});

test('on another day nothing of what happened to it here goes along', () => {
  const from = '- [x] 14:00–15:30 Gym – Legs %%id:e2 routine:gym split:Legs pr:4 win:16:00-20:00 after:e1 asked:14:00 fill:yes began:13:50 ended:15:30 len:90%%';
  assert.match(addLine(DAY, { id: 'c1', start: '12:00', end: '13:30', from }), /%%id:c1 routine:gym split:Legs pr:4 win:16:00-20:00 asked:12:00%%$/m);
});

test('what is of the night stands last, and an early morning first', () => {
  const ids = (text) => parseDay(text).items.map((i) => i.id);
  assert.deepEqual(ids(setBlock(DAY, 'e2', { start: '00:30', end: '01:00', asked: true })), ['e1', 'e3', 'e2']);
  const early = DAY.replace('planned:', 'wake: 04:00\nplanned:');
  assert.deepEqual(ids(setBlock(early, 'e2', { start: '04:30', end: '06:00', asked: true })), ['e2', 'e1', 'e3']);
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

test('each line keeps its own ending', () => {
  const odd = DAY.replace('planned: 2026-12-27\n', 'planned: 2026-12-27\r\n').replace('Keep me.\n', 'Keep me.\r\n');
  assert.notEqual(odd, DAY);
  const all = {
    moved: (t) => setBlock(t, 'e1', { start: '21:00', end: '21:30', asked: true }),
    out: (t) => leaveOut(t, 'e2'),
    filled: (t) => addFill(t, { id: 'f1', title: 'x', start: '12:00', end: '12:30' }),
  };
  for (const [name, edit] of Object.entries(all)) {
    const next = edit(odd);
    assert.equal(next.replaceAll('\r\n', '\n'), edit(DAY), name);
    assert.equal(next.split('\r\n').length, 3, name);
    const id = { moved: 'e1', out: 'e2', filled: 'f1' }[name];
    assert.equal(inOrder(putBack(next, { id, was: lineOf(odd, id), now: lineOf(next, id) }), orderOf(odd)), odd, name);
  }
});

test('a workout that goes on keeps its planned length and is not one he asked for', () => {
  const once = setBlock(DAY, 'e2', { start: '14:00', end: '16:00', goOn: true });
  assert.match(once, /^- \[ \] 14:00–16:00 Gym – Legs %%id:e2 routine:gym split:Legs len:90%%$/m);
  const twice = setBlock(once, 'e2', { start: '14:00', end: '16:30', goOn: true });
  assert.match(twice, /16:30 Gym – Legs %%id:e2 routine:gym split:Legs len:90%%$/m);
  assert.match(endBlock(twice, 'e2', { ended: '16:25' }), /ended:16:25 len:90%%$/m);
});
