import test from 'node:test';
import assert from 'node:assert/strict';
import { applyWaiting, awayFrom, can, joinDay, mainCalendar, mergeRead, onDay, plainText, labelled, leftDay } from '../lib/events.mjs';

const DAY = '2026-12-23';
const NEXT = '2026-12-24';
const PLAN = 'plan@group.calendar.google.com';
const MINE = 'someone@example.com';
const CALENDARS = [{ id: PLAN, canEdit: true, schedule: true }, { id: MINE, canEdit: true, schedule: false }];

// '18:30' is that time on DAY; a longer text is a time or a day of its own.
const at = (t) => (t.length === 5 ? `${DAY}T${t}` : t);
const ev = (id, start, end, more = {}) => ({
  calendar: MINE, id, etag: `"${id}"`, title: id, start: at(start), end: at(end), description: '', place: '',
  block: null, repeats: false, guests: 0, gone: false, canEdit: true, ...more,
});
const planned = (id, line, start, end, more = {}) => ev(id, start, end, { calendar: PLAN, block: `${DAY}/${line}`, ...more });
const line = (id, start, end, title = id) => ({ block: { id, text: `${start}–${end} ${title}`, start, end }, start, end });
const join = (events, blocks = [], fileEvents = [], day = DAY, setAside) => joinDay({ day, blocks, fileEvents, events, setAside });
const brief = (list) => list.map((e) => `${e.allDay ? 'all day' : `${e.start}-${e.end}`} ${e.title}`);

const POMODORO = [
  planned('w1', 'e3', '17:00', '17:25', { title: 'Essay' }),
  planned('w2', 'e3', '17:25', '17:30', { title: 'Break' }),
  planned('w3', 'e3', '17:30', '17:55', { title: 'Essay' }),
];

// ---------- the day ----------

test('a planned block stands at the time of its event', () => {
  const event = planned('g', 'e2', '18:30', '19:30');
  const list = join([event], [line('e2', '17:00', '18:00')]);
  assert.equal(list.length, 1);
  assert.equal(list[0].start, '18:30');
  assert.equal(list[0].end, '19:30');
  assert.equal(list[0].block.id, 'e2');
  assert.equal(list[0].event, event);
  assert.equal(list[0].pieces, 1);
});

test('a Pomodoro block is one entry', () => {
  // The pause first: which piece speaks for the block must not depend on the order they come in.
  const list = join([POMODORO[1], POMODORO[2], POMODORO[0]], [line('e3', '17:00', '17:55', 'Essay · 2×25')]);
  assert.deepEqual(brief(list), ['17:00-17:55 Essay']);
  assert.equal(list[0].pieces, 3);
  assert.notEqual(list[0].event.title, 'Break');
  assert.deepEqual(can(list[0]), { move: true, resize: false, days: true, text: false, remove: true });
});

test('other calendars come from Google, not from the file', () => {
  assert.deepEqual(brief(join([ev('History', '09:00', '09:45')], [], [{ start: '08:00', end: '08:45', title: 'Maths' }])), ['09:00-09:45 History']);
});

test('events not known: the file counts, in its own order', () => {
  const files = [{ allDay: true, title: 'Trip' }, { start: '08:00', end: '08:45', title: 'Maths' }];
  const list = join(null, [line('e1', '07:00', '07:20', 'Breakfast'), line('e2', '17:00', '18:00', 'Gym')], files);
  assert.deepEqual(brief(list), ['all day Trip', '07:00-07:20 Breakfast', '08:00-08:45 Maths', '17:00-18:00 Gym']);
  assert.ok(list.every((e) => !e.event && e.pieces === 0));
  assert.equal(list[1].block.id, 'e1');
  assert.equal(list[2].block, undefined);
});

test('a block whose event is missing stays as the file says', () => {
  const list = join([], [line('e2', '17:00', '18:00', 'Gym')]);
  assert.deepEqual(brief(list), ['17:00-18:00 Gym']);
  assert.equal(list[0].event, undefined);
  assert.deepEqual(can(list[0]), { move: false, resize: false, days: false, text: false, remove: false });
});

test('a labelled event without a line stands once', () => {
  const list = join([planned('g', 'c1a2b3c', '17:00', '18:00')], [line('e1', '07:00', '07:20')]);
  assert.equal(list.length, 2);
  assert.equal(list[1].event.id, 'g');
  assert.equal(list[1].block, undefined);
});

test('a block whose event went to another day is away', () => {
  const blocks = [line('e1', '07:00', '07:20'), line('e2', '17:00', '18:00')];
  const events = [planned('g', 'e2', `${NEXT}T05:00`, `${NEXT}T06:00`)];
  assert.deepEqual(brief(join(events, blocks)), ['07:00-07:20 e1']);
  assert.deepEqual(awayFrom({ day: DAY, blocks, events }), [{ block: blocks[1].block, to: NEXT, at: '05:00' }]);
  assert.deepEqual(awayFrom({ day: DAY, blocks, events: null }), []);
});

test('the day a block moved to shows it once, before and after its file knows', () => {
  const events = [planned('g', 'e2', `${NEXT}T05:00`, `${NEXT}T06:00`, { title: 'Gym' })]; // still the old label
  assert.deepEqual(brief(join(events, [], [], NEXT)), ['05:00-06:00 Gym']);
  const list = join(events, [line('c1a2b3c', '05:00', '06:00', 'Gym')], [], NEXT);
  assert.deepEqual(brief(list), ['05:00-06:00 Gym']);
  assert.equal(list[0].block.id, 'c1a2b3c');
  assert.equal(list[0].event.id, 'g');
});

test('two blocks just alike keep their own events', () => {
  const list = join([planned('a', 'e1', '17:00', '18:00', { title: 'Gym' }), planned('b', 'e2', '17:00', '18:00', { title: 'Gym' })],
    [line('e1', '17:00', '18:00', 'Gym'), line('e2', '17:00', '18:00', 'Gym')]);
  assert.deepEqual(list.map((e) => [e.block.id, e.event.id]), [['e1', 'a'], ['e2', 'b']]);
});

// ---------- one label on several events ----------

const pairs = (list) => list.map((e) => `${e.event?.id ?? '-'} ${e.start}-${e.end} ${e.block?.id ?? '-'}`);

test('a block he made weekly is one event on each of its days', () => {
  const gym = (id, day) => planned(id, 'e2', `${day}T17:00`, `${day}T18:00`, { title: 'Gym', repeats: true });
  const events = [gym('gym_20261230T150000Z', '2026-12-30'), gym('gym_20261223T150000Z', DAY)];
  const blocks = [line('e2', '17:00', '18:00', 'Gym')];
  assert.deepEqual(pairs(join(events, blocks)), ['gym_20261223T150000Z 17:00-18:00 e2']);
  assert.equal(join(events, blocks)[0].pieces, 1);
  assert.deepEqual(join(events, [], [], NEXT), []);
  assert.deepEqual(pairs(join(events, [], [], '2026-12-30')), ['gym_20261230T150000Z 17:00-18:00 -']);
  assert.deepEqual(awayFrom({ day: DAY, blocks, events }), []);
});

test('a copy on the same day is an event of its own; the line keeps the one nearest its time', () => {
  const events = [planned('copy', 'e2', '20:00', '21:00', { title: 'Gym' }), planned('g', 'e2', '09:15', '10:15', { title: 'Gym' })];
  const list = join(events, [line('e2', '09:00', '10:00', 'Gym')]);
  assert.deepEqual(pairs(list), ['g 09:15-10:15 e2', 'copy 20:00-21:00 -']);
  // One right after the other, but without a pause between them they are no Pomodoro block either.
  assert.equal(join([planned('a', 'e2', '09:00', '10:00'), planned('b', 'e2', '10:00', '11:00')]).length, 2);
});

test('the line takes the event on its own day before a nearer one on another', () => {
  const events = [planned('far', 'e2', `${NEXT}T00:30`, `${NEXT}T01:00`), planned('here', 'e2', '08:00', '08:30')];
  assert.deepEqual(pairs(join(events, [line('e2', '23:00', '23:30')])), ['here 08:00-08:30 e2']);
});

test('a whole Pomodoro block and its copy are two blocks', () => {
  const copy = POMODORO.map((e, n) => ({ ...e, id: `x${n}`, start: e.start.replace('T17', 'T20'), end: e.end.replace('T17', 'T20') }));
  assert.deepEqual(join([...copy, ...POMODORO], [line('e3', '17:00', '17:55')]).map((e) => [e.start, e.pieces, e.block?.id]), [['17:00', 3, 'e3'], ['20:00', 3, undefined]]);
});

test('one piece left of a Pomodoro block still has no length to change', () => {
  const left = [planned('w1', 'e3', '17:00', '17:25', { title: 'Essay' })];
  assert.equal(can(join(left, [line('e3', '17:00', '17:55', 'Essay · 2×25')])[0]).resize, false);
  assert.equal(can(join(left, [line('e3', '17:00', '17:55', 'Essay')])[0]).resize, true);
});

// ---------- copies: the service would change the original's line ----------

const NONE = { move: false, resize: false, days: false, text: false, remove: false };
const BUTTONS = { move: true, resize: true, days: true, text: false, remove: true };
const copies = (list) => list.map((e) => `${e.event.id}${e.copy ? ' copy' : ''}`);

test('a copy has no buttons, on whatever day it stands; the original keeps them', () => {
  const g = planned('g', 'e2', '09:15', '10:15');
  const same = planned('same', 'e2', '20:00', '21:00');
  const next = planned('next', 'e2', `${NEXT}T09:00`, `${NEXT}T10:00`);
  const here = join([same, next, g], [line('e2', '09:00', '10:00')]);
  assert.deepEqual(copies(here), ['g', 'same copy']);
  assert.deepEqual(here.map(can), [BUTTONS, NONE]);
  assert.equal('copy' in here[0], false);
  const there = join([same, next, g], [], [], NEXT); // its line is not in this day's file
  assert.deepEqual(copies(there), ['next copy']);
  assert.deepEqual(can(there[0]), NONE);
});

test('a block he moved to another day in Google is no copy', () => {
  const there = join([planned('g', 'e2', `${NEXT}T09:00`, `${NEXT}T10:00`)], [], [], NEXT);
  assert.deepEqual(copies(there), ['g']);
  assert.deepEqual(can(there[0]), BUTTONS);
  // One that is gone does not count as the original.
  assert.deepEqual(copies(join([planned('g', 'e2', `${NEXT}T09:00`, `${NEXT}T10:00`), planned('old', 'e2', '09:00', '10:00', { gone: true })], [], [], NEXT)), ['g']);
});

test('a weekly repeat is a copy on every day but the first, also when the first is not known', () => {
  const [first, later] = [DAY, '2026-12-30'].map((d) => planned(`gym_${d}`, 'e2', `${d}T17:00`, `${d}T18:00`, { repeats: true }));
  assert.deepEqual(copies(join([first, later], [line('e2', '17:00', '18:00')])), [`gym_${DAY}`]);
  assert.deepEqual(copies(join([first, later], [], [], '2026-12-30')), ['gym_2026-12-30 copy']);
  assert.deepEqual(can(join([later], [], [], '2026-12-30')[0]), NONE);
});

test('none on the day of the label: the nearest is the original, and when that is not sure, none is', () => {
  const on = (id, day, time) => planned(id, 'e2', `${day}T${time}`, `${day}T23:30`);
  const after = [on('near', NEXT, '09:00'), on('far', '2026-12-30', '09:00')];
  assert.deepEqual(copies(join(after, [], [], NEXT)), ['near']);
  assert.deepEqual(copies(join(after, [], [], '2026-12-30')), ['far copy']);
  // The day before or the day after: that depends on the line's time, which these days do not know.
  const around = [on('before', '2026-12-22', '20:00'), on('after', NEXT, '08:00')];
  assert.deepEqual(copies(join(around, [], [], '2026-12-22')), ['before copy']);
  assert.deepEqual(copies(join(around, [], [], NEXT)), ['after copy']);
});

test('two just as near: nobody can say which is the original', () => {
  const twins = [planned('a', 'e2', '09:00', '10:00'), planned('b', 'e2', '09:00', '10:00')];
  assert.deepEqual(copies(join(twins, [line('e2', '09:00', '10:00')])), ['a copy', 'b copy']);
});

test('the original stays the original while its move waits', () => {
  const events = [planned('g', 'e2', '17:00', '18:00'), planned('same', 'e2', '20:00', '21:00')];
  const blocks = [line('e2', '17:00', '18:00')];
  const later = applyWaiting(events, [move('g', '21:30', '22:30', { calendar: PLAN })], CALENDARS);
  assert.deepEqual(copies(join(later, blocks)), ['same copy', 'g']);
  const away = applyWaiting(events, [move('g', `${NEXT}T17:00`, `${NEXT}T18:00`, { calendar: PLAN })], CALENDARS);
  assert.deepEqual(copies(join(away, blocks)), ['same copy']);
  assert.deepEqual(copies(join(away, [], [], NEXT)), ['g']);
  assert.deepEqual(awayFrom({ day: DAY, blocks, events: away }).map((a) => a.to), [NEXT]);
});

test('a line set aside still says which event is its own', () => {
  const events = [planned('a', 'e2', '09:00', '10:00'), planned('b', 'e2', '20:00', '21:00')];
  assert.deepEqual(copies(join(events, [], [], DAY, [{ id: 'e2', state: 'moved', start: '20:00' }])), ['a copy', 'b']);
  assert.deepEqual(copies(join(events, [], [], DAY, [{ id: 'e2', state: 'skipped', start: '09:00' }])), ['b copy']);
});

// ---------- a skip never becomes a move by itself ----------

const skippedLine = (more) => ({ ...line('e2', '09:00', '10:00'), skipped: true, ...more });
const says = (label, what) => ({ skipped: (l) => (l === label ? what : false) });

test('a skipped line does not take a copy on another day, and the copy says that it is one', () => {
  const copy = [planned('copy', 'e2', `${NEXT}T09:00`, `${NEXT}T10:00`)];
  const now = says(`${DAY}/e2`, true);
  assert.deepEqual(pairs(joinDay({ day: DAY, blocks: [skippedLine()], events: copy, ...now })), ['- 09:00-10:00 e2']);
  assert.deepEqual(awayFrom({ day: DAY, blocks: [skippedLine()], events: copy, ...now }), []);
  assert.deepEqual(copies(joinDay({ day: NEXT, blocks: [], events: copy, ...now })), ['copy copy']);
});

test('a copy on its own day is not the block that was removed', () => {
  const copy = [planned('copy', 'e2', '20:00', '21:00')];
  const list = joinDay({ day: DAY, blocks: [skippedLine({ removed: true })], events: copy, ...says(`${DAY}/e2`, true) });
  assert.deepEqual(pairs(list), ['- 09:00-10:00 e2', 'copy 20:00-21:00 -']);
  assert.equal(list[1].copy, true);
});

test('one skipped after it ended keeps its event, which is no copy', () => {
  const list = joinDay({ day: DAY, blocks: [skippedLine()], events: [planned('g', 'e2', '09:30', '10:30')], ...says(`${DAY}/e2`, true) });
  assert.deepEqual(pairs(list), ['g 09:30-10:30 e2']);
  assert.equal(list[0].copy, undefined);
});

test('while the file of its own day is not known, an event on another day may be a copy', () => {
  const event = [planned('g', 'e2', `${NEXT}T09:00`, `${NEXT}T10:00`)];
  const on = (what) => copies(joinDay({ day: NEXT, blocks: [], events: event, ...says(`${DAY}/e2`, what) }));
  assert.deepEqual([on(null), on(false)], [['g copy'], ['g']]);
  // On its own day it is what it says.
  assert.deepEqual(copies(joinDay({ day: DAY, blocks: [], events: [planned('g', 'e2', '09:00', '10:00')], ...says(`${DAY}/e2`, null) })), ['g']);
});

test('a piece dragged away from its Pomodoro block looks like a copy, and is treated as one', () => {
  const dragged = [POMODORO[0], POMODORO[1], { ...POMODORO[2], start: at('20:00'), end: at('20:25') }];
  const list = join(dragged, [line('e3', '17:00', '17:55', 'Essay · 2×25')]);
  assert.deepEqual(copies(list), ['w1', 'w3 copy']);
  assert.deepEqual(can(list[1]), NONE);
});

// ---------- the same events for many days ----------

// Always the same "random" numbers, so that a failure can be repeated.
function numbers(seed) {
  let s = seed;
  return (n) => { s = (s * 1664525 + 1013904223) % 4294967296; return Math.floor((s / 4294967296) * n); };
}

// Four weeks with few names and times, so that much is alike: weekly copies, copies on the day, Pomodoro
// pieces, blocks that went to another day, some of them waiting, whole days, and nights.
function crowd(seed) {
  const r = numbers(seed);
  const days = Array.from({ length: 28 }, (_, n) => `2026-12-${String(n + 1).padStart(2, '0')}`);
  const h = (n) => String(n).padStart(2, '0');
  const events = [];
  const add = (start, end, more) => events.push(ev(`i${events.length}`, start, end, { title: ['Gym', 'Essay'][r(2)], gone: r(30) === 0, ...more }));
  const lines = Object.fromEntries(days.map((day) => [day, { blocks: [], setAside: [] }]));
  for (const [n, day] of days.entries()) {
    if (r(4) === 0) add(day, days[n + 1 + r(3)] ?? '2027-01-01');
    if (r(4) === 0) add(`${day}T22:00`, `${days[n + 1] ?? '2026-12-29'}T01:30`);
    for (let k = 1; k <= 4; k += 1) {
      const [hour, id, block] = [9 + r(5), `e${k}`, `${day}/e${k}`];
      const [from, to] = [`${h(hour)}:00`, `${h(hour + 1)}:00`];
      const pomodoro = r(4) === 0;
      const title = ['Gym', 'Essay'][r(2)];
      if (r(6)) {
        if (r(5)) lines[day].blocks.push({ block: { id, text: `${from}–${to} ${title}${pomodoro ? ' · 2×25' : ''}`, state: ['open', 'skipped'][r(2)] }, start: from, end: to });
        else lines[day].setAside.push({ id, start: from, state: ['skipped', 'moved', 'unplaced'][r(3)] });
      }
      if (pomodoro) {
        for (const [a, b, name] of [['00', '25', title], ['25', '30', 'Break'], ['30', '55', title]]) if (r(12)) add(`${day}T${h(hour)}:${a}`, `${day}T${h(hour)}:${b}`, { block, title: name });
        continue;
      }
      const on = r(5) ? day : days[r(28)];
      add(`${on}T${from}`, `${on}T${to}`, { block, title, ...(on !== day && r(2) ? { waits: true, soon: [`${on}/e${1 + r(4)}`] } : {}) });
      if (r(6) === 0) add(`${day}T${h(hour + r(4))}:00`, `${day}T18:00`, { block, title });
      if (r(8) === 0) for (let w = n; w < 28; w += 7) add(`${days[w]}T${from}`, `${days[w]}T${to}`, { block, title, repeats: true });
    }
  }
  return { days, events, lines };
}

test('a day is the same whether its events were just seen for other days or never', () => {
  for (let seed = 1; seed <= 15; seed += 1) {
    const { days, events, lines } = crowd(seed);
    const look = (of) => (day) => ({ list: joinDay({ day, fileEvents: [], events: of(), ...lines[day] }), away: awayFrom({ day, blocks: lines[day].blocks, events: of() }) });
    const again = days.map(look(() => [...events])); // another list each time, with the same events in it
    const alone = days.map(look(() => structuredClone(events)));
    assert.deepEqual(again, alone, `seed ${seed}`);
  }
});

test('the events are sorted once for all days, and again when one of them is another', () => {
  let reads = 0;
  const counted = (e) => Object.defineProperty({ ...e }, 'gone', { get() { reads += 1; return false; }, enumerable: true });
  const events = [planned('g', 'e2', '17:00', '18:00'), ev('a', '09:00', '10:00')].map(counted);
  assert.deepEqual(brief(join([...events])), ['09:00-10:00 a', '17:00-18:00 g']);
  const once = reads;
  assert.deepEqual(join([...events], [], [], NEXT), []);
  assert.equal(reads, once);
  // One replaced, one more, one less, another order: never what was before.
  assert.deepEqual(brief(join([events[0], ev('a', '11:00', '12:00')])), ['11:00-12:00 a', '17:00-18:00 g']);
  assert.deepEqual(brief(join([...events, ev('b', '12:00', '13:00')])), ['09:00-10:00 a', '12:00-13:00 b', '17:00-18:00 g']);
  assert.deepEqual(brief(join([events[1]])), ['09:00-10:00 a']);
  const twins = [ev('x', '09:00', '10:00'), ev('y', '09:00', '10:00')];
  assert.deepEqual(brief(join(twins)), ['09:00-10:00 x', '09:00-10:00 y']);
  assert.deepEqual(brief(join([...twins].reverse())), ['09:00-10:00 y', '09:00-10:00 x']);
  // A list that is changed itself is not taken for the one it was.
  twins.pop();
  assert.deepEqual(brief(join(twins)), ['09:00-10:00 x']);
});

// ---------- lines that are not in the day ----------

test('the event of a block he skipped after it ended does not come back', () => {
  const skipped = [{ id: 'e2', state: 'skipped', start: '09:00' }];
  const events = [planned('copy', 'e2', '20:00', '21:00'), planned('g', 'e2', '09:00', '10:00')];
  assert.deepEqual(pairs(join(events, [], [], DAY, skipped)), ['copy 20:00-21:00 -'], 'only its own event stays away');
  // While the skipped line is itself in the day, crossed out, it keeps its event.
  assert.deepEqual(pairs(join([events[1]], [line('e2', '09:00', '10:00')], [], DAY, skipped)), ['g 09:00-10:00 e2']);
});

test('an event that stands in the day is there, though its line says moved or not placed', () => {
  for (const state of ['moved', 'unplaced']) {
    const aside = [{ id: 'e2', state, start: '09:00' }];
    assert.deepEqual(pairs(join([planned('g', 'e2', '09:00', '10:00')], [], [], DAY, aside)), ['g 09:00-10:00 -']);
    assert.deepEqual(join([planned('g', 'e2', `${NEXT}T09:00`, `${NEXT}T10:00`)], [], [], DAY, aside), []);
  }
});

test('a block that comes to this day is not taken for one just like it that he skipped', () => {
  const skipped = line('e2', '17:00', '18:00', 'Gym');
  skipped.block.state = 'skipped';
  const event = { ...planned('g', 'e9', '17:00', '18:00', { title: 'Gym' }), block: `${NEXT}/e9` };
  assert.deepEqual(pairs(join([event], [skipped])), ['- 17:00-18:00 e2', 'g 17:00-18:00 -']);
});

test('an event that is gone is not shown and does not send its block away', () => {
  const gone = { calendar: PLAN, id: 'g', gone: true };
  assert.deepEqual(join([gone]), []);
  assert.deepEqual(awayFrom({ day: DAY, blocks: [line('e2', '17:00', '18:00')], events: [gone, planned('h', 'e2', `${NEXT}T05:00`, `${NEXT}T06:00`, { gone: true })] }), []);
  assert.deepEqual(applyWaiting([gone], [move('g', '11:00', '12:00', { calendar: PLAN })], CALENDARS), []);
});

// ---------- times ----------

test('over midnight', () => {
  const event = ev('Party', '22:00', `${NEXT}T01:30`);
  assert.deepEqual(onDay(event, DAY), { start: '22:00', end: '24:00', allDay: false, before: false, after: true });
  assert.deepEqual(onDay(event, NEXT), { start: '00:00', end: '01:30', allDay: false, before: true, after: false });
  assert.equal(onDay(event, '2026-12-25'), null);
  assert.equal(onDay(event, '2026-12-22'), null);
  for (const day of [DAY, NEXT]) assert.deepEqual(can(join([event], [], [], day)[0]), { move: true, resize: false, days: true, text: true, remove: true });
});

test('an end at midnight belongs to the day before', () => {
  const event = ev('Film', '22:00', `${NEXT}T00:00`);
  assert.deepEqual(onDay(event, DAY), { start: '22:00', end: '24:00', allDay: false, before: false, after: false });
  assert.equal(onDay(event, NEXT), null);
  assert.equal(can(join([event])[0]).resize, true);
});

test('an event without a length is still in its day', () => {
  assert.equal(onDay(ev('Reminder', '00:00', '00:00'), DAY).start, '00:00');
});

test('whole day', () => {
  const event = ev('Trip', NEXT, '2026-12-25');
  assert.deepEqual(onDay(event, NEXT), { start: null, end: null, allDay: true, before: false, after: false });
  assert.equal(onDay(event, DAY), null);
  assert.equal(onDay(event, '2026-12-25'), null);
  assert.deepEqual(can(join([event], [], [], NEXT)[0]), { move: false, resize: false, days: true, text: true, remove: true });
  const long = ev('Holiday', DAY, '2026-12-26');
  assert.deepEqual(onDay(long, NEXT), { start: null, end: null, allDay: true, before: true, after: true });
});

test('not his to change', () => {
  assert.deepEqual(can(join([ev('Lesson', '09:00', '10:00', { canEdit: false })])[0]), { move: false, resize: false, days: false, text: false, remove: false });
});

test('his own events can be changed in every way', () => {
  assert.deepEqual(can(join([ev('Dentist', '09:00', '10:00')])[0]), { move: true, resize: true, days: true, text: true, remove: true });
});

test('no title', () => {
  assert.equal(join([ev('x', '09:00', '10:00', { title: '' })])[0].title, '(no title)');
  assert.equal(join([ev('x', '09:00', '10:00', { title: 'a <b> %% c' })])[0].title, 'a <b> %% c');
});

test('in the order of the day: all day first, then by start, then by end', () => {
  const events = [ev('late', '20:00', '21:00'), ev('long', '09:00', '11:00'), ev('short', '09:00', '09:30'), ev('trip', DAY, NEXT)];
  assert.deepEqual(join(events, [line('e1', '10:00', '10:30')]).map((e) => e.title), ['trip', 'short', 'long', 'e1', 'late']);
});

// ---------- what waits ----------

const item = (action, more = {}) => ({ id: action.id ?? 'n1', path: 'change', action: { id: 'n1', scope: 'one', ...action }, refused: null, ...more });
const move = (event, start, end, more = {}) => item({ kind: 'move', calendar: MINE, event, start: at(start), end: at(end), ...more });
const times = (events) => events.map((e) => `${e.id} ${e.start.slice(5)} ${e.end.slice(5)}${e.waits ? ' waits' : ''}`);

test('applyWaiting moves, renames, removes and adds', () => {
  const events = [ev('a', '09:00', '10:00'), ev('b', '11:00', '12:00'), ev('c', '13:00', '14:00'), ev('d', '15:00', '16:00')];
  const before = structuredClone(events);
  const out = applyWaiting(events, [
    move('a', '09:30', '10:45'),
    item({ kind: 'edit', calendar: MINE, event: 'b', title: 'Dentist', place: '' }),
    item({ kind: 'delete', calendar: MINE, event: 'c' }),
    item({ id: '0a1b2c3d-0000-4000-8000-000000000000', kind: 'create', calendar: MINE, title: 'New', start: at('18:00'), end: at('19:00') }),
  ], CALENDARS);
  assert.deepEqual(times(out), ['a 12-23T09:30 12-23T10:45 waits', 'b 12-23T11:00 12-23T12:00 waits', 'd 12-23T15:00 12-23T16:00', '0a1b2c3d000040008000000000000000 12-23T18:00 12-23T19:00 waits']);
  assert.equal(out[1].title, 'Dentist');
  assert.equal(out[1].description, '');
  assert.deepEqual([out[3].title, out[3].calendar, out[3].canEdit, out[3].block, out[3].etag], ['New', MINE, true, null, null]);
  assert.deepEqual(events, before, 'the events on the phone stay as Google gave them');
});

test('a whole day that gets a time, and the other way round', () => {
  const [timed, whole] = applyWaiting([ev('a', DAY, NEXT), ev('b', '09:00', '10:00')], [move('a', '11:00', '12:00'), move('b', NEXT, '2026-12-25')], CALENDARS);
  assert.deepEqual([timed.start, timed.end], [at('11:00'), at('12:00')]);
  assert.deepEqual([whole.start, whole.end], [NEXT, '2026-12-25']);
});

test('waiting changes of one event are done in their order', () => {
  const add = item({ id: 'ab-cd', kind: 'create', calendar: MINE, title: 'New', start: at('18:00'), end: at('19:00') });
  assert.deepEqual(times(applyWaiting([], [add, move('abcd', '18:30', '19:30'), move('abcd', '20:00', '21:00')], CALENDARS)), ['abcd 12-23T20:00 12-23T21:00 waits']);
});

test('an event that was made, but whose answer was lost, is not there twice', () => {
  const add = item({ id: 'ab-cd', kind: 'create', calendar: MINE, title: 'New', start: at('18:00'), end: at('19:00') });
  assert.deepEqual(times(applyWaiting([ev('abcd', '18:00', '19:00')], [add], CALENDARS)), ['abcd 12-23T18:00 12-23T19:00 waits']);
});

test('a Pomodoro block moves whole, whichever piece is named; sent twice it is the same', () => {
  const act = move('w3', `${NEXT}T22:20`, `${NEXT}T23:15`, { calendar: 'schedule' });
  const once = applyWaiting([...POMODORO, ev('a', '09:00', '10:00')], [act], CALENDARS);
  assert.deepEqual(times(once), ['w1 12-24T22:20 12-24T22:45 waits', 'w2 12-24T22:45 12-24T22:50 waits', 'w3 12-24T22:50 12-24T23:15 waits', 'a 12-23T09:00 12-23T10:00']);
  assert.deepEqual(times(applyWaiting(once, [act], CALENDARS)), times(once));
  assert.equal(once[0].block, `${DAY}/e3`, 'its label stays until Google answers');
});

test('a Pomodoro block is renamed without its pauses, and removed whole', () => {
  const edit = item({ kind: 'edit', calendar: PLAN, event: 'w1', title: 'Letter' });
  assert.deepEqual(applyWaiting(POMODORO, [edit], CALENDARS).map((e) => e.title), ['Letter', 'Break', 'Letter']);
  assert.deepEqual(applyWaiting(POMODORO, [item({ kind: 'delete', calendar: PLAN, event: 'w1' })], CALENDARS), []);
});

test('a waiting change of one of two copies leaves the other', () => {
  const copies = [planned('g', 'e2', '09:00', '10:00'), planned('copy', 'e2', '20:00', '21:00')];
  assert.deepEqual(times(applyWaiting(copies, [item({ kind: 'delete', calendar: PLAN, event: 'copy' })], CALENDARS)), ['g 12-23T09:00 12-23T10:00']);
  assert.deepEqual(times(applyWaiting(copies, [move('copy', '19:00', '20:30', { calendar: PLAN })], CALENDARS)), ['g 12-23T09:00 12-23T10:00', 'copy 12-23T19:00 12-23T20:30 waits']);
});

test('a block on its way to tomorrow stands there once, also when it is moved again', () => {
  const first = move('g', `${NEXT}T05:00`, `${NEXT}T06:00`, { calendar: PLAN, id: 'c1a2-b3ff' });
  const second = move('g', `${NEXT}T08:00`, `${NEXT}T09:00`, { calendar: PLAN, id: 'd4d4-d4d4' });
  const third = move('g', '2026-12-25T08:00', '2026-12-25T09:00', { calendar: PLAN, id: 'e5e5-e5e5' });
  const tomorrow = [line('cc1a2b3', '05:00', '06:00', 'Gym')]; // the file knows the first move already
  const events = [planned('g', 'e2', '17:00', '18:00', { title: 'Gym' })];
  assert.deepEqual(pairs(join(applyWaiting(events, [first, second], CALENDARS), tomorrow, [], NEXT)), ['g 08:00-09:00 cc1a2b3']);
  const further = applyWaiting(events, [first, second, third], CALENDARS);
  assert.deepEqual(join(further, tomorrow, [], NEXT), []);
  assert.deepEqual(awayFrom({ day: NEXT, blocks: tomorrow, events: further }).map((a) => a.to), ['2026-12-25']);
  assert.deepEqual(awayFrom({ day: DAY, blocks: [line('e2', '17:00', '18:00')], events: further }).map((a) => a.to), ['2026-12-25']);
});

test('the nights the clock changes: the clock counts, not the hours that passed', () => {
  // [the day before, the day of the change]: forward in March, back in October.
  for (const [before, day] of [['2027-03-27', '2027-03-28'], ['2026-10-24', '2026-10-25']]) {
    const block = [['w1', '17:00', '17:25', 'Essay'], ['w2', '17:25', '17:30', 'Break'], ['w3', '17:30', '17:55', 'Essay']]
      .map(([id, start, end, title]) => ev(id, `${before}T${start}`, `${before}T${end}`, { calendar: PLAN, block: `${before}/e3`, title }));
    const out = applyWaiting(block, [move('w1', `${day}T18:00`, `${day}T18:55`, { calendar: PLAN })], CALENDARS);
    assert.deepEqual(join(out, [], [], day).map((e) => [e.start, e.end, e.pieces]), [['18:00', '18:55', 3]], day);

    const party = ev('Party', `${before}T22:00`, `${day}T05:00`);
    assert.deepEqual([onDay(party, before).end, onDay(party, day).start, onDay(party, day).end], ['24:00', '00:00', '05:00'], day);
    const [later] = applyWaiting([party], [move('Party', `${before}T23:00`, `${day}T06:00`)], CALENDARS);
    assert.deepEqual([later.start, later.end], [`${before}T23:00`, `${day}T06:00`]);
  }
});

test('without the calendars, an action that names its own calendar still counts', () => {
  assert.equal(applyWaiting([ev('a', '09:00', '10:00')], [move('a', '11:00', '12:00')])[0].start, at('11:00'));
});

test("scope 'all' touches the whole series and nothing else", () => {
  const series = [
    ev('maths_20261223T070000Z', '09:00', '09:45', { repeats: true }),
    ev('maths_20261230T070000Z', '2026-12-30T09:00', '2026-12-30T09:45', { repeats: true }),
    // Google gives imported events an id that begins with a line; they are no series.
    ev('_one', '12:00', '13:00'), ev('_two', '14:00', '15:00'),
  ];
  assert.deepEqual(times(applyWaiting(series, [move(series[0].id, '10:00', '11:00', { scope: 'all' })], CALENDARS)), [
    'maths_20261223T070000Z 12-23T10:00 12-23T11:00 waits', 'maths_20261230T070000Z 12-30T10:00 12-30T11:00 waits',
    '_one 12-23T12:00 12-23T13:00', '_two 12-23T14:00 12-23T15:00',
  ]);
  assert.equal(applyWaiting(series, [move('_one', '16:00', '17:00', { scope: 'all' })], CALENDARS)[3].start, at('14:00'));
  assert.equal(applyWaiting(series, [move(series[0].id, '10:00', '11:00')], CALENDARS)[1].waits, undefined);
});

test('the same id in another calendar is another event', () => {
  const events = [ev('a', '09:00', '10:00'), ev('a', '09:00', '10:00', { calendar: PLAN })];
  assert.deepEqual(applyWaiting(events, [move('a', '11:00', '12:00', { calendar: 'schedule' })], CALENDARS).map((e) => !!e.waits), [false, true]);
});

test('a refused item, a goal and an event that is not here change nothing', () => {
  const events = [ev('a', '09:00', '10:00')];
  const items = [move('a', '11:00', '12:00', {}), move('b', '11:00', '12:00'), { id: 'n2', path: 'task', action: { id: 'a', done: true }, refused: null }];
  items[0].refused = { ok: false, kind: 'gone' };
  assert.deepEqual(applyWaiting(events, items, CALENDARS), events);
});

test('an undo takes back what still waits, and leaves alone what it does not know', () => {
  const events = [ev('a', '09:00', '10:00')];
  const undo = (id, of) => ({ id, path: 'undo', action: { id, of }, refused: null });
  const change = move('a', '11:00', '12:00');
  assert.deepEqual(applyWaiting(events, [change, undo('u1', 'n1')], CALENDARS), events);
  assert.deepEqual(applyWaiting(events, [undo('u1', 'gone-by-now')], CALENDARS), events);
  assert.equal(applyWaiting(events, [change, { ...undo('u1', 'n1'), refused: { kind: 'changed' } }], CALENDARS)[0].start, at('11:00'));
});

// ---------- reading ----------

test('mergeRead: whole calendars are replaced, changes replace, what is gone leaves', () => {
  const cal = (id) => ({ id, canEdit: true });
  const e = (calendar, id, title = id) => ev(id, '09:00', '10:00', { calendar, title });
  const old = { events: [e('A', '1'), e('A', '2'), e('B', '1'), e('B', '2'), e('B', '3'), e('C', '1'), e('D', '1')], sync: { A: 'a1', B: 'b1', C: 'c1', D: 'd1' } };
  const out = mergeRead(old, {
    calendars: ['A', 'B', 'C'].map(cal), events: [e('A', '9'), e('B', '2', 'new name'), e('B', '4')], gone: [{ calendar: 'B', id: '1' }],
    full: ['A'], failed: ['C'], sync: { B: 'b2' },
  });
  // C could not be read and stays; D is no longer among his calendars.
  assert.deepEqual(out.events.map((x) => `${x.calendar}${x.id} ${x.title}`).sort(), ['A9 9', 'B2 new name', 'B3 3', 'B4 4', 'C1 1']);
  assert.deepEqual(out.sync, { B: 'b2', C: 'c1' });
});

test('mainCalendar', () => {
  const list = [{ id: 'x@group.calendar.google.com', canEdit: true }, { id: 'school@example.com', canEdit: false }, { id: 'other@example.com', canEdit: true }, { id: MINE, canEdit: true }];
  assert.equal(mainCalendar(list, MINE), MINE);
  assert.equal(mainCalendar(list, 'nobody@example.com'), 'other@example.com');
  assert.equal(mainCalendar(list.slice(0, 2), MINE), null);
});

// ---------- text ----------

test('plainText reads what Google writes as HTML, and leaves other text alone', () => {
  assert.equal(plainText('a<br>b &amp; c'), 'a\nb & c');
  assert.equal(plainText('x < y'), 'x < y');
  assert.equal(plainText('<b>x</b> & y'), 'x & y');
  assert.equal(plainText('<b> is a tag, &amp; is not'), '<b> is a tag, &amp; is not');
  assert.equal(plainText('Bring:<ul><li>pen</li><li>paper</li></ul>and <a href="https://example.com/">this</a>'), 'Bring:\npen\npaper\nand this');
  assert.equal(plainText('<p>one</p><p>two</p>'), 'one\ntwo');
  assert.equal(plainText('<span>&lt;b&gt; &amp;lt; &quot;it&#39;s&quot;&nbsp;</span>'), '<b> &lt; "it\'s"');
  assert.equal(plainText('two\nlines\n\n<i>and</i>'), 'two\nlines\n\nand');
  assert.equal(plainText(''), '');
  assert.equal(plainText('9&#8211;10 &#x27;<b>x</b>&#X41; &#0; &#9999999999;'), "9–10 'xA &#0; &#9999999999;");
  assert.equal(plainText('a<br class="x">b &AMP; c'), 'a\nb & c');
  assert.equal(plainText('if a<b then <i>c</i>'), 'if a<b then c');
  assert.equal(plainText('a<b and c>d <i>x</i> <me@example.com>'), 'a<b and c>d x <me@example.com>');
  assert.equal(plainText('<a href="https://example.com/?q=a>b" target=_blank>this</a>'), 'this');
});

// ---------- a move that Google has answered, and a file from before it ----------

test('a line whose event got another day\'s label has left, until the file is read again', () => {
  const planned = { id: 'climb', calendar: 'plan', title: 'Climbing', start: '2026-12-23T18:00', end: '2026-12-23T19:00', block: '2026-12-23/e2' };
  const had = labelled('2026-12-23', [planned, { ...planned, id: 'x', block: null }, { ...planned, id: 'y', block: '2026-12-22/e2' }]);
  assert.deepEqual([...had.keys()], ['e2']);
  const left = (events) => leftDay({ day: '2026-12-23', had, events });
  assert.deepEqual(left([planned]), []);
  const moved = { ...planned, start: '2026-12-24T10:00', end: '2026-12-24T11:00', block: '2026-12-24/cabc123' };
  assert.deepEqual(left([moved]), [{ id: 'e2', to: '2026-12-24', at: '10:00' }]);
  // Still on its way: the label is the old one, and awayFrom() tells of it.
  assert.deepEqual(left([{ ...moved, block: planned.block }]), []);
  // A copy went, the block itself did not.
  assert.deepEqual(left([moved, { ...planned, id: 'copy' }]), []);
  // Not there at all: then the file is right.
  assert.deepEqual(left([]), []);
});

test('a Pomodoro block that left stands where its first piece does', () => {
  const piece = (id, title, start, end) => ({ id, calendar: 'plan', title, start: `2026-12-23T${start}`, end: `2026-12-23T${end}`, block: '2026-12-23/e3' });
  const pieces = [piece('a', 'Essay', '19:00', '19:25'), piece('b', 'Break', '19:25', '19:30'), piece('c', 'Essay', '19:30', '19:55')];
  const had = labelled('2026-12-23', pieces);
  const gone = pieces.map((e) => ({ ...e, start: e.start.replace('-23T', '-25T'), end: e.end.replace('-23T', '-25T'), block: '2026-12-25/c1' }));
  assert.deepEqual(leftDay({ day: '2026-12-23', had, events: gone.reverse() }), [{ id: 'e3', to: '2026-12-25', at: '19:00' }]);
});

// ---------- the rest of the day that waits with a change ----------

const NUMBER = '0a1b2c3d-0000-4000-8000-000000000000';
const REST = { blocks: [], out: [], back: [], fill: [] };
const withRest = (rest, more = {}) => item({ id: NUMBER, kind: 'move', calendar: MINE, event: 'a', start: at('09:30'), end: at('10:30'), rest: { ...REST, ...rest }, ...more });
const named = (event, block) => ({ event, etag: 'x', block: `${DAY}/${block}` });

test('a change is shown with its rest: blocks moved whole, taken out, brought back and filled in', () => {
  const events = [ev('a', '09:00', '10:00'), planned('g', 'e2', '10:00', '11:00'), planned('t', 'e4', '12:00', '13:00'), ...POMODORO];
  const back = [{ block: `${DAY}/e5`, title: 'Letter · 2×25', start: at('14:00'), end: at('14:55') }, { block: `${DAY}/e6`, title: 'Walk', start: at('15:00'), end: at('15:30') }];
  const act = withRest({ blocks: [{ ...named('g', 'e2'), start: at('10:45'), end: at('11:45') }, { ...named('w1', 'e3'), start: at('21:00'), end: at('21:55') }], out: [named('t', 'e4')], back, fill: [{ title: 'Extra reading', start: at('16:00'), end: at('16:30') }] });
  const out = applyWaiting(events, [act], CALENDARS);
  const own = NUMBER.replaceAll('-', '');
  // The numbers are those that the service gives its events, so its answer takes their place.
  assert.deepEqual(times(out), [
    'a 12-23T09:30 12-23T10:30 waits', 'g 12-23T10:45 12-23T11:45 waits', 'w1 12-23T21:00 12-23T21:25 waits', 'w2 12-23T21:25 12-23T21:30 waits', 'w3 12-23T21:30 12-23T21:55 waits',
    `${own}r4p1 12-23T14:00 12-23T14:25 waits`, `${own}r4p2 12-23T14:25 12-23T14:30 waits`, `${own}r4p3 12-23T14:30 12-23T14:55 waits`,
    `${own}r5p1 12-23T15:00 12-23T15:30 waits`, `${own}r6p1 12-23T16:00 12-23T16:30 waits`,
  ]);
  assert.deepEqual(out.slice(5).map((e) => [e.title, e.calendar, e.block]), [
    ['Letter', PLAN, `${DAY}/e5`], ['Break', PLAN, `${DAY}/e5`], ['Letter', PLAN, `${DAY}/e5`], ['Walk', PLAN, `${DAY}/e6`], ['Extra reading', PLAN, `${DAY}/f0a1b2c1`],
  ]);
  // Made already, and only the answer was lost.
  assert.deepEqual(times(applyWaiting(out, [act], CALENDARS)), times(out));
});

test('a repair is only the rest, and an undo of it takes it all back', () => {
  const events = [planned('g', 'e2', '10:00', '11:00'), planned('t', 'e4', '12:00', '13:00')];
  const act = item({ id: NUMBER, kind: 'repair', calendar: 'schedule', rest: { ...REST, blocks: [{ ...named('g', 'e2'), start: `${NEXT}T00:15`, end: `${NEXT}T01:15` }], out: [named('t', 'e4')] } });
  const [late, ...others] = applyWaiting(events, [act], CALENDARS);
  assert.deepEqual([late.start, late.block, late.soon, others], [`${NEXT}T00:15`, `${DAY}/e2`, undefined, []], 'at night it is still that day\'s block');
  assert.deepEqual(applyWaiting(events, [act, { id: 'u', path: 'undo', action: { id: 'u', of: NUMBER }, refused: null }], CALENDARS), events);
  assert.deepEqual(applyWaiting(events, [act], []), events, 'nobody knows yet which calendar is the plan\'s');
});

test('a Done is shown with its real end', () => {
  const done = (event, ended) => item({ id: NUMBER, kind: 'done', calendar: 'schedule', event, ended: at(ended) });
  assert.deepEqual(times(applyWaiting([planned('g', 'e2', '19:30', '20:00')], [done('g', '20:25')], CALENDARS)), ['g 12-23T19:30 12-23T20:25 waits']);
  // A Pomodoro block is cut again: what has not begun goes, and the running piece ends now; a longer one gets new pieces.
  const [first] = POMODORO;
  const early = applyWaiting(POMODORO, [done('w3', '17:28')], CALENDARS);
  assert.deepEqual(early.map((e) => [e.id, e.title, e.end.slice(11)]), [['w1', first.title, '17:28']]);
  const late = applyWaiting(POMODORO, [done('w1', '18:25')], CALENDARS);
  assert.deepEqual(late.map((e) => [e.id, e.title, e.start.slice(11), e.end.slice(11)]).slice(3), [
    [`${NUMBER.replaceAll('-', '')}p4`, 'Break', '17:55', '18:00'], [`${NUMBER.replaceAll('-', '')}p5`, first.title, '18:00', '18:25'],
  ]);
  assert.ok(late.every((e) => e.block === first.block && e.waits));
  assert.deepEqual(applyWaiting(POMODORO, [done('w1', '17:00')], CALENDARS), POMODORO, 'before it began: the service says no');
});
