import test from 'node:test';
import assert from 'node:assert/strict';
import { joinDay } from '../lib/events.mjs';
import { addDays, isNightAfter, parseDay } from '../lib/schedule.mjs';
import { restOf, breaksOf } from '../lib/rest.mjs';

const DAY = '2026-12-24'; // a Thursday
const NEXT = '2026-12-25';
const PLAN = 'plan@group.calendar.google.com';
const MINE = 'someone@example.com';

const at = (t, day = DAY) => (t.length > 5 ? t : `${t === '24:00' ? addDays(day, 1) : day}T${t === '24:00' ? '00:00' : t}`);
const ev = (id, start, end, more = {}) => ({
  calendar: MINE, id, etag: `"${id}"`, title: id, start: at(start), end: at(end), description: '', place: '',
  block: null, repeats: false, guests: 0, gone: false, canEdit: true, ...more,
});
const lesson = (title, start, end) => ev(title, start, end);

/**
 * A day from its lines. Each line that is open or ticked has its event at the line's times, a Pomodoro
 * block one with a pause. `moved`: { line id: { ...what is different about its event } | null }, null for no event.
 * `tomorrow`: the lines of the next day; `nextWake`: when he is up then.
 */
function world(lines, { header = [], events = [], moved = {}, day = DAY, tomorrow = [], nextWake } = {}) {
  const next = addDays(day, 1);
  const [parsed, after] = [[day, header, lines], [next, [], tomorrow]].map(([d, h, l]) => parseDay(['---', `date: ${d}`, ...h, '---', ...l, ''].join('\n')));
  const all = [...eventsOf(parsed, day, moved), ...eventsOf(after, next, {}), ...events];
  return { date: day, today: DAY, now: '12:50', parsed, entries: entriesOf(parsed, day, all), night: entriesOf(after, next, all), nextWake, schedule: PLAN, fill: false };
}

function eventsOf(parsed, day, moved) {
  return parsed.items.flatMap((i) => {
    if (!i.start || moved[i.id] === null || ['unplaced', 'moved', 'skipped'].includes(i.state)) return [];
    const title = i.text.replace(/^\S+ /, '');
    const more = { calendar: PLAN, block: `${day}/${i.id}`, title: title.replace(/ · \d+×25$/, '') };
    const date = isNightAfter(i.start, parsed.wake, i) ? addDays(day, 1) : day;
    const start = at(i.start, date);
    const end = at(i.end, i.end < i.start ? addDays(date, 1) : date);
    const [a, b] = [start, end].map((t) => ({ ...more, ...moved[i.id], start: moved[i.id]?.start ?? t, end: moved[i.id]?.end ?? t }));
    const whole = { ...ev(day === DAY ? `g-${i.id}` : `n-${i.id}`, a.start, b.end), ...a, end: b.end };
    if (!/×25$/.test(title)) return [whole];
    const cut = (m) => new Date(Date.parse(`${whole.start}Z`) + m * 60000).toISOString().slice(0, 16);
    return [{ ...whole, end: cut(25) }, { ...whole, id: `${whole.id}b`, title: 'Break', start: cut(25), end: cut(30) }, { ...whole, id: `${whole.id}c`, start: cut(30) }];
  });
}

function entriesOf(parsed, day, events) {
  const blocks = parsed.items.filter((i) => i.section !== 'goals' && !['unplaced', 'moved'].includes(i.state))
    .map((block) => ({ block, start: block.start, end: block.end, skipped: block.state === 'skipped' }));
  const setAside = parsed.items.filter((i) => ['unplaced', 'moved'].includes(i.state)).map(({ id, state, start }) => ({ id, state, start }));
  return joinDay({ day, blocks, fileEvents: [], events, setAside, skipped: () => false });
}

const EVENING = [
  '- [ ] 21:55–22:00 Meditation %%id:e20 routine:meditation%%',
  '- [ ] 22:00–22:30 Reading: The Book %%id:e21 routine:reading%%',
  '- [ ] 22:30–22:40 Journaling %%id:e22 routine:journaling%%',
];
const gym = (times = '18:00–19:30', more = '') => `- [ ] ${times} Gym – Legs %%id:e1 routine:gym split:Legs${more}%%`;
const movedGym = { own: 'e1', was: { start: '16:00', end: '17:30' } };
const block = (id, start, end) => ({ event: `g-${id}`, etag: `"g-${id}"`, block: `${DAY}/${id}`, start: at(start), end: at(end) });
const none = { blocks: [], out: [], back: [], fill: [] };

// ---------- a whole day ----------

test('he moves the gym: what is in its way goes, with its event and its label', () => {
  const w = world([gym(), '- [ ] 18:00–19:00 Essay %%id:e2 routine:essay%%', ...EVENING]);
  assert.deepEqual(restOf({ ...w, ...movedGym }), { ...none, blocks: [block('e2', '16:00', '17:00')] });
});

test('a Pomodoro block is one block: its first event speaks for it, and it keeps its length', () => {
  const w = world([gym(), '- [ ] 18:00–19:00 Essay · 2×25 %%id:e2 goal:"Write"%%', ...EVENING]);
  assert.equal(w.entries.find((e) => e.block?.id === 'e2').pieces, 3);
  assert.deepEqual(restOf({ ...w, ...movedGym }), { ...none, blocks: [block('e2', '16:00', '17:00')] });
});

test('null when nothing else changes, for a day without a file, and for a day that has passed', () => {
  const lines = [gym(), '- [ ] 14:00–15:00 Essay %%id:e2 routine:essay%%', ...EVENING];
  assert.equal(restOf({ ...world(lines), ...movedGym }), null);
  const inTheWay = world([gym(), '- [ ] 18:00–19:00 Essay %%id:e2 routine:essay%%']);
  assert.equal(restOf({ ...inTheWay, ...movedGym, parsed: null }), null);
  assert.equal(restOf({ ...inTheWay, ...movedGym, today: NEXT }), null);
  assert.notEqual(restOf({ ...inTheWay, ...movedGym }), null);
});

// ---------- what can move ----------

const ESSAY = (more = '', mark = ' ') => `- [${mark}] 18:00–19:00 Essay %%id:e2 routine:essay${more}%%`;
const stays = (name, line, how = {}, change = {}) => test(`it stays: ${name}`, () => {
  const w = world([gym(), line, ...EVENING], how);
  assert.equal(restOf({ ...w, ...movedGym, ...change }), null);
  assert.deepEqual(breaksOf({ ...w, ...movedGym, ...change }).filter((b) => b.startsWith('on top')).length, 1);
});
stays('an event he asked for', '- [ ] 18:00–19:00 Essay %%id:e2 fixed:yes%%');
stays('a line with neither routine nor goal', '- [ ] 18:00–19:00 Essay %%id:e2%%');
stays('an evening routine', '- [ ] 18:00–19:00 Essay %%id:e2 routine:essay evening:yes%%');
stays('an evening routine of an old file', '- [ ] 18:00–19:00 Meditation %%id:e2 routine:meditation%%');
stays('one that is done', ESSAY('', 'x'));
stays('one that has begun', ESSAY(), {}, { now: '18:10' });
stays('one without an etag', ESSAY(), { moved: { e2: { etag: null } } });
stays('one without an event', ESSAY(), { moved: { e2: null } });
stays('one he may not change', ESSAY(), { moved: { e2: { canEdit: false } } });
stays('one that repeats', ESSAY(), { moved: { e2: { repeats: true } } });
stays('one in another calendar', ESSAY(), { moved: { e2: { calendar: MINE } } });
stays('everything, when nobody says which calendar is the plan\'s', ESSAY(), {}, { schedule: undefined });
stays('one that goes on after midnight', '- [ ] 18:00–19:00 Essay %%id:e2 routine:essay%%', { moved: { e2: { end: `${NEXT}T06:00` } } });
stays('one whose line has no time', '- [ ] Essay %%id:e2 routine:essay%%', { events: [ev('g-e2', '18:00', '19:00', { calendar: PLAN, block: `${DAY}/e2`, title: 'Essay' })] });
stays('an event of the planner whose line cannot be read', '- [ ] 18:00–19:00 Essay %id:e2 routine:essay%', { events: [ev('g-e2', '18:00', '19:00', { calendar: PLAN, block: `${DAY}/e2`, title: 'Essay' })] });
stays('what he made in Google', '', { events: [ev('Film', '18:00', '19:00')] });

test('an entry in two pieces that is not a Pomodoro block stays, both pieces', () => {
  const piece = (id, start, end) => ev(id, start, end, { calendar: PLAN, block: `${DAY}/e2`, title: 'Essay' });
  const w = world([gym(), ESSAY(), ...EVENING], { moved: { e2: null }, events: [piece('p1', '18:00', '18:30'), piece('p2', '20:00', '20:30')] });
  assert.equal(restOf({ ...w, ...movedGym }), null);
});

test('two lines with one id: neither moves', () => {
  const w = world([gym(), ESSAY(), '- [ ] 14:00–14:30 Walk %%id:e2 routine:walk%%', ...EVENING], { moved: { e2: null }, events: [ev('g-e2', '18:00', '19:00', { calendar: PLAN, block: `${DAY}/e2`, title: 'Essay' })] });
  assert.equal(restOf({ ...w, ...movedGym }), null);
});

test('an all-day event is not in the way', () => {
  const w = world([gym(), ESSAY(), ...EVENING], { events: [ev('Holiday', DAY, NEXT)] });
  assert.deepEqual(restOf({ ...w, ...movedGym }).blocks, [block('e2', '16:00', '17:00')]);
});

test('a planned block he moved before gives way too, whether the file says asked: or still fixed:', () => {
  for (const more of [' asked:18:00', ' fixed:yes']) assert.deepEqual(restOf({ ...world([gym(), ESSAY(more), ...EVENING]), ...movedGym }).blocks, [block('e2', '16:00', '17:00')]);
});

// ---------- what an old file does not say ----------

test('a computer for every goal that is not reading', () => {
  const day = (line) => restOf({ ...world([gym('18:00–19:30'), line, '- [ ] 12:55–17:55 Trip %%id:e9 fixed:yes%%', ...EVENING]), own: 'e1' });
  assert.deepEqual(day('- [ ] 18:30–20:00 Code %%id:e2 goal:"Learn"%%').out, [{ event: 'g-e2', etag: '"g-e2"', block: `${DAY}/e2` }]);
  assert.deepEqual(day('- [ ] 18:30–20:00 Reading: The Book %%id:e2 goal:"Reading – The Book" pr:3%%').blocks, [block('e2', '19:45', '21:15')]);
  assert.deepEqual(day('- [ ] 18:30–20:00 Walk %%id:e2 routine:walk%%').blocks, [block('e2', '19:45', '21:15')]);
  assert.equal(day('- [ ] 18:30–20:00 Walk %%id:e2 routine:walk pc:yes%%').out.length, 1);
});

test('a run is a run, dinner is dinner, and training rests after a bar night', () => {
  const dinner = (time) => `- [ ] ${time} Dinner %%id:e1 routine:meal-prep%%`;
  const run = '- [ ] 19:00–19:45 Easy run 30 min %%id:e2 routine:running-cardio%%';
  const change = { own: 'e1', was: { start: '16:00', end: '16:30' } };
  assert.deepEqual(restOf({ ...world([dinner('18:00–18:30'), run, ...EVENING]), ...change }).blocks, [block('e2', '20:00', '20:45')]);
  assert.equal(restOf({ ...world([dinner('18:00–18:30'), run.replace('Easy run', 'Bike'), ...EVENING]), ...change }), null);
  assert.deepEqual(breaksOf({ ...world([dinner('18:00–18:30').replace('e1', 'e3'), run.replace('e2', 'e1'), ...EVENING], { header: ['late_night: bar', 'wake: 11:00'] }), ...change }), ['30 minutes after dinner', 'after a bar night']);
});

test('cooking is no meal: after an early Done it comes as far forward as it can', () => {
  const day = (title) => restOf({ ...world(['- [x] 13:00–13:30 Essay %%id:e1 routine:essay len:120%%', `- [ ] 15:00–15:30 ${title} %%id:e2 routine:meal-prep%%`, ...EVENING]), now: '13:30', next: '13:30', ended: 'e1' }).blocks;
  assert.deepEqual(day('Meal prep: soup'), [block('e2', '13:30', '14:00')]);
  assert.deepEqual(day('Lunch'), [block('e2', '14:30', '15:00')]);
});

// ---------- school ----------

const LESSONS = [lesson('Maths', '08:30', '09:40'), lesson('Physics', '10:00', '11:10'), lesson('Music', '11:50', '13:00')];
const SCHOOL = ['- [ ] 11:15–11:45 Lunch %%id:e3 routine:meal-prep%%', '- [ ] 15:00–16:00 Essay %%id:e2 routine:essay%%', '- [ ] 14:00–15:30 Gym – Legs %%id:e1 routine:gym%%', ...EVENING];

test('nothing goes before he is home: the header says when, else half an hour after the last event', () => {
  const change = { own: 'e1', was: { start: '12:00', end: '13:30' }, now: '07:00' };
  const essay = (how) => restOf({ ...world(SCHOOL, how), ...change, ...how.change }).blocks[0]?.start.slice(11);
  assert.equal(essay({ events: LESSONS }), '15:45');
  // With room before the gym only the hour that he is home decides.
  const early = SCHOOL.map((l) => l.replace('14:00–15:30', '15:00–21:30'));
  const first = (how) => restOf({ ...world(early, how), ...change }).blocks[0]?.start.slice(11);
  assert.equal(first({ events: LESSONS }), '13:45');
  assert.equal(first({ events: LESSONS, header: ['home: 14:00'] }), '14:00');
  assert.equal(first({ events: [...LESSONS.slice(0, 1), lesson('Music', '11:50', '12:10')] }), '12:30', 'one lesson is no school day');
  // An hour fits before the gym only when he may start before he is home.
  const tight = (header) => restOf({ ...world(SCHOOL.map((l) => l.replace('14:00–15:30', '14:15–21:30')), { events: LESSONS, header }), ...change });
  assert.equal(tight([]).out.length, 1);
  assert.equal(tight(['until: 23:00']).blocks[0].start, `${DAY}T13:15`, 'a new file without home: is a day without school');
  assert.equal(tight(['until: 23:00', 'home: 13:30']).out.length, 1);
});

test('a trip in the afternoon does not say when school ends', () => {
  const lines = ['- [ ] 14:30–16:00 Gym %%id:e1 routine:gym%%', '- [ ] 14:30–15:30 Essay %%id:e2 routine:essay%%', ...EVENING];
  const w = world(lines, { events: [...LESSONS.slice(0, 2), lesson('Trip', '16:45', '22:50')] });
  assert.deepEqual(restOf({ ...w, now: '11:15', own: 'e1', was: { start: '18:00', end: '19:30' } }), { ...none, blocks: [block('e2', '13:15', '14:15')] });
});

test('his lunch at school is left alone, also when a lesson lies on it now', () => {
  const w = world(SCHOOL, { events: [...LESSONS, lesson('Mentor', '11:20', '11:40')] });
  const moved = ({ blocks, out }) => [...blocks, ...out].map((b) => b.block);
  assert.deepEqual(moved(restOf({ ...w, now: '07:00' })), [`${DAY}/e2`]);
  const walk = world(SCHOOL.map((l) => l.replace('Lunch', 'Walk').replace('meal-prep', 'walk')), { events: w.entries.filter((e) => e.event?.calendar === MINE).map((e) => e.event) });
  assert.deepEqual(moved(restOf({ ...walk, now: '07:00' })).sort(), [`${DAY}/e2`, `${DAY}/e3`], 'anything but a meal gives way');
});

// ---------- begun, and Done ----------

const DINNER = (end, more = '') => `- [x] 19:30–20:00 Dinner %%id:e1 routine:meal-prep${more}%%|${end}`;
function afterDone(end, lines, change = {}) {
  const [first] = DINNER(end).split('|');
  const w = world([first, ...lines, ...EVENING], { moved: { e1: { end: `${DAY}T${end}` } } });
  return restOf({ ...w, now: end, next: end, ended: 'e1', ...change });
}

test('a late Done: the block right after it has not begun, and starts now', () => {
  const math = '- [ ] 20:15–20:45 Sums %%id:e2 routine:sums%%';
  assert.deepEqual(afterDone('20:25', [math]).blocks, [block('e2', '20:25', '20:55')]);
  assert.equal(afterDone('20:25', [math], { ended: null, next: null }), null, 'without a Done it has begun');
});

/** Cooking planned 14:00–15:00 and ended at `end`, with `lines` behind it. */
const afterCooking = (end, lines, events = []) => restOf({
  ...world(['- [x] 14:00–15:00 Meal prep: soup %%id:e1 routine:meal-prep%%', ...lines, ...EVENING], { events, moved: { e1: { end: `${DAY}T${end}` } } }), now: end, next: end, ended: 'e1',
});
const SOUP = '- [ ] 15:00–15:30 Dinner %%id:e2 routine:meal-prep%%';
const WALK = '- [ ] 15:30–15:50 Walk %%id:e3 routine:walk%%';

test('cooking ran past the whole of dinner: he has not eaten, so dinner starts now', () => {
  assert.deepEqual(afterCooking('15:40', [SOUP, '- [ ] 16:45–17:30 Gym %%id:e4 routine:gym%%']), { ...none, blocks: [block('e2', '15:40', '16:10')] });
});

test('all that was planned while he was still busy has not begun, in the same order', () => {
  assert.deepEqual(afterCooking('16:00', [SOUP, WALK]).blocks, [block('e2', '16:00', '16:30'), block('e3', '16:45', '17:05')]);
  // Ticked and skipped ones are passed over.
  assert.deepEqual(afterCooking('16:00', [SOUP.replace('[ ]', '[x]'), WALK]).blocks, [block('e3', '16:00', '16:20')]);
  assert.deepEqual(afterCooking('16:00', [SOUP.replace('[ ]', '[-]'), WALK]).blocks, [block('e3', '16:00', '16:20')]);
});

test('an event in between ends the row: what came after it had its time', () => {
  const [call, asked] = [ev('Call', '15:30', '15:40'), '- [ ] 15:30–15:40 Call %%id:e5 fixed:yes%%'];
  const walk = WALK.replace('15:30–15:50', '15:40–15:55');
  assert.deepEqual(afterCooking('16:00', [SOUP, walk], [call]).blocks, [block('e2', '16:00', '16:30')]);
  assert.deepEqual(afterCooking('16:00', [SOUP, asked, walk]).blocks, [block('e2', '16:00', '16:30')]);
  assert.equal(afterCooking('16:00', [walk], [call]), null);
});

test('a call at the end of the block that was over before its planned end does not end the row', () => {
  const day = (start, end) => restOf({ ...world(['- [x] 16:00–17:30 Gym %%id:e1 routine:gym%%', '- [ ] 17:30–18:00 Dinner %%id:e2 routine:meal-prep%%', ...EVENING],
    { events: [ev('Call', start, end)], moved: { e1: { end: `${DAY}T18:10` } } }), now: '18:10', next: '18:10', ended: 'e1' });
  for (const end of ['17:25', '17:30']) assert.deepEqual(day('17:20', end), { ...none, blocks: [block('e2', '18:10', '18:40')] }, end);
  assert.equal(day('17:20', '17:35'), null, 'one that went on after it had its own time');
});

test('a block or a call inside the one he ends stays, and what comes after it starts now', () => {
  const inside = { snack: '- [ ] 14:30–14:45 Snack %%id:e2 routine:meal-prep%%', fixed: '- [ ] 14:30–14:45 Snack %%id:e2 fixed:yes%%', call: null };
  for (const [name, line] of Object.entries(inside)) {
    const day = (end) => restOf({ ...world(['- [x] 14:00–17:00 Project %%id:e1 routine:project%%', ...(line ? [line] : []), '- [ ] 17:15–18:15 Sums %%id:e3 routine:sums%%', ...EVENING],
      { moved: { e1: { end: `${DAY}T${end}` } }, events: line ? [] : [ev('Call', '14:30', '14:50')] }), now: end, next: end, ended: 'e1' });
    assert.deepEqual(day('16:30'), { ...none, blocks: [block('e3', '16:30', '17:30')] }, name);
    assert.equal(day('17:00'), null, name);
    assert.deepEqual(day('17:20'), { ...none, blocks: [block('e3', '17:20', '18:20')] }, name);
  }
});

test('one that ran beside the block he ends from early on had begun; one that overlapped its last minutes had not', () => {
  const day = (time) => restOf({ ...world(['- [x] 14:00–17:00 Project %%id:e1 routine:project%%', `- [ ] ${time} Sums %%id:e2 routine:sums%%`, ...EVENING], { moved: { e1: { end: `${DAY}T17:20` } } }), now: '17:20', next: '17:20', ended: 'e1' });
  assert.equal(day('15:00–18:00'), null);
  assert.deepEqual(day('16:50–17:50').blocks, [block('e2', '17:20', '18:20')]);
});

test('the block he ends does not move itself, even when its time had not come', () => {
  const w = world(['- [ ] 14:00–15:00 Essay %%id:e2 routine:essay%%', ...EVENING], { events: [ev('Call', '14:00', '15:00')] });
  assert.equal(restOf({ ...w, next: '12:50', ended: 'e2' }), null);
});

test('a block ticked out of order does not hide the one after it', () => {
  const r = afterDone('20:25', ['- [x] 20:00–20:10 Smoothie %%id:e2 routine:meal-prep%%', '- [ ] 20:15–20:45 Sums %%id:e3 routine:sums%%']);
  assert.deepEqual(r.blocks, [block('e3', '20:25', '20:55')]);
});

test('Done at 20:25, sent at 21:40: what followed it has begun by then, and nothing goes before 21:40', () => {
  const lines = ['- [ ] 20:15–21:15 Sums %%id:e2 routine:sums%%', '- [ ] 21:20–21:35 Walk %%id:e3 routine:walk%%'];
  assert.equal(afterDone('20:25', lines, { now: '21:40' }), null);
  // Sent a minute later is still now.
  assert.equal(afterDone('20:25', lines, { now: '20:26' }).blocks[0].start, `${DAY}T20:30`);
});

test('an early Done is seen from the planned minutes of the line, whether Google has the new end or not', () => {
  const lines = ['- [x] 13:00–14:30 Essay %%id:e1 routine:essay%%', '- [ ] 14:45–15:45 Sums %%id:e2 routine:sums%%', ...EVENING];
  const change = { now: '13:58', next: '14:00', ended: 'e1' };
  const pulled = [block('e2', '14:00', '15:00')];
  assert.deepEqual(restOf({ ...world(lines, { moved: { e1: { end: `${DAY}T13:58` } } }), ...change }).blocks, pulled);
  assert.deepEqual(restOf({ ...world(lines), ...change }).blocks, pulled);
  const written = lines.map((l) => l.replace('13:00–14:30', '13:00–13:58').replace('essay%%', 'essay ended:13:58 len:90%%'));
  assert.deepEqual(restOf({ ...world(written), ...change }).blocks, pulled);
});

test('a late Done of dinner moves the run, though a later block is ticked already', () => {
  const lines = ['- [ ] 18:00–18:30 Dinner %%id:e1 routine:meal-prep%%', '- [x] 18:30–18:40 Smoothie %%id:e2 routine:meal-prep%%', '- [ ] 20:00–20:45 Easy run %%id:e3 routine:running-cardio%%', ...EVENING];
  const change = { now: '18:50', next: '18:50', ended: 'e1' };
  const late = [block('e3', '20:30', '21:15')];
  assert.deepEqual(restOf({ ...world(lines), ...change }).blocks, late);
  assert.deepEqual(restOf({ ...world(lines, { moved: { e1: { end: `${DAY}T18:50` } } }), ...change }).blocks, late);
});

// ---------- without a place ----------

const GAP = ['- [ ] 13:00–14:00 Essay %%id:e2 routine:essay%%', '- [ ] 16:00–17:00 Sums %%id:e3 routine:sums%%', ...EVENING];
const back = (line, how, more = {}) => restOf({ ...world([line, ...GAP], how), now: '12:50', ...more })?.back ?? [];

test('a block without a place gets one when there is room, with its whole name', () => {
  assert.deepEqual(back('- [>] 10:00–11:00 Code · 2×25 %%id:e4 goal:"Learn" why:"no room"%%'), [{ block: `${DAY}/e4`, title: 'Code · 2×25', start: `${DAY}T14:15`, end: `${DAY}T15:15` }]);
  assert.equal(back('- [-] 10:00–11:00 Code %%id:e4 goal:"Learn" skip:"late start" by:planner%%').length, 1, 'an old file: the planner dropped it, not he');
});

test('what he removed, what went to another day and what is not his plan get none', () => {
  for (const line of [
    '- [-] 10:00–11:00 Code %%id:e4 goal:"Learn" skip:"break"%%',
    '- [-] 10:00–11:00 Code %%id:e4 goal:"Learn"%%',
    '- [-] 10:00–11:00 Code %%id:e4 goal:"Learn" skip:"removed in the app"%%',
    `- [>] 10:00–11:00 Code %%id:e4 goal:"Learn" to:${NEXT} why:"no room"%%`,
    '- [>] 10:00–11:00 Code %%id:e4 goal:"Learn" to:tomorrow why:"no room"%%',
    '- [-] 10:00–11:00 Code %%id:e4 goal:"Learn" skip:"moved to 2026-12-25"%%',
    '- [>] 10:00–11:00 Call %%id:e4 why:"no room"%%',
    '- [>] 10:00–10:05 Meditation %%id:e4 routine:meditation why:"party"%%',
    '- [>] Code %%id:e4 goal:"Learn" why:"no room"%%',
  ]) assert.deepEqual(back(line), [], line);
});

test('nor does the same activity, when he removed it once today; another meal is another activity', () => {
  const day = (skipped, waits) => restOf(world([skipped, waits, ...GAP]))?.back.length ?? 0;
  assert.equal(day('- [-] 09:00–10:00 Code: part 1 %%id:e4 goal:"Learn" skip:"break"%%', '- [>] 10:00–11:00 Code: part 2 %%id:e5 goal:"Learn"%%'), 0);
  assert.equal(day('- [-] 09:00–09:30 Walk %%id:e4 routine:walk%%', '- [>] 10:00–10:30 Walk %%id:e5 routine:walk%%'), 0);
  assert.equal(day('- [-] 09:00–09:30 Breakfast %%id:e4 routine:meal-prep%%', '- [>] 10:00–10:30 Snack %%id:e5 routine:meal-prep%%'), 1);
});

test('one that came back and stands in the day already is not placed a second time', () => {
  const line = '- [>] 10:00–11:00 Code %%id:e4 goal:"Learn" why:"no room"%%';
  assert.deepEqual(back(line, { events: [ev('g-e4', '19:00', '20:00', { calendar: PLAN, block: `${DAY}/e4`, title: 'Code' })] }), []);
});

// ---------- reading in the gaps ----------

test('a gap gets reading under the name of the other extra reading, and none once he removed one', () => {
  const read = (...lines) => restOf({ ...world([...lines, ...GAP]), now: '12:50', fill: true })?.fill ?? [];
  assert.deepEqual(read()[0], { title: 'Extra reading', start: `${DAY}T14:15`, end: `${DAY}T14:45` });
  assert.equal(read('- [x] 09:00–09:30 Extra reading: The Book %%id:e4 routine:reading%%')[0].title, 'Extra reading: The Book');
  assert.deepEqual(read('- [-] 09:00–09:30 Extra reading: The Book %%id:e4 routine:reading skip:"break"%%'), []);
});

// ---------- days and midnight ----------

test('a move to another day repairs both days, one call for each', () => {
  const there = world([gym('10:00–11:30'), '- [ ] 10:30–11:30 Essay %%id:e2 routine:essay%%'], { day: NEXT });
  // Another day has no now: an hour that has passed today is free there.
  assert.deepEqual(restOf({ ...there, own: 'e1', was: null }).blocks, [{ event: 'n-e2', etag: '"n-e2"', block: `${NEXT}/e2`, start: `${NEXT}T11:45`, end: `${NEXT}T12:45` }]);
  const here = world(['- [>] 14:15–15:15 Code %%id:e4 goal:"Learn" why:"no room"%%', '- [ ] 13:00–14:00 Essay %%id:e2 routine:essay%%', '- [ ] 16:00–17:00 Sums %%id:e3 routine:sums%%', `- [>] 14:15–15:45 Gym %%id:e1 routine:gym to:${NEXT}%%`]);
  assert.deepEqual(restOf({ ...here, own: null, was: { start: '14:15', end: '15:45' } }).back.map((b) => b.start), [`${DAY}T14:15`]);
});

test('the lines of the next day are not this day\'s', () => {
  for (const line of ['- [-] 16:00–17:30 Walk %%id:e9 routine:walk skip:"break"%%', '- [ ] 16:00–17:30 Walk %%id:e9 routine:walk%%', '- [ ] 18:00–19:00 Walk %%id:e2 routine:walk%%']) {
    assert.deepEqual(restOf({ ...world([gym(), ESSAY(), ...EVENING], { tomorrow: [line] }), ...movedGym }), { ...none, blocks: [block('e2', '16:00', '17:00')] }, line);
  }
  // The same id on both days is not the same block.
  const waits = '- [>] 10:00–11:00 Code %%id:e4 goal:"Learn" why:"no room"%%';
  for (const line of ['- [-] 16:00–17:30 Walk %%id:e4 routine:walk%%', '- [ ] 02:00–03:00 Walk %%id:e4 fixed:yes%%', '- [ ] 16:00–17:30 Walk %%id:e4 routine:walk%%']) {
    assert.deepEqual(back(waits, { tomorrow: [line] }).map((b) => b.block), [`${DAY}/e4`], line);
  }
});

test('one that stands on the next day already gets no second place today', () => {
  const event = ev('g-e4', `${NEXT}T10:00`, `${NEXT}T11:00`, { calendar: PLAN, block: `${DAY}/e4`, title: 'Code' });
  assert.deepEqual(back('- [>] 10:00–11:00 Code %%id:e4 goal:"Learn" why:"no room"%%', { events: [event] }), []);
});

test('what lies early on the next date: his film at 00:30 is this night, the airport at 04:30 is the next day', () => {
  // His own late event is long enough to lie on whatever is there that night.
  const under = (how) => breaksOf({ ...world([], { ...how, events: [ev('Party', '22:00', `${NEXT}T06:00`), ...(how.events ?? [])] }), own: 'Party' });
  const film = ev('Film', `${NEXT}T00:30`, `${NEXT}T01:30`);
  const airport = ev('Airport', `${NEXT}T04:30`, `${NEXT}T05:30`);
  assert.deepEqual(under({ events: [film] }), ['on top of Film']);
  assert.deepEqual(under({ events: [film], nextWake: '09:00' }), ['on top of Film']);
  assert.deepEqual(under({ events: [airport], nextWake: '04:00' }), []);
  assert.deepEqual(under({ tomorrow: ['- [ ] 04:30–05:00 Airport %%id:e5 fixed:yes%%'] }), [], 'its line is the next day\'s');
});

test('a line without an event before five: a planned block is this night, what he asked for is this morning', () => {
  const under = (line, header) => breaksOf({ ...world([line], { header, moved: { e5: null }, events: [ev('Party', '22:00', `${NEXT}T03:00`), ev('Early', '04:00', '06:00')] }), own: 'Party' });
  assert.deepEqual(under('- [ ] 00:30–01:00 Tea %%id:e5 routine:tea%%'), ['on top of Tea']);
  assert.deepEqual(under('- [ ] 00:30–01:00 Tea %%id:e5 fixed:yes%%'), []);
  const early = (line) => breaksOf({ ...world([line], { header: ['wake: 04:00'], moved: { e5: null }, events: [ev('Early', '04:00', '06:00')] }), own: 'Early' });
  assert.deepEqual(early('- [ ] 04:30–05:00 Airport %%id:e5 fixed:yes%%'), ['on top of Airport']);
  assert.deepEqual(early('- [ ] 04:30–05:00 Run %%id:e5 routine:running-cardio%%'), ['on top of Run']);
});

test('an end at midnight is the next date', () => {
  const w = world(['- [ ] 19:00–23:30 Film %%id:e1 fixed:yes%%', '- [ ] 23:00–23:30 Walk %%id:e2 routine:walk%%'], { header: ['until: 23:59'] });
  const late = { ...w, parsed: { ...w.parsed, until: '00:00' } };
  assert.deepEqual(restOf({ ...late, now: '18:55', own: 'e1' }).blocks, [block('e2', '23:30', `${NEXT}T00:00`)]);
});

test('the night before is over, and the night after belongs to this day', () => {
  // A party until three is not in the way of 00:00 to 03:00 of the night that comes.
  const party = ev('Party', '2026-12-23T22:00', `${DAY}T03:00`);
  const lines = [gym(), ESSAY(), '- [ ] 00:10–00:20 Smoothie %%id:e8 routine:meal-prep%%'];
  const w = world(lines, { events: [party], header: ['until: 00:30'] });
  assert.ok(w.night.some((e) => e.event?.block === `${DAY}/e8`), 'the smoothie is an entry of the next date');
  assert.deepEqual(restOf({ ...w, ...movedGym }).blocks, [block('e2', '16:00', '17:00')]);
  // Done ten past midnight still repairs the day before; at one o'clock nothing of today has begun.
  const film = world(['- [x] 22:00–23:30 Film %%id:e1 routine:film%%', '- [ ] 00:05–00:20 Walk %%id:e2 routine:walk%%'], { header: ['until: 00:30'], moved: { e1: { end: `${NEXT}T00:10` } } });
  assert.deepEqual(restOf({ ...film, today: NEXT, now: '00:10', next: '00:10', ended: 'e1' }), { ...none, out: [{ event: 'g-e2', etag: '"g-e2"', block: `${DAY}/e2` }] });
  assert.deepEqual(restOf({ ...world([gym(), ESSAY(), ...EVENING]), ...movedGym, now: '01:00' }).blocks, [block('e2', '16:00', '17:00')]);
});

// ---------- what his move breaks ----------

test('what his move breaks is said once', () => {
  const calls = [ev('a', '18:00', '18:30', { title: 'Call' }), ev('b', '19:00', '19:30', { title: 'Call' })];
  assert.deepEqual(breaksOf({ ...world([gym()], { events: calls }), own: 'e1' }), ['on top of Call']);
  assert.deepEqual(breaksOf({ ...world([], { events: [ev('Party', '18:00', '20:00'), ...calls] }), own: 'Party' }), ['on top of Call']);
});

test('his own calendar event says only what it lies on, by name', () => {
  const w = world([ESSAY(' fixed:yes').replace('routine:essay ', ''), ...EVENING], { events: [ev('Party', '18:30', '23:30'), ev('Dentist', '19:00', '19:30')] });
  assert.deepEqual(breaksOf({ ...w, own: 'Party' }), ['on top of Dentist', 'on top of Essay', 'on top of Meditation', 'on top of Reading: The Book', 'on top of Journaling']);
  assert.equal(restOf({ ...w, own: 'Party' }), null);
  assert.deepEqual(breaksOf({ ...w, own: null }), []);
});
