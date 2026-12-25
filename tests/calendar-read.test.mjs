import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../calendar/handler.mjs';
import { makeKeys, world, envWith, APP, NOW, SCHEDULE } from './calendar-world.mjs';

const { sign, jwks } = await makeKeys();
const LOGIN = await sign();
const ENV = envWith(jwks);
const MINE = 'me@example.test';
const LESSONS = 'lessons@example.test';
const at = (when) => ({ dateTime: `${when}:00+02:00` });
const ev = (id, start, end, more = {}) => ({ id, summary: id, start: at(start), end: at(end), ...more });

const CALENDARS = [
  { id: MINE, summary: 'Me', primary: true, accessRole: 'owner', backgroundColor: '#111111' },
  { id: SCHEDULE, summary: 'Schedule', accessRole: 'owner', backgroundColor: '#222222' },
  { id: LESSONS, summary: 'Long name', summaryOverride: 'Lessons', accessRole: 'reader', backgroundColor: '#333333' },
];
const EVENTS = {
  [`${MINE}/party`]: ev('party', '2026-12-24T20:00', '2026-12-25T02:00', { description: 'Bring cake', location: 'Tartu', organizer: { self: true }, attendees: [{ self: true }, { email: 'x' }, { email: 'room', resource: true }] }),
  [`${MINE}/invite`]: ev('invite', '2026-12-24T12:00', '2026-12-24T13:00', { organizer: { email: 'x' }, attendees: [{ self: true, responseStatus: 'accepted' }] }),
  [`${MINE}/open`]: ev('open', '2026-12-24T13:00', '2026-12-24T14:00', { organizer: { email: 'x' }, guestsCanModify: true, attendees: [{ self: true }] }),
  [`${MINE}/no`]: ev('no', '2026-12-24T14:00', '2026-12-24T15:00', { attendees: [{ self: true, responseStatus: 'declined' }] }),
  [`${MINE}/far`]: ev('far', '2027-03-01T14:00', '2027-03-01T15:00'),
  [`${MINE}/trip`]: { id: 'trip', summary: 'trip', start: { date: '2026-12-26' }, end: { date: '2026-12-28' } },
  [`${SCHEDULE}/gym`]: ev('gym', '2026-12-24T10:00', '2026-12-24T11:00', { extendedProperties: { private: { ingesture: '1', ingestureId: '2026-12-24/e2/p1' } } }),
  [`${LESSONS}/math`]: ev('math', '2026-12-24T08:00', '2026-12-24T09:00', { recurringEventId: 'm' }),
};
const RANGE = { from: '2026-12-24', to: '2026-12-31' };

function setup(options = {}) {
  const w = world({ events: EVENTS, calendars: CALENDARS, ...options });
  const post = async (path, body, headers = {}) => {
    const res = await handle(new Request(`https://project.example.test/functions/v1/ingesture-calendar${path}`, {
      method: 'POST', headers: { Origin: APP, Authorization: `Bearer ${LOGIN}`, ...headers }, body: JSON.stringify(body),
    }), ENV, { fetchFn: w.fetchFn, keep: {}, now: () => NOW });
    return { status: res.status, ...await res.json() };
  };
  return { ...w, post, read: (more = {}) => post('/read', { ...RANGE, ...more }) };
}
const ids = (r) => r.events.map((e) => e.id).sort();
const by = (r, id) => r.events.find((e) => e.id === id);

// ---------- reading ----------

test('all his calendars are read, every page, without what he declined', async () => {
  const w = setup();
  const r = await w.read();
  assert.equal(r.ok, true);
  assert.deepEqual(ids(r), ['gym', 'invite', 'math', 'open', 'party', 'trip']);
  assert.deepEqual(r.calendars, [
    { id: MINE, title: 'Me', color: '#111111', canEdit: true, schedule: false },
    { id: SCHEDULE, title: 'Schedule', color: '#222222', canEdit: true, schedule: true },
    { id: LESSONS, title: 'Lessons', color: '#333333', canEdit: false, schedule: false },
  ]);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.can, ['rest', 'done']);
  assert.equal(w.writes().length, 0);
});

test('an event says what it is and whether he can change it', async () => {
  const r = await setup().read();
  assert.deepEqual(by(r, 'party'), {
    calendar: MINE, id: 'party', etag: '"1"', title: 'party', start: '2026-12-24T20:00', end: '2026-12-25T02:00',
    description: 'Bring cake', place: 'Tartu', block: null, repeats: false, guests: 1, gone: false, canEdit: true,
  });
  assert.deepEqual([by(r, 'trip').start, by(r, 'trip').end], ['2026-12-26', '2026-12-28']);
  assert.equal(by(r, 'gym').block, '2026-12-24/e2');
  assert.equal(by(r, 'math').repeats, true);
  assert.deepEqual(['invite', 'open', 'math', 'gym', 'trip'].map((id) => by(r, id).canEdit), [false, true, false, true, true]);
});

test('the range is in Tallinn days, both included', async () => {
  const w = setup();
  assert.deepEqual(ids(await w.read({ from: '2026-12-25', to: '2026-12-25' })), ['party']); // still going after midnight
  assert.deepEqual(ids(await w.read({ from: '2026-12-27', to: '2026-12-27' })), ['trip']);
  assert.deepEqual(ids(await w.read({ from: '2026-12-28', to: '2026-12-29' })), []);
  const { url } = w.calls.find((c) => c.url.pathname.endsWith('/events'));
  assert.equal(url.searchParams.get('timeMin'), '2026-12-25T00:00:00+02:00');
  assert.equal(url.searchParams.get('singleEvents'), 'true');
});

test('the clocks going forward or back do not move the edge of the range', async () => {
  const w = setup();
  await w.read({ from: '2027-03-28', to: '2027-03-28' });
  const { url } = w.calls.find((c) => c.url.pathname.endsWith('/events'));
  assert.equal(url.searchParams.get('timeMin'), '2027-03-28T00:00:00+02:00');
  assert.equal(url.searchParams.get('timeMax'), '2027-03-29T00:00:00+03:00');
});

test('asked again, only what changed comes back, and what is gone is named', async () => {
  const w = setup();
  const first = await w.read();
  const nothing = await w.read({ sync: first.sync });
  assert.deepEqual([nothing.events, nothing.gone, nothing.full], [[], [], []]);
  const set = (key, e, n) => w.google.set(key, { ...w.google.get(key), ...e, etag: `"${n}"` });
  set(`${MINE}/party`, { summary: 'Big party' }, 91);
  set(`${MINE}/open`, { status: 'cancelled' }, 92);
  set(`${MINE}/trip`, { start: { date: '2027-02-01' }, end: { date: '2027-02-02' } }, 93); // moved out of the range
  set(`${MINE}/invite`, { attendees: [{ self: true, responseStatus: 'declined' }] }, 94);
  const r = await w.read({ sync: first.sync });
  assert.deepEqual(r.events.map((e) => e.title), ['Big party']);
  assert.deepEqual(r.gone.map((e) => e.id).sort(), ['invite', 'open', 'trip']);
  assert.deepEqual(r.gone[0].calendar, MINE);
});

test('a lost sync token loads that calendar again, and says so', async () => {
  const w = setup();
  const { sync } = await w.read();
  const r = await w.read({ sync: { ...sync, [MINE]: 'lost' } });
  assert.deepEqual(r.full, [MINE]);
  assert.deepEqual(ids(r), ['invite', 'open', 'party', 'trip']);
  assert.notEqual(r.sync[MINE], 'lost');
  assert.deepEqual((await w.read()).full.sort(), [SCHEDULE, LESSONS, MINE].sort()); // without tokens everything is whole
});

test('one calendar that cannot be read does not take the others with it, and is named', async () => {
  const w = setup({ fail: (c) => (c.url.pathname.includes(encodeURIComponent(LESSONS)) ? 404 : null) });
  const r = await w.read();
  assert.equal(r.ok, true);
  assert.deepEqual(r.failed, [LESSONS]);
  assert.deepEqual(ids(r), ['gym', 'invite', 'open', 'party', 'trip']);
  assert.equal(r.sync[LESSONS], undefined);
});

test('Google being away, or the login gone, is not an empty calendar', async () => {
  assert.equal((await setup({ fail: (c) => (c.events ? 500 : null) }).read()).kind, 'google');
  assert.equal((await setup({ fail: (c) => (c.url.pathname.endsWith('/events') ? 503 : null) }).read()).kind, 'google');
  assert.equal((await setup({ fail: (c) => (c.to === 'oauth2' ? 400 : null) }).read()).kind, 'login');
});

test('a range that makes no sense is refused, and strangers read nothing', async () => {
  const w = setup();
  for (const more of [{ from: 'x' }, { to: '2026-12-01' }, { to: '2028-12-31' }, { from: '2026-12-24T10:00' }, { sync: 'x' }, { sync: { a: 1 } }]) {
    assert.equal((await w.read(more)).kind, 'bad', JSON.stringify(more));
  }
  for (const path of ['/read', '/tasks', '/task']) assert.equal((await w.post(path, RANGE, { Authorization: '' })).status, 401);
  assert.equal(w.calls.length, 0);
});

// ---------- goals ----------

const TASKS = [
  { id: 't1', title: 'Language test', due: '2027-01-15T00:00:00.000Z', notes: 'B2' },
  { id: 't2', title: 'Mock test 1', parent: 't1', status: 'completed', completed: '2026-12-01T10:00:00.000Z' },
  { id: 't3', title: 'Old', deleted: true },
];

test('the Goals list is read as it is', async () => {
  const r = await setup({ tasks: TASKS }).post('/tasks', {});
  assert.deepEqual(r.tasks, [
    { id: 't1', title: 'Language test', done: false, due: '2027-01-15', parent: null, notes: 'B2' },
    { id: 't2', title: 'Mock test 1', done: true, due: null, parent: 't1', notes: '' },
  ]);
});

test('without a Goals list there are no goals, and none is made', async () => {
  const w = setup();
  assert.deepEqual((await w.post('/tasks', {})).tasks, []);
  assert.equal((await w.post('/task', { id: 't1', done: true })).kind, 'gone');
  assert.ok(w.calls.every((c) => c.method === 'GET' || c.to === 'oauth2'));
});

test('a goal is ticked and unticked, and sent twice is the same', async () => {
  const w = setup({ tasks: TASKS });
  assert.equal((await w.post('/task', { id: 't1', done: true })).task.done, true);
  assert.equal((await w.post('/task', { id: 't1', done: true })).task.done, true);
  assert.equal(w.goals.get('t1').status, 'completed');
  assert.equal((await w.post('/task', { id: 't1', done: false })).task.done, false);
  assert.equal(w.goals.get('t1').status, 'needsAction');
  assert.equal(w.goals.get('t1').title, 'Language test');
  assert.equal((await w.post('/task', { id: 'nope', done: true })).kind, 'gone');
  for (const body of [{}, { id: 't1' }, { id: '', done: true }, { id: 't1', done: 'yes' }]) assert.equal((await w.post('/task', body)).kind, 'bad');
});
