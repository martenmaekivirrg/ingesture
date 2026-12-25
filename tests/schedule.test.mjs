import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { todayTallinn, addDays, dayPath, parseDay, setState, applyTicks, effectiveState, setEvening, cleanNote, isEvening, isNightAfter } from '../lib/schedule.mjs';

const FIXTURE = readFileSync(new URL('../fixtures/schedule/2026-11-28.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('parseDay reads the fixture', () => {
  const d = parseDay(FIXTURE);
  assert.equal(d.date, '2026-11-28');
  assert.equal(d.revision, 2);
  assert.equal(d.items.length, 4);
  assert.deepEqual(d.items[0], {
    id: 'e1', state: 'open', text: '17:00–18:00 Essay writing (Cambridge) · 2×25',
    start: '17:00', end: '18:00', section: 'schedule', goal: 'Cambridge test',
  });
  assert.equal(d.items.find((i) => i.id === 'e2').routine, 'meal-prep');
  const e3 = d.items.find((i) => i.id === 'e3');
  assert.equal(e3.state, 'skipped');
  assert.equal(e3.reason, 'town with friends');
  assert.equal(d.items.find((i) => i.id === 'e2').state, 'done');
  const t1 = d.items.find((i) => i.id === 't1');
  assert.equal(t1.section, 'goals');
  assert.equal(t1.start, undefined);
  assert.match(d.notes, /^Why the schedule looks like this today/);
});

test('parseDay defaults when front matter is missing', () => {
  const d = parseDay('- [ ] hello %%id:a1%%\n');
  assert.equal(d.date, null);
  assert.equal(d.revision, 0);
  assert.equal(d.items.length, 1);
});

test('todayTallinn uses Tallinn date across UTC midnight and DST', () => {
  assert.equal(todayTallinn(new Date('2026-11-27T22:30:00Z')), '2026-11-28');
  assert.equal(todayTallinn(new Date('2026-03-28T22:30:00Z')), '2026-03-29');
  assert.equal(todayTallinn(new Date('2026-10-24T21:30:00Z')), '2026-10-25');
});

test('addDays crosses month and year', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
});

test('dayPath puts each day in a year and month folder', () => {
  assert.equal(dayPath('2026-11-28'), 'schedule/2026/11-Nov/2026-11-28.md');
  assert.equal(dayPath('2027-01-01'), 'schedule/2027/01-Jan/2027-01-01.md');
  assert.equal(dayPath('2026-12-06'), 'schedule/2026/12-Dec/2026-12-06.md');
});

// Done by default: a block that has ended counts as done unless it was skipped.
const block = (over) => ({ id: 'e1', state: 'open', section: 'schedule', start: '11:00', end: '12:00', ...over });

test('effectiveState: an open block on a past day is done', () => {
  assert.equal(effectiveState(block(), '2026-11-27', '2026-11-28', '09:00'), 'done');
});

test('effectiveState: today, a block that has ended (or ends now) is done', () => {
  assert.equal(effectiveState(block({ start: '10:00', end: '11:00' }), '2026-11-28', '2026-11-28', '12:00'), 'done');
  assert.equal(effectiveState(block(), '2026-11-28', '2026-11-28', '12:00'), 'done');
});

test('effectiveState: a block going on now or later is open', () => {
  assert.equal(effectiveState(block({ start: '11:30', end: '12:30' }), '2026-11-28', '2026-11-28', '12:00'), 'open');
  assert.equal(effectiveState(block({ start: '17:00', end: '18:00' }), '2026-11-28', '2026-11-28', '12:00'), 'open');
  assert.equal(effectiveState(block(), '2026-11-29', '2026-11-28', '12:00'), 'open');
});

test('effectiveState: marks in the file win', () => {
  assert.equal(effectiveState(block({ state: 'skipped' }), '2026-11-27', '2026-11-28', '12:00'), 'skipped');
  assert.equal(effectiveState(block({ state: 'done', start: '17:00', end: '18:00' }), '2026-11-28', '2026-11-28', '12:00'), 'done');
});

test('effectiveState: goal lines never complete by themselves', () => {
  const goal = { id: 't1', state: 'open', section: 'goals' };
  assert.equal(effectiveState(goal, '2026-11-20', '2026-11-28', '12:00'), 'open');
});

test('effectiveState: an untimed block is done once its day has passed', () => {
  const untimed = { id: 'e9', state: 'open', section: 'schedule' };
  assert.equal(effectiveState(untimed, '2026-11-27', '2026-11-28', '12:00'), 'done');
  assert.equal(effectiveState(untimed, '2026-11-28', '2026-11-28', '12:00'), 'open');
});

test('setState ticks one line and nothing else', () => {
  const out = setState(FIXTURE, 'e1', 'done');
  const a = FIXTURE.split('\n');
  const b = out.split('\n');
  assert.equal(a.length, b.length);
  const diff = a.map((l, i) => i).filter((i) => a[i] !== b[i]);
  assert.equal(diff.length, 1);
  assert.ok(b[diff[0]].startsWith('- [x] '));
  assert.ok(b[diff[0]].includes('id:e1'));
});

test('setState skipped writes the reason into meta; open removes it', () => {
  const skipped = setState(FIXTURE, 'e1', 'skipped', 'rain');
  const line = skipped.split('\n').find((l) => l.includes('id:e1'));
  assert.ok(line.startsWith('- [-] '));
  assert.ok(line.includes('skip:"rain"'));
  assert.equal(parseDay(skipped).items[0].reason, 'rain');
  const reopened = setState(skipped, 'e1', 'open');
  const line2 = reopened.split('\n').find((l) => l.includes('id:e1'));
  assert.ok(line2.startsWith('- [ ] '));
  assert.ok(!line2.includes('skip:'));
  assert.equal(reopened, FIXTURE);
  // existing reason is replaced, not duplicated
  const replaced = setState(FIXTURE, 'e3', 'skipped', 'ill');
  assert.equal(replaced.match(/skip:/g).length, 1);
  assert.ok(replaced.includes('skip:"ill"'));
});

test('setState clears by:planner, because any action in the app is his own', () => {
  const dropped = '- [-] 18:00–18:30 Reading %%id:e9 routine:reading by:planner%%\n';
  const back = setState(dropped, 'e9', 'open');
  assert.equal(back, '- [ ] 18:00–18:30 Reading %%id:e9 routine:reading%%\n');
  const skipped = setState(back, 'e9', 'skipped', 'tired');
  assert.equal(skipped, '- [-] 18:00–18:30 Reading %%id:e9 routine:reading skip:"tired"%%\n');
  // Skipping a planner drop again, or ticking it, makes it his too.
  assert.ok(!setState(dropped, 'e9', 'skipped', 'tired').includes('by:planner'));
  assert.ok(!setState(dropped, 'e9', 'done').includes('by:planner'));
});

test('setState keeps unknown lines and CRLF untouched', () => {
  const lines = FIXTURE.split('\n');
  lines.splice(5, 0, 'random user line', '- [ ] item without meta');
  const crlf = lines.join('\r\n');
  const out = setState(crlf, 'e2', 'open');
  const a = crlf.split('\r\n');
  const b = out.split('\r\n');
  assert.equal(a.length, b.length);
  const diff = a.map((l, i) => i).filter((i) => a[i] !== b[i]);
  assert.equal(diff.length, 1);
  assert.ok(b[diff[0]].startsWith('- [ ] 18:00'));
  assert.equal(out.replace(/\r\n/g, '').includes('\n'), false);
  assert.ok(b.includes('random user line'));
  assert.ok(b.includes('- [ ] item without meta'));
});

test('setState on an unknown id returns the text unchanged', () => {
  assert.equal(setState(FIXTURE, 'nope', 'done'), FIXTURE);
});

test('applyTicks reports ids missing from the newer revision', () => {
  const r = applyTicks(FIXTURE, { e1: { state: 'done' }, gone: { state: 'done' } });
  assert.deepEqual(r.missing, ['gone']);
  assert.equal(parseDay(r.text).items[0].state, 'done');
});

test('setState ignores an invalid state and leaves the text unchanged', () => {
  assert.equal(setState(FIXTURE, 'e1', 'bogus'), FIXTURE);
  assert.equal(setState(FIXTURE, 'e1', undefined), FIXTURE);
  assert.equal(setState('- [ ] a %%id:x1%%', 'x1', 'bogus'), '- [ ] a %%id:x1%%');
});

test('setState keeps each line ending in a mixed LF/CRLF file', () => {
  const lines = FIXTURE.split('\n');
  const mixed = lines.map((l, i) => (i === lines.length - 1 ? l : l + (i % 2 ? '\r\n' : '\n'))).join('');
  for (const id of ['e1', 'e2']) {
    const out = setState(mixed, id, 'skipped', 'x');
    assert.notEqual(out, mixed);
    assert.equal(parseDay(out).items.find((i) => i.id === id).state, 'skipped');
    const a = mixed.split(/(?<=\n)/);
    const b = out.split(/(?<=\n)/);
    assert.equal(a.length, b.length);
    const diff = a.map((l, i) => i).filter((i) => a[i] !== b[i]);
    assert.equal(diff.length, 1);
    assert.equal(a[diff[0]].endsWith('\r\n'), b[diff[0]].endsWith('\r\n'));
  }
});

test('setState never lets %% into the meta, however many percent signs', () => {
  const out = setState(FIXTURE, 'e1', 'skipped', '50%%% done');
  const line = out.split('\n').find((l) => l.includes('id:e1'));
  assert.equal(line.match(/%%/g).length, 2);
  const item = parseDay(out).items[0];
  assert.equal(item.state, 'skipped');
  assert.equal(item.reason, '50% done');
});

// ---------- evening line ----------

const WITH_EVENING = `${FIXTURE}\n## Evening\nenergy: 2\nTired after gym.\n`;

test('parseDay reads the evening section without changing notes or items', () => {
  const d = parseDay(WITH_EVENING);
  assert.deepEqual(d.evening, { energy: 2, note: 'Tired after gym.' });
  assert.equal(d.notes, 'Why the schedule looks like this today (2–3 lines from Claude).');
  assert.equal(d.items.length, 4);
});

test('parseDay: no evening section is null; an energy outside 1–5 is no energy', () => {
  assert.equal(parseDay(FIXTURE).evening, null);
  assert.deepEqual(parseDay(`${FIXTURE}\n## Evening\nenergy: 7\n`).evening, { energy: null, note: '' });
  assert.deepEqual(parseDay(`${FIXTURE}\n## Evening\nenergy: x\nok\n`).evening, { energy: null, note: 'ok' });
});

test('setEvening appends the section at the end and leaves the rest as it was', () => {
  const out = setEvening(FIXTURE, { energy: 3, note: 'ok' });
  assert.equal(out, `${FIXTURE.replace(/\n*$/, '')}\n\n## Evening\nenergy: 3\nok\n`);
  assert.ok(out.startsWith(FIXTURE.replace(/\n*$/, '')));
});

test('setEvening writes only what is set', () => {
  assert.ok(setEvening(FIXTURE, { energy: 4, note: '' }).endsWith('\n## Evening\nenergy: 4\n'));
  assert.ok(setEvening(FIXTURE, { energy: null, note: 'Calm day' }).endsWith('\n## Evening\nCalm day\n'));
});

test('setEvening replaces an existing section, and an empty one removes it', () => {
  const out = setEvening(WITH_EVENING, { energy: 5, note: 'Great' });
  assert.equal(out, `${FIXTURE.replace(/\n*$/, '')}\n\n## Evening\nenergy: 5\nGreat\n`);
  assert.equal(setEvening(WITH_EVENING, { energy: null, note: '' }), FIXTURE.replace(/\n*$/, '\n'));
});

test('setEvening keeps CRLF lines byte for byte and the result parses', () => {
  const crlf = FIXTURE.replace(/\n/g, '\r\n');
  const out = setEvening(crlf, { energy: 1, note: 'Done in' });
  assert.ok(out.startsWith(crlf.replace(/(\r\n)*$/, '')));
  assert.ok(out.endsWith('\r\n\r\n## Evening\r\nenergy: 1\r\nDone in\r\n'));
  assert.deepEqual(parseDay(out).evening, { energy: 1, note: 'Done in' });
});

test('cleanNote makes one line of at most 200 characters, never a heading', () => {
  assert.equal(cleanNote('  #  two\n lines  '), 'two lines');
  assert.equal(cleanNote('x'.repeat(250)).length, 200);
  assert.equal(cleanNote(''), '');
});

test('a sentence that starts with "Energy:" stays the sentence and keeps the tapped energy', () => {
  const out = setEvening(FIXTURE, { energy: 2, note: 'Energy: low after school' });
  assert.deepEqual(parseDay(out).evening, { energy: 2, note: 'Energy: low after school' });
  assert.deepEqual(parseDay(setEvening(FIXTURE, { energy: null, note: 'energy: ok' })).evening, { energy: null, note: 'energy: ok' });
});

test('parseDay keeps the gym split, quoted or not', () => {
  const d = parseDay('- [ ] 16:30–18:00 Gym – Chest %%id:e3 routine:gym split:"Chest and triceps"%%\n- [ ] 12:00–13:30 Gym – Legs %%id:e4 routine:gym split:Legs%%\n- [ ] 19:00–19:30 Dinner %%id:e5 routine:meal-prep%%\n');
  assert.equal(d.items[0].split, 'Chest and triceps');
  assert.equal(d.items[1].split, 'Legs');
  assert.equal(d.items[2].split, undefined);
});

// The schedule routine writes multi-word splits without quotes (`split:Shoulders and biceps`),
// as SKILL.md shows them; read up to the next `key:` so the logger finds the split file.
test('parseDay reads an unquoted split of several words up to the next key', () => {
  const d = parseDay('- [ ] 15:15–16:45 Gym – Shoulders and biceps %%id:e3 routine:gym split:Shoulders and biceps%%\n- [-] 12:00–13:30 Gym – Chest and triceps %%id:e4 routine:gym split:Chest and triceps fixed:yes skip:"tired"%%\n');
  assert.equal(d.items[0].split, 'Shoulders and biceps');
  assert.equal(d.items[1].split, 'Chest and triceps');
  assert.equal(d.items[1].routine, 'gym');
});

test('parseDay reads ## Recent cardio without touching items or notes', () => {
  const withCardio = FIXTURE.replace('## Notes', '## Recent cardio\n- 2026-12-05: Run 5 km · 27:40 · 5:32/km\n- 2026-12-02: Bike 18.4 km · 40:00 · 27.6 km/h\n\n## Notes');
  const d = parseDay(withCardio);
  assert.deepEqual(d.recentCardio, ['2026-12-05: Run 5 km · 27:40 · 5:32/km', '2026-12-02: Bike 18.4 km · 40:00 · 27.6 km/h']);
  assert.deepEqual(d.items, parseDay(FIXTURE).items);
  assert.equal(d.notes, parseDay(FIXTURE).notes);
  assert.deepEqual(parseDay(FIXTURE).recentCardio, []);
});

test('parseDay ignores the record sections (## Captured, ## Calendar)', () => {
  const record = '\n## Captured\n- 09:53 capture 2026-12-03-095329-text → [[Think Like a Stoic]]\n- 18:02 asked → [[2026-12-03-180211-ask]]\n\n'
    + '## Calendar\n- 08:00–09:30 Lai matemaatika\n- all day: Isa sünnipäev\n';
  const plain = setEvening(FIXTURE, { energy: 4, note: 'Good day' });
  const withRecord = setEvening(FIXTURE.replace(/\n*$/, '\n') + record, { energy: 4, note: 'Good day' });
  const d = parseDay(withRecord);
  assert.deepEqual(d.items, parseDay(plain).items);
  assert.equal(d.notes, parseDay(FIXTURE).notes);
  assert.deepEqual(d.evening, { energy: 4, note: 'Good day' });
  // setEvening keeps the record before ## Evening, and replacing the evening keeps it too.
  const again = setEvening(withRecord, { energy: 2, note: 'Tired' });
  assert.ok(again.indexOf('## Captured') < again.indexOf('## Calendar'));
  assert.ok(again.indexOf('## Calendar') < again.indexOf('## Evening'));
  assert.ok(again.includes('- all day: Isa sünnipäev\n\n## Evening\nenergy: 2\nTired\n'));
});

test('parseDay reads the calendar events, and a past day record wins over them', () => {
  const head = ['---', 'date: 2026-12-11', '---', '- [ ] 07:40–08:00 Breakfast %%id:e1%%', '', '## Events',
    '- all day: Trip', '- 08:45–09:55 Maths lesson', '- 19:00–22:00 Birthday party', '', '## Notes', 'why'];
  const d = parseDay(head.join('\n'));
  assert.deepEqual(d.events, [
    { allDay: true, title: 'Trip' },
    { start: '08:45', end: '09:55', title: 'Maths lesson' },
    { start: '19:00', end: '22:00', title: 'Birthday party' },
  ]);
  assert.equal(d.items.length, 1);
  assert.equal(d.notes, 'why');
  const recorded = parseDay([...head, '', '## Calendar', '- 08:45–09:55 Maths lesson', '', '## Evening', 'energy: 2'].join('\n'));
  assert.deepEqual(recorded.events, [{ start: '08:45', end: '09:55', title: 'Maths lesson' }]);
  assert.equal(recorded.evening.energy, 2);
  assert.deepEqual(parseDay('- [ ] hello %%id:a1%%').events, []);
});

// ---------- moved and not placed: [>] (honest states) ----------

const day = (...lines) => ['---', 'date: 2026-12-21', 'revision: 7', '---', ...lines, ''].join('\n');
const only = (line) => parseDay(day(line)).items[0];

test('[>] with a day is moved to it, with its reason', () => {
  const it = only('- [>] 17:30–18:10 Bike %%id:e7 routine:running-cardio to:2026-12-23 why:"party in the evening"%%');
  assert.equal(it.state, 'moved');
  assert.equal(it.to, '2026-12-23');
  assert.equal(it.why, 'party in the evening');
  assert.equal(it.start, '17:30');
});

test('[>] without a day, or with one that is no date, is not placed', () => {
  const it = only('- [>] 20:45–20:55 Night smoothie %%id:e12 routine:meal-prep why:"party in the evening"%%');
  assert.equal(it.state, 'unplaced');
  assert.equal(it.why, 'party in the evening');
  const broken = only('- [>] 20:45–20:55 Night smoothie %%id:e12 to:tomorrow%%');
  assert.equal(broken.state, 'unplaced');
  assert.equal(broken.to, undefined);
});

test("old files: the planner's own drops read as not placed, moves as moved, his skips as skipped", () => {
  const drop = only('- [-] 20:45–20:55 Night smoothie %%id:e12 routine:meal-prep skip:"party in the evening" by:planner%%');
  assert.equal(drop.state, 'unplaced');
  assert.equal(drop.why, 'party in the evening');
  assert.equal(drop.reason, undefined);
  const moved = only('- [-] 16:00–17:00 Reading %%id:e3 routine:reading skip:"moved to 2026-12-10 in Calendar"%%');
  assert.equal(moved.state, 'moved');
  assert.equal(moved.to, '2026-12-10');
  const his = only('- [-] 12:00–12:30 Reading %%id:e3 routine:reading skip:"eating"%%');
  assert.equal(his.state, 'skipped');
  assert.equal(his.reason, 'eating');
  assert.equal(only('- [-] 12:00–12:30 Reading %%id:e3 skip:"removed in Calendar"%%').state, 'skipped');
  // His own words, with no day in them, stay his skip.
  assert.equal(only('- [-] 12:00–12:30 Reading %%id:e3 skip:"moved to the sofa"%%').state, 'skipped');
});

test('was: is the time a block had before it moved within the day', () => {
  const it = only('- [ ] 19:00–20:15 Gym %%id:e6 routine:gym split:Shoulders and biceps was:14:15%%');
  assert.equal(it.state, 'open');
  assert.equal(it.was, '14:15');
  assert.equal(it.split, 'Shoulders and biceps');
});

test('effectiveState: moved and not placed never turn into done', () => {
  for (const state of ['moved', 'unplaced']) {
    assert.equal(effectiveState(block({ state }), '2026-11-20', '2026-11-28', '12:00'), state);
  }
});

test('setState on a [>] line drops what no longer holds, and only that', () => {
  const line = '- [>] 17:30–18:10 Bike %%id:e7 goal:"Ride to:2026-12-23 why:"x" by:planner to:2026-12-23 why:"busy"%%\n';
  const quoted = '- [>] 17:30–18:10 Bike %%id:e7 goal:"Go to:2026-01-01 by:planner" to:2026-12-23 why:"busy"%%\n';
  assert.equal(setState(quoted, 'e7', 'done'), '- [x] 17:30–18:10 Bike %%id:e7 goal:"Go to:2026-01-01 by:planner"%%\n');
  assert.equal(setState(quoted, 'e7', 'skipped', 'tired'), '- [-] 17:30–18:10 Bike %%id:e7 goal:"Go to:2026-01-01 by:planner" skip:"tired"%%\n');
  assert.equal(setState(quoted, 'e7', 'open'), '- [ ] 17:30–18:10 Bike %%id:e7 goal:"Go to:2026-01-01 by:planner"%%\n');
  assert.ok(setState(line, 'e7', 'done').startsWith('- [x] ')); // a broken comment is no crash
});

test('a tick on another line leaves a [>] line byte for byte', () => {
  const moved = '- [>] 17:30–18:10 Bike %%id:e7 to:2026-12-23 why:"busy"%%';
  const { text, missing } = applyTicks(day(moved, '- [ ] 20:00–20:30 Reading %%id:e8%%'), { e8: { state: 'done' } });
  assert.ok(text.includes(`${moved}\n- [x] 20:00`));
  assert.deepEqual(missing, []);
});

test('the receipt is read, and its lines are no blocks', () => {
  const d = parseDay(day('- [ ] 18:30–23:59 Party %%id:e20 fixed:yes%%', '', '## Receipt', 'at: 2026-12-21T12:55',
    '- moved: Bike · 17:30 → Wed 23.12 · party in the evening %%id:e7%%',
    '- not placed: Night smoothie · 20:45 %%id:e12%%',
    '- new: Party · 18:30 %%id:e20%%', '- stayed: 9', '', '## Notes', 'Why.'));
  assert.equal(d.items.length, 1);
  assert.equal(d.notes, 'Why.');
  assert.deepEqual(d.receipt, {
    at: '2026-12-21T12:55',
    stayed: 9,
    lines: [
      { kind: 'moved', text: 'Bike · 17:30 → Wed 23.12 · party in the evening', id: 'e7' },
      { kind: 'not placed', text: 'Night smoothie · 20:45', id: 'e12' },
      { kind: 'new', text: 'Party · 18:30', id: 'e20' },
    ],
  });
  assert.equal(parseDay(day('- [ ] 10:00–10:30 A %%id:e1%%')).receipt, null);
});

test("skipping an old planner drop does not take over the planner's reason", () => {
  const drop = '- [-] 20:45–20:55 Night smoothie %%id:e12 routine:meal-prep skip:"party" by:planner%%\n';
  assert.equal(setState(drop, 'e12', 'skipped'), '- [-] 20:45–20:55 Night smoothie %%id:e12 routine:meal-prep%%\n');
});

// ---------- the marks a repair of the day needs ----------

const one = (line) => parseDay(`${line}\n`).items[0];
const header = (lines) => parseDay(['---', 'date: 2026-12-24', ...lines, '---', ''].join('\n'));

test('parseDay reads every mark on a line', () => {
  assert.deepEqual(one('- [x] 19:30–20:25 Dinner %%id:e7 routine:meal-prep pr:4 win:17:00-20:00,21:00-22:00 pc:yes after:e6 evening:yes asked:19:30 fill:yes began:19:30 ended:20:25 len:30%%'), {
    id: 'e7', state: 'done', text: '19:30–20:25 Dinner', section: 'schedule', start: '19:30', end: '20:25', routine: 'meal-prep',
    pr: 4, win: [{ start: '17:00', end: '20:00' }, { start: '21:00', end: '22:00' }], pc: true, after: 'e6', evening: true,
    asked: '19:30', fill: true, began: '19:30', ended: '20:25', len: 30,
  });
});

test('parseDay reads a priority with a half step', () => {
  assert.equal(one('- [ ] 10:00–11:00 Essay %%id:e1 pr:3.5%%').pr, 3.5);
});

test('parseDay leaves out a mark that is not of its form', () => {
  const plain = { id: 'e1', state: 'open', text: '10:00–11:00 Essay', section: 'schedule', start: '10:00', end: '11:00' };
  for (const bad of [
    'pr:0', 'pr:6', 'pr:5.5', 'pr:high', 'win:17:00', 'win:17:00-25:00', 'win:20:00-17:00', 'win:17:00-20:00,soon', 'pc:no',
    'after:two words', 'evening:no', 'asked:6pm', 'asked:24:00', 'fill:no', 'began:9:00', 'ended:soon', 'len:0', 'len:half',
  ]) {
    assert.deepEqual(one(`- [ ] 10:00–11:00 Essay %%id:e1 ${bad}%%`), plain, bad);
  }
});

test('parseDay: an old fixed planned block is one he asked for at its own start', () => {
  const gym = one('- [ ] 18:00–19:30 Gym %%id:e1 routine:gym fixed:yes%%');
  assert.equal(gym.asked, '18:00');
  assert.equal('fixed' in gym, false);
  assert.equal(one('- [ ] 18:00–19:00 Essay %%id:e1 goal:"Cambridge test" fixed:yes%%').asked, '18:00');
});

test('parseDay: asked wins over fixed, and an event he asked for stays fixed', () => {
  const moved = one('- [ ] 18:00–19:30 Gym %%id:e1 routine:gym fixed:yes asked:17:00%%');
  assert.equal(moved.asked, '17:00');
  assert.equal('fixed' in moved, false);
  const party = one('- [ ] 18:30–23:00 Party %%id:e6 fixed:yes%%');
  assert.equal(party.fixed, true);
  assert.equal('asked' in party, false);
});

test('parseDay: a fixed planned line without a time stays fixed', () => {
  const gym = one('- [ ] Gym %%id:e1 routine:gym fixed:yes%%');
  assert.equal(gym.fixed, true);
  assert.equal('asked' in gym, false);
});

test('parseDay reads what the header says about the day', () => {
  const d = header(['wake: 11:00', 'late_night: chill', 'until: 23:55', 'home: 15:05', 'away: 14:00-20:00', 'kind: study']);
  assert.equal(d.wake, '11:00');
  assert.equal(d.lateNight, 'chill');
  assert.equal(d.until, '23:55');
  assert.equal(d.home, '15:05');
  assert.deepEqual(d.away, { start: '14:00', end: '20:00' });
  assert.equal(d.kind, 'study');
});

test('parseDay leaves out header values that are missing or not of their form', () => {
  for (const d of [header([]), header(['wake: noon', 'late_night: yes', 'until: 25:00', 'home: 3 pm', 'away: 20:00-14:00', 'kind: fun'])]) {
    for (const key of ['wake', 'lateNight', 'until', 'home', 'away', 'kind']) assert.equal(key in d, false, key);
    assert.deepEqual(d.matters, []);
  }
});

test('parseDay reads at most three ids under ## Matters, without touching items or notes', () => {
  const d = parseDay(`${FIXTURE}\n## Matters\n1. e1\n2. Cambridge-test\n3. e3\n3. e4\n`);
  assert.deepEqual(d.matters, ['e1', 'Cambridge-test', 'e3']);
  assert.deepEqual(d.items, parseDay(FIXTURE).items);
  assert.equal(d.notes, parseDay(FIXTURE).notes);
});

const OLD_EVENING = [
  '- [ ] 21:00–21:15 Meditation %%id:e1 routine:meditation%%',
  '- [ ] 21:15–21:30 Journaling %%id:e2 routine:journaling%%',
  '- [ ] 22:00–22:30 Reading: X %%id:e3 routine:reading%%',
  '- [ ] 21:30–22:00 Extra reading: X %%id:e4 routine:reading%%',
  '- [ ] 18:00–18:30 Reading: Y %%id:e5 routine:reading%%',
  '- [ ] 22:30–23:00 Night smoothie %%id:e6 routine:meal-prep%%',
].join('\n');

test('isEvening: a file without the mark is read by routine and time', () => {
  assert.deepEqual(parseDay(OLD_EVENING).items.map(isEvening), [true, true, true, false, false, false]);
});

test('isEvening: without the mark, a reading counts from 20:00 on and before 05:00', () => {
  const at = (start, title = 'Reading: X') => isEvening(one(`- [ ] ${start}–${start.slice(0, 3)}59 ${title} %%id:e1 routine:reading%%`));
  assert.deepEqual(['19:45', '20:00', '23:15', '00:15', '04:45', '05:00'].map((t) => at(t)), [false, true, true, true, true, false]);
  assert.deepEqual(['20:00', '00:15'].map((t) => at(t, 'Extra reading: X')), [false, false]);
});

test('isEvening: only `evening:yes` is the mark, another value leaves the reading by routine on', () => {
  const d = parseDay(`${OLD_EVENING}\n- [ ] 23:00–23:15 Stretching %%id:e7 routine:stretching evening:no%%`);
  assert.deepEqual(d.items.map(isEvening), [true, true, true, false, false, false, false]);
});

test('isEvening: once a line of the file carries the mark, only the mark counts', () => {
  const d = parseDay(`${OLD_EVENING}\n- [ ] 23:00–23:15 Stretching %%id:e7 routine:stretching evening:yes%%`);
  assert.deepEqual(d.items.map(isEvening), [false, false, false, false, false, false, true]);
});

test('setState and applyTicks leave the marks as they are', () => {
  const marks = 'routine:reading pr:2 win:17:00-20:00 pc:yes after:e6 evening:yes asked:18:00 fill:yes began:18:00 ended:18:30 len:30';
  const line = `- [ ] 18:00–18:30 Extra reading: X %%id:e1 ${marks}%%\n`;
  assert.equal(setState(line, 'e1', 'done'), line.replace('[ ]', '[x]'));
  assert.equal(applyTicks(line, { e1: { state: 'skipped', reason: 'tired' } }).text, line.replace('[ ]', '[-]').replace('len:30', 'len:30 skip:"tired"'));
});

test('isNightAfter: which starts before five belong to the night after the day', () => {
  const [plan, goal, asked] = [{ routine: 'tea' }, { goal: 'Learn' }, { fixed: true }];
  assert.equal(isNightAfter('00:30', undefined, plan), true);
  assert.equal(isNightAfter('00:30', '08:00', goal), true);
  assert.equal(isNightAfter('04:30', '04:00', plan), false, 'he is up by then');
  assert.equal(isNightAfter('04:00', '04:00', plan), false);
  assert.equal(isNightAfter('04:30', undefined, asked), false, 'what he asked for stands on the date of the file');
  assert.equal(isNightAfter('05:00', undefined, plan), false);
  // An event without a line: only when he is up decides.
  assert.equal(isNightAfter('00:30', undefined), true);
  assert.equal(isNightAfter('04:30', '04:00'), false);
});
