import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../calendar/handler.mjs';
import { parseDay } from '../lib/schedule.mjs';
import { makeKeys, world, envWith, APP, NOW, SCHEDULE } from './calendar-world.mjs';

const { sign, jwks } = await makeKeys();
const LOGIN = await sign();
const ENV = envWith(jwks);
const OTHER = 'lessons@example.test';
const uuid = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const NEW = 'c000000'; // the line id that uuid(n) gives
const at = (when) => ({ dateTime: `${when}:00+02:00`, timeZone: 'Europe/Tallinn' });
const mark = (id) => ({ extendedProperties: { private: { ingesture: '1', ingestureId: id, ingestureDesc: 'abc' } } });
const ev = (id, start, end, more = {}) => ({ id, summary: id, start: at(start), end: at(end), ...more });

const D24 = `---
date: 2026-12-24
revision: 3
planned: 2026-12-20
---
- [ ] 10:00–11:00 Gym %%id:e1 routine:gym split:Legs%%
- [ ] 12:00–13:25 Essay · 3×25 %%id:e2 goal:"Test"%%
- [ ] 18:00–18:30 Reading %%id:e3 routine:reading%%

## Events
- 08:00–09:00 Math

## Notes
Keep.
`;
const D25 = `---
date: 2026-12-25
revision: 1
planned: 2026-12-20
---
- [ ] 09:00–09:30 Breakfast %%id:e1 routine:meal-prep%%
`;
const EVENTS = {
  [`${SCHEDULE}/gym`]: ev('gym', '2026-12-24T10:00', '2026-12-24T11:00', { summary: 'Gym', ...mark('2026-12-24/e1') }),
  [`${SCHEDULE}/w1`]: ev('w1', '2026-12-24T12:00', '2026-12-24T12:25', { summary: 'Essay', ...mark('2026-12-24/e2/p1') }),
  [`${SCHEDULE}/b1`]: ev('b1', '2026-12-24T12:25', '2026-12-24T12:30', { summary: 'Break', ...mark('2026-12-24/e2/p2') }),
  [`${SCHEDULE}/w2`]: ev('w2', '2026-12-24T12:30', '2026-12-24T12:55', { summary: 'Essay', ...mark('2026-12-24/e2/p3') }),
  [`${SCHEDULE}/b2`]: ev('b2', '2026-12-24T12:55', '2026-12-24T13:00', { summary: 'Break', ...mark('2026-12-24/e2/p4') }),
  [`${SCHEDULE}/w3`]: ev('w3', '2026-12-24T13:00', '2026-12-24T13:25', { summary: 'Essay', ...mark('2026-12-24/e2/p5') }),
  [`${SCHEDULE}/read`]: ev('read', '2026-12-24T18:00', '2026-12-24T18:30', { summary: 'Reading', ...mark('2026-12-24/e3') }),
  [`${OTHER}/math`]: ev('math', '2026-12-24T08:00', '2026-12-24T09:00', { summary: 'Math' }),
};
const PIECES = ['w1', 'b1', 'w2', 'b2', 'w3'];
const PIECES_BEFORE = ['12-24T12:00', '12-24T12:25', '12-24T12:30', '12-24T12:55', '12-24T13:00'];
const PIECES_AT_15 = ['12-24T15:00', '12-24T15:25', '12-24T15:30', '12-24T15:55', '12-24T16:00'];

function setup(options = {}) {
  const w = world({ events: EVENTS, days: { '2026-12-24': D24, '2026-12-25': D25 }, ...options });
  const keep = {};
  const background = [];
  const post = async (path, body, copy = {}) => {
    const res = await handle(new Request(`https://project.example.test/functions/v1/ingesture-calendar${path}`, {
      method: 'POST', headers: { Origin: APP, Authorization: `Bearer ${LOGIN}` }, body: JSON.stringify(body),
    }), ENV, { fetchFn: w.fetchFn, keep, now: () => NOW, later: (p) => background.push(p), ...copy });
    return { status: res.status, ...await res.json() };
  };
  const settle = async () => { while (background.length) await background.shift(); };
  // `now: true` gives the answer before the background work is done.
  const send = async (path, body, { now, copy } = {}) => { const r = await post(path, body, copy); if (!now) await settle(); return r; };
  const etag = (id, cal = SCHEDULE) => w.event(id, cal).etag;
  return {
    ...w, settle, etag,
    move: (n, event, start, end, more = {}, how) => send('/change', { id: uuid(n), by: 'him', kind: 'move', calendar: 'schedule', event, etag: etag(event, more.calendar), start, end, ...more }, how),
    change: (n, more, how) => send('/change', { id: uuid(n), by: 'him', calendar: 'schedule', ...more }, how),
    undo: (n, of, how) => send('/undo', { id: uuid(n), of: uuid(of) }, how),
    line: (day, id) => (w.day(day) ?? '').split('\n').find((l) => l.includes(`%%id:${id} `) || l.includes(`%%id:${id}%%`)),
    starts: (ids) => ids.map((id) => w.event(id).start.dateTime.slice(5, 16)),
    tag: (id) => w.event(id).extendedProperties?.private?.ingestureId,
  };
}
const content = ({ etag, ...rest }) => rest;
const once = (match) => { let n = 0; return (c) => match(c) && n++ === 0; };

// ---------- a block and its line ----------

test('a moved block is moved in the day file too, after the answer', async () => {
  const w = setup();
  const r = await w.move(1, 'gym', '2026-12-24T15:00', '2026-12-24T16:00', {}, { now: true });
  assert.equal(r.ok, true);
  assert.equal(r.dayFile, 'writing');
  await w.settle();
  assert.equal(w.line('2026-12-24', 'e1'), '- [ ] 15:00–16:00 Gym %%id:e1 routine:gym split:Legs asked:15:00 was:10:00%%');
  assert.equal(w.commits.length, 1);
  assert.doesNotMatch(JSON.stringify(w.commits[0].message), /Gym/);
  assert.equal(w.rows.get(uuid(1)).after.dayFile, 'written');
});

test('undo gives back the event and the day file exactly', async () => {
  const w = setup();
  const before = content(w.event('gym'));
  await w.move(1, 'gym', '2026-12-24T15:00', '2026-12-24T16:00');
  assert.equal((await w.undo(2, 1)).ok, true);
  assert.deepEqual(content(w.event('gym')), before);
  assert.equal(w.day('2026-12-24'), D24);
});

test('an undo can itself be undone, day file and all', async () => {
  const w = setup();
  await w.move(1, 'gym', '2026-12-24T15:00', '2026-12-24T16:00');
  const moved = w.day('2026-12-24');
  await w.undo(2, 1);
  assert.equal((await w.undo(3, 2)).ok, true);
  assert.equal(w.day('2026-12-24'), moved);
  assert.deepEqual(w.starts(['gym']), ['12-24T15:00']);
  const x = setup();
  await x.change(1, { kind: 'delete', event: 'gym', etag: '"1"' });
  await x.undo(2, 1);
  assert.equal((await x.undo(3, 2)).ok, true);
  assert.equal(x.event('gym').status, 'cancelled');
  assert.match(x.line('2026-12-24', 'e1'), /^- \[-\]/);
});

test('an undo right after waits for the file to be written first', async () => {
  const w = setup();
  await w.move(1, 'gym', '2026-12-24T15:00', '2026-12-24T16:00', {}, { now: true });
  await w.undo(2, 1);
  assert.equal(w.day('2026-12-24'), D24);
});

test('an undo in another copy of the function waits for that file too', async () => {
  const first = once((c) => c.to === 'api');
  const w = setup({ slow: (c) => (first(c) ? 60 : 0) });
  await w.move(1, 'gym', '2026-12-24T15:00', '2026-12-24T16:00', {}, { now: true });
  assert.equal((await w.undo(2, 1, { copy: { keep: {}, pause: w.settle } })).ok, true);
  assert.equal(w.day('2026-12-24'), D24);
});

test('it does not wait for ever for a file that nobody writes any more', async () => {
  const w = setup();
  await w.move(1, 'gym', '2026-12-24T15:00', '2026-12-24T16:00');
  w.rows.get(uuid(1)).after.dayFile = 'writing';
  let pauses = 0;
  assert.equal((await w.undo(2, 1, { copy: { pause: async () => { pauses += 1; } } })).ok, true);
  assert.ok(pauses > 0 && pauses < 20);
});

test('two quick moves are written in their order, also when the first file is slow', async () => {
  const first = once((c) => c.to === 'api');
  const w = setup({ slow: (c) => (first(c) ? 30 : 0) });
  await w.move(1, 'gym', '2026-12-24T15:00', '2026-12-24T16:00', {}, { now: true });
  await w.move(2, 'gym', '2026-12-24T16:00', '2026-12-24T17:00');
  assert.match(w.line('2026-12-24', 'e1'), /16:00–17:00 .* was:10:00%%$/);
});

test('undo when the line was ticked since: the event goes back and the line follows it', async () => {
  const w = setup();
  await w.move(1, 'gym', '2026-12-24T15:00', '2026-12-24T16:00');
  w.putDay('2026-12-24', w.day('2026-12-24').replace('- [ ] 15:00', '- [x] 15:00'));
  assert.equal((await w.undo(2, 1)).ok, true);
  assert.match(w.line('2026-12-24', 'e1'), /^- \[x\] 10:00–11:00 Gym %%id:e1 routine:gym split:Legs%%$/);
});

test('a deleted block is his skip; undo takes that back', async () => {
  const w = setup();
  await w.change(1, { kind: 'delete', event: 'gym', etag: '"1"' });
  assert.equal(w.line('2026-12-24', 'e1'), '- [-] 10:00–11:00 Gym %%id:e1 routine:gym split:Legs skip:"removed in the app"%%');
  await w.undo(2, 1);
  assert.equal(w.day('2026-12-24'), D24);
  assert.equal(w.tag('gym'), '2026-12-24/e1');
});

test('a renamed block is renamed in the file; a new description is not the file\'s business', async () => {
  const w = setup();
  const r = await w.change(1, { kind: 'edit', event: 'gym', etag: '"1"', title: 'Gym with Mari' });
  assert.equal(r.event.title, 'Gym with Mari');
  assert.match(w.line('2026-12-24', 'e1'), /10:00–11:00 Gym with Mari %%id:e1 routine:gym split:Legs%%$/);
  const d = await w.change(2, { kind: 'edit', event: 'gym', etag: r.event.etag, description: 'Squat', place: 'Hall' });
  assert.equal(d.dayFile, 'none');
  assert.deepEqual([d.event.description, d.event.place, d.event.title], ['Squat', 'Hall', 'Gym with Mari']);
  assert.equal(w.commits.length, 1);
  await w.undo(3, 2);
  assert.equal(w.event('gym').description, undefined);
  assert.equal(w.event('gym').location, undefined);
});

// ---------- another day ----------

test('a block moved to another day: both files in one commit, then the label', async () => {
  const w = setup();
  const r = await w.move(1, 'read', '2026-12-25T18:00', '2026-12-25T18:30', {}, { now: true });
  assert.equal(r.dayFile, 'written'); // the answer waited
  assert.equal(w.line('2026-12-24', 'e3'), '- [>] 18:00–18:30 Reading %%id:e3 routine:reading to:2026-12-25 why:"moved in the app"%%');
  assert.equal(w.line('2026-12-25', NEW), `- [ ] 18:00–18:30 Reading %%id:${NEW} routine:reading asked:18:00%%`);
  assert.equal(w.tag('read'), `2026-12-25/${NEW}`);
  assert.equal(w.event('read').extendedProperties.private.ingestureDesc, 'abc');
  assert.equal(w.commits.length, 1);
  assert.equal(r.event.etag, w.etag('read'));
  const order = w.calls.filter((c) => (c.events && c.method === 'PATCH') || c.body?.query?.startsWith('mutation'))
    .map((c) => (c.to === 'api' ? 'files' : c.body.start ? 'time' : 'label'));
  assert.deepEqual(order, ['time', 'files', 'label']);
});

test('undo of that gives back both files, the label and the event', async () => {
  const w = setup();
  const before = content(w.event('read'));
  await w.move(1, 'read', '2026-12-25T18:00', '2026-12-25T18:30');
  assert.equal((await w.undo(2, 1)).ok, true);
  assert.deepEqual([w.day('2026-12-24'), w.day('2026-12-25')], [D24, D25]);
  assert.deepEqual(content(w.event('read')), before);
});

test('a block brought back by hand takes its own line again', async () => {
  const w = setup();
  const r = await w.move(1, 'read', '2026-12-25T18:00', '2026-12-25T18:30');
  await w.move(2, 'read', '2026-12-24T19:00', '2026-12-24T19:30', { etag: r.event.etag });
  assert.equal(w.line('2026-12-24', 'e3'), '- [ ] 19:00–19:30 Reading %%id:e3 routine:reading asked:19:00 was:18:00%%');
  assert.match(w.line('2026-12-25', NEW), /^- \[>\] .* to:2026-12-24 why:"moved in the app"%%$/);
  assert.equal(w.tag('read'), '2026-12-24/e3');
});

test('a day without a file gets one, and undo takes it away again', async () => {
  const w = setup();
  await w.move(1, 'read', '2027-01-20T18:00', '2027-01-20T18:30');
  assert.equal(parseDay(w.day('2027-01-20')).items[0].id, NEW);
  assert.doesNotMatch(w.day('2027-01-20'), /planned:/);
  const [was, made] = [w.day('2026-12-24'), w.day('2027-01-20')];
  await w.undo(2, 1);
  assert.equal(w.day('2027-01-20'), undefined);
  assert.equal(w.day('2026-12-24'), D24);
  await w.undo(3, 2); // and the file comes with the line when that is undone
  assert.deepEqual([w.day('2026-12-24'), w.day('2027-01-20')], [was, made]);
});

test('when the files cannot be saved, the move stands and the old label stays', async () => {
  const w = setup({ fail: (c) => (c.to === 'api' ? 500 : null) });
  const r = await w.move(1, 'read', '2026-12-25T18:00', '2026-12-25T18:30');
  assert.equal(r.ok, true);
  assert.equal(r.dayFile, 'failed');
  assert.deepEqual(w.starts(['read']), ['12-25T18:00']);
  assert.equal(w.tag('read'), '2026-12-24/e3');
});

test('when the label cannot be changed, the files go back', async () => {
  const w = setup({ fail: (c) => (c.events && c.method === 'PATCH' && c.body.extendedProperties ? 500 : null) });
  const r = await w.move(1, 'read', '2026-12-25T18:00', '2026-12-25T18:30');
  assert.equal(r.dayFile, 'failed');
  assert.deepEqual([w.day('2026-12-24'), w.day('2026-12-25')], [D24, D25]);
  assert.equal(w.tag('read'), '2026-12-24/e3');
});

test('the same request again finishes a file that failed', async () => {
  let down = true;
  const w = setup({ fail: (c) => (c.to === 'api' && down ? 500 : null) });
  const body = { kind: 'move', event: 'read', etag: '"1"', start: '2026-12-25T18:00', end: '2026-12-25T18:30' };
  assert.equal((await w.change(1, body)).dayFile, 'failed');
  down = false;
  const r = await w.change(1, body);
  assert.equal(r.dayFile, 'written');
  assert.equal(r.event.etag, w.etag('read'));
  assert.equal(w.tag('read'), `2026-12-25/${NEW}`);
  assert.match(w.line('2026-12-24', 'e3'), /^- \[>\]/);
  await w.undo(2, 1);
  assert.deepEqual([w.day('2026-12-24'), w.day('2026-12-25')], [D24, D25]);
});

test('somebody else saving to the vault at the same moment loses nothing', async () => {
  const first = once(() => true);
  const w = setup({ meanwhile: (files) => { if (!first()) return false; for (const [p, t] of files) files.set(p, t.replace('- [ ] 18:00', '- [x] 18:00')); return true; } });
  await w.move(1, 'gym', '2026-12-24T15:00', '2026-12-24T16:00');
  assert.match(w.line('2026-12-24', 'e1'), /15:00–16:00/);
  assert.match(w.line('2026-12-24', 'e3'), /^- \[x\]/);
});

test('a commit whose answer was lost is not lost to the undo', async () => {
  const w = setup({ loseReply: once((c) => c.body?.query?.startsWith('mutation')) });
  await w.move(1, 'gym', '2026-12-24T15:00', '2026-12-24T16:00');
  assert.equal(w.commits.length, 1);
  await w.undo(2, 1);
  assert.equal(w.day('2026-12-24'), D24);
});

test('a block that would cross midnight, or last all day, is refused', async () => {
  const w = setup();
  assert.equal((await w.move(1, 'gym', '2026-12-24T23:30', '2026-12-25T00:30')).kind, 'bad');
  assert.equal((await w.move(2, 'gym', '2026-12-25', '2026-12-26')).kind, 'bad');
  assert.equal((await w.change(3, { kind: 'create', title: 'Party', start: '2026-12-24T23:00', end: '2026-12-25T01:00' })).kind, 'bad');
  assert.equal(w.writes().length, 0);
});

// ---------- a new block ----------

test('a new block gets its line, then its label; undo leaves nothing behind', async () => {
  const w = setup();
  const r = await w.change(1, { kind: 'create', title: 'Dentist', place: 'Tartu', start: '2026-12-25T11:00', end: '2026-12-25T12:00' });
  assert.equal(r.dayFile, 'written');
  assert.equal(w.line('2026-12-25', NEW), `- [ ] 11:00–12:00 Dentist %%id:${NEW} fixed:yes%%`);
  assert.equal(w.tag(r.event.id), `2026-12-25/${NEW}`);
  assert.equal(r.event.place, 'Tartu');
  assert.equal(w.writes()[0].body.extendedProperties, undefined); // no label before there is a line
  await w.undo(2, 1);
  assert.equal(w.event(r.event.id).status, 'cancelled');
  assert.equal(w.day('2026-12-25'), D25);
});

test('what the planner does, it writes down itself', async () => {
  const w = setup();
  const r = await w.move(1, 'gym', '2026-12-24T15:00', '2026-12-24T16:00', { by: 'planner' });
  assert.equal(r.dayFile, 'none');
  assert.equal(w.commits.length, 0);
});

// ---------- Pomodoro blocks ----------

test('all pieces of a block move together', async () => {
  const w = setup();
  const r = await w.move(1, 'w1', '2026-12-24T15:00', '2026-12-24T16:25');
  assert.equal(r.ok, true);
  assert.deepEqual(w.starts(PIECES), PIECES_AT_15);
  assert.equal(r.events.length, 5);
  assert.deepEqual(r.events.map((e) => e.etag), PIECES.map((id) => w.etag(id)));
  assert.match(w.line('2026-12-24', 'e2'), /15:00–16:25 Essay · 3×25 %%id:e2 goal:"Test" asked:15:00 was:12:00%%$/);
  await w.undo(2, 1);
  assert.deepEqual(w.starts(PIECES), PIECES_BEFORE);
  assert.equal(w.day('2026-12-24'), D24);
});

test('named by any of its pieces, and to another day, every piece gets the new label', async () => {
  const w = setup();
  const r = await w.move(1, 'w2', '2026-12-25T15:00', '2026-12-25T16:25');
  assert.equal(r.ok, true);
  assert.equal(r.event.id, 'w2'); // the piece he named
  assert.deepEqual(PIECES.map(w.tag), [1, 2, 3, 4, 5].map((n) => `2026-12-25/${NEW}/p${n}`));
  assert.match(w.line('2026-12-25', NEW), /Essay · 3×25/);
});

test('when one piece cannot be moved, the others go back', async () => {
  for (const status of [412, 500]) {
    const w = setup({ fail: (c) => (c.events && c.method === 'PATCH' && c.url.pathname.endsWith('/w2') && c.body.start.dateTime.includes('T15') ? status : null) });
    const r = await w.move(1, 'w1', '2026-12-24T15:00', '2026-12-24T16:25');
    assert.equal(r.ok, false);
    assert.equal(r.kind, status === 412 ? 'changed' : 'google');
    assert.deepEqual(w.starts(PIECES), PIECES_BEFORE);
    assert.equal(w.day('2026-12-24'), D24);
  }
});

test('when one piece cannot be deleted, the others come back', async () => {
  const w = setup({ fail: (c) => (c.events && c.method === 'DELETE' && c.url.pathname.endsWith('/w3') ? 412 : null) });
  const before = PIECES.map((id) => content(w.event(id)));
  assert.equal((await w.change(1, { kind: 'delete', event: 'w1', etag: '"1"' })).kind, 'changed');
  assert.deepEqual(PIECES.map((id) => content(w.event(id))), before);
  assert.equal(w.day('2026-12-24'), D24);
});

test('a piece he made an all-day event himself can still be deleted with its block', async () => {
  for (const named of ['b1', 'w1']) {
    const w = setup();
    Object.assign(w.event('b1'), { start: { date: '2026-12-24' }, end: { date: '2026-12-25' } });
    assert.equal((await w.change(1, { kind: 'delete', event: named, etag: '"1"' })).ok, true);
    assert.ok(PIECES.every((id) => w.event(id).status === 'cancelled'));
  }
});

test('each event says which version it was before, on a repeat too', async () => {
  const w = setup();
  const body = { kind: 'move', event: 'w1', etag: '"1"', start: '2026-12-24T15:00', end: '2026-12-24T16:25' };
  for (const r of [await w.change(1, body), await w.change(1, body)]) {
    assert.deepEqual(r.events.map((e) => [e.was, e.schedule]), PIECES.map(() => ['"1"', true]));
  }
  const last = w.etag('w1');
  assert.equal((await w.undo(2, 1)).event.was, last);
});

test('after that the same request can be sent again', async () => {
  let down = true;
  const w = setup({ fail: (c) => (down && c.events && c.method === 'PATCH' && c.url.pathname.endsWith('/w2') ? 500 : null) });
  const body = { kind: 'move', event: 'w1', etag: '"1"', start: '2026-12-24T15:00', end: '2026-12-24T16:25' };
  assert.equal((await w.change(1, body)).kind, 'google');
  down = false;
  assert.equal((await w.change(1, body)).ok, true);
  assert.deepEqual(w.starts(PIECES), PIECES_AT_15);
});

test('a retry after a lost answer ends with every piece moved once', async () => {
  const w = setup({ loseReply: once((c) => c.events && c.method === 'PATCH' && c.url.pathname.endsWith('/w3')) });
  const body = { kind: 'move', event: 'w1', etag: '"1"', start: '2026-12-24T15:00', end: '2026-12-24T16:25' };
  await w.change(1, body);
  assert.equal((await w.change(1, body)).ok, true);
  assert.deepEqual(w.starts(PIECES), PIECES_AT_15);
});

test('a block given another length is cut again, and undo brings back the old pieces', async () => {
  const w = setup();
  const r = await w.move(1, 'w1', '2026-12-24T15:00', '2026-12-24T16:00');
  assert.equal(r.ok, true);
  assert.deepEqual(PIECES.map((id) => w.event(id).status), ['confirmed', 'confirmed', 'confirmed', 'confirmed', 'cancelled']);
  assert.deepEqual(w.starts(['w1', 'b1', 'w2', 'b2']), PIECES_AT_15.slice(0, 4));
  assert.match(w.line('2026-12-24', 'e2'), /15:00–16:00 Essay · 2×25 /);
  await w.undo(2, 1);
  assert.deepEqual(w.starts(PIECES), PIECES_BEFORE);
  assert.equal(w.day('2026-12-24'), D24);
});

test('a new title is for the work, not the breaks; a delete takes them all', async () => {
  const w = setup();
  await w.change(1, { kind: 'edit', event: 'w1', etag: '"1"', title: 'Essay 2' });
  assert.deepEqual(PIECES.map((id) => w.event(id).summary), ['Essay 2', 'Break', 'Essay 2', 'Break', 'Essay 2']);
  assert.match(w.line('2026-12-24', 'e2'), /12:00–13:25 Essay 2 · 3×25 /);
  await w.change(2, { kind: 'delete', event: 'w1', etag: w.etag('w1') });
  assert.ok(PIECES.every((id) => w.event(id).status === 'cancelled'));
  assert.match(w.line('2026-12-24', 'e2'), /^- \[-\]/);
  await w.undo(3, 2);
  assert.ok(PIECES.every((id) => w.event(id).status === 'confirmed'));
});

// ---------- his other calendars ----------

const math = { calendar: OTHER };

test('an event of another calendar is corrected under Events', async () => {
  const w = setup();
  await w.move(1, 'math', '2026-12-24T14:00', '2026-12-24T15:00', math);
  assert.match(w.day('2026-12-24'), /## Events\n- 14:00–15:00 Math\n\n## Notes/);
  await w.undo(2, 1);
  assert.equal(w.day('2026-12-24'), D24);
  await w.move(3, 'math', '2026-12-25T14:00', '2026-12-25T15:00', math);
  assert.doesNotMatch(w.day('2026-12-24'), /## Events/);
  assert.match(w.day('2026-12-25'), /\n\n## Events\n- 14:00–15:00 Math\n$/);
  const r = await w.change(4, { kind: 'create', calendar: OTHER, title: 'Party', start: '2026-12-24T20:00', end: '2026-12-25T02:00' });
  assert.equal(r.ok, true);
  assert.match(w.day('2026-12-24'), /- 20:00–24:00 Party/);
  assert.match(w.day('2026-12-25'), /- 00:00–02:00 Party\n- 14:00–15:00 Math/);
  assert.equal(w.event(r.event.id, OTHER).extendedProperties, undefined);
});

test('an event just like another one gets its own line; sent again for the file, it gets no second', async () => {
  const w = setup();
  const same = { kind: 'create', calendar: OTHER, title: 'Math', start: '2026-12-24T08:00', end: '2026-12-24T09:00' };
  await w.change(1, same);
  assert.match(w.day('2026-12-24'), /## Events\n- 08:00–09:00 Math\n- 08:00–09:00 Math\n\n/);
  await w.undo(2, 1);
  assert.equal(w.day('2026-12-24'), D24);
  let down = true;
  const x = setup({ fail: (c) => (down && c.to === 'api' ? 500 : null) });
  await x.change(1, { ...same, title: 'Party' });
  down = false;
  x.putDay('2026-12-24', D24.replace('Math\n', 'Math\n- 08:00–09:00 Party\n')); // the planner saw to it meanwhile
  await x.change(1, { ...same, title: 'Party' });
  assert.equal(x.day('2026-12-24').match(/Party/g).length, 1);
});

// ---------- repeating events ----------

const series = (more = {}) => ({
  [`${OTHER}/run`]: ev('run', '2026-12-03T17:00', '2026-12-03T18:00', { summary: 'Run', iCalUID: 'run@x', recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TH'] }),
  [`${OTHER}/run_24`]: ev('run_24', '2026-12-24T17:00', '2026-12-24T18:00', { summary: 'Run', recurringEventId: 'run', ...more }),
});

test('only this one changes this one; all changes the series', async () => {
  const w = setup({ events: series() });
  await w.move(1, 'run_24', '2026-12-26T17:00', '2026-12-26T18:00', math);
  assert.equal(w.event('run', OTHER).start.dateTime, '2026-12-03T17:00:00+02:00');
  const x = setup({ events: series() });
  const r = await x.move(1, 'run_24', '2026-12-24T18:30', '2026-12-24T19:00', { ...math, scope: 'all' });
  assert.equal(r.ok, true);
  assert.equal(x.event('run', OTHER).start.dateTime, '2026-12-03T18:30:00+02:00');
  assert.equal(x.event('run', OTHER).end.dateTime, '2026-12-03T19:00:00+02:00');
  await x.undo(2, 1);
  assert.deepEqual(content(x.event('run', OTHER)), { status: 'confirmed', ...series()[`${OTHER}/run`] });
  assert.equal((await x.change(3, { ...math, kind: 'edit', scope: 'all', event: 'run_24', etag: '"1"', title: 'Long run' })).ok, true);
  assert.equal(x.event('run', OTHER).summary, 'Long run');
});

test('a deleted series comes back with its rule', async () => {
  const w = setup({ events: series() });
  await w.change(1, { ...math, kind: 'delete', scope: 'all', event: 'run_24', etag: '"1"' });
  assert.equal(w.event('run', OTHER).status, 'cancelled');
  await w.undo(2, 1);
  assert.equal(w.event('run', OTHER).status, 'confirmed');
  assert.deepEqual(w.writes().at(-1).body.recurrence, ['RRULE:FREQ=WEEKLY;BYDAY=TH']);
});

test('a whole series is not moved to another day, nor when single days of it were changed', async () => {
  const w = setup({ events: series() });
  assert.equal((await w.move(1, 'run_24', '2026-12-25T17:00', '2026-12-25T18:00', { ...math, scope: 'all' })).kind, 'series');
  const x = setup({ events: { ...series(), [`${OTHER}/run_10`]: ev('run_10', '2026-12-10T12:00', '2026-12-10T13:00', { iCalUID: 'run@x', recurringEventId: 'run', status: 'cancelled' }) } });
  for (const more of [{ kind: 'move', start: '2026-12-24T18:00', end: '2026-12-24T19:00' }, { kind: 'delete' }]) {
    const r = await x.change(2, { ...math, scope: 'all', event: 'run_24', etag: '"1"', ...more });
    assert.equal(r.kind, 'series');
    assert.equal(r.status, 409);
  }
  assert.equal(x.writes().length, 0);
});

test('guests get an email only when he says so, and then of the undo as well', async () => {
  const w = setup();
  const sent = () => w.writes().map((c) => c.url.searchParams.get('sendUpdates'));
  await w.move(1, 'math', '2026-12-24T14:00', '2026-12-24T15:00', { ...math, mail: true });
  await w.undo(2, 1);
  await w.move(3, 'math', '2026-12-24T14:00', '2026-12-24T15:00', { ...math, mail: 'yes' });
  await w.move(4, 'gym', '2026-12-24T14:00', '2026-12-24T15:00', { by: 'planner', mail: true });
  assert.deepEqual(sent(), ['all', 'all', 'none', 'none']);
});

test('an edit without anything to edit, or a scope nobody knows, is refused', async () => {
  const w = setup();
  for (const more of [{}, { title: ' ' }, { title: 5 }, { description: 7 }, { title: 'x', scope: 'some' }]) {
    assert.equal((await w.change(1, { kind: 'edit', event: 'gym', etag: '"1"', ...more })).kind, 'bad', JSON.stringify(more));
  }
});
