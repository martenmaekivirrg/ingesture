import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../calendar/handler.mjs';
import { makeKeys, world, envWith, APP, NOW, SCHEDULE } from './calendar-world.mjs';

const { sign, jwks } = await makeKeys();
const LOGIN = await sign();
const ENV = envWith(jwks);
const OTHER = 'lessons@example.test';
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const EVENT = {
  id: 'gym', summary: 'Gym', description: 'Bench 3×8', location: 'Hall',
  start: { dateTime: '2026-12-24T10:00:00+02:00', timeZone: 'Europe/Tallinn' },
  end: { dateTime: '2026-12-24T11:00:00+02:00', timeZone: 'Europe/Tallinn' },
};
const MOVE = { by: 'him', kind: 'move', calendar: 'schedule', event: 'gym', etag: '"1"', start: '2026-12-24T15:00', end: '2026-12-24T16:00' };

function setup(options = {}) {
  const w = world({ events: { [`${SCHEDULE}/gym`]: EVENT, [`${OTHER}/math`]: { ...EVENT, id: 'math', summary: 'Math' } }, ...options });
  const keep = {};
  const post = async (path, body, { headers = {}, method = 'POST', env = ENV } = {}) => {
    const res = await handle(
      new Request(`https://project.example.test/functions/v1/ingesture-calendar${path}`, {
        method,
        headers: { Origin: APP, Authorization: `Bearer ${LOGIN}`, 'Content-Type': 'application/json', ...headers },
        ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
      }),
      env, { fetchFn: w.fetchFn, keep, now: () => NOW },
    );
    const text = await res.text();
    return { status: res.status, headers: res.headers, ...(text ? JSON.parse(text) : {}) };
  };
  return { ...w, post, change: (n, more = {}) => post('/change', { id: uuid(n), ...MOVE, ...more }), undo: (n, of) => post('/undo', { id: uuid(n), of: uuid(of) }) };
}
const content = ({ etag, ...rest }) => rest; // everything but the version

// ---------- one change ----------

test('a move changes the time of the same event and nothing else', async () => {
  const w = setup();
  const r = await w.change(1);
  assert.equal(r.status, 200);
  assert.equal(r.ok, true);
  assert.equal(r.event.start, '2026-12-24T15:00');
  const now = w.event('gym');
  assert.deepEqual({ ...content(now), start: 0, end: 0 }, { ...content({ status: 'confirmed', ...EVENT }), start: 0, end: 0 });
  assert.equal(r.event.etag, now.etag);
  assert.equal(w.writes().length, 1);
});

test('the time before is in the table before Google is changed', async () => {
  const w = setup();
  await w.change(1);
  const order = w.calls.filter((c) => c.method !== 'GET' && c.to !== 'oauth2').map((c) => `${c.to} ${c.method}`);
  assert.deepEqual(order, ['project POST', 'www PATCH', 'project PATCH']);
  assert.equal(w.rows.get(uuid(1)).before[0].start.dateTime, EVENT.start.dateTime);
  assert.equal(w.rows.get(uuid(1)).state, 'done');
});

test('summer time is left to Google: the wall clock goes with the time zone', async () => {
  const w = setup();
  const r = await w.change(1, { start: '2027-03-28T10:00', end: '2027-03-28T11:00' });
  assert.deepEqual(w.writes()[0].body.start, { date: null, dateTime: '2027-03-28T10:00:00', timeZone: 'Europe/Tallinn' });
  assert.equal(r.ok, true);
});

// ---------- the same number twice ----------

test('the same number twice is one change, with the same answer', async () => {
  const w = setup();
  const first = await w.change(1);
  const second = await w.change(1);
  assert.equal(second.ok, true);
  assert.equal(second.again, true);
  assert.deepEqual(second.event, first.event);
  assert.equal(w.writes().length, 1);
});

test('when the answer was lost after Google changed, the retry says done', async () => {
  // Lost, and the look at the event that follows fails as well.
  let lost = 0;
  const w = setup({
    loseReply: (c) => c.to === 'www' && c.method === 'PATCH' && !lost && (lost = 1),
    fail: (c) => (c.events && c.method === 'GET' && lost === 1 && (lost = 2) ? 500 : null),
  });
  assert.equal((await w.change(1)).kind, 'google');
  const r = await w.change(1);
  assert.equal(r.ok, true);
  assert.equal(w.writes().length, 1);
  assert.equal(w.rows.get(uuid(1)).state, 'done');
  assert.equal((await w.undo(2, 1)).ok, true); // and it can still be undone
  assert.equal(w.event('gym').start.dateTime, EVENT.start.dateTime);
});

test('when only the answer was lost, a look at the event says it was made', async () => {
  const w = setup({ loseReply: (c) => c.to === 'www' && c.method === 'PATCH' });
  assert.equal((await w.change(1)).ok, true);
  assert.equal(w.writes().length, 1);
});

test('when Google was never reached, the retry makes the change', async () => {
  let failed = false;
  const w = setup({ fail: (c) => (c.to === 'www' && c.method === 'PATCH' && !failed && (failed = true) ? 500 : null) });
  const r = await w.change(1);
  assert.equal(r.status, 502);
  assert.equal(r.kind, 'google');
  assert.equal((await w.change(1)).ok, true);
  assert.equal(w.event('gym').start.dateTime, '2026-12-24T15:00:00+02:00');
});

test('when the first try stopped halfway and he changed the event since, it is left alone', async () => {
  let failed = false;
  const w = setup({ fail: (c) => (c.to === 'www' && c.method === 'PATCH' && !failed && (failed = true) ? 500 : null) });
  await w.change(1);
  const elsewhere = { ...w.event('gym'), etag: '"elsewhere"', start: { dateTime: '2026-12-24T20:00:00+02:00' } };
  w.google.set(`${SCHEDULE}/gym`, elsewhere);
  const r = await w.change(1);
  assert.equal(r.kind, 'changed');
  assert.deepEqual(w.event('gym'), elsewhere);
  assert.equal((await w.undo(2, 1)).kind, 'gone'); // it was not done, so there is nothing to take back
  assert.equal((await w.change(1)).kind, 'changed');
  assert.deepEqual(w.event('gym'), elsewhere);
});

test('a number used for another change is refused', async () => {
  const w = setup();
  await w.change(1);
  assert.equal((await w.change(1, { start: '2026-12-24T17:00', end: '2026-12-24T18:00' })).kind, 'bad');
  assert.equal(w.writes().length, 1);
});

test('two sends of one number at the same moment make one change', async () => {
  const w = setup();
  const both = await Promise.all([w.change(1), w.change(1)]);
  assert.ok(both.some((r) => r.ok));
  for (const r of both) assert.ok(r.ok || r.kind === 'busy');
  assert.equal(w.event('gym').etag, '"2"'); // changed once
});

// ---------- changed elsewhere ----------

test('an event changed elsewhere is not touched, and the new version comes back', async () => {
  const w = setup();
  const r = await w.change(1, { etag: '"0"' });
  assert.equal(r.status, 409);
  assert.equal(r.kind, 'changed');
  assert.equal(r.event.etag, '"1"');
  assert.equal(r.event.start, '2026-12-24T10:00');
  assert.equal(w.writes().length, 0);
  assert.equal(w.rows.size, 0);
});

test('an event changed between reading and writing is not touched either', async () => {
  const w = setup({ fail: (c) => (c.to === 'www' && c.method === 'PATCH' ? 412 : null) });
  const r = await w.change(1);
  assert.equal(r.kind, 'changed');
  assert.equal(w.rows.get(uuid(1)).state, 'refused');
  assert.equal((await w.change(1)).kind, 'changed');
});

test('an event that is gone says so', async () => {
  const w = setup();
  assert.equal((await w.change(1, { event: 'nothere' })).kind, 'gone');
  w.google.set(`${SCHEDULE}/gym`, { ...w.event('gym'), status: 'cancelled' });
  assert.equal((await w.change(2)).kind, 'gone');
  assert.equal(w.writes().length, 0);
});

// ---------- undo ----------

test('undo gives back the event exactly', async () => {
  const w = setup();
  const before = w.event('gym');
  await w.change(1);
  const r = await w.undo(2, 1);
  assert.equal(r.ok, true);
  assert.deepEqual(content(w.event('gym')), content(before));
  assert.equal(r.event.etag, w.event('gym').etag);
});

test('undo twice, or with another number, undoes once', async () => {
  const w = setup();
  await w.change(1);
  await w.undo(2, 1);
  assert.equal((await w.undo(2, 1)).again, true);
  assert.equal((await w.undo(3, 1)).again, true);
  assert.equal(w.writes().length, 2);
});

test('undo leaves an event alone that changed since', async () => {
  const w = setup();
  const { event } = await w.change(1);
  await w.change(2, { etag: event.etag, start: '2026-12-24T18:00', end: '2026-12-24T19:00' });
  const r = await w.undo(3, 1);
  assert.equal(r.kind, 'changed');
  assert.equal(w.event('gym').start.dateTime, '2026-12-24T18:00:00+02:00');
});

test('undo of something never done changes nothing', async () => {
  const w = setup();
  assert.equal((await w.undo(2, 1)).kind, 'gone');
  assert.equal(w.writes().length, 0);
});

test('an all-day event moved to a time comes back as all day', async () => {
  const allDay = { ...EVENT, start: { date: '2026-12-24' }, end: { date: '2026-12-25' } };
  const w = setup({ events: { [`${SCHEDULE}/gym`]: allDay } });
  assert.equal((await w.change(1)).ok, true);
  assert.equal(w.event('gym').start.date, undefined);
  assert.equal((await w.undo(2, 1)).ok, true);
  assert.deepEqual(w.event('gym').start, { date: '2026-12-24' });
  assert.equal((await w.change(3, { etag: w.event('gym').etag, start: '2026-12-26', end: '2026-12-27' })).ok, true);
  assert.deepEqual(w.event('gym').end, { date: '2026-12-27' });
});

// ---------- create and delete ----------

const CREATE = { kind: 'create', event: undefined, etag: undefined, title: 'Test' };

test('a new event is made once, also when the answer was lost', async () => {
  let lost = 0;
  const w = setup({
    loseReply: (c) => c.to === 'www' && c.method === 'POST' && !lost && (lost = 1),
    fail: (c) => (c.events && c.method === 'GET' && lost === 1 && (lost = 2) ? 500 : null),
  });
  assert.equal((await w.change(1, CREATE)).kind, 'google');
  const r = await w.change(1, CREATE);
  assert.equal(r.ok, true);
  assert.equal(r.event.title, 'Test');
  assert.equal([...w.google.values()].filter((e) => e.summary === 'Test').length, 1);
  assert.equal((await w.undo(2, 1)).ok, true);
  assert.equal(w.event(r.event.id).status, 'cancelled');
});

test('a deleted event comes back under the same id', async () => {
  const w = setup();
  const before = w.event('gym');
  const gone = await w.change(1, { kind: 'delete', start: undefined, end: undefined });
  assert.equal(gone.ok, true);
  assert.equal(gone.event.gone, true);
  assert.equal(w.event('gym').status, 'cancelled');
  const r = await w.undo(2, 1);
  assert.equal(r.ok, true);
  assert.deepEqual(content(w.event('gym')), content(before));
});

test('a deleted event that is back already, with another time, is left alone', async () => {
  const w = setup();
  await w.change(1, { kind: 'delete', start: undefined, end: undefined });
  const back = { ...w.event('gym'), status: 'confirmed', etag: '"back"', start: { dateTime: '2026-12-24T20:00:00+02:00' } };
  w.google.set(`${SCHEDULE}/gym`, back);
  assert.equal((await w.undo(2, 1)).kind, 'changed');
  assert.deepEqual(w.event('gym'), back);
});

test('a deleted event that Google no longer has cannot come back, and undo says so', async () => {
  const w = setup();
  await w.change(1, { kind: 'delete', start: undefined, end: undefined });
  w.google.delete(`${SCHEDULE}/gym`);
  assert.equal((await w.undo(2, 1)).kind, 'gone');
});

test('a delete sent again after a lost answer is done, not an error', async () => {
  let lost = false;
  const w = setup({ loseReply: (c) => c.to === 'www' && c.method === 'DELETE' && !lost && (lost = true) });
  await w.change(1, { kind: 'delete', start: undefined, end: undefined });
  const r = await w.change(1, { kind: 'delete', start: undefined, end: undefined });
  assert.equal(r.ok, true);
  assert.equal(r.event.gone, true);
});

// ---------- who may do what ----------

test('the planner may not change anything outside the Schedule calendar', async () => {
  const w = setup();
  const math = { calendar: OTHER, event: 'math' };
  assert.equal((await w.change(1, { ...math, by: 'planner' })).kind, 'refused');
  assert.equal((await w.change(2, { ...math, by: undefined })).kind, 'bad');
  assert.equal((await w.change(3, { ...math, by: 'someone' })).kind, 'bad');
  assert.equal(w.writes().length, 0);
  assert.equal((await w.change(4, { ...math, by: 'approved' })).ok, true);
  assert.equal((await w.change(5, { by: 'planner' })).ok, true);
});

test('nobody else gets in, and nothing is read for them', async () => {
  const w = setup();
  const stranger = await sign({ sub: '22222222-2222-4222-8222-222222222222' });
  const forged = await (await makeKeys()).sign();
  for (const headers of [{ Authorization: '' }, { Authorization: `Bearer ${stranger}` }, { Authorization: `Bearer ${forged}` }]) {
    assert.equal((await w.post('/change', { id: uuid(1), ...MOVE }, { headers })).status, 401);
  }
  assert.equal((await w.post('/change', { id: uuid(1), ...MOVE }, { env: { ...ENV, CALENDAR_USER_ID: '' } })).status, 401);
  assert.equal(w.calls.length, 0);
});

test('a request from another page is refused, also with his login', async () => {
  const w = setup();
  for (const Origin of ['https://evil.example', 'null', `${APP}.evil.example`]) {
    const r = await w.post('/change', { id: uuid(1), ...MOVE }, { headers: { Origin } });
    assert.equal(r.status, 403);
    assert.equal(r.headers.get('Access-Control-Allow-Origin'), null);
  }
  assert.equal(w.calls.length, 0);
});

test('the browser is told that only the app may call', async () => {
  const w = setup();
  const r = await w.post('/change', undefined, { method: 'OPTIONS', headers: { Authorization: '' } });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), APP);
  assert.match(r.headers.get('Access-Control-Allow-Headers'), /authorization/i);
  const no = await w.post('/change', undefined, { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } });
  assert.equal(no.headers.get('Access-Control-Allow-Origin'), null);
});

test('what cannot be understood is refused before anything is read', async () => {
  const w = setup();
  const bad = [
    { id: 'x' }, { kind: 'explode' }, { calendar: '' }, { event: '' }, { etag: undefined },
    { start: '2026-12-24T15:00', end: '2026-12-24T15:00' }, { start: '2026-12-24', end: '2026-12-24T16:00' },
    { start: '2026-13-24T15:00', end: '2026-13-24T16:00' }, { start: '2026-02-30T15:00', end: '2026-02-30T16:00' }, { start: '2026-12-24T25:00', end: '2026-12-24T26:00' },
    { ...CREATE, title: '' }, { ...CREATE, title: 7 },
  ];
  for (const more of bad) assert.equal((await w.change(1, more)).status, 400, JSON.stringify(more));
  assert.equal((await w.post('/change', 'not json')).status, 400);
  assert.equal((await w.post('/change', 'null')).status, 400);
  assert.equal((await w.post('/nowhere', {})).status, 404);
  assert.equal((await w.post('/change', undefined, { method: 'GET' })).status, 404);
  assert.equal(w.calls.length, 0);
});

// ---------- trouble ----------

test('an expired Google login is told apart', async () => {
  const w = setup({ fail: (c) => (c.to === 'oauth2' ? 400 : null) });
  const r = await w.change(1);
  assert.equal(r.status, 503);
  assert.equal(r.kind, 'login');
});

test('an event he may only read is refused', async () => {
  const w = setup({ fail: (c) => (c.to === 'www' && c.method === 'PATCH' ? 403 : null) });
  assert.equal((await w.change(1)).kind, 'refused');
});

test('what Google calls malformed is refused for good, not something to try again later', async () => {
  const w = setup({ fail: (c) => (c.to === 'www' && c.method === 'PATCH' ? 400 : null) });
  assert.equal((await w.change(1)).kind, 'bad');
});

test('undoing what Google refused for good is over at once, not "busy"', async () => {
  for (const status of [400, 403]) {
    const w = setup({ fail: (c) => (c.to === 'www' && c.method === 'PATCH' ? status : null) });
    await w.change(1);
    assert.equal((await w.undo(2, 1)).kind, 'gone');
  }
});

test('no request of the service can hang for ever', async () => {
  const w = setup();
  await w.change(1);
  assert.ok(w.calls.length > 3 && w.calls.every((c) => c.signal instanceof AbortSignal));
});

test('without the table nothing is changed', async () => {
  const w = setup({ fail: (c) => (c.to === 'project' && c.method === 'POST' ? 500 : null) });
  const r = await w.change(1);
  assert.equal(r.status, 502);
  assert.equal(w.writes().length, 0);
});

test('no answer and no log line carries a secret or what Google said', async () => {
  const lines = [];
  const old = console.error;
  console.error = (...a) => lines.push(a.join(' '));
  try {
    for (const status of [400, 403, 500]) {
      const w = setup({ fail: (c) => (c.to === 'www' ? status : null) });
      lines.push(JSON.stringify(await w.change(1)));
    }
  } finally { console.error = old; }
  assert.ok(lines.length >= 3);
  for (const l of lines) assert.doesNotMatch(l, /fake-|upstream|Gym|Bench/);
});
