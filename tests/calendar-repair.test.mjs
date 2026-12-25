// The calendar service: his change and the rest of the day with it, as one action, and Done.

import { test } from 'node:test';
import { standsIn, touched } from '../calendar/dayfile.mjs';
import assert from 'node:assert/strict';
import { handle } from '../calendar/handler.mjs';
import { readChange } from '../calendar/asked.mjs';
import { cut } from '../calendar/repair.mjs';
import { parseDay } from '../lib/schedule.mjs';
import { createStore } from '../calendar/store.mjs';
import { makeKeys, world, envWith, APP, NOW, SCHEDULE } from './calendar-world.mjs';

const { sign, jwks } = await makeKeys();
const LOGIN = await sign({ exp: NOW / 1000 + 30 * 86400 });
const ENV = envWith(jwks);
const OTHER = 'lessons@example.test';
const uuid = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const at = (when) => ({ dateTime: `${when}:00+02:00`, timeZone: 'Europe/Tallinn' });
const mark = (id, more = {}) => ({ extendedProperties: { private: { ingesture: '1', ingestureId: id, ingestureDesc: 'abc', ...more } } });
const ev = (id, start, end, more = {}) => ({ id, summary: id, start: at(start), end: at(end), ...more });
const D = '2026-12-24';
const piece = (id, n, start, end, summary = 'Essay') => ({ [`${SCHEDULE}/${id}`]: ev(id, `${D}T${start}`, `${D}T${end}`, { summary, ...mark(`${D}/e2/p${n}`) }) });

const D24 = `---
date: ${D}
revision: 3
planned: 2026-12-20
---
- [ ] 10:00–11:00 Gym %%id:e1 routine:gym split:Legs%%
- [ ] 12:00–13:00 Essay · 2×25 %%id:e2 goal:"Test"%%
- [ ] 15:00–15:30 Snack %%id:e4 routine:meal-prep%%
- [ ] 18:00–18:30 Reading %%id:e3 routine:reading%%

## Notes
Keep.
`;
const EVENTS = {
  [`${SCHEDULE}/gym`]: ev('gym', `${D}T10:00`, `${D}T11:00`, { summary: 'Gym', ...mark(`${D}/e1`) }),
  ...piece('w1', 1, '12:00', '12:25'),
  ...piece('b1', 2, '12:25', '12:30', 'Break'),
  ...piece('w2', 3, '12:30', '12:55'),
  ...piece('b2', 4, '12:55', '13:00', 'Break'),
  [`${SCHEDULE}/snack`]: ev('snack', `${D}T15:00`, `${D}T15:30`, { summary: 'Snack', ...mark(`${D}/e4`) }),
  [`${SCHEDULE}/read`]: ev('read', `${D}T18:00`, `${D}T18:30`, { summary: 'Reading', ...mark(`${D}/e3`) }),
  [`${SCHEDULE}/tea`]: ev('tea', `${D}T19:00`, `${D}T19:30`, { summary: 'Tea' }), // not the planner's
  [`${SCHEDULE}/walk_1`]: ev('walk_1', `${D}T20:00`, `${D}T20:30`, { summary: 'Walk', recurringEventId: 'walk', ...mark(`${D}/e9`) }),
  [`${OTHER}/math`]: ev('math', `${D}T08:00`, `${D}T09:00`, { summary: 'Math' }),
};
const PIECES = ['w1', 'b1', 'w2', 'b2'];

function setup(options = {}) {
  const w = world({ events: EVENTS, days: { [D]: D24 }, clock: options.now, ...options });
  const keep = {};
  const background = [];
  const send = async (path, body, { now } = {}) => {
    const res = await handle(new Request(`https://project.example.test/functions/v1/ingesture-calendar${path}`, {
      method: 'POST', headers: { Origin: APP, Authorization: `Bearer ${LOGIN}` }, body: JSON.stringify(body),
    }), ENV, { fetchFn: options.wrap?.(w.fetchFn) ?? w.fetchFn, keep, now: options.now ?? (() => NOW), later: (p) => background.push(p), pause: options.pause ?? (async () => {}) });
    const r = { status: res.status, ...await res.json() };
    if (!now) while (background.length) await background.shift();
    return r;
  };
  // Another copy of the function: nothing in its memory, nothing going on.
  const fresh = () => { for (const k of Object.keys(keep)) delete keep[k]; background.length = 0; };
  const etag = (id) => w.event(id)?.etag;
  const named = (event, n) => ({ event, etag: etag(event), block: `${D}/e${n}` });
  return {
    ...w, etag, named, fresh,
    to: (event, n, start, end) => ({ ...named(event, n), start, end }),
    change: (n, more) => send('/change', { id: uuid(n), by: 'him', calendar: 'schedule', ...more }),
    undo: (n, of) => send('/undo', { id: uuid(n), of: uuid(of) }),
    all: () => Object.fromEntries([...w.google].map(([k, { etag: _, ...e }]) => [k, e])),
    live: () => [...w.google.values()].filter((e) => e.status !== 'cancelled'),
    times: (id) => { const e = w.event(id); return e.status === 'cancelled' ? 'gone' : [e.start, e.end].map((t) => t.dateTime.slice(11, 16)).join('-'); },
    own: (id) => w.event(id).extendedProperties?.private ?? {},
    line: (id) => w.day(D).split('\n').find((l) => l.includes(`%%id:${id} `)),
    edited: (id, fields) => w.google.set(`${SCHEDULE}/${id}`, { ...w.event(id), ...fields, etag: `"his-${id}"` }),
  };
}
const T = (clock) => `${D}T${clock}`;
const once = (match) => { let n = 0; return (c) => match(c) && n++ === 0; };
const patches = (id) => (c) => c.events && c.method === 'PATCH' && c.url.pathname.endsWith(`/${id}`);

const ids = (w) => parseDay(w.day(D)).items.map((i) => i.id);

// The gym goes to 18:00; reading and the essay give way.
const gymTo18 = (w, rest = {}) => ({
  kind: 'move', event: 'gym', etag: w.etag('gym'), start: T('18:00'), end: T('19:00'),
  rest: { blocks: [w.to('read', 3, T('19:00'), T('19:30')), w.to('w1', 2, T('16:00'), T('17:00'))], out: [], back: [], fill: [], ...rest },
});

// ---------- his move with the rest ----------

test('a move takes two others with it: one row, and one undo brings all back', async () => {
  const w = setup();
  const before = w.all();
  const r = await w.change(1, gymTo18(w));
  assert.equal(r.ok, true);
  assert.equal(r.rest, 'done');
  assert.equal(r.event.id, 'gym');
  assert.deepEqual(r.events.map((e) => e.id), ['gym', 'read', ...PIECES]); // his own first
  assert.deepEqual(['gym', 'read', ...PIECES].map(w.times), ['18:00-19:00', '19:00-19:30', '16:00-16:25', '16:25-16:30', '16:30-16:55', '16:55-17:00']);
  assert.equal(w.rows.size, 1);
  const u = await w.undo(2, 1);
  assert.equal(u.ok, true);
  assert.equal(u.rest, 'done');
  assert.deepEqual(w.all(), before);
  assert.equal(w.day(D), D24);
  assert.equal((await w.undo(3, 2)).ok, true); // and that can be taken back as well
  assert.deepEqual(['gym', 'read', 'w2'].map(w.times), ['18:00-19:00', '19:00-19:30', '16:30-16:55']);
});

test('the events of the rest carry the times of their whole block, his own does not', async () => {
  const w = setup();
  await w.change(1, gymTo18(w));
  assert.equal(w.own('read').ingestureRepair, `${T('19:00')}/${T('19:30')}`);
  for (const id of PIECES) assert.equal(w.own(id).ingestureRepair, `${T('16:00')}/${T('17:00')}`);
  assert.equal(w.own('gym').ingestureRepair, undefined);
  assert.equal(w.own('read').ingestureId, `${D}/e3`);
});

test('when he moves such an event himself the stamp goes, and undo brings it back', async () => {
  const w = setup();
  await w.change(1, gymTo18(w));
  const stamped = w.own('read');
  const pieces = w.own('w1');
  await w.change(2, { kind: 'move', event: 'read', etag: w.etag('read'), start: T('21:00'), end: T('21:30') });
  await w.change(3, { kind: 'move', event: 'w1', etag: w.etag('w1'), start: T('14:00'), end: T('15:00') });
  for (const id of ['read', ...PIECES]) assert.equal('ingestureRepair' in w.own(id), false);
  await w.undo(4, 2);
  await w.undo(5, 3);
  assert.deepEqual(w.own('read'), stamped);
  assert.deepEqual(w.own('w1'), pieces);
});

test('all lines of the day are one save, and undo gives the very same text back', async () => {
  const w = setup();
  const r = await w.change(1, gymTo18(w));
  assert.equal(r.dayFile, 'writing');
  assert.equal(w.line('e1'), '- [ ] 18:00–19:00 Gym %%id:e1 routine:gym split:Legs asked:18:00 was:10:00%%');
  assert.equal(w.line('e2'), '- [ ] 16:00–17:00 Essay · 2×25 %%id:e2 goal:"Test" was:12:00%%');
  assert.equal(w.line('e3'), '- [ ] 19:00–19:30 Reading %%id:e3 routine:reading was:18:00%%');
  assert.deepEqual(ids(w), ['e4', 'e2', 'e1', 'e3']);
  assert.equal(w.commits.length, 1);
  const moved = w.day(D);
  await w.undo(2, 1);
  assert.equal(w.day(D), D24);
  assert.equal(w.commits.length, 2);
  await w.undo(3, 2);
  assert.equal(w.day(D), moved);
  await w.undo(4, 3);
  assert.equal(w.day(D), D24);
});

test('without rest nothing is different, and the answer says none', async () => {
  const w = setup();
  for (const [n, rest] of [undefined, null, {}, { blocks: [], out: [] }].entries()) {
    const r = await w.change(n + 1, { kind: 'move', event: 'gym', etag: w.etag('gym'), start: T('16:00'), end: T('17:00'), rest });
    assert.equal(r.ok, true);
    assert.equal(r.rest, 'none');
    assert.equal(r.events.length, 1);
  }
  assert.equal(w.writes().length, 4);
  assert.equal(w.writes()[0].body.extendedProperties, undefined);
  // The words of a request from before this change are the same, so it is known again.
  assert.equal(readChange({ id: uuid(1), by: 'him', kind: 'delete', calendar: 'schedule', event: 'a', etag: 'b' }, 'S').asked,
    '{"kind":"delete","calendar":"S","scope":"one","mail":false,"event":"a","etag":"b"}');
});

test('blocks taken out, brought back and filled in', async () => {
  const w = setup({ events: Object.fromEntries(Object.entries(EVENTS).filter(([k]) => !PIECES.some((id) => k.endsWith(`/${id}`)))) });
  const before = w.live().length;
  const body = gymTo18(w, {
    blocks: [], out: [w.named('read', 3)],
    back: [{ block: `${D}/e2`, title: 'Essay · 2×25', start: T('12:00'), end: T('13:00') }, { block: `${D}/e7`, title: 'Sums', start: T('13:15'), end: T('14:15') }],
    fill: [{ title: 'Extra reading', start: T('16:00'), end: T('16:30') }, { title: 'Extra reading', start: '2026-12-25T00:10', end: '2026-12-25T00:40' }],
  });
  const r = await w.change(1, body);
  assert.equal(r.rest, 'done');
  assert.equal(w.times('read'), 'gone');
  const made = w.live().filter((e) => e.id.startsWith('0'));
  const of = (label) => made.filter((e) => e.extendedProperties.private.ingestureId.startsWith(label));
  assert.deepEqual(of(`${D}/e2`).map((e) => [e.summary, e.extendedProperties.private.ingestureId, e.start.dateTime.slice(11, 16)]), [
    ['Essay', `${D}/e2/p1`, '12:00'], ['Break', `${D}/e2/p2`, '12:25'], ['Essay', `${D}/e2/p3`, '12:30'], ['Break', `${D}/e2/p4`, '12:55'],
  ]);
  assert.deepEqual(of(`${D}/e7`).map((e) => [e.summary, e.extendedProperties.private]), [
    ['Sums', { ingesture: '1', ingestureId: `${D}/e7`, ingestureRepair: `${T('13:15')}/${T('14:15')}` }]]); // no count, no pieces
  assert.deepEqual(of(`${D}/e2`)[0].reminders, { useDefault: false, overrides: [{ method: 'popup', minutes: 0 }] });
  // After midnight it still is the night of the 24th.
  const fills = of(`${D}/f`).map((e) => e.extendedProperties.private.ingestureId);
  assert.equal(new Set(fills).size, 2);
  assert.ok(made.every((e) => /^[a-v0-9]{5,1024}$/.test(e.id)), 'ids that Google takes');
  const again = await w.change(1, body);
  assert.equal(again.ok, true);
  assert.equal(again.rest, 'done');
  assert.deepEqual(of(`${D}/f`).map((e) => e.extendedProperties.private.ingestureId), fills);
  assert.equal(w.live().length, before - 1 + 7);
  await w.undo(2, 1);
  assert.equal(w.live().length, before);
  assert.equal(w.times('read'), '18:00-18:30');
});

test('a block may end at midnight or stand after it; his own may end at midnight too', async () => {
  const w = setup();
  const r = await w.change(1, {
    kind: 'move', event: 'gym', etag: '"1"', start: T('23:00'), end: '2026-12-25T00:00',
    rest: { blocks: [w.to('read', 3, '2026-12-25T00:10', '2026-12-25T00:40'), w.to('w1', 2, T('23:00'), '2026-12-25T00:00')] },
  });
  assert.equal(r.rest, 'done');
  assert.equal(w.event('read').start.dateTime, '2026-12-25T00:10:00+02:00');
  assert.equal(w.event('b2').end.dateTime, '2026-12-25T00:00:00+02:00');
  assert.equal(w.own('w1').ingestureRepair, `${T('23:00')}/2026-12-25T00:00`);
  assert.match(w.line('e1'), /23:00–00:00 Gym/);
});

// ---------- something changed meanwhile ----------

test('one that changed or went is stale: his own is made, the rest is left', async () => {
  for (const spoil of [
    (w) => w.edited('read', {}), (w) => w.edited('read', { status: 'cancelled' }),
    (w) => w.edited('w2', { status: 'cancelled' }), (w) => w.edited('b2', { status: 'cancelled' }),
    (w) => w.edited('w2', { start: at(T('20:00')), end: at(T('20:25')) }),
  ]) {
    const w = setup();
    const body = gymTo18(w);
    spoil(w);
    const others = () => ['read', ...PIECES].map(w.times);
    const were = others();
    const r = await w.change(1, body);
    assert.equal(r.ok, true);
    assert.equal(r.rest, 'left');
    assert.deepEqual(r.events.map((e) => e.id), ['gym']);
    assert.equal(w.times('gym'), '18:00-19:00');
    assert.deepEqual(others(), were);
    assert.equal(w.writes().length, 1);
    assert.equal((await w.change(1, body)).rest, 'left'); // the same answer again
    assert.equal((await w.undo(2, 1)).rest, 'none');
    assert.equal(w.times('gym'), '10:00-11:00');
  }
});

test('a block to bring back that stands there already is left too', async () => {
  const w = setup();
  const r = await w.change(1, gymTo18(w, { blocks: [], back: [{ block: `${D}/e3`, title: 'Reading', start: T('20:00'), end: T('20:30') }] }));
  assert.equal(r.rest, 'left');
  assert.equal(w.writes().length, 1);
});

test('overtaken in the middle: all goes back, then his own alone is made', async () => {
  // The first patch of w2 is answered as if he had just changed it.
  const x = setup({ fail: ((first) => (c) => (first(c) ? 412 : null))(once(patches('w2'))) });
  const before = x.all();
  const r = await x.change(1, gymTo18(x));
  assert.equal(r.ok, true);
  assert.equal(r.rest, 'left');
  assert.equal(r.event.id, 'gym');
  assert.equal(r.event.was, '"1"'); // the version he saw, not one in between
  const { [`${SCHEDULE}/gym`]: gym, ...others } = x.all();
  assert.equal(gym.start.dateTime, `${T('18:00')}:00+02:00`);
  const { [`${SCHEDULE}/gym`]: _, ...were } = before;
  assert.deepEqual(others, were);
  // Those that went and came back have a new version, and the app is told.
  const read = r.events.find((e) => e.id === 'read');
  assert.deepEqual([read.was, read.etag, read.start], ['"1"', x.etag('read'), T('18:00')]);
  assert.equal(x.rows.get(uuid(1)).step.length, 1);
  assert.match(x.line('e1'), /18:00–19:00/);
  assert.equal((await x.undo(2, 1)).ok, true);
  assert.deepEqual(x.all(), before);
  assert.equal(x.day(D), D24);
});

test('the rest cannot stop his own: refused by Google for good, or in trouble twice', async () => {
  const w = setup({ fail: (c) => (patches('read')(c) ? 400 : null) });
  assert.equal((await w.change(1, gymTo18(w))).rest, 'left');
  assert.equal(w.times('gym'), '18:00-19:00');
  const x = setup({ fail: (c) => (patches('read')(c) ? 500 : null) });
  const body = gymTo18(x);
  assert.equal((await x.change(1, body)).kind, 'google');
  assert.equal(x.times('gym'), '10:00-11:00');
  assert.equal((await x.change(1, body)).rest, 'left');
  assert.equal(x.times('gym'), '18:00-19:00');
});

test('when his own is overtaken, nothing of the rest stays either', async () => {
  const w = setup({ fail: (c) => (patches('gym')(c) ? 412 : null) });
  const before = w.all();
  const r = await w.change(1, gymTo18(w));
  assert.equal(r.kind, 'changed');
  assert.deepEqual(r.events.map((e) => e.id), ['gym']);
  assert.deepEqual(w.all(), before);
});

test('trouble in the middle, also on the way back: sent again, all is done once', async () => {
  let down = 3;
  const w = setup({ fail: (c) => (c.events && c.method !== 'GET' && (patches('w2')(c) || down < 3) && down-- > 0 ? 500 : null) });
  const before = w.all();
  const body = gymTo18(w, { fill: [{ title: 'Extra reading', start: T('10:00'), end: T('10:30') }] });
  assert.equal((await w.change(1, body)).kind, 'google');
  const r = await w.change(1, body);
  assert.equal(r.ok, true);
  assert.equal(r.rest, 'done');
  assert.deepEqual(['gym', 'read', 'w2'].map(w.times), ['18:00-19:00', '19:00-19:30', '16:30-16:55']);
  assert.equal(w.live().filter((e) => e.summary === 'Extra reading').length, 1);
  await w.undo(2, 1);
  for (const [k, e] of Object.entries(before)) assert.deepEqual(w.all()[k], e);
  assert.equal(w.live().filter((e) => e.summary === 'Extra reading').length, 0);
});

test('an event that was put in and taken back is put in again', async () => {
  const w = setup({ fail: ((first) => (c) => (first(c) ? 500 : null))(once(patches('w2'))) });
  const body = gymTo18(w, { blocks: [w.to('w1', 2, T('16:00'), T('17:00'))], fill: [{ title: 'Extra reading', start: T('10:00'), end: T('10:30') }] });
  // Behind his own, the fill and the pieces stand in the list; the same number is sent until it works.
  await w.change(1, body);
  const r = await w.change(1, body);
  assert.equal(r.rest, 'done');
  assert.equal(w.live().filter((e) => e.summary === 'Extra reading').length, 1);
});

test('the same request twice, also when an answer was lost, changes once', async () => {
  const w = setup();
  const body = gymTo18(w);
  const first = await w.change(1, body);
  const n = w.writes().length;
  const second = await w.change(1, body);
  assert.equal(second.again, true);
  assert.deepEqual(second.events, first.events);
  assert.equal(w.writes().length, n);
  const lost = once(patches('read'));
  const x = setup({ loseReply: lost });
  const same = gymTo18(x);
  await x.change(1, same);
  const r = await x.change(1, same);
  assert.equal(r.rest, 'done');
  assert.deepEqual(['gym', 'read', 'w1'].map(x.times), ['18:00-19:00', '19:00-19:30', '16:00-16:25']);
  assert.equal((await x.change(1, { ...same, rest: { out: same.rest.blocks.slice(0, 1).map(({ start, end, ...e }) => e) } })).kind, 'bad');
});

test('sent again while the first is still on its way: busy, and the first one does it', async () => {
  // The second comes in at each point of the first: before the nth change to the calendar.
  for (let n = 1; n <= 7; n++) {
    let again;
    let seen = 0;
    const w = setup({ slow: (c) => { if (c.events && c.method !== 'GET' && ++seen === n) again = w.change(1, body); return c.events ? 2 : 0; } });
    const body = gymTo18(w, { fill: [{ title: 'Extra reading', start: T('10:00'), end: T('10:30') }] });
    assert.equal((await w.change(1, body)).rest, 'done');
    assert.equal((await again).kind, 'busy', `at change ${n}`);
    assert.equal((await w.change(1, body)).rest, 'done');
    assert.deepEqual(['gym', 'read', 'w2'].map(w.times), ['18:00-19:00', '19:00-19:30', '16:30-16:55']);
    assert.equal(w.live().filter((e) => e.summary === 'Extra reading').length, 1);
  }
});

// ---------- repair ----------

test('a repair has no event of his own', async () => {
  const w = setup();
  const before = w.all();
  const { rest } = gymTo18(w);
  const r = await w.change(1, { kind: 'repair', rest });
  assert.deepEqual([r.ok, r.rest, r.dayFile, r.events.length], [true, 'done', 'writing', 5]);
  assert.match(w.line('e3'), /^- \[ \] 19:00–19:30 /);
  assert.match(w.line('e1'), /10:00–11:00 Gym %%id:e1 routine:gym split:Legs%%$/);
  await w.undo(2, 1);
  assert.deepEqual(w.all(), before);
  assert.equal(w.day(D), D24);
});

test('a repair that is stale does nothing and is no error; there is nothing to take back', async () => {
  const w = setup();
  const { rest } = gymTo18(w);
  w.edited('read', {});
  const r = await w.change(1, { kind: 'repair', rest });
  assert.deepEqual([r.ok, r.rest, r.events], [true, 'left', []]);
  assert.equal(w.writes().length, 0);
  const x = setup({ fail: ((first) => (c) => (first(c) ? 412 : null))(once(patches('w2'))) });
  const before = x.all();
  const body = { kind: 'repair', rest: gymTo18(x).rest };
  for (let n = 0; n < 2; n++) assert.deepEqual([(await x.change(1, body))].map((a) => [a.ok, a.rest]), [[true, 'left']]);
  assert.deepEqual(x.all(), before);
  assert.equal((await x.undo(2, 1)).kind, 'gone');
});

// ---------- undo ----------

test('undo leaves an event of the rest that he changed since, with its whole block, and says so', async () => {
  const w = setup();
  await w.change(1, gymTo18(w));
  w.edited('w2', { summary: 'His' });
  const r = await w.undo(2, 1);
  assert.equal(r.ok, true);
  assert.equal(r.rest, 'left');
  assert.deepEqual(['gym', 'read'].map(w.times), ['10:00-11:00', '18:00-18:30']);
  assert.deepEqual(PIECES.map(w.times), ['16:00-16:25', '16:25-16:30', '16:30-16:55', '16:55-17:00']);
  assert.equal((await w.undo(2, 1)).rest, 'left');
  assert.equal((await w.undo(3, 1)).rest, 'left'); // with another number: undone already
});

test('undo overtaken at an event of the rest takes back all the others', async () => {
  let armed = false;
  const hit = once((c) => armed && patches('w2')(c));
  const w = setup({ fail: (c) => (hit(c) ? 412 : null) });
  await w.change(1, gymTo18(w));
  armed = true;
  const r = await w.undo(2, 1);
  assert.equal(r.ok, true);
  assert.equal(r.rest, 'left');
  assert.deepEqual(['gym', 'read', 'w1'].map(w.times), ['10:00-11:00', '18:00-18:30', '16:00-16:25']);
});

test('undo says left only when something was left', async () => {
  // He deleted the reading that was filled in: it is as the undo wants it.
  const w = setup();
  const before = w.live().length;
  await w.change(1, gymTo18(w, { fill: [{ title: 'Extra reading', start: T('10:00'), end: T('10:30') }] }));
  const extra = w.live().find((e) => e.summary === 'Extra reading').id;
  w.edited(extra, { status: 'cancelled' });
  assert.equal((await w.undo(2, 1)).rest, 'done');
  assert.equal((await w.undo(2, 1)).rest, 'done');
  assert.equal(w.live().length, before);
  assert.equal((await w.undo(3, 2)).ok, true);
  assert.equal(w.times(extra), 'gone'); // his deletion is not taken back with it
  // A reply that was lost on the way back is no block that was left.
  let k = 0;
  const x = setup({ wrap: (f) => async (url, init) => {
    if (!k || init?.method !== 'PATCH' || !url.includes('/read')) return f(url, init);
    k += 1;
    if (k === 2) return new Response('{}', { status: 500 });
    const res = await f(url, init);
    if (k === 3) throw new TypeError('network');
    return res;
  } });
  await x.change(1, gymTo18(x));
  k = 1;
  assert.equal((await x.undo(2, 1)).kind, 'google');
  assert.equal((await x.undo(2, 1)).rest, 'done');
  assert.equal(x.times('read'), '18:00-18:30');
});

test('undo is refused when his own changed since; nothing of the rest is touched', async () => {
  const w = setup();
  await w.change(1, gymTo18(w));
  w.edited('gym', {});
  const n = w.writes().length;
  const r = await w.undo(2, 1);
  assert.equal(r.kind, 'changed');
  assert.deepEqual(r.events.map((e) => e.id), ['gym']);
  assert.equal(w.writes().length, n);
});

test('two moves in a row: each undo takes back only its own', async () => {
  const w = setup();
  await w.change(1, gymTo18(w));
  await w.change(2, { kind: 'move', event: 'snack', etag: w.etag('snack'), start: T('19:00'), end: T('19:30'), rest: { blocks: [w.to('read', 3, T('19:30'), T('20:00'))] } });
  await w.undo(3, 2);
  assert.deepEqual(['gym', 'read', 'snack'].map(w.times), ['18:00-19:00', '19:00-19:30', '15:00-15:30']);
  assert.equal(w.own('read').ingestureRepair, `${T('19:00')}/${T('19:30')}`);
  const x = setup();
  await x.change(1, gymTo18(x));
  await x.change(2, { kind: 'move', event: 'snack', etag: x.etag('snack'), start: T('19:00'), end: T('19:30'), rest: { blocks: [x.to('read', 3, T('19:30'), T('20:00'))] } });
  assert.equal((await x.undo(3, 1)).rest, 'left');
  assert.deepEqual(['gym', 'read', 'snack', 'w1'].map(x.times), ['10:00-11:00', '19:30-20:00', '19:00-19:30', '12:00-12:25']);
});

// ---------- what is refused ----------

test('a rest that cannot be right is refused, and nothing is changed', async () => {
  const w = setup();
  const read = w.to('read', 3, T('19:00'), T('19:30'));
  const back = { block: `${D}/e7`, title: 'Sums', start: T('13:15'), end: T('14:15') };
  const fill = { title: 'Extra reading', start: T('16:00'), end: T('16:30') };
  const bad = [
    'x', 7, [], [read], { blocks: read }, { blocks: 'x' }, { blocks: [null] }, { out: ['read'] }, { fill: {} },
    { blocks: [{ ...read, event: '' }] }, { blocks: [{ ...read, event: 5 }] }, { blocks: [{ ...read, event: 'a b' }] }, { blocks: [{ ...read, event: '../read' }] }, { out: [{ ...w.named('read', 3), event: '..' }] }, { blocks: [{ ...read, event: 'x'.repeat(1025) }] }, { blocks: [{ ...read, etag: undefined }] },
    { blocks: [{ ...read, block: undefined }] }, { blocks: [{ ...read, block: 'e3' }] }, { blocks: [{ ...read, block: '2026-13-24/e3' }] },
    { blocks: [{ ...read, block: `${D}/e3/p1` }] }, { blocks: [{ ...read, block: `${D}/e 3` }] }, { back: [{ ...back, block: `${D}/e%%7` }] },
    { blocks: [{ ...read, start: T('19:30') }] }, { blocks: [{ ...read, start: D, end: '2026-12-25' }] }, { blocks: [{ ...read, end: T('24:00') }] },
    { blocks: [{ ...read, start: '2026-12-26T10:00', end: '2026-12-26T11:00' }] }, { blocks: [{ ...read, start: '2026-12-25T05:00', end: '2026-12-25T06:00' }] },
    { blocks: [{ ...read, start: '2026-12-23T19:00', end: '2026-12-23T19:30' }] }, { blocks: [{ ...read, end: '2026-12-25T19:00' }] },
    { blocks: [{ ...read, calendar: OTHER }] },
    { back: [{ ...back, title: '' }] }, { back: [{ ...back, title: 5 }] }, { back: [{ ...back, title: 'x'.repeat(1001) }] }, { back: [{ ...back, title: ' · 2×25' }] },
    { fill: [{ ...fill, title: ' ' }] }, { fill: [{ ...fill, end: undefined }] },
    { blocks: [read, read] }, { blocks: [read], out: [w.named('read', 3)] }, { back: [back, back] }, { out: [w.named('read', 3)], back: [{ ...back, block: `${D}/e3` }] },
    { blocks: [w.to('w1', 2, T('16:00'), T('17:00'))], out: [w.named('w2', 2)] }, // one block, two pieces
    { fill: Array(41).fill(fill) }, { fill: Array.from({ length: 5 }, (_, n) => ({ title: 'x', start: `2026-12-1${n}T10:00`, end: `2026-12-1${n}T10:30` })) },
    { blocks: [w.to('gym', 1, T('19:00'), T('20:00'))] }, // his own
  ];
  for (const rest of bad) {
    const r = await w.change(1, { ...gymTo18(w), rest });
    assert.equal(r.kind, 'bad', JSON.stringify(rest).slice(0, 200));
  }
  assert.equal(w.calls.length, 0); // before anything is read
  // These are known only from the events themselves.
  for (const rest of [
    { blocks: [w.to('walk_1', 9, T('21:00'), T('21:30'))] }, // repeats
    { blocks: [w.to('tea', 3, T('21:00'), T('21:30'))] }, { out: [w.named('snack', 3)] }, // not that block
  ]) assert.equal((await w.change(1, { ...gymTo18(w), rest })).kind, 'bad', JSON.stringify(rest));
  for (const more of [{ event: 'w1' }, { event: 'b1' }]) { // his own block, by another piece
    const r = await w.change(1, { kind: 'delete', etag: '"1"', ...more, rest: { out: [w.named('w2', 2)] } });
    assert.equal(r.kind, 'bad');
  }
  assert.equal(w.writes().length, 0);
  assert.equal(w.rows.size, 0);
});

test('done and repair are for the Schedule calendar only', async () => {
  const w = setup();
  const { rest } = gymTo18(w);
  const math = { calendar: OTHER, event: 'math', etag: '"1"' };
  for (const more of [
    { calendar: OTHER, kind: 'repair', rest }, { ...math, kind: 'done', ended: T('08:40') },
    { kind: 'repair' }, { kind: 'repair', rest: {} }, { kind: 'repair', event: 'gym', etag: '"1"', rest },
  ]) assert.equal((await w.change(1, more)).kind, 'bad', JSON.stringify(more).slice(0, 120));
  assert.equal(w.calls.length, 0);
});

test('an id that Google does not know is gone: the rest is left, and nothing of another calendar is touched', async () => {
  for (const event of ['nothere', 'math']) {
    const w = setup();
    const r = await w.change(1, gymTo18(w, { out: [{ event, etag: '"1"', block: `${D}/e8` }] }));
    assert.deepEqual([r.ok, r.rest], [true, 'left']);
    assert.equal(w.times('gym'), '18:00-19:00');
    assert.equal(w.writes().length, 1);
    assert.equal(w.event('math', OTHER).etag, '"1"');
  }
});

// ---------- his own event in another calendar ----------

test('an event of his in another calendar takes blocks of Schedule with it: one row, one undo', async () => {
  const math = { calendar: OTHER, event: 'math', etag: '"1"' };
  const days = { [D]: D24.replace('## Notes', '## Events\n- 08:00–09:00 Math\n\n## Notes') };
  for (const own of [
    { ...math, kind: 'move', start: T('18:00'), end: T('19:00') }, { calendar: OTHER, kind: 'create', title: 'Party', start: T('18:00'), end: T('19:00') },
    { ...math, kind: 'edit', title: 'Sums' }, { ...math, kind: 'delete' },
  ]) {
    const w = setup({ days });
    const before = w.all();
    const body = { ...own, mail: true, rest: gymTo18(w).rest };
    const r = await w.change(1, body);
    assert.deepEqual([r.ok, r.rest], [true, 'done'], own.kind);
    assert.deepEqual(r.events.map((e) => e.schedule), [false, ...Array(5).fill(true)]);
    assert.equal(r.event.calendar, OTHER);
    assert.deepEqual(['read', 'w1'].map(w.times), ['19:00-19:30', '16:00-16:25']);
    assert.notEqual(w.day(D), days[D]); // his own part, under Events
    assert.deepEqual(w.writes().map((c) => c.url.searchParams.get('sendUpdates')), ['all', ...Array(5).fill('none')]); // guests hear of his event only
    assert.equal(w.rows.size, 1);
    assert.equal((await w.change(1, body)).rest, 'done');
    const u = await w.undo(2, 1);
    assert.deepEqual([u.ok, u.rest], [true, 'done']);
    for (const [k, e] of Object.entries(before)) assert.deepEqual(w.all()[k], e);
    assert.equal(w.live().length, Object.keys(EVENTS).length);
    assert.equal(w.day(D), days[D]);
  }
});

test('there too: a stale rest is left, and one that names an event outside Schedule is refused', async () => {
  const w = setup();
  const move = { calendar: OTHER, event: 'math', etag: '"1"', kind: 'move', start: T('18:00'), end: T('19:00') };
  const { rest } = gymTo18(w);
  for (const out of [[{ event: 'math', etag: '"1"', block: `${D}/e8` }], [{ ...w.named('snack', 4), calendar: OTHER }]]) {
    assert.equal((await w.change(1, { ...move, rest: { out } })).kind, 'bad');
  }
  assert.equal(w.writes().length, 0);
  w.edited('read', {});
  assert.equal((await w.change(1, { ...move, rest })).rest, 'left');
  assert.equal(w.writes().length, 1);
  assert.equal(w.event('math', OTHER).start.dateTime, `${T('18:00')}:00+02:00`);
});

test('trouble reading the rest does not stop his own change', async () => {
  for (const status of [403, 500]) {
    const w = setup({ fail: (c) => (c.url.searchParams.get('singleEvents') ? status : null) });
    const r = await w.change(1, gymTo18(w));
    assert.deepEqual([r.ok, r.rest], [true, 'left']);
    assert.equal(w.times('gym'), '18:00-19:00');
    assert.equal((await w.change(2, { kind: 'repair', rest: { out: [w.named('read', 3)] } })).ok, false); // it has no own one
  }
});

test('the id of his own event is checked as well', async () => {
  const w = setup();
  for (const event of ['..', '.', 'a/b', 'a b', '', 7]) assert.equal((await w.change(1, { kind: 'delete', event, etag: '"1"' })).kind, 'bad', String(event));
  assert.equal(w.calls.length, 0);
});

test('the calls to Google are bounded: too much for one request is left', async () => {
  const w = setup();
  const back = Array.from({ length: 12 }, (_, n) => ({ block: `${D}/x${n}`, title: 'Long · 8×25', start: T('08:00'), end: T('12:20') }));
  const r = await w.change(1, gymTo18(w, { blocks: [], back }));
  assert.equal(r.rest, 'left');
  assert.equal(w.writes().length, 1);
});

// ---------- Done ----------

const done = (w, event, ended, more = {}) => ({ kind: 'done', event, etag: w.etag(event), ended: ended.length === 5 ? T(ended) : ended, ...more });

test('Done sets the real end, early, late or just then, and ticks the line; undo takes both back', async () => {
  for (const [clock, came] of [['10:40', '10:40'], ['11:25', '11:25'], ['11:00', '11:00']]) {
    const w = setup();
    const before = w.all();
    const body = done(w, 'gym', clock, { began: T('09:50') });
    const r = await w.change(1, body);
    assert.equal(r.ok, true);
    assert.equal(w.times('gym'), `10:00-${came}`);
    assert.equal(w.line('e1'), `- [x] 10:00–${came} Gym %%id:e1 routine:gym split:Legs began:09:50 ended:${came} len:60%%`);
    const n = w.writes().length;
    assert.equal((await w.change(1, body)).again, true);
    assert.equal(w.writes().length, n);
    assert.equal((await w.undo(2, 1)).ok, true);
    assert.deepEqual(w.all(), before);
    assert.equal(w.day(D), D24);
    await w.undo(3, 2);
    assert.match(w.line('e1'), /^- \[x\]/);
  }
});

test('Done with the rest of the day is one action', async () => {
  const w = setup();
  const before = w.all();
  const r = await w.change(1, done(w, 'gym', '11:30', { rest: { blocks: [w.to('w1', 2, T('12:30'), T('13:30'))] } }));
  assert.equal(r.rest, 'done');
  assert.deepEqual(['gym', 'w1'].map(w.times), ['10:00-11:30', '12:30-12:55']);
  await w.undo(2, 1);
  assert.deepEqual(w.all(), before);
  assert.equal(w.day(D), D24);
});

test('Done after midnight ends the block of the evening before', async () => {
  const w = setup();
  w.edited('read', { start: at(T('23:30')), end: at(T('23:55')) });
  const r = await w.change(1, done(w, 'read', '2026-12-25T00:10'));
  assert.equal(r.ok, true);
  assert.equal(w.event('read').end.dateTime, '2026-12-25T00:10:00+02:00');
  assert.match(w.line('e3'), /^- \[x\] \S+–00:10 Reading/);
  // A block of that night which stands on the next date keeps its line, too.
  const x = setup();
  x.edited('read', { start: at('2026-12-25T00:10'), end: at('2026-12-25T00:40') });
  await x.change(1, done(x, 'read', '2026-12-25T00:30'));
  assert.match(x.line('e3'), /^- \[x\] \S+–00:30 Reading/);
  assert.equal(x.commits.length, 1);
  assert.equal(x.day('2026-12-25'), undefined);
  assert.equal(x.own('read').ingestureId, `${D}/e3`);
});

test('Done on a Pomodoro block cuts it again as the planner would', async () => {
  // 40 of 60 minutes: under 50 it is one piece of work.
  const w = setup();
  const before = w.all();
  assert.equal((await w.change(1, done(w, 'w1', '12:40'))).ok, true);
  assert.deepEqual(PIECES.map(w.times), ['12:00-12:40', 'gone', 'gone', 'gone']);
  assert.match(w.line('e2'), /^- \[x\] 12:00–12:40 Essay · 1×25 %%id:e2 goal:"Test" ended:12:40 len:60%%$/);
  await w.undo(2, 1);
  assert.deepEqual(w.all(), before);
  assert.equal(w.day(D), D24);
  // 95 minutes: new pieces, with the look and the label of the others.
  const x = setup();
  const r = await x.change(1, done(x, 'w1', '13:35'));
  assert.deepEqual(PIECES.map(x.times), ['12:00-12:25', '12:25-12:30', '12:30-12:55', '12:55-13:00']);
  assert.deepEqual(r.events.slice(4).map((e) => [e.title, x.own(e.id).ingestureId, e.start, e.end]), [
    ['Essay', `${D}/e2/p5`, T('13:00'), T('13:25')], ['Break', `${D}/e2/p6`, T('13:25'), T('13:35')]]);
  await x.undo(2, 1);
  assert.equal(x.live().length, Object.keys(EVENTS).length);
});

test('a piece that was moved apart is not pulled back, and nothing is made up in between', async () => {
  for (const [event, ended] of [['w1', '12:40'], ['w2', '20:20']]) {
    const w = setup();
    w.edited('w2', { start: at(T('20:00')), end: at(T('20:25')) });
    const r = await w.change(1, done(w, event, ended));
    assert.equal(r.kind, 'changed');
    assert.equal(r.events.length, 4);
    assert.equal(w.writes().length, 0);
  }
});

test('a Pomodoro block of a whole day is refused, not tried for ever', async () => {
  const w = setup();
  assert.equal((await w.change(1, { kind: 'move', event: 'w1', etag: '"1"', start: T('00:00'), end: '2026-12-25T00:00' })).kind, 'bad');
});

test('Done is refused when it cannot be right', async () => {
  const w = setup();
  for (const more of [{ ended: '10:40' }, { ended: D }, { ended: undefined }, { began: '09:50' }, { began: T('10:41') }, { etag: '' }]) {
    assert.equal((await w.change(1, { ...done(w, 'gym', '10:40'), ...more })).kind, 'bad', JSON.stringify(more));
  }
  for (const when of ['10:00', '09:00', '2026-12-25T10:00', '2026-12-28T10:00']) assert.equal((await w.change(1, done(w, 'gym', when))).kind, 'bad', when);
  assert.equal((await w.change(1, { ...done(w, 'gym', '10:40'), etag: '"0"' })).kind, 'changed');
  assert.equal(w.writes().length, 0);
});

test('undo of a Done is refused after another change', async () => {
  const w = setup();
  await w.change(1, done(w, 'gym', '10:40'));
  await w.change(2, { kind: 'edit', event: 'gym', etag: w.etag('gym'), title: 'Legs' });
  assert.equal((await w.undo(3, 1)).kind, 'changed');
  assert.equal(w.times('gym'), '10:00-10:40');
});

// ---------- the day file with the rest ----------

const EXTRA = { title: 'Extra reading', start: T('10:00'), end: T('10:30') };
const noFiles = (is) => ({ fail: (c) => (c.to === 'api' && is.down ? 500 : null) });

test('a block that finds no room, one that gets a place again and a reading: each has its line', async () => {
  const events = { ...EVENTS };
  delete events[`${SCHEDULE}/snack`];
  const text = D24.replace('- [ ] 15:00–15:30 Snack %%id:e4 routine:meal-prep%%', '- [>] 15:00–15:30 Snack %%id:e4 routine:meal-prep why:"no room after a change"%%');
  const w = setup({ events, days: { [D]: text } });
  const r = await w.change(1, gymTo18(w, { blocks: [], out: [w.named('read', 3)], back: [{ block: `${D}/e4`, title: 'Snack', start: T('16:00'), end: T('16:30') }], fill: [EXTRA] }));
  assert.equal(r.dayFile, 'written'); // the answer waits when something went
  assert.equal(w.line('e3'), '- [>] 18:00–18:30 Reading %%id:e3 routine:reading why:"no room after a change"%%');
  assert.equal(w.line('e4'), '- [ ] 16:00–16:30 Snack %%id:e4 routine:meal-prep was:15:00%%');
  assert.equal(w.line('f0000001'), '- [ ] 10:00–10:30 Extra reading %%id:f0000001 routine:reading fill:yes%%');
  assert.doesNotMatch(w.day(D), /\[-\]/);
  assert.equal(w.commits.length, 1);
  await w.undo(2, 1);
  assert.equal(w.day(D), text);
});

test('undo after he ticked one of them keeps the tick and takes the others back', async () => {
  const w = setup();
  await w.change(1, gymTo18(w, { fill: [EXTRA] }));
  w.putDay(D, w.day(D).replace('- [ ] 19:00', '- [x] 19:00'));
  assert.equal((await w.undo(2, 1)).ok, true);
  assert.equal(w.day(D), D24.replace('- [ ] 18:00', '- [x] 18:00'));
});

test('a block of the rest that undo leaves keeps its line', async () => {
  const w = setup();
  await w.change(1, gymTo18(w));
  const read = w.line('e3');
  w.edited('read', { summary: 'Reading' });
  assert.equal((await w.undo(2, 1)).rest, 'left');
  assert.equal(w.line('e3'), read);
  assert.match(w.line('e1'), /10:00–11:00 Gym %%id:e1 routine:gym split:Legs%%$/);
  assert.match(w.line('e2'), /12:00–13:00/);
});

test('undo does not bring a block back twice, when a later change gave it a place', async () => {
  const w = setup();
  await w.change(1, gymTo18(w, { blocks: [], out: [w.named('snack', 4)] }));
  await w.change(2, { kind: 'repair', rest: { back: [{ block: `${D}/e4`, title: 'Snack', start: T('16:00'), end: T('16:30') }] } });
  const r = await w.undo(3, 1);
  assert.deepEqual([r.ok, r.rest], [true, 'left']);
  assert.deepEqual(w.live().filter((e) => e.summary === 'Snack').map((e) => e.start.dateTime), [at(T('16:00')).dateTime]);
  assert.match(w.line('e4'), /^- \[ \] 16:00–16:30 Snack/);
  assert.match(w.line('e1'), /10:00–11:00/);
});

test('two blocks at one time come back in their own order', async () => {
  const text = D24.replace('- [ ] 18:00–18:30 Reading %%id:e3 routine:reading%%', '- [ ] 18:00–18:30 Reading %%id:e3 routine:reading%%\n- [ ] 18:00–18:15 Tidy %%id:e5 routine:home%%');
  const w = setup({ days: { [D]: text } });
  await w.change(1, gymTo18(w));
  assert.deepEqual(ids(w), ['e4', 'e2', 'e5', 'e1', 'e3']);
  await w.undo(2, 1);
  assert.equal(w.day(D), text);
});

test('a day without a file gets no lines of the rest', async () => {
  const w = setup({ days: {} });
  const r = await w.change(1, { ...gymTo18(w, { fill: [EXTRA] }), kind: 'repair', event: undefined, etag: undefined, start: undefined, end: undefined });
  assert.deepEqual([r.ok, r.rest], [true, 'done']);
  assert.equal(w.day(D), undefined);
});

test('an event of another calendar and the rest are one save as well', async () => {
  const days = { [D]: D24.replace('## Notes', '## Events\n- 08:00–09:00 Math\n\n## Notes') };
  const w = setup({ days });
  await w.change(1, { calendar: OTHER, event: 'math', etag: '"1"', kind: 'move', start: T('18:00'), end: T('19:00'), rest: gymTo18(w).rest });
  assert.equal(w.commits.length, 1);
  assert.match(w.day(D), /## Events\n- 18:00–19:00 Math/);
  assert.match(w.line('e3'), /19:00–19:30 Reading %%id:e3 routine:reading was:18:00%%$/);
  await w.undo(2, 1);
  assert.equal(w.day(D), days[D]);
});

// ---------- the day file cannot be saved ----------

const withOut = (w) => gymTo18(w, { blocks: [w.to('read', 3, T('19:00'), T('19:30'))], out: [w.named('snack', 4), w.named('w1', 2)] });

test('when the file cannot be saved, what went is back in the calendar and the answer says so', async () => {
  const is = { down: true };
  const w = setup(noFiles(is));
  const before = w.all();
  const body = withOut(w);
  const r = await w.change(1, body);
  assert.deepEqual([r.ok, r.rest, r.dayFile], [true, 'left', 'failed']);
  assert.deepEqual(['gym', 'read', 'snack', ...PIECES].map(w.times), ['18:00-19:00', '19:00-19:30', '15:00-15:30', '12:00-12:25', '12:25-12:30', '12:30-12:55', '12:55-13:00']);
  assert.equal(w.own('read').ingestureRepair, `${T('19:00')}/${T('19:30')}`); // no edit of his
  assert.equal(w.day(D), D24);
  const snack = r.events.find((e) => e.id === 'snack');
  assert.deepEqual([snack.gone, snack.start, snack.etag, snack.was], [false, T('15:00'), w.etag('snack'), '"1"']);
  // Sent again it writes the lines of what did move, and leaves the others.
  is.down = false;
  const again = await w.change(1, body);
  assert.deepEqual([again.rest, again.dayFile], ['left', 'written']);
  assert.match(w.line('e1'), /18:00–19:00/);
  assert.match(w.line('e3'), /19:00–19:30/);
  assert.match(w.line('e4'), /^- \[ \] 15:00/);
  assert.match(w.line('e2'), /^- \[ \] 12:00/);
  assert.equal((await w.undo(2, 1)).rest, 'done');
  assert.deepEqual(w.all(), before);
  assert.equal(w.day(D), D24);
});

test('a repair that only took out, and whose file failed, left nothing to take back', async () => {
  const w = setup(noFiles({ down: true }));
  const r = await w.change(1, { kind: 'repair', rest: { out: [w.named('snack', 4)] } });
  assert.deepEqual([r.ok, r.rest, r.dayFile, w.times('snack')], [true, 'left', 'failed', '15:00-15:30']);
  assert.equal((await w.undo(2, 1)).kind, 'gone');
});

test('an undo whose file cannot be saved puts the reading back that it took away', async () => {
  const is = { down: false };
  const w = setup(noFiles(is));
  await w.change(1, gymTo18(w, { fill: [EXTRA] }));
  is.down = true;
  const r = await w.undo(2, 1);
  assert.deepEqual([r.ok, r.rest, r.dayFile], [true, 'left', 'failed']);
  assert.equal(w.live().filter((e) => e.summary === 'Extra reading').length, 1);
});

test('when Google fails there too, the next request finishes the file', async () => {
  let clock = NOW;
  const is = { down: true };
  const w = setup({
    now: () => clock, pause: () => new Promise((done) => { setTimeout(done, 200); }),
    fail: (c) => (is.down && (c.to === 'api' || (c.events && c.method === 'PATCH' && c.body.status === 'confirmed')) ? 500 : null),
  });
  const r = await w.change(1, withOut(w));
  assert.equal(r.dayFile, 'failed');
  assert.equal(w.times('snack'), 'gone');
  assert.equal(w.rows.get(uuid(1)).after.dayFile, 'writing');
  is.down = false;
  clock += 60000;
  const files = w.calls.length;
  await w.change(2, { kind: 'edit', event: 'tea', etag: '"1"', title: 'Green tea' });
  assert.match(w.line('e4'), /^- \[>\] .* why:"no room after a change"%%$/);
  assert.match(w.line('e2'), /^- \[>\]/);
  const order = w.calls.slice(files).filter((c) => c.to === 'api' || c.body?.summary).map((c) => c.to);
  assert.equal(order.at(-1), 'www'); // first the old file, then what is asked
  assert.equal(w.rows.get(uuid(1)).after.dayFile, 'written');
  assert.equal(w.rows.get(uuid(1)).after.claim, undefined);
  await w.undo(3, 1);
  assert.equal(w.day(D), D24);
});

// The function dies at a commit: before it reaches the vault or just after, when nobody hears of it. Its
// request never ends, and what works on goes on with a new copy when the claim has run out.
function mortal(options = {}) {
  const s = { clock: NOW, at: null };
  const never = () => new Promise(() => {});
  const wrap = (fetchFn) => async (url, init) => {
    if (s.dead) return never();
    if (!s.at || !String(init?.body).includes('createCommitOnBranch')) return fetchFn(url, init);
    if (s.at === 'after') await fetchFn(url, init);
    s.dead = true;
    s.fall();
    return never();
  };
  const w = setup({ now: () => s.clock, wrap, pause: async (ms) => { if (ms === 5000) await new Promise((done) => { setTimeout(done, 200); }); }, ...options });
  const dies = async (at, ask) => {
    const fell = new Promise((done) => { s.fall = done; });
    s.at = at;
    await Promise.race([ask(), fell]);
    assert.equal(s.dead, true);
    Object.assign(s, { at: null, dead: false });
    w.fresh();
  };
  return { ...w, dies, wait: (ms = 420001) => { s.clock += ms; w.fresh(); } };
}

const OTHER_DAY = '2026-12-25';
const TWO_DAYS = { [D]: D24, [OTHER_DAY]: D24.replace(D, OTHER_DAY).replaceAll('id:e', 'id:g') };
const WITH_EVENTS = { ...TWO_DAYS, [D]: D24.replace('## Notes', '## Events\n- 08:00–09:00 Math\n\n## Notes') };
const BODIES = {
  'a repair': (w) => ({ ...withOut(w), rest: { ...withOut(w).rest, fill: [EXTRA] } }),
  'a move to another day': (w) => ({ kind: 'move', event: 'w1', etag: '"1"', start: `${OTHER_DAY}T20:00`, end: `${OTHER_DAY}T21:00`, rest: { blocks: [w.to('read', 3, T('19:00'), T('19:30'))], out: [w.named('snack', 4)] } }),
  'a Done': (w) => ({ kind: 'done', event: 'w1', etag: '"1"', ended: T('12:40'), began: T('11:55'), rest: { fill: [EXTRA] } }),
  'an event elsewhere': () => ({ calendar: OTHER, kind: 'move', event: 'math', etag: '"1"', start: T('16:00'), end: T('17:00') }),
};
const both = (w) => [w.day(D), w.day(OTHER_DAY)];
const TEA = { kind: 'edit', event: 'tea', etag: '"1"', title: 'Green tea' };

test('a request that died at its commit, before or after it, is finished, and undo is exact', async () => {
  const days = WITH_EVENTS;
  for (const [name, make] of Object.entries(BODIES)) {
    const good = setup({ days });
    await good.change(1, make(good));
    for (const at of ['before', 'after']) {
      for (const how of ['same', 'other', 'undo', 'edited']) {
        const what = `${name}, ${at} the commit, ${how}`;
        const w = mortal({ days });
        const [body, before] = [make(w), w.live().map(({ etag: _, ...e }) => e)];
        await w.dies(at, () => w.change(1, body));
        assert.deepEqual(both(w), at === 'after' ? both(good) : [days[D], days[OTHER_DAY]], what);
        assert.equal((await w.change(1, body)).dayFile, 'writing', what); // it may still be at it
        w.wait();
        const more = (l) => l.replace('Keep.', 'Keep. More.');
        if (how === 'edited') w.putDay(D, more(w.day(D)));
        if (how === 'other' || how === 'edited') await w.change(8, TEA);
        if (how === 'same') assert.equal((await w.change(1, body)).dayFile, 'written', what);
        if (how !== 'undo') assert.deepEqual(both(w), how === 'edited' ? [more(good.day(D)), good.day(OTHER_DAY)] : both(good), what);
        if (how !== 'undo') assert.equal(w.rows.get(uuid(1)).after.saving, undefined, what);
        assert.equal((await w.undo(2, 1)).ok, true, what);
        assert.deepEqual(both(w), [how === 'edited' ? more(days[D]) : days[D], days[OTHER_DAY]], what);
        const now = w.live().map(({ etag: _, ...e }) => (e.id === 'tea' ? { ...e, summary: 'Tea' } : e));
        assert.deepEqual(now, before, what);
      }
    }
  }
});

test('an undo that died at its commit is finished, and can itself be undone', async () => {
  for (const [name, make] of Object.entries(BODIES)) {
    for (const at of ['before', 'after']) {
      for (const how of ['same', 'other', 'undo']) {
        const what = `${name}, ${at} the commit, ${how}`;
        const w = mortal({ days: WITH_EVENTS });
        await w.change(1, make(w));
        const made = both(w);
        await w.dies(at, () => w.undo(2, 1));
        w.wait();
        if (how === 'same') await w.undo(2, 1);
        if (how === 'other') await w.change(8, TEA);
        if (how !== 'undo') assert.deepEqual(both(w), [WITH_EVENTS[D], WITH_EVENTS[OTHER_DAY]], what);
        assert.equal((await w.undo(3, 2)).ok, true, what);
        assert.deepEqual(both(w), made, what);
      }
    }
  }
});

test('he changed the lines after a commit nobody heard of: it is still known to have landed', async () => {
  const w = mortal();
  const body = { kind: 'move', event: 'gym', etag: '"1"', start: T('18:00'), end: T('19:00') };
  await w.dies('after', () => w.change(1, body));
  w.putDay(D, w.day(D).replace('- [ ] 18:00–19:00', '- [x] 18:00–19:00'));
  w.wait();
  await w.change(1, body);
  assert.match(w.line('e1'), /^- \[x\] 18:00–19:00/);
  await w.undo(2, 1);
  assert.equal(w.line('e1'), '- [x] 10:00–11:00 Gym %%id:e1 routine:gym split:Legs%%');
});

// A commit whose answer is lost; after it GitHub does not answer until `is.back`.
function lost(is, options) {
  return setup({
    loseReply: (c) => c.to === 'api' && c.body.query.startsWith('mutation') && !is.lost && (is.lost = true),
    fail: (c) => (is.lost && !is.back && c.to === 'api' ? 503 : null), ...options,
  });
}

// Open lines whose event is not in the calendar: the planner would read each as deleted by him.
// (The other day's own lines have no events here.) `but`: ids that do not count.
const orphans = (w, but = []) => [D, OTHER_DAY].flatMap((day) => parseDay(w.day(day) ?? '').items
  .filter((i) => !i.id.startsWith('g') && !but.includes(i.id) && i.state === 'open' && !w.live().some((e) => e.extendedProperties?.private?.ingestureId?.replace(/\/p\d+$/, '') === `${day}/${i.id}`)).map((i) => `${day}/${i.id}`));
const bare = (w) => w.live().map(({ etag: _, ...e }) => (e.id === 'tea' ? { ...e, summary: 'Tea' } : e));

test('in doubt whether the file was saved, what went is back in the calendar, and all agrees later', async () => {
  const names = ['a repair', 'a move to another day', 'a Done'];
  for (const name of names) for (const undoing of [false, true]) for (const landed of [true, false]) for (const blind of [true, false]) for (const how of ['same', 'other', 'undo', 'nothing']) {
    const what = `${undoing ? 'undo of ' : ''}${name}, ${landed ? '' : 'not '}landed, reads ${blind ? 'fail' : 'work'}, ${how}`;
    // In doubt, his own block that went to another day has the label of one of its two lines only.
    const own = name === 'a move to another day' ? ['e2', 'c000000'] : [];
    const is = {}; // `on`: from now on GitHub is in trouble; `sent`: a commit was sent; `watch`: after the answer
    let w;
    const wrap = (fetchFn) => async (url, init) => {
      const res = await fetchFn(url, init);
      if (is.watch) assert.deepEqual(orphans(w, own), [], what);
      return res;
    };
    let clock = NOW;
    const isCommit = (c) => c.body.query.startsWith('mutation');
    w = setup({
      days: TWO_DAYS, wrap, now: () => clock, pause: async (ms) => { if (ms === 5000) await new Promise((done) => { setTimeout(done, 200); }); },
      loseReply: (c) => c.to === 'api' && is.on && landed && isCommit(c) && !is.sent && (is.sent = true),
      fail: (c) => {
        if (c.to !== 'api' || !is.on) return null;
        if (isCommit(c)) return landed && !is.sent ? null : (is.sent = true) && 503;
        return blind && is.sent ? 503 : null;
      },
    });
    const body = BODIES[name](w);
    const start = [both(w), bare(w)];
    if (undoing) await w.change(1, body);
    const from = [both(w), bare(w)]; // before the action in doubt
    const [ask, number] = undoing ? [() => w.undo(2, 1), 2] : [() => w.change(1, body), 1];
    is.on = true;
    const r = await ask();
    const goesOut = undoing ? !!body.rest.fill : !!body.rest.out;
    const isSaved = landed && !blind;
    assert.equal(r.ok, true, what);
    // Without an event that goes the answer does not wait for the files.
    if (goesOut) assert.deepEqual([r.rest, r.dayFile], isSaved ? ['done', 'written'] : ['left', 'failed'], what);
    assert.deepEqual(orphans(w, isSaved ? [] : own), [], what);
    if (goesOut && !isSaved) assert.equal(w.rows.get(uuid(number)).after.dayFile, blind ? 'writing' : 'failed', what);
    if (how === 'nothing') continue;

    const next = { same: ask, other: () => w.change(8, TEA), undo: () => w.undo(9, number) }[how];
    is.watch = how !== 'undo';
    clock += 61000;
    if (how !== 'undo') await next(); // still in trouble
    else if (blind) assert.equal((await next()).kind, 'busy', what);
    assert.deepEqual(orphans(w, own), [], what);
    is.on = false;
    clock += 61000;
    const last = await next();
    assert.equal(last.ok, true, what);
    if (how === 'same') assert.notEqual(last.dayFile, 'failed', what);
    if (how === 'other') assert.match(w.rows.get(uuid(number)).after.dayFile, /written|none/, what);
    assert.deepEqual(orphans(w), [], what);
    is.watch = false;
    if (how !== 'undo') assert.equal((await w.undo(9, number)).ok, true, what);
    assert.deepEqual([both(w), bare(w)], undoing ? from : start, what);
  }
});

test('a request that died, and GitHub does not answer the next one either: what went is back', async () => {
  for (const at of ['before', 'after']) {
    const is = {};
    const w = mortal({ fail: (c) => (is.down && c.to === 'api' ? 503 : null) });
    const body = BODIES['a repair'](w);
    await w.dies(at, () => w.change(1, body));
    is.down = true;
    w.wait();
    const r = await w.change(1, body);
    assert.deepEqual([r.rest, r.dayFile, orphans(w)], ['left', 'failed', []], at);
    assert.equal(r.events.find((e) => e.id === 'snack').etag, w.etag('snack'));
    is.down = false;
    assert.equal((await w.change(1, body)).dayFile, 'written');
    assert.match(w.line('e4'), /^- \[ \] 15:00/);
    await w.undo(2, 1);
    assert.equal(w.day(D), D24, at);
  }
});

test('lines that are taken back because of a label, and nobody knows whether they were: what went is back', async () => {
  for (const landed of [true, false]) {
    const is = { commits: 0 };
    const isCommit = (c) => c.to === 'api' && c.body.query.startsWith('mutation');
    const w = setup({
      days: TWO_DAYS,
      loseReply: (c) => isCommit(c) && landed && is.commits === 2 && !is.back,
      fail: (c) => {
        if (is.back) return null;
        if (c.events && c.method === 'PATCH' && c.body.extendedProperties?.private?.ingestureId?.startsWith(OTHER_DAY)) return 403;
        if (isCommit(c)) return (is.commits += 1) === 2 && !landed ? 503 : null;
        return c.to === 'api' && is.commits >= 2 ? 503 : null;
      },
    });
    const before = bare(w);
    const body = BODIES['a move to another day'](w);
    const r = await w.change(1, body);
    assert.deepEqual([r.rest, r.dayFile, orphans(w).filter((b) => b.endsWith('/e4'))], ['left', 'failed', []]);
    is.back = true;
    assert.equal((await w.change(1, body)).dayFile, 'written');
    assert.deepEqual(orphans(w), []);
    assert.equal((await w.undo(2, 1)).ok, true);
    assert.deepEqual([both(w), bare(w)], [[TWO_DAYS[D], TWO_DAYS[OTHER_DAY]], before]);
  }
});

test('what he does with an event that came back in doubt is his', async () => {
  const cases = {
    moved: [(w) => w.change(2, { kind: 'move', event: 'snack', etag: w.etag('snack'), start: T('21:00'), end: T('21:30') }), /^- \[ \] 21:00–21:30 /],
    deleted: [(w) => w.change(2, { kind: 'delete', event: 'snack', etag: w.etag('snack') }), /^- \[[>-]\] /],
    'moved elsewhere': [(w) => w.edited('snack', { start: at(T('21:00')), end: at(T('21:30')) }), /^- \[ \] 15:00/], // the planner's check then gives it the new time
    'deleted elsewhere': [(w) => w.edited('snack', { status: 'cancelled' }), /^- \[>\] /],
  };
  for (const [name, [his, line]] of Object.entries(cases)) {
    const is = {};
    const w = lost(is);
    const body = BODIES['a repair'](w);
    await w.change(1, body);
    is.back = true;
    await his(w);
    assert.equal((await w.change(1, body)).dayFile, 'written', name);
    assert.match(w.line('e4'), line, name);
    assert.deepEqual(orphans(w), [], name);
  }
});

// GitHub in trouble until `is.back`, and a clock. `reads`: only the commits fail, so the line was seen at the first try.
function outage({ reads = false, ...options } = {}) {
  const is = { clock: NOW };
  const w = setup({
    now: () => is.clock, pause: async (ms) => { if (ms === 5000) await new Promise((done) => { setTimeout(done, 200); }); },
    fail: (c) => (c.to === 'api' && !is.back && !(reads && !c.body.query.startsWith('mutation')) ? 500 : null), ...options,
  });
  const later = (ms = 61000) => { is.clock += ms; w.fresh(); };
  let n = 100;
  return { ...w, is, later, any: () => { n += 1; return w.change(n, { kind: 'edit', event: 'tea', etag: w.etag('tea'), title: `Tea ${n}` }).then((x) => assert.equal(x.ok, true)); } };
}
const redo = (w, id, how) => {
  const line = w.line(id);
  w.putDay(D, w.day(D).replace(line, how(line)));
  return w.line(id);
};
const HIS = {
  tick: (l) => l.replace('- [ ]', '- [x]'),
  skip: (l) => l.replace('- [ ]', '- [-]').replace(/%%$/, ' skip:"tired"%%'),
  'another day': (l) => l.replace('- [ ]', '- [>]').replace(/%%$/, ' to:2026-12-27 why:"your request"%%'),
  'the planner puts it elsewhere': (l) => l.replace(/\d\d:\d\d–\d\d:\d\d/, '13:15–13:45'),
};

test('what stands in the file by now wins over an action whose file is written later', async () => {
  const gym = (more) => () => ({ event: 'gym', etag: '"1"', ...more });
  const cases = {
    'a move': [gym({ kind: 'move', start: T('16:00'), end: T('17:00') }), ['e1']],
    'a move to another day': [gym({ kind: 'move', start: `${OTHER_DAY}T16:00`, end: `${OTHER_DAY}T17:00` }), ['e1']],
    'a Done': [gym({ kind: 'done', ended: T('10:40') }), ['e1']],
    'a repair': [(w) => ({ ...withOut(w), rest: { ...withOut(w).rest, fill: [EXTRA] } }), ['e1', 'e3', 'e4', 'e2']],
    'a delete': [gym({ kind: 'delete' }), ['e1']],
  };
  for (const [name, [make, lines]] of Object.entries(cases)) for (const id of lines) for (const [his, how] of Object.entries(HIS)) {
    for (const reads of [true, false]) for (const then of ['same', 'other', 'undo']) for (const wait of [61000, 6 * 864e5]) {
      const what = `${name}, ${id}: ${his}, ${reads ? 'line seen' : 'line never seen'}, ${then}, ${wait}`;
      const w = outage({ reads, days: TWO_DAYS });
      const body = make(w);
      assert.equal((await w.change(1, body)).ok, true, what);
      const line = redo(w, id, how);
      w.is.back = true;
      w.later(wait);
      if (then === 'same') assert.notEqual((await w.change(1, body)).dayFile, 'failed', what);
      if (then === 'other') await w.any();
      if (then === 'undo') assert.equal((await w.undo(2, 1)).ok, true, what);
      // Only a line that he deleted the event of cannot stay open.
      const isGone = name === 'a delete' && his.startsWith('the planner') && then !== 'undo';
      assert.equal(w.line(id), isGone ? line.replace('- [ ]', '- [-]').replace(/%%$/, ' skip:"removed in the app"%%') : line, what);
      assert.equal(w.day(OTHER_DAY), TWO_DAYS[OTHER_DAY], what); // no line for one he decided on
      assert.deepEqual(orphans(w), [], what);
      if (name !== 'a repair') continue;
      // The other lines are written, or were never changed.
      const others = { e1: /18:00–19:00/, e3: /19:00–19:30/, f0000001: /Extra reading/ };
      for (const [other, now] of Object.entries(others)) {
        if (other === id) continue;
        if (then === 'undo') assert.equal(w.line(other), D24.split('\n').find((l) => l.includes(`id:${other} `)), what);
        else assert.match(w.line(other), now, what);
      }
    }
  }
});

test('the same for an undo whose file is written later', async () => {
  for (const [his, how] of Object.entries(HIS)) for (const reads of [true, false]) for (const then of ['same', 'other']) {
    const what = `${his}, ${reads}, ${then}`;
    const w = outage({ reads, days: TWO_DAYS });
    w.is.back = true;
    await w.change(1, { kind: 'move', event: 'gym', etag: '"1"', start: T('16:00'), end: T('17:00'), rest: { blocks: [w.to('read', 3, T('19:00'), T('19:30'))] } });
    w.is.back = false;
    await w.undo(2, 1);
    const line = redo(w, 'e1', how);
    w.is.back = true;
    w.later();
    await (then === 'same' ? w.undo(2, 1) : w.any());
    assert.equal(w.line('e1'), line, what);
    assert.match(w.line('e3'), /18:00–18:30/, what);
    assert.deepEqual(orphans(w), [], what);
  }
});

test('a block that was ticked already when he moved it: his own request again opens it, another one never does', async () => {
  for (const then of ['same', 'other']) {
    const ticked = D24.replace('- [ ] 10:00', '- [x] 10:00');
    const w = outage({ reads: true, days: { [D]: ticked } });
    const body = { kind: 'move', event: 'gym', etag: '"1"', start: T('16:00'), end: T('17:00') };
    await w.change(1, body);
    w.is.back = true;
    w.later();
    await (then === 'same' ? w.change(1, body) : w.any());
    assert.match(w.line('e1'), then === 'same' ? /^- \[ \] 16:00/ : /^- \[x\] 10:00/);
  }
});

const tried = (w) => { const from = w.calls.length; return () => [...new Set(w.calls.slice(from).filter((c) => c.to === 'project' && c.method === 'PATCH' && c.body.after?.claim?.until > 1e12).map((c) => Number(c.url.searchParams.get('id').slice(3, 11))))].filter((n) => n < 100); };
const github = (w) => { const from = w.calls.length; return () => w.calls.slice(from).filter((c) => c.to === 'api').length; };
const SLOTS = [['gym', 1], ['read', 3], ['snack', 4], ['w1', 2]];
async function fourFailed(w) {
  for (const [i, [event]] of SLOTS.entries()) {
    await w.change(i + 1, { kind: 'edit', event, etag: w.etag(event), title: `New ${i}` });
    w.is.clock += 1000;
  }
}

test('while GitHub is away one old file is tried in a round, each in its turn', async () => {
  const w = outage();
  await fourFailed(w);
  const turns = [];
  for (let n = 0; n < 5; n++) {
    w.later();
    const [rows, calls] = [tried(w), github(w)];
    await w.any();
    turns.push([...rows()]);
    assert.ok(calls() <= 8, `${calls()} calls`); // those of the request itself too
  }
  // The fresh edits of "tea" stand in the queue as well, but nothing goes twice before all others went once.
  const order = turns.flat();
  assert.ok(turns.every((x) => x.length <= 1));
  assert.deepEqual(order.slice(0, 4), [1, 2, 3, 4]);
  w.is.back = true;
  for (let n = 0; n < 4; n++) { w.later(); await w.any(); } // nine wait: those of "tea" too
  for (const [i, [, e]] of SLOTS.entries()) assert.match(w.line(`e${e}`), new RegExp(`New ${i}`));
});

test('a file that cannot be read for another reason is given up, and holds up nothing', async () => {
  const is = {};
  const w = outage({ days: TWO_DAYS, unread: (day) => is.long && day === D });
  is.long = true;
  w.is.back = true;
  const body = withOut(w);
  assert.deepEqual([(await w.change(1, body)).dayFile, orphans(w)], ['failed', []]);
  w.later();
  await w.any();
  assert.equal(w.rows.get(uuid(1)).after.dayFile, 'none');
  w.later();
  const rows = tried(w);
  await w.any();
  assert.equal(rows().includes(1), false);
  assert.equal((await w.change(1, body)).dayFile, 'none'); // the app need not send it for ever
  is.long = false;
  assert.deepEqual(orphans(w), []);
  assert.equal((await w.undo(2, 1)).ok, true);
  assert.equal(w.day(D), TWO_DAYS[D]);
  assert.deepEqual(['gym', 'read', 'snack'].map(w.times), ['10:00-11:00', '18:00-18:30', '15:00-15:30']);
});

test('two days after it was made a row is given up, and what went is back', async () => {
  for (const at of [null, 'before', 'after']) {
    const is = {};
    const w = mortal({ days: TWO_DAYS, fail: (c) => (is.down && c.to === 'api' ? 401 : null) });
    if (at) await w.dies(at, () => w.change(1, withOut(w)));
    is.down = true;
    if (!at) await w.change(1, withOut(w));
    const tea = (n) => w.change(n, { ...TEA, etag: w.etag('tea'), title: `Tea ${n}` });
    w.wait(47 * 36e5);
    await tea(5);
    assert.match(w.rows.get(uuid(1)).after.dayFile, /writing|failed/);
    assert.deepEqual(orphans(w), [], at);
    w.wait(2 * 36e5);
    await tea(6); // tries one row; the other is in its turn next
    w.wait(61000);
    await tea(7);
    assert.equal(w.rows.get(uuid(1)).after.dayFile, 'none', at);
    assert.deepEqual(orphans(w), [], at);
    is.down = false;
    w.wait(61000);
    assert.equal((await w.undo(2, 1)).ok, true);
    assert.equal(w.day(D), TWO_DAYS[D], at);
  }
});

test('a block half back whose other pieces Google has no more does not keep its row for ever', async () => {
  const is = {};
  const gone = (c) => is.purged && c.events && /\/(b1|w2|b2)$/.test(c.url.pathname);
  const w = outage({ fail: (c) => (gone(c) ? 404 : !is.back && (c.to === 'api' || (c.events && c.method === 'PATCH' && c.body.status === 'confirmed' && !c.url.pathname.endsWith('/w1'))) ? 500 : null) });
  await w.change(1, { kind: 'repair', rest: { out: [w.named('w1', 2)] } });
  assert.deepEqual([w.times('w1'), w.times('w2')], ['12:00-12:25', 'gone']);
  Object.assign(is, { purged: true, back: true });
  w.later(3 * 864e5);
  await w.any();
  assert.equal(w.rows.get(uuid(1)).after.dayFile, 'none');
  assert.deepEqual(orphans(w), []);
});

test('he moves a block to another day, nobody knows whether that was saved, and he deletes it: its new line is skipped', async () => {
  for (const then of ['same', 'other']) {
    const is = {};
    let clock = NOW;
    const w = lost(is, { days: TWO_DAYS, now: () => clock });
    const body = { kind: 'move', event: 'gym', etag: '"1"', start: `${OTHER_DAY}T16:00`, end: `${OTHER_DAY}T17:00` };
    await w.change(1, body);
    is.back = true;
    await w.change(2, { kind: 'delete', event: 'gym', etag: w.etag('gym') });
    clock += 61000;
    await (then === 'same' ? w.change(1, body) : w.change(3, { ...TEA, etag: w.etag('tea') }));
    assert.match(w.day(OTHER_DAY), /- \[-\] 16:00–17:00 Gym .*skip:"removed in the app"%%/);
    assert.match(w.line('e1'), /^- \[>\]/);
    assert.deepEqual(orphans(w), []);
  }
});

test('he moves a block to another day, nobody knows whether that was saved, and he says Done: one line of it is left', async () => {
  const is = {};
  let clock = NOW;
  const w = lost(is, { days: TWO_DAYS, now: () => clock });
  await w.change(1, { kind: 'move', event: 'gym', etag: '"1"', start: `${OTHER_DAY}T16:00`, end: `${OTHER_DAY}T17:00` });
  is.back = true;
  await w.change(2, { kind: 'done', event: 'gym', etag: w.etag('gym'), ended: `${OTHER_DAY}T16:40` });
  clock += 61000;
  await w.change(3, { ...TEA, etag: w.etag('tea') });
  assert.match(w.line('e1'), /^- \[x\]/);
  assert.equal(w.day(OTHER_DAY), TWO_DAYS[OTHER_DAY]);
  assert.deepEqual(orphans(w), []);
});

test('he moves a block to another day twice, the first time in doubt: only the last line is open', async () => {
  for (const ticked of [false, true]) {
    const is = {};
    let clock = NOW;
    const w = lost(is, { days: TWO_DAYS, now: () => clock });
    const to = (start, end) => ({ kind: 'move', event: 'gym', etag: w.etag('gym'), start: `${OTHER_DAY}T${start}`, end: `${OTHER_DAY}T${end}` });
    await w.change(1, to('16:00', '17:00'));
    if (ticked) w.putDay(OTHER_DAY, w.day(OTHER_DAY).replace('- [ ] 16:00', '- [x] 16:00'));
    is.back = true;
    await w.change(20000002, to('20:00', '21:00')); // another number: its line has another id
    clock += 61000;
    await w.change(3, { ...TEA, etag: w.etag('tea') });
    assert.match(w.line('e1'), /^- \[>\]/, `${ticked}`);
    assert.match(w.day(OTHER_DAY), /- \[ \] 20:00–21:00 Gym/);
    assert.equal(/ 16:00–17:00 Gym/.test(w.day(OTHER_DAY)), ticked);
    const block = w.own('gym').ingestureId;
    assert.ok(parseDay(w.day(OTHER_DAY)).items.some((i) => i.state === 'open' && `${OTHER_DAY}/${i.id}` === block));
  }
});

test('a block that came back in doubt and that he deleted stays closed, also when the next save is in doubt', async () => {
  const is = {};
  let clock = NOW;
  const isCommit = (c) => c.to === 'api' && c.body.query.startsWith('mutation');
  const w = setup({
    now: () => clock, pause: async (ms) => { if (ms === 5000) await new Promise((done) => { setTimeout(done, 200); }); },
    // The first commit lands, a later one does not; after either nothing can be read.
    loseReply: (c) => isCommit(c) && is.on === 'lands' && (is.sent = true),
    fail: (c) => (c.to === 'api' && is.on && (is.sent || (is.on === 'fails' && isCommit(c) && (is.sent = true))) ? 503 : null),
  });
  const next = (on) => { Object.assign(is, { on, sent: false }); clock += 61000; };
  next('lands');
  await w.change(1, { kind: 'repair', rest: { blocks: [w.to('read', 3, T('19:00'), T('19:30'))], out: [w.named('snack', 4), w.named('w1', 2)] } });
  is.sent = true;
  await w.change(2, { kind: 'delete', event: 'snack', etag: w.etag('snack') });
  for (const on of ['fails', false, false]) { next(on); await w.change(clock % 1e8, { ...TEA, etag: w.etag('tea') }); }
  assert.doesNotMatch(w.line('e4'), /^- \[ \]/);
  assert.match(w.line('e2'), /^- \[ \] 12:00/);
  assert.deepEqual(orphans(w), []);
});

test('a block that comes back to its old day in doubt, and then Done: its line there is not left open', async () => {
  const is = {};
  let clock = NOW;
  const w = lost(is, { days: TWO_DAYS, now: () => clock });
  is.lost = is.back = true;
  await w.change(1, { kind: 'move', event: 'gym', etag: '"1"', start: `${OTHER_DAY}T16:00`, end: `${OTHER_DAY}T17:00` });
  Object.assign(is, { lost: false, back: false });
  await w.change(2, { kind: 'move', event: 'gym', etag: w.etag('gym'), start: T('20:00'), end: T('21:00') });
  is.back = true;
  await w.change(3, { kind: 'done', event: 'gym', etag: w.etag('gym'), ended: T('20:30') });
  clock += 61000;
  await w.change(4, { ...TEA, etag: w.etag('tea') });
  assert.deepEqual(orphans(w), []);
});

test('a delete whose line was never written, undone, and that undone again: the line is skipped then', async () => {
  const w = outage({ reads: true });
  await w.change(1, { kind: 'delete', event: 'read', etag: '"1"', rest: { fill: [EXTRA] } });
  w.is.back = true;
  assert.equal((await w.undo(2, 1)).ok, true);
  assert.equal(w.day(D), D24);
  assert.equal((await w.undo(3, 2)).ok, true);
  assert.match(w.line('e3'), /^- \[-\]/);
  assert.deepEqual(orphans(w), []);
});

test('a line that is just as before the commit says that it did not land, whatever other changes did to the rest', () => {
  const before = '- [ ] 10:00–11:00 Gym %%id:e1 routine:gym%%\n- [ ] 12:00–12:30 Tea %%id:e2 routine:tea%%\n- [ ] 14:00–14:30 Snack %%id:e3 routine:meal-prep%%\n';
  const lines = touched(before, before.replace('- [ ] 10:00–11:00 Gym %%id:e1 routine:gym%%', '- [-] 10:00–11:00 Gym %%id:e1 routine:gym skip:"removed in the app"%%')
    .replace('12:00–12:30 Tea %%id:e2 routine:tea', '16:00–16:30 Tea %%id:e2 routine:tea was:12:00')
    .replace('14:00–14:30 Snack %%id:e3 routine:meal-prep', '17:00–17:30 Snack %%id:e3 routine:meal-prep was:14:00')).map((l) => ({ day: D, ...l }));
  const since = before.replace('12:00–12:30 Tea %%id:e2 routine:tea', '18:00–18:30 Tea %%id:e2 routine:tea was:12:00')
    .replace('14:00–14:30 Snack %%id:e3 routine:meal-prep', '19:00–19:30 Snack %%id:e3 routine:meal-prep was:14:00');
  assert.equal(standsIn({ [D]: since }, lines), false);
});

test('two moves to another day, both saved in doubt, with his mark in between: the line of the old day is not opened', async () => {
  const is = {};
  let clock = NOW;
  const w = lost(is, { days: TWO_DAYS, now: () => clock });
  const to = (start, end) => ({ kind: 'move', event: 'gym', etag: w.etag('gym'), start: `${OTHER_DAY}T${start}`, end: `${OTHER_DAY}T${end}` });
  await w.change(1, to('16:00', '17:00'));
  w.putDay(OTHER_DAY, w.day(OTHER_DAY).replace('- [ ] 16:00', '- [x] 16:00'));
  is.lost = false; // GitHub is back, and the next answer is lost as well
  await w.change(20000002, to('20:00', '21:00'));
  is.back = true;
  for (const n of [3, 4, 5]) { clock += 61000; await w.change(n, { ...TEA, etag: w.etag('tea'), title: `Tea ${n}` }); }
  assert.match(w.line('e1'), /^- \[>\]/);
  assert.match(w.day(OTHER_DAY), /- \[x\] 16:00/);
  assert.deepEqual(orphans(w), []);
});

test('sent again, a failed one ends when there is nothing left to write', async () => {
  const cases = {
    'only out, and that is back': [(w) => ({ kind: 'repair', rest: { out: [w.named('snack', 4)] } }), async () => {}],
    'he moved it again': [() => ({ kind: 'move', event: 'gym', etag: '"1"', start: T('16:00'), end: T('17:00') }),
      (w) => w.change(2, { kind: 'move', event: 'gym', etag: w.etag('gym'), start: T('20:00'), end: T('21:00') })],
  };
  for (const [name, [make, then]] of Object.entries(cases)) {
    const is = { down: true };
    const w = setup(noFiles(is));
    const body = make(w);
    await w.change(1, body);
    assert.equal(w.rows.get(uuid(1)).after.dayFile, 'failed', name);
    is.down = false;
    await then(w);
    const file = w.day(D);
    for (let n = 0; n < 2; n++) assert.equal((await w.change(1, body)).dayFile, 'none', name);
    assert.equal(w.rows.get(uuid(1)).after.dayFile, 'none', name);
    assert.equal(w.day(D), file, name);
  }
});

test('a lost answer and a few seconds without GitHub are waited for, a little longer each time', async () => {
  const is = {};
  const waits = [];
  const w = lost(is, { pause: async (ms) => { waits.push(ms); if (waits.length === 4) is.back = true; } });
  const r = await w.change(1, BODIES['a repair'](w));
  assert.deepEqual([r.rest, r.dayFile, w.commits.length], ['done', 'written', 1]);
  assert.deepEqual(waits, [...waits].sort((a, b) => a - b));
  assert.equal(new Set(waits).size, waits.length);
});

test('a commit that lands only after the events were put back: any request, or undo, puts the lines right', async () => {
  const good = setup();
  await good.change(1, withOut(good));
  for (const how of ['same', 'other', 'undo']) {
    const is = { down: true };
    let clock = NOW;
    const w = setup({ now: () => clock, pause: async (ms) => { if (ms === 5000) await new Promise((done) => { setTimeout(done, 200); }); }, fail: (c) => (is.down && c.to === 'api' && c.body.query.startsWith('mutation') ? 502 : null) });
    const body = withOut(w);
    assert.deepEqual([(await w.change(1, body)).rest, w.times('snack')], ['left', '15:00-15:30']);
    is.down = false;
    w.putDay(D, good.day(D));
    clock += 61000;
    if (how === 'other') await w.change(8, TEA);
    if (how === 'same') assert.equal((await w.change(1, body)).dayFile, 'written');
    if (how !== 'undo') {
      assert.match(w.line('e4'), /^- \[ \] 15:00/);
      assert.match(w.line('e2'), /^- \[ \] 12:00/);
      assert.match(w.line('e1'), /18:00–19:00/);
    }
    await w.undo(2, 1);
    assert.equal(w.day(D), D24, how);
  }
});

test('undo of a change that touched no line touches none either', async () => {
  const text = D24.replace('- [ ] 18:00–18:30', '- [x] 18:00–18:20');
  const w = setup({ days: { [D]: text } });
  await w.change(1, { kind: 'delete', event: 'read', etag: '"1"', rest: { blocks: [w.to('snack', 4, T('14:00'), T('14:30'))] } });
  await w.undo(2, 1);
  assert.equal(w.times('read'), '18:00-18:30');
  assert.equal(w.day(D), text);
});

test('a block that is out already keeps its line, whatever is undone', async () => {
  const w = setup();
  await w.change(1, gymTo18(w, { blocks: [], out: [w.named('snack', 4)] }));
  await w.undo(2, 1);
  await w.change(3, { kind: 'repair', rest: { blocks: [w.to('snack', 4, T('14:00'), T('14:30'))] } });
  await w.change(4, { kind: 'repair', rest: { out: [w.named('snack', 4)] } });
  const before = w.day(D);
  await w.undo(5, 2);
  assert.equal(w.line('e4'), before.split('\n').find((l) => l.includes('id:e4')));
  await w.undo(6, 5);
  assert.equal(w.day(D), before);
});

test('undo of a move to another day is refused when another block has its line by now', async () => {
  const twin = { [`${SCHEDULE}/twin`]: ev('twin', `${OTHER_DAY}T09:00`, `${OTHER_DAY}T09:30`, { summary: 'Reading', ...mark(`${OTHER_DAY}/g3`) }) };
  const w = setup({ days: TWO_DAYS, events: { ...EVENTS, ...twin } });
  await w.change(1, { kind: 'move', event: 'read', etag: '"1"', start: `${OTHER_DAY}T20:00`, end: `${OTHER_DAY}T20:30` });
  await w.change(2, { kind: 'move', event: 'twin', etag: '"1"', start: T('21:00'), end: T('21:30') });
  assert.equal(w.own('twin').ingestureId, `${D}/e3`); // it took the line that the first one left
  const [files, before] = [both(w), w.all()];
  assert.equal((await w.undo(3, 1)).kind, 'changed');
  assert.deepEqual([both(w), w.all()], [files, before]);
  assert.equal((await w.undo(4, 2)).ok, true);
  assert.equal((await w.undo(5, 1)).ok, true);
  assert.deepEqual(both(w), [D24, TWO_DAYS[OTHER_DAY]]);
});

test('undo of a fill that left and came back as another event keeps its line', async () => {
  const w = setup();
  await w.change(1, gymTo18(w, { fill: [EXTRA] }));
  const extra = () => w.live().find((e) => e.summary === 'Extra reading');
  const block = `${D}/f0000001`;
  await w.change(2, { kind: 'repair', rest: { out: [{ event: extra().id, etag: extra().etag, block }] } });
  await w.change(3, { kind: 'repair', rest: { back: [{ block, title: 'Extra reading', start: T('13:00'), end: T('13:30') }] } });
  const line = w.line('f0000001');
  const r = await w.undo(4, 1);
  assert.deepEqual([r.ok, r.rest], [true, 'left']);
  assert.equal(w.line('f0000001'), line);
  assert.equal(extra().start.dateTime, at(T('13:00')).dateTime);
  assert.match(w.line('e1'), /10:00–11:00/);
});

test('a fill that never got a line goes with the undo, also when the file cannot be saved then', async () => {
  const is = { down: true };
  const w = setup(noFiles(is));
  await w.change(1, { kind: 'repair', rest: { fill: [EXTRA] } });
  const extra = () => w.live().filter((e) => e.summary === 'Extra reading').length;
  assert.equal(extra(), 1);
  await w.undo(2, 1);
  is.down = false;
  await w.undo(2, 1);
  assert.equal(extra(), 0);
  assert.equal(w.day(D), D24);
});

test('undo does not bring back the event of a block he has decided on since', async () => {
  const decided = [['- [-]', ' skip:"tired"'], ['- [>]', ' to:2026-12-26 why:"your request"']];
  for (const [box, more] of decided) {
    const w = setup();
    await w.change(1, withOut(w));
    w.putDay(D, w.day(D).replace(/- \[>\] (15:00.*) why:"[^"]*"%%/, `${box} $1${more}%%`));
    const line = w.line('e4');
    const r = await w.undo(2, 1);
    assert.deepEqual([r.ok, r.rest], [true, 'left']);
    assert.equal(w.times('snack'), 'gone');
    assert.equal(w.line('e4'), line);
    assert.equal(w.times('w1'), '12:00-12:25');
    assert.match(w.line('e2'), /^- \[ \] 12:00/);
  }
});

test('an old file is finished only for what nobody changed since, and never stops the request', async () => {
  const w = mortal();
  await w.dies('before', () => w.change(1, withOut(w)));
  await w.change(2, { kind: 'move', event: 'gym', etag: w.etag('gym'), start: T('20:00'), end: T('21:00') });
  w.wait();
  assert.equal((await w.change(3, { kind: 'edit', event: 'tea', etag: '"1"', title: 'x' })).ok, true);
  assert.match(w.line('e1'), /20:00–21:00/);
  assert.match(w.line('e3'), /19:00–19:30/);
  assert.match(w.line('e4'), /^- \[>\]/);
  // Neither the list of such rows nor the work on one can make another request fail.
  for (const fail of [(c) => (c.to === 'project' && c.method === 'GET' && c.url.searchParams.has('limit') ? 500 : null), (c) => (c.to === 'api' ? 500 : null)]) {
    const is = {};
    const x = mortal({ fail: (c) => (is.on ? fail(c) : null) });
    await x.dies('before', () => x.change(1, withOut(x)));
    is.on = true;
    x.wait();
    assert.equal((await x.change(2, { kind: 'edit', event: 'tea', etag: x.etag('tea'), title: 'x' })).ok, true);
  }
});

test('a move to another day whose maker died after the files gets its labels, also when some have them', async () => {
  for (const labelled of [0, 3]) {
    const w = mortal({ days: TWO_DAYS });
    await w.dies('after', () => w.change(1, { kind: 'move', event: 'w1', etag: '"1"', start: `${OTHER_DAY}T20:00`, end: `${OTHER_DAY}T21:00` }));
    const files = both(w);
    PIECES.slice(0, labelled).forEach((id, i) => w.google.set(`${SCHEDULE}/${id}`, { ...w.event(id), etag: '"x"', ...mark(`${OTHER_DAY}/c000000/p${i + 1}`) }));
    w.wait();
    await w.change(2, TEA);
    assert.deepEqual(both(w), files);
    for (const [i, id] of PIECES.entries()) assert.equal(w.own(id).ingestureId, `${OTHER_DAY}/c000000/p${i + 1}`);
    await w.undo(3, 1);
    assert.deepEqual(both(w), [D24, TWO_DAYS[OTHER_DAY]]);
  }
});

// ---------- after midnight ----------

const D25 = '2026-12-25';
const morning = (wake) => `---\ndate: ${D25}\nrevision: 1\n${wake ? `wake: ${wake}\n` : ''}planned: 2026-12-20\n---\n- [ ] 09:00–09:30 Breakfast %%id:e1 routine:meal-prep%%\n`;

test('a planned block after midnight is of the evening before, unless he is up by then', async () => {
  for (const [wake, time, stays] of [[null, '00:30', true], [null, '04:30', true], ['04:15', '04:30', false], ['08:00', '04:30', true], [null, '05:00', false]]) {
    const w = setup({ days: { [D]: D24, [D25]: morning(wake) } });
    await w.change(1, { kind: 'move', event: 'read', etag: '"1"', start: `${D25}T${time}`, end: `${D25}T05:30` });
    assert.equal(w.own('read').ingestureId.slice(0, 10), stays ? D : D25, `${wake} ${time}`);
    if (stays) {
      assert.equal(w.line('e3'), `- [ ] ${time}–05:30 Reading %%id:e3 routine:reading asked:${time} was:18:00%%`);
      assert.equal(ids(w).at(-1), 'e3');
      assert.equal(w.day(D25), morning(wake));
    }
    await w.undo(2, 1);
    assert.deepEqual([w.day(D), w.day(D25)], [D24, morning(wake)]);
    assert.equal(w.own('read').ingestureId, `${D}/e3`);
  }
});

test('the rest goes by the hour he is up as well', async () => {
  const fill = { title: 'Extra reading', start: `${D25}T04:30`, end: `${D25}T05:00` };
  for (const [wake, day] of [['04:00', D25], ['04:30', D25], ['04:45', D], [null, D]]) {
    const w = setup({ days: { [D]: D24, [D25]: morning(wake) } });
    await w.change(1, { kind: 'repair', rest: { fill: [fill] } });
    assert.match(w.day(day), /04:30–05:00 Extra reading/, String(wake));
    assert.equal(w.live().find((e) => e.summary === 'Extra reading').extendedProperties.private.ingestureId, `${day}/f0000001`);
    await w.undo(2, 1);
    assert.deepEqual([w.day(D), w.day(D25)], [D24, morning(wake)]);
    // A block of the evening before would stand on another day than its label says.
    const x = setup({ days: { [D]: D24, [D25]: morning(wake) } });
    const r = await x.change(1, { kind: 'repair', rest: { blocks: [x.to('read', 3, fill.start, fill.end)] } });
    assert.equal(r.rest, day === D ? 'done' : 'left');
  }
});

test('on the date of its label it is that day\'s, also at 04:30; an event he asked for and one without a line go by their date', async () => {
  const w = setup();
  await w.change(1, { kind: 'move', event: 'read', etag: '"1"', start: T('04:30'), end: T('05:00') });
  assert.match(w.line('e3'), /^- \[ \] 04:30–05:00 .* asked:04:30/);
  const his = setup({ days: { [D]: D24.replace('Reading %%id:e3 routine:reading%%', 'Reading %%id:e3 fixed:yes%%') } });
  await his.change(1, { kind: 'move', event: 'read', etag: '"1"', start: `${D25}T00:30`, end: `${D25}T01:00` });
  assert.match(his.line('e3'), /^- \[>\] .* to:2026-12-25/);
  assert.equal(his.own('read').ingestureId, `${D25}/c000000`);
  const none = setup({ days: { [D]: D24.replace(/- \[ \] 18.*\n/, '') } });
  await none.change(1, { kind: 'move', event: 'read', etag: '"1"', start: `${D25}T00:30`, end: `${D25}T01:00` });
  assert.equal(none.commits.length, 0);
});

test('a block of the rest may lie over midnight or after it, in its own file', async () => {
  const w = setup();
  await w.change(1, gymTo18(w, { blocks: [w.to('read', 3, `${D25}T00:10`, `${D25}T00:40`), w.to('snack', 4, T('23:30'), `${D25}T00:10`)] }));
  assert.match(w.line('e4'), /^- \[ \] 23:30–00:10 Snack/);
  assert.match(w.line('e3'), /^- \[ \] 00:10–00:40 Reading/);
  assert.deepEqual(ids(w), ['e2', 'e1', 'e4', 'e3']);
  assert.equal(w.day(D25), undefined);
  await w.undo(2, 1);
  assert.equal(w.day(D), D24);
});

test('undo of a Done after midnight whose line changed meanwhile stays in the file of its evening', async () => {
  const w = setup({ days: { [D]: D24, [D25]: morning() } });
  w.edited('read', { start: at(`${D25}T00:10`), end: at(`${D25}T00:40`) });
  w.putDay(D, D24.replace('18:00–18:30', '00:10–00:40'));
  const before = w.day(D);
  await w.change(1, done(w, 'read', `${D25}T00:30`));
  w.putDay(D, w.day(D).replace('routine:reading', 'routine:reading pr:2'));
  assert.equal((await w.undo(2, 1)).ok, true);
  assert.equal(w.day(D), before.replace('routine:reading', 'routine:reading pr:2'));
  assert.equal(w.day(D25), morning());
  assert.equal(w.own('read').ingestureId, `${D}/e3`);
});

// ---------- Google's own way with texts ----------

test('a title that Google stores a little differently is still the change that was made', async () => {
  const trims = { stores: (e) => ({ ...e, ...(e.summary ? { summary: e.summary.replace(/\s+/g, ' ').trim() } : {}) }) };
  for (const how of [500, 'lost']) {
    let n = 0;
    const second = (c) => c.events && c.method === 'PATCH' && ++n === 2;
    const w = setup({ ...trims, ...(how === 500 ? { fail: (c) => (second(c) ? 500 : null) } : { loseReply: second }) });
    const body = { kind: 'edit', event: 'w1', etag: '"1"', title: ' Essay  two ' };
    if (how === 500) assert.equal((await w.change(1, body)).kind, 'google');
    const r = await until(() => w.change(1, how === 500 ? body : { ...body, title: ' Essay two ' }));
    assert.equal(r.ok, true, String(how));
    assert.deepEqual(['w1', 'w2'].map((id) => w.event(id).summary), ['Essay two', 'Essay two']);
    assert.equal((await w.undo(2, 1)).ok, true);
    assert.equal(w.event('w1').summary, 'Essay');
  }
});

// ---------- another length ----------

test('a longer Pomodoro block, moved to another day: every piece gets the new label, and all of it goes back', async () => {
  const w = setup();
  const before = w.all();
  const r = await w.change(1, { kind: 'move', event: 'w1', etag: '"1"', start: '2026-12-26T10:00', end: '2026-12-26T11:30' });
  assert.equal(r.dayFile, 'written');
  assert.deepEqual(r.events.map((e) => e.block), Array(6).fill('2026-12-26/c000000'));
  await w.undo(2, 1);
  for (const [k, e] of Object.entries(before)) assert.deepEqual(w.all()[k], e);
  assert.equal(w.live().length, Object.keys(EVENTS).length);
  assert.equal(w.day(D), D24);
  const x = setup();
  assert.equal((await x.change(1, { kind: 'move', event: 'w1', etag: '"1"', start: '2026-12-26T10:00', end: '2026-12-26T10:30' })).dayFile, 'written');
  assert.equal(x.own('w1').ingestureId, '2026-12-26/c000000/p1');
});

test('another length is no reason to overwrite a piece that was moved elsewhere', async () => {
  const w = setup();
  w.edited('w2', { start: at(T('20:00')), end: at(T('20:25')) });
  assert.equal((await w.change(1, { kind: 'move', event: 'w1', etag: '"1"', start: T('16:00'), end: T('17:00') })).kind, 'changed');
  assert.equal(w.writes().length, 0);
});

test('a block is cut over midnight as well', () => {
  assert.deepEqual(cut({ start: T('23:30'), end: '2026-12-25T00:30' }).map((p) => `${p.start.slice(8)} ${p.end.slice(8)} ${p.kind}`), [
    '24T23:30 24T23:55 work', '24T23:55 25T00:00 break', '25T00:00 25T00:25 work', '25T00:25 25T00:30 break']);
});

// ---------- trouble twice, and two requests at once ----------

// The calendar without its versions.
const picture = (w) => JSON.stringify(w.live().map(({ etag: _, ...e }) => e).sort((a, b) => a.id.localeCompare(b.id)));
const AGAIN = ['google', 'service', 'busy', 'login']; // what the app sends again

// The nth change to the calendar goes wrong as `plan` says: a status, 'lost' (made, but nobody hears of
// it) or 'dark' (lost, and the event cannot be read once either).
const wrong = (plan) => {
  const at = { n: 0, on: false, dark: null, before: async () => {} };
  at.wrap = (f) => async (url, init = {}) => {
    const { pathname } = new URL(url);
    if (!at.on || !pathname.startsWith('/calendar/')) return f(url, init);
    if ((init.method ?? 'GET') === 'GET') {
      if (at.dark && pathname.endsWith(at.dark)) { at.dark = null; return new Response('{}', { status: 500 }); }
      return f(url, init);
    }
    at.n += 1;
    const how = plan[at.n];
    await at.before(at.n);
    if (typeof how === 'number') return new Response('{}', { status: how });
    const res = await f(url, init);
    if (!how) return res;
    if (how === 'dark') at.dark = `/${pathname.split('/').pop()}`;
    throw new TypeError('network');
  };
  return at;
};
const three = (w) => {
  const { rest: { blocks }, ...own } = gymTo18(w);
  return { ...own, rest: { blocks, out: [w.named('snack', 4)], fill: [{ title: 'Extra reading', start: T('10:00'), end: T('10:30') }] } };
};
async function ends() {
  const [none, own, all] = [setup(), setup(), setup()];
  const { rest: _, ...alone } = three(own);
  await own.change(1, alone);
  await all.change(1, three(all));
  return { none: picture(none), left: picture(own), done: picture(all) };
}
async function until(ask) {
  let r;
  for (let n = 0; n < 8; n++) { r = await ask(); if (r.ok || !AGAIN.includes(r.kind)) return r; }
  return r;
}
// One of every `n`: a second's worth. With 1 it is all of them (a quarter of a minute). `n` shares no
// factor with the lengths of the loops, so every place and every kind of trouble has its turn.
const some = (n) => { let i = 0; return () => i++ % n === 0; };

// The calendar, the answer, a repeat, the row and the undo all say the same.
async function agrees(w, r, is, body, name) {
  assert.ok(r.ok || !AGAIN.includes(r.kind), `${name}: never settled, ${r.kind}`);
  assert.equal(picture(w), r.ok ? is[r.rest] : is.none, `${name}: ${r.ok ? r.rest : r.kind}`);
  const row = w.rows.get(uuid(1));
  assert.equal(row?.state ?? 'refused', r.ok ? 'done' : 'refused', name);
  assert.equal(row?.after?.claim, undefined, name);
  if (!r.ok) return;
  assert.equal((await w.change(1, body)).rest, r.rest, name);
  assert.equal((await w.undo(2, 1)).ok, true, name);
  assert.equal(picture(w), is.none, `${name}: undone`);
  assert.equal(w.day(D), D24, name);
}

test('any two calls that go wrong: all is made, or his own only, or nothing, and the answer says which', async () => {
  const is = await ends();
  const HOW = [500, 412, 400, 'lost', 'dark'];
  const turn = some(7);
  for (let a = 1; a <= 8; a++) for (const one of HOW) for (let b = a + 1; b <= a + 10; b++) for (const two of [500, 412, 'lost']) {
    if (!turn()) continue;
    const plan = wrong({ [a]: one, [b]: two });
    const w = setup({ wrap: plan.wrap });
    const body = three(w);
    plan.on = true;
    const r = await until(() => w.change(1, body));
    plan.on = false;
    await agrees(w, r, is, body, `${a} ${one}, ${b} ${two}`);
  }
});

test('the same for its undo: everything is taken back, or it says what was left', async () => {
  const is = await ends();
  const turn = some(5);
  for (let a = 1; a <= 8; a++) for (const one of [500, 'lost', 'dark']) for (let b = a + 1; b <= a + 8; b++) for (const two of [500, 'lost']) {
    if (!turn()) continue;
    const plan = wrong({ [a]: one, [b]: two });
    const w = setup({ wrap: plan.wrap });
    await w.change(1, three(w));
    plan.on = true;
    const r = await until(() => w.undo(2, 1));
    plan.on = false;
    const name = `undo ${a} ${one}, ${b} ${two}`;
    assert.equal(r.ok, true, name);
    assert.equal(r.rest === 'done', picture(w) === is.none, name);
    assert.equal(w.times('gym'), '10:00-11:00', name);
  }
});

test('two requests at once, with a call that goes wrong: one owns the action', async () => {
  const is = await ends();
  const turn = some(5);
  for (let enters = 1; enters <= 6; enters++) for (let k = 1; k <= 12; k++) for (const how of [500, 412, 'lost']) {
    if (!turn()) continue;
    const plan = wrong({ [k]: how });
    const w = setup({ wrap: plan.wrap });
    const body = three(w);
    let second;
    plan.before = async (n) => { if (n === enters) second ??= w.change(1, body); await new Promise(setImmediate); };
    plan.on = true;
    const first = await w.change(1, body);
    await second;
    const r = first.ok || !AGAIN.includes(first.kind) ? first : await until(() => w.change(1, body));
    plan.on = false;
    await agrees(w, r, is, body, `second at ${enters}, ${k} ${how}`);
  }
});

test('when taking back failed, the answer is one that is sent again', async () => {
  const plan = wrong({ 2: 400, 5: 400, 6: 400, 7: 400, 8: 400 }); // refused for good, and so is the way back
  const w = setup({ wrap: plan.wrap });
  const body = gymTo18(w);
  plan.on = true;
  assert.ok(AGAIN.includes((await w.change(1, body)).kind));
  assert.equal(w.rows.get(uuid(1)).state, 'started');
  assert.equal(w.rows.get(uuid(1)).step.length, 6);
});

test('an action that somebody died on is taken over when its time has run out, not before', async () => {
  let clock = NOW;
  const w = setup({ now: () => clock });
  const body = gymTo18(w);
  await w.change(1, body);
  // As if it had died after his own and one other were made.
  const row = w.rows.get(uuid(1));
  w.rows.set(uuid(1), { ...row, state: 'started', after: { claim: { owner: 'dead', until: NOW + 420000 } } });
  assert.equal((await w.change(1, body)).kind, 'busy');
  assert.equal((await w.undo(2, 1)).kind, 'busy');
  clock += 420001;
  const r = await w.change(1, body);
  assert.deepEqual([r.ok, r.rest], [true, 'done']);
  assert.equal(w.rows.get(uuid(1)).after.claim, undefined);
  // A row from before there were claims has nothing in `after`.
  w.rows.set(uuid(1), { ...w.rows.get(uuid(1)), state: 'started', after: null });
  assert.equal((await w.change(1, body)).ok, true);
});

test('two undos at once with their own numbers: one does it', async () => {
  const w = setup({ slow: (c) => (c.events ? 2 : 0) });
  const before = picture(w);
  await w.change(1, gymTo18(w));
  const both = await Promise.all([w.undo(2, 1), w.undo(3, 1)]);
  assert.deepEqual(both.map((r) => r.ok ? 'ok' : r.kind).sort(), ['busy', 'ok']);
  assert.equal(picture(w), before);
  assert.equal((await w.undo(3, 1)).again, true);
});

test('one that lost its row writes nothing in it', async () => {
  const w = setup();
  await w.change(1, gymTo18(w));
  const store = createStore({ fetchFn: w.fetchFn, env: ENV });
  await assert.rejects(store.change(uuid(1), { state: 'refused' }, 'somebody'));
  assert.equal(w.rows.get(uuid(1)).state, 'done');
});

test('the line is known to the undo, also when noting it down failed at first', async () => {
  let k = 0;
  const w = setup({ fail: (c) => (c.to === 'project' && c.method === 'PATCH' && ++k === 2 ? 500 : null) });
  await w.change(1, gymTo18(w));
  assert.equal(w.rows.get(uuid(1)).after.dayFile, 'written');
  await w.undo(2, 1);
  assert.equal(w.day(D), D24);
});
