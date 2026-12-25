import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRepair, withMarks } from '../lib/repair-day.mjs';
import { parseDay, applyTicks } from '../lib/schedule.mjs';
import { leaveOut, isDecided } from '../calendar/dayfile.mjs';

const DAY = '2026-12-24';
const NEXT = '2026-12-25';
const SCHEDULE = 'plan@example.test';
const FILE = ['---', `date: ${DAY}`, 'wake: 07:00', 'until: 23:00', '---',
  '- [ ] 14:00–15:30 Gym %%id:e1 routine:gym%%',
  '- [ ] 18:00–19:00 Essay %%id:e2 goal:"Test"%%',
  '- [ ] 19:30–20:00 Dinner %%id:e3 routine:meal-prep%%', ''].join('\n');
const at = (t, day = DAY) => `${day}T${t}`;
const ev = (id, start, end, more = {}) => ({
  calendar: SCHEDULE, id: `g-${id}`, etag: `"${id}"`, title: id, start, end, description: '', place: '',
  block: `${DAY}/${id}`, repeats: false, guests: 0, gone: false, canEdit: true, ...more,
});
const EVENTS = [ev('e1', at('14:00'), at('15:30')), ev('e2', at('18:00'), at('19:00')), ev('e3', at('19:30'), at('20:00'))];

function setup({ file = FILE, ticks = {}, now = '12:50' } = {}) {
  const files = { [DAY]: file, [NEXT]: `---\ndate: ${NEXT}\nwake: 07:00\n---\n` };
  return createRepair({
    clock: () => ({ today: DAY, now }), parsedOf: (d) => (files[d] ? parseDay(files[d]) : null), ticksOf: (d) => (d === DAY ? ticks : {}),
    stateOf: (d, item) => { const t = ticks[item.id]?.state; return t && t !== 'left' ? t : item.state; },
  });
}
/** What the store gives for a move of the gym. */
function moved(start, end, more = {}) {
  const [was, ...others] = EVENTS;
  const is = { ...was, start, end };
  return [{ id: 'a', kind: 'move', event: 'g-e1', start, end }, { before: () => EVENTS, events: () => [is, ...others], was, is, schedule: SCHEDULE, ...more }];
}

test('a move: the Schedule calendar and the place it left arrive, so what it lies on moves there', () => {
  const [action, how] = moved(at('18:00'), at('19:30'));
  const rest = setup().work(action, how);
  assert.deepEqual(rest.blocks.map((b) => b.block), [`${DAY}/e2`]);
  assert.ok(rest.blocks[0].end <= at('18:00'), rest.blocks[0].start);
  assert.equal(setup().work(action, { ...how, schedule: undefined }), null, 'without that calendar nothing can move');
});

test('his unsaved marks count: what he has ticked stays', () => {
  const [action, how] = moved(at('18:00'), at('19:30'));
  assert.equal(setup({ ticks: { e2: { state: 'done' } } }).work(action, how)?.blocks.some((b) => b.block.endsWith('/e2')) ?? false, false);
});

test('a day that is not known gives nothing, and what the move breaks is told in words', () => {
  const [action, how] = moved(at('18:00'), at('19:30'));
  assert.equal(setup().work(action, { ...how, events: () => null }), null);
  const repair = setup();
  repair.work(...moved(at('22:30'), at('23:55')));
  assert.deepEqual(repair.breaksOf('a'), ['past 23:00']);
  assert.equal(repair.breaksOf('b'), null);
});

test('a Done: the next one starts at the next five minutes', () => {
  const [,, dinner] = EVENTS;
  const file = FILE.replace('- [ ] 14:00', '- [x] 14:00').replace('- [ ] 18:00', '- [x] 18:00') + '- [ ] 20:15–21:15 Sums %%id:e4 routine:sums%%\n';
  const sums = ev('e4', at('20:15'), at('21:15'));
  const is = { ...dinner, end: at('20:23') };
  const rest = setup({ file, now: '20:23' }).work({ id: 'd', kind: 'done', event: 'g-e3', ended: at('20:23') }, {
    before: () => [...EVENTS, sums], events: () => [EVENTS[0], EVENTS[1], is, sums], was: dinner, is, schedule: SCHEDULE,
    marks: new Map([[`${DAY}/e3`, { state: 'done', by: 'd', ended: '20:23' }]]),
  });
  assert.deepEqual(rest.blocks.map((b) => [b.block, b.start]), [[`${DAY}/e4`, at('20:25')]]);
});

test('what lost its place shows so before its file says it, and left out stays out', () => {
  const marks = new Map([[`${DAY}/e2`, { state: 'unplaced', by: 'a' }]]);
  const items = (ticks) => withMarks(parseDay(FILE), DAY, marks, ticks).items;
  assert.deepEqual([items({})[1].state, items({})[1].why, items({})[1].left], ['unplaced', 'no room after a change', undefined]);
  assert.equal(items({ e2: { state: 'left' } })[1].left, true);
  assert.equal(parseDay(FILE).items[1].state, 'open');
});

test('left out is written only on a line without a place, it is no skip, and nothing brings it back', () => {
  const tick = { e2: { state: 'left' } };
  assert.deepEqual(applyTicks(FILE, tick), { text: FILE, missing: [], early: ['e2'] });
  const { text } = applyTicks(leaveOut(FILE, 'e2'), tick);
  assert.match(text, /- \[>\] 18:00–19:00 Essay .*why:"no room after a change" left:yes/);
  assert.equal(applyTicks(text, tick).text, text);
  assert.equal(isDecided(text, 'e2'), true);
  const { left, state } = parseDay(text).items[1];
  assert.deepEqual([left, state], [true, 'unplaced']);
  const action = { id: 'r', kind: 'repair', days: [DAY] };
  const how = { before: () => [], events: () => [EVENTS[0], EVENTS[2]], was: null, is: null, schedule: SCHEDULE };
  assert.deepEqual(setup({ file: leaveOut(FILE, 'e2') }).work(action, how).back.map((b) => b.block), [`${DAY}/e2`]);
  assert.deepEqual(setup({ file: text }).work(action, how)?.back ?? [], []);
  assert.doesNotMatch(applyTicks(text, { e2: { state: 'done' } }).text, /left:/);
  assert.doesNotMatch(applyTicks(text, { e2: { state: 'skipped' } }).text, /left:/);
  const away = text.replace(' left:yes', '').replace('why:"no room after a change"', 'to:2026-12-25');
  assert.equal(applyTicks(away, tick).text, away);
});

test('a Done that runs into an evening routine names it, and says nothing else', () => {
  const [,, dinner] = EVENTS;
  const file = FILE + '- [ ] 21:30–22:00 Meditation %%id:e5 routine:evening evening:yes%%\n';
  const calm = ev('e5', at('21:30'), at('22:00'), { title: 'Meditation' });
  const is = { ...dinner, end: at('23:40') };
  const repair = setup({ file, now: '23:40' });
  repair.work({ id: 'd', kind: 'done', event: 'g-e3', ended: at('23:40') }, {
    before: () => [...EVENTS, calm], events: () => [EVENTS[0], EVENTS[1], is, calm], was: dinner, is, schedule: SCHEDULE,
    marks: new Map([[`${DAY}/e3`, { state: 'done', by: 'd', ended: '23:40' }]]),
  });
  assert.deepEqual(repair.breaksOf('d'), ['on top of Meditation']); // not 'past 23:00'
});
