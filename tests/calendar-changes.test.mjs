import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createCalendarChanges, SAY, sayAnswer } from '../calendar-changes.mjs';
import { joinDay } from '../lib/events.mjs';

const DAY = '2026-12-23';
const NEXT = '2026-12-24';
const PLAN = 'plan@group.calendar.google.com';
const MINE = 'someone@example.com';
const CALENDARS = [{ id: PLAN, canEdit: true, schedule: true }, { id: MINE, canEdit: true, schedule: false }];
const NOON = new Date('2026-12-23T12:00:00+02:00');
const OK = { ok: true, dayFile: 'writing' };
const OFFLINE = { ok: false, kind: 'network', waiting: true };
const SIGN_IN = 'Sign in to the calendar in Settings.';

const kept = new Map(); // what the phone keeps
globalThis.localStorage = {
  getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)); }, removeItem: (k) => { kept.delete(k); },
};
beforeEach(() => kept.clear());
const skips = () => JSON.parse(kept.get('ingesture.skips') ?? 'null');

const at = (t) => (t.length === 5 ? `${DAY}T${t}` : t);
const ev = (id, start, end, more = {}) => ({
  calendar: MINE, id, etag: `"${id}"`, title: 'Dentist', start: at(start), end: at(end), description: '', place: '',
  block: null, repeats: false, guests: 0, gone: false, canEdit: true, ...more,
});
const lineOf = (id, start, end, title, state = 'open') => ({ id, text: `${start}–${end} ${title}`, start, end, state });
/** What the day shows of one event, as lib/events.mjs gives it, with the day it stands on. */
const entryOf = (event, day = DAY) => ({ ...joinDay({ day, blocks: [], fileEvents: [], events: [event] })[0], day });
/** A planned block with its event. */
function planned(start, end, state = 'open', title = 'Gym') {
  const block = lineOf('e2', start, end, title, state);
  const event = ev('g', start, end, { title, calendar: PLAN, block: `${DAY}/e2` });
  return { ...entryOf(event), block };
}

// Everything around the module, pretended. `answers` are given in their order; without one Google says
// yes. `hold: true`: nothing is answered before `answerNow`.
function setup({ answers = [], choice = 'one', now = NOON, hold = false, refused = [], ticks = {}, items = [], loaded = true, list = refused, rest = null, breaks = null, signedIn = true, can = true } = {}) {
  const w = { sent: [], undone: [], lines: [], asked: [], drawn: [], saves: [], dropped: [], forgotten: [], ticks, items, loaded, waiting: [] };
  const reply = () => {
    const answer = answers.shift() ?? OK;
    if (!hold) return Promise.resolve(answer);
    return new Promise((done) => { w.waiting.push((a = answer) => done(a)); });
  };
  w.answerNow = async (a) => { w.waiting.shift()(a); await settle(); };
  const store = {
    calendars: CALENDARS, signedIn,
    can: () => can,
    restOf: () => rest,
    preview: () => rest,
    marks: () => new Map(),
    events: () => (w.loaded ? [] : null),
    change(action) { w.sent.push(action); return { id: `a${w.sent.length}`, done: reply() }; },
    undo(id) { w.undone.push(id); return reply(); },
    refused: async () => refused,
    forget: async (id) => { w.forgotten.push(id); },
  };
  const files = {
    has: () => w.loaded,
    parsed: () => (w.loaded ? { items: w.items } : null),
    ticks: () => w.ticks,
    storeTick(d, item, state, reason, held) {
      if (state === item.state && (reason ?? '') === (item.reason ?? '')) delete w.ticks[item.id];
      else w.ticks[item.id] = { state, ...(reason ? { reason } : {}), ...(held ? { held } : {}) };
    },
    scheduleSave: (d) => w.saves.push(d),
    release(name) { for (const t of Object.values(w.ticks)) if (t.held === name) { delete t.held; w.saves.push(DAY); } },
  };
  // As in app.js: a line that is only for another one is left out when that one has gone.
  const setStatus = (text, kind = '', { undo, only, stays } = {}) => {
    if (only && !only.includes(w.lines.at(-1)?.text ?? '')) return;
    w.lines.push({ text, kind, undo, stays });
  };
  w.line = () => { const { text, kind, undo } = w.lines.at(-1); return [text, kind, !!undo]; };
  w.changes = createCalendarChanges({
    store, files, setStatus, breaksOf: () => breaks, waiting: { list: async () => { if (!list) throw new Error('no database'); return list; } }, who: () => MINE, now: () => now,
    ask: async (entry, options) => { w.asked.push(options); return typeof choice === 'function' ? choice() : choice; },
    dropWaiting: (d, item) => w.dropped.push(`${d}/${item.id}`),
    onChange: (what) => w.drawn.push(what),
  });
  return w;
}
const settle = () => new Promise((r) => { setImmediate(r); });
const times = ({ start, end }) => [start, end];

// ---------- what an answer means ----------

test('sayAnswer says why for every refusal', () => {
  const say = (answer) => sayAnswer({ ok: false, ...answer }, 'Dentist', DAY);
  const changed = (start, more) => say({ kind: 'changed', event: ev('d', start, '17:00', more) }).text;
  assert.deepEqual(say({ kind: 'changed', event: ev('d', '16:00', '17:00') }), { text: 'Dentist was changed elsewhere. It is at 16:00 now.', kind: 'error' });
  assert.equal(changed(`${NEXT}T16:00`), 'Dentist was changed elsewhere. It is tomorrow at 16:00 now.');
  assert.equal(changed('2026-12-25T16:00'), 'Dentist was changed elsewhere. It is on Fri 25.12 at 16:00 now.');
  assert.equal(changed(NEXT), 'Dentist was changed elsewhere. It is tomorrow now, all day.');
  assert.equal(say({ kind: 'gone' }).text, 'Dentist is no longer in your calendar.');
  assert.equal(say({ kind: 'changed', event: { id: 'd', gone: true } }).text, 'Dentist is no longer in your calendar.');
  assert.equal(say({ kind: 'series' }).text, 'This only works for one of them: single days of it were changed before.');
  assert.equal(say({ kind: 'refused' }).text, 'Dentist is not yours to change.');
  assert.equal(say({ kind: 'bad' }).text, 'That does not fit in one day.');
  assert.equal(say({ kind: 'signedOut' }).text, SIGN_IN);
  // Only on a phone that keeps nothing: there these do not wait.
  assert.equal(say({ kind: 'network' }).text, 'Dentist was not changed: there is no connection.');
  assert.equal(say({ kind: 'google' }).text, 'Dentist was not changed: the calendar does not answer.');
  for (const kind of ['gone', 'series', 'refused', 'bad', 'signedOut', 'network', 'google', 'login', 'new one']) assert.equal(say({ kind }).kind, 'error');
});

test('the pieces of a Pomodoro block are told by the first of them, a whole series without a time', () => {
  const pieces = [ev('b', '17:25', '17:30'), ev('a', '17:00', '17:25')];
  assert.equal(sayAnswer({ ok: false, kind: 'changed', event: pieces[0], events: pieces }, 'Essay', DAY).text, 'Essay was changed elsewhere. It is at 17:00 now.');
  const series = ev('s', '2025-01-01T09:00', '2025-01-01T10:00', { repeats: true });
  assert.equal(sayAnswer({ ok: false, kind: 'changed', event: series }, 'Choir', DAY).text, 'Choir was changed elsewhere.');
});

// ---------- moving ----------

test('a move is one change, said at once, with an undo that takes back that change', async () => {
  const w = setup({ hold: true });
  assert.equal(await w.changes.place(entryOf(ev('d', '15:00', '16:00')), { day: DAY, start: '16:00', end: '17:00' }), undefined);
  assert.deepEqual(w.sent, [{ kind: 'move', calendar: MINE, event: 'd', etag: '"d"', name: 'Dentist', start: `${DAY}T16:00`, end: `${DAY}T17:00`, mail: false }]);
  assert.deepEqual(w.line(), ['Dentist moved to 16:00', 'ok', true]); // Google has not answered yet
  await w.answerNow(OK);
  assert.equal(w.lines.length, 1);
  w.lines.at(-1).undo();
  assert.deepEqual(w.undone, ['a1']);
  assert.deepEqual(w.line(), ['Dentist is back as it was', 'ok', false]);
});

test('to another day it keeps its time and length', async () => {
  const w = setup();
  await w.changes.place(entryOf(ev('d', '15:00', '16:00')), { day: NEXT });
  assert.deepEqual(times(w.sent[0]), [`${NEXT}T15:00`, `${NEXT}T16:00`]);
  assert.equal(w.line()[0], 'Dentist moved to tomorrow 15:00');
  await w.changes.place(entryOf(ev('d', '15:00', '16:00')), { day: NEXT, start: '' }); // a time left empty in the form
  assert.deepEqual(times(w.sent[1]), [`${NEXT}T15:00`, `${NEXT}T16:00`]);
});

test('a new end, and a new start with another length', async () => {
  const w = setup();
  const entry = entryOf(ev('d', '15:00', '16:00'));
  await w.changes.place(entry, { day: DAY, start: '15:00', end: '16:30' });
  assert.equal(w.line()[0], 'Dentist ends at 16:30 now');
  await w.changes.place(entry, { day: DAY, start: '14:00', end: '16:30' });
  assert.equal(w.line()[0], 'Dentist moved to 14:00–16:30');
  await w.changes.place(entry, { day: DAY, start: '15:00', end: '24:00' });
  assert.deepEqual(times(w.sent[2]), [`${DAY}T15:00`, `${NEXT}T00:00`]);
});

test('where it was sends nothing', async () => {
  const w = setup();
  await w.changes.place(entryOf(ev('d', '15:00', '16:00')), { day: DAY, start: '15:00', end: '16:00' });
  await w.changes.place(entryOf(ev('trip', DAY, '2026-12-26')), { day: DAY });
  await w.changes.place(entryOf(ev('p', '23:00', `${NEXT}T01:00`)), { day: DAY, start: '23:00', end: '24:00' });
  assert.deepEqual(w.sent, []);
  assert.deepEqual(w.lines, []);
});

test('over midnight it keeps its real length, from either of its days', async () => {
  const party = ev('p', '23:00', `${NEXT}T02:00`);
  const w = setup();
  await w.changes.place(entryOf(party), { day: DAY, start: '21:00', end: '24:00' });
  assert.deepEqual(times(w.sent[0]), [`${DAY}T21:00`, `${NEXT}T00:00`]);
  // Its second day shows 00:00–02:00. Moved by a day it keeps the time it really starts at.
  await w.changes.place(entryOf(party, NEXT), { day: '2026-12-25', start: '00:00', end: '02:00' });
  assert.deepEqual(times(w.sent[1]), [`${NEXT}T23:00`, '2026-12-25T02:00']);
  await w.changes.place(entryOf(party, NEXT), { day: NEXT, start: '10:00', end: '12:00' });
  assert.deepEqual(times(w.sent[2]), [`${NEXT}T10:00`, `${NEXT}T13:00`]);
});

test('its real length holds over the clock changes', async () => {
  // On 28 March 2027 the clock goes from 03:00 to 04:00, on 31 October from 04:00 back to 03:00.
  const night = (start, end) => ev('n', start, end, { title: 'Night train' });
  const w = setup();
  await w.changes.place(entryOf(night('2027-03-26T22:00', '2027-03-27T06:00'), '2027-03-26'), { day: '2027-03-27' });
  assert.deepEqual(times(w.sent[0]), ['2027-03-27T22:00', '2027-03-28T07:00']);
  await w.changes.place(entryOf(night('2027-03-27T22:00', '2027-03-28T07:00'), '2027-03-27'), { day: '2027-03-28' });
  assert.deepEqual(times(w.sent[1]), ['2027-03-28T22:00', '2027-03-29T06:00']);
  await w.changes.place(entryOf(night('2027-10-29T22:00', '2027-10-30T06:00'), '2027-10-29'), { day: '2027-10-30' });
  assert.deepEqual(times(w.sent[2]), ['2027-10-30T22:00', '2027-10-31T05:00']);
});

test('an hour that the clock skips, and an end before the start, are not sent', async () => {
  const w = setup();
  const entry = entryOf(ev('d', '15:00', '16:00'));
  assert.equal(await w.changes.place(entry, { day: '2027-03-28', start: '03:15', end: '05:00' }), 'The clock skips that hour in that night.');
  assert.equal(await w.changes.place(entry, { day: DAY, start: '15:00', end: '14:00' }), 'It ends before it starts.');
  assert.deepEqual([w.sent, w.lines], [[], []]);
});

test('a whole day moves by days and keeps how many it has', async () => {
  const w = setup();
  const trip = ev('t', DAY, '2026-12-26', { title: 'Trip' });
  await w.changes.place(entryOf(trip, NEXT), { day: '2026-12-26' }); // held by its second day
  assert.deepEqual(times(w.sent[0]), ['2026-12-25', '2026-12-28']);
  assert.equal(w.line()[0], 'Trip moved to Fri 25.12');
});

test('a Pomodoro block sends the times of the whole block with one of its events', async () => {
  const piece = (id, start, end, title) => ev(id, start, end, { title, calendar: PLAN, block: `${DAY}/e3` });
  const events = [piece('w1', '17:00', '17:25', 'Essay'), piece('w2', '17:25', '17:30', 'Break'), piece('w3', '17:30', '17:55', 'Essay')];
  const block = lineOf('e3', '17:00', '17:55', 'Essay · 2×25');
  const [joined] = joinDay({ day: DAY, blocks: [{ block, start: '17:00', end: '17:55' }], fileEvents: [], events });
  const w = setup();
  await w.changes.place({ ...joined, day: DAY }, { day: DAY, start: '19:00' });
  assert.deepEqual([w.sent[0].event, ...times(w.sent[0])], ['w1', `${DAY}T19:00`, `${DAY}T19:55`]);
  assert.equal(await w.changes.place({ ...joined, day: DAY }, { day: DAY, start: '23:30' }), 'That does not fit in one day.');
});

test('a planned block does not go back in time or over midnight', async () => {
  const w = setup();
  const [ended, ahead] = [planned('09:00', '10:00'), planned('17:00', '18:00')];
  assert.equal(await w.changes.place(ahead, { day: '2026-12-22', start: '17:00', end: '18:00' }), 'That day has passed.');
  assert.equal(await w.changes.place(ended, { day: DAY, start: '11:00', end: '12:00' }), 'That time has passed. Choose a later one.');
  assert.equal(await w.changes.place(ahead, { day: DAY, start: '23:30', end: '24:00' }), 'That does not fit in one day.');
  assert.deepEqual(w.sent, []);
  await w.changes.place(ended, { day: DAY, start: '14:00', end: '15:00' });
  assert.equal(w.sent.length, 1);
  await w.changes.place(entryOf(ev('d', '09:00', '10:00')), { day: DAY, start: '08:00', end: '09:00' }); // his own events may
  assert.equal(w.sent.length, 2);
});

test('a plan from another day does not come to a time of today that has passed', async () => {
  const w = setup();
  const block = lineOf('e2', '10:00', '11:00', 'Gym');
  const event = ev('g', `${NEXT}T10:00`, `${NEXT}T11:00`, { title: 'Gym', calendar: PLAN, block: `${NEXT}/e2` });
  const ahead = { ...entryOf(event, NEXT), block };
  const PASSED = 'That time has passed. Choose a later one.';
  assert.equal(w.changes.wrongDay(ahead, DAY), PASSED); // said while he still holds it
  assert.equal(await w.changes.place(ahead, { day: DAY, start: '10:00', end: '11:00' }), PASSED);
  assert.equal(await w.changes.place(ahead, { day: DAY }), PASSED);
  assert.equal(await w.changes.place(ahead, { day: DAY, start: '12:00', end: '13:00' }), PASSED); // it is 12:00
  assert.deepEqual(w.sent, []);
  await w.changes.place(ahead, { day: DAY, start: '12:15', end: '13:15' });
  assert.deepEqual(times(w.sent[0]), [`${DAY}T12:15`, `${DAY}T13:15`]);
  // Within today he may: that is how he says when he really did it.
  await w.changes.place(planned('17:00', '18:00'), { day: DAY, start: '10:00', end: '11:00' });
  assert.deepEqual(times(w.sent[1]), [`${DAY}T10:00`, `${DAY}T11:00`]);
});

test('wrongDay says why a day does not take it, before it is let go', () => {
  const w = setup();
  assert.equal(w.changes.wrongDay(planned('17:00', '18:00'), '2026-12-22'), 'That day has passed.');
  assert.equal(w.changes.wrongDay(planned('17:00', '18:00'), NEXT), undefined);
  assert.equal(w.changes.wrongDay(entryOf(ev('d', '09:00', '10:00')), '2026-12-22'), undefined);
  const night = entryOf(ev('n', '2027-03-27T03:00', '2027-03-27T03:30'), '2027-03-27');
  assert.equal(w.changes.wrongDay(night, '2027-03-28'), 'The clock skips that hour in that night.');
  assert.deepEqual(w.sent, []);
});

test('two quick moves both go out in their order, and only the second is still told about', async () => {
  const w = setup({ hold: true });
  const entry = entryOf(ev('d', '15:00', '16:00'));
  await w.changes.place(entry, { day: DAY, start: '16:00', end: '17:00' });
  await w.changes.place(entry, { day: DAY, start: '18:00', end: '19:00' });
  await w.answerNow(OFFLINE);
  assert.deepEqual(w.sent.map((a) => a.start), [`${DAY}T16:00`, `${DAY}T18:00`]);
  assert.deepEqual(w.line(), ['Dentist moved to 18:00', 'ok', true]);
  await w.answerNow(OFFLINE);
  assert.deepEqual(w.line(), ['Dentist moved to 18:00. Waits for a connection.', '', true]);
});

test('without a login it waits and the line says where to sign in', async () => {
  const w = setup({ answers: [{ ok: false, kind: 'signedOut', waiting: true }] });
  await w.changes.place(entryOf(ev('d', '15:00', '16:00')), { day: NEXT });
  await settle();
  assert.deepEqual(w.line(), ['Dentist waits. Sign in to the calendar.', 'error', true]);
});

test('when Google is in trouble it waits too', async () => {
  const w = setup({ answers: [{ ok: false, kind: 'google', waiting: true }] });
  await w.changes.place(entryOf(ev('d', '15:00', '16:00')), { day: NEXT });
  await settle();
  assert.deepEqual(w.line(), ['Dentist moved to tomorrow 15:00. The calendar does not answer; it is sent again later.', '', true]);
});

test('a refused move says why, whatever the line said meanwhile, and has no undo', async () => {
  const w = setup({ hold: true });
  await w.changes.place(entryOf(ev('d', '15:00', '16:00')), { day: NEXT });
  w.lines.push({ text: '✓ in inbox' });
  await w.answerNow({ ok: false, kind: 'changed', event: ev('d', '16:00', '17:00') });
  assert.deepEqual(w.line(), ['Dentist was changed elsewhere. It is at 16:00 now.', 'error', false]);
});

test('an undo that is refused or waits says so', async () => {
  const w = setup({ answers: [OK, OFFLINE, OK, { ok: false, kind: 'gone' }] });
  const entry = entryOf(ev('d', '15:00', '16:00'));
  for (const text of ['Dentist is back as it was. Waits for a connection.', 'That can no longer be taken back.']) {
    await w.changes.place(entry, { day: NEXT });
    await settle();
    w.lines.at(-1).undo();
    await settle();
    assert.equal(w.line()[0], text);
  }
});

test('a change that is refused after he took it back is told once', async () => {
  const w = setup({ hold: true });
  await w.changes.place(entryOf(ev('d', '15:00', '16:00')), { day: NEXT });
  w.lines.at(-1).undo();
  await w.answerNow({ ok: false, kind: 'refused' });
  await w.answerNow({ ok: false, kind: 'gone' });
  assert.equal(w.line()[0], 'Dentist is not yours to change.');
});

test('after an answer it tells which days to read again', async () => {
  const w = setup();
  await w.changes.place(planned('17:00', '18:00'), { day: NEXT });
  await settle();
  assert.deepEqual(w.drawn.at(-1), { days: [DAY, NEXT], writing: true });
});

// ---------- what else the phone still had for the block ----------

test('a moved block loses its unsaved mark and what waits as a request; undo gives the mark back', async () => {
  const entry = planned('17:00', '18:00');
  const w = setup({ ticks: { e2: { state: 'done' } }, items: [entry.block] });
  await w.changes.place(entry, { day: DAY, start: '19:00', end: '20:00' });
  assert.deepEqual([w.ticks, w.dropped], [{}, [`${DAY}/e2`]]);
  w.lines.at(-1).undo();
  assert.equal(w.ticks.e2.state, 'done'); // shown at once, but saved only when Google has taken the move back
  assert.ok(w.ticks.e2.held);
  assert.deepEqual(w.saves, []);
  await settle();
  assert.deepEqual([w.ticks, w.saves], [{ e2: { state: 'done' } }, [DAY]]);
});

test('a block that the file has as done or skipped is open once it is moved, until the file says so', async () => {
  const w = setup();
  const entry = planned('09:00', '10:00', 'skipped');
  assert.equal(w.changes.markOf(entry), null);
  await w.changes.place(entry, { day: DAY, start: '14:00', end: '15:00' });
  assert.equal(w.changes.markOf(entry), 'open');
  assert.equal(w.changes.markOf(planned('14:00', '15:00')), null); // the file was read again
  assert.equal(w.changes.markOf(entry), null); // and a later skip counts as one
});

// ---------- repeating events ----------

test('a repeating event asks first, and nothing is sent before he says', async () => {
  let say;
  const w = setup({ choice: () => new Promise((r) => { say = r; }) });
  const choir = ev('s_1', '18:00', '19:00', { title: 'Choir', repeats: true });
  const placed = w.changes.place(entryOf(choir), { day: DAY, start: '19:00', end: '20:00' });
  await settle();
  assert.deepEqual([w.sent, w.lines, w.asked], [[], [], ['move']]);
  assert.deepEqual(w.changes.withAsked([choir]).map(times), [[`${DAY}T19:00`, `${DAY}T20:00`]]); // it already stands there
  say('all');
  await placed;
  assert.equal(w.sent[0].scope, 'all');
  assert.equal(w.line()[0], 'Choir moved to 19:00, all of them');
  assert.deepEqual(w.changes.withAsked([choir]), [choir]); // from here on the store shows it
});

test('one of them, or left without an answer', async () => {
  const entry = entryOf(ev('s_1', '18:00', '19:00', { repeats: true }));
  const one = setup();
  await one.changes.remove(entry);
  assert.deepEqual([one.asked, one.sent[0].scope, one.line()[0]], [['delete'], 'one', 'Dentist removed']);
  const none = setup({ choice: null });
  assert.equal(await none.changes.place(entry, { day: DAY, start: '19:00', end: '20:00' }), undefined);
  assert.deepEqual([none.sent, none.lines], [[], []]);
  assert.ok(none.drawn.length >= 2); // there, and back again
  assert.deepEqual(none.changes.withAsked([entry.event]), [entry.event]);
});

test('to another day only this one can go, so there is no question; a planned block is not asked about', async () => {
  const w = setup();
  const choir = ev('s_1', '18:00', '19:00', { title: 'Choir', repeats: true });
  w.changes.place(entryOf(choir), { day: NEXT });
  assert.equal(w.sent[0].scope, 'one'); // at once: a drag shows it there as soon as he lets go
  assert.equal(w.line()[0], 'Choir moved to tomorrow, only this one');
  w.changes.place(entryOf(choir), { day: NEXT, start: '20:00', end: '21:00' });
  assert.equal(w.line()[0], 'Choir moved to tomorrow 20:00, only this one');
  const block = planned('17:00', '18:00');
  block.event.repeats = true;
  await w.changes.place(block, { day: NEXT });
  assert.deepEqual(w.asked, []);
  assert.equal(w.sent[2].scope, undefined);
});

test('a second question does not lose the first one its place when that one is left', async () => {
  const says = [];
  const w = setup({ choice: () => new Promise((r) => { says.push(r); }) });
  const [a, b] = ['a_1', 'b_1'].map((id) => ev(id, '18:00', '19:00', { repeats: true }));
  w.changes.place(entryOf(a), { day: DAY, start: '19:00', end: '20:00' });
  w.changes.place(entryOf(b), { day: DAY, start: '20:00', end: '21:00' });
  await settle();
  says[0](null);
  await settle();
  assert.deepEqual(w.changes.withAsked([a, b]).map((e) => e.start.slice(11)), ['18:00', '20:00']);
});

// ---------- removing and skipping ----------

test('an event is removed, and guests get no mail unless he says so', async () => {
  const w = setup();
  const entry = entryOf(ev('d', '15:00', '16:00', { guests: 2 }));
  await w.changes.remove(entry);
  await w.changes.remove(entry, { mail: true });
  assert.deepEqual(w.sent.map((a) => [a.kind, a.event, a.etag, a.mail]), [['delete', 'd', '"d"', false], ['delete', 'd', '"d"', true]]);
  assert.deepEqual(w.lines.map((l) => l.text), ['Dentist removed', 'Dentist removed, guests get an email']);
  assert.equal(skips(), null);
  w.lines.at(-1).undo();
  assert.equal(w.line()[0], 'Dentist is back');
});

test('a skip of a block ahead or running removes it, writes no mark, and is remembered', async () => {
  for (const [start, end] of [['17:00', '18:00'], ['11:30', '12:30']]) {
    kept.clear();
    const w = setup();
    const entry = planned(start, end);
    await w.changes.remove(entry);
    assert.deepEqual([w.sent[0].kind, w.sent[0].calendar, w.sent[0].event], ['delete', PLAN, 'g']);
    assert.deepEqual([w.ticks, w.saves, w.dropped], [{}, [], [`${DAY}/e2`]]);
    assert.deepEqual(skips(), { [`${DAY}/e2`]: 'a1' });
    assert.deepEqual(w.line(), ['Gym skipped', 'ok', true]);
    // Its event has gone and the file does not know it yet.
    assert.equal(w.changes.markOf({ day: DAY, block: entry.block, pieces: 0 }), 'skipped');
    assert.equal(w.changes.markOf(entry), null); // the planner placed it again: it has an event
    // Another event with its label is a copy, which does not bring the block back.
    for (const [from, to] of [['20:00', '21:00'], ['2026-12-24T17:00', '2026-12-24T18:00']]) {
      const copy = ev('copy', from, to, { calendar: PLAN, block: `${DAY}/e2` });
      assert.equal(w.changes.markOf({ day: DAY, block: entry.block, event: copy }), 'skipped');
    }
    assert.equal(w.changes.hasRemoved({ day: DAY, block: entry.block }), true);
    assert.equal(w.changes.hasRemoved({ day: DAY, block: { id: 'e3' } }), false);
  }
});

test('a skip of an ended block only marks it, and undo takes the mark back', async () => {
  const entry = planned('09:00', '10:00');
  const w = setup({ items: [entry.block] });
  await w.changes.remove(entry);
  assert.deepEqual([w.sent, w.ticks, w.saves, skips()], [[], { e2: { state: 'skipped' } }, [DAY], null]);
  assert.deepEqual(w.line(), ['Gym skipped', 'ok', true]);
  w.lines.at(-1).undo();
  assert.deepEqual([w.ticks, w.undone], [{}, []]);
});

test('a typed reason goes into the day file, an empty one writes nothing', async () => {
  const entry = planned('17:00', '18:00');
  const w = setup({ items: [entry.block] });
  await w.changes.remove(entry);
  w.changes.reason(entry, '  ');
  assert.deepEqual([w.ticks, w.saves], [{}, []]);
  w.changes.reason(entry, ' head \n ache ');
  assert.deepEqual([w.ticks, w.saves], [{ e2: { state: 'skipped', reason: 'head ache' } }, [DAY]]);
  w.changes.reason(entry, '');
  assert.deepEqual(w.ticks, { e2: { state: 'skipped' } });
});

test('Put it back undoes that same skip, with the reason not saved yet', async () => {
  const entry = planned('17:00', '18:00');
  const w = setup({ items: [entry.block] });
  await w.changes.remove(entry);
  w.changes.reason(entry, 'ill');
  const skipped = { day: DAY, title: 'Gym', pieces: 0, block: { ...entry.block, state: 'skipped' } };
  assert.equal(w.changes.undoSkip(skipped), true);
  assert.deepEqual([w.undone, w.ticks, skips()], [['a1'], {}, null]);
  assert.deepEqual(w.line(), ['Gym is back', 'ok', false]);
  assert.equal(w.changes.markOf(skipped), 'open'); // the file still says skipped
  assert.equal(w.changes.undoSkip(skipped), false); // not known any more: a request, as before
});

test('the undo in the line and Put it back are the same', async () => {
  const w = setup();
  await w.changes.remove(planned('17:00', '18:00'));
  w.lines.at(-1).undo();
  assert.deepEqual([w.undone, skips()], [['a1'], null]);
});

test('a refused skip is not a skip, and its typed reason goes again', async () => {
  const entry = planned('17:00', '18:00');
  const w = setup({ hold: true, items: [entry.block] });
  await w.changes.remove(entry);
  w.changes.reason(entry, 'ill');
  w.items = [{ ...entry.block, state: 'skipped', reason: 'ill' }]; // saved already
  w.ticks = {};
  await w.answerNow({ ok: false, kind: 'changed', event: ev('g', '19:00', '20:00') });
  assert.equal(skips(), null);
  assert.deepEqual(w.ticks, { e2: { state: 'open' } });
  assert.equal(w.line()[0], 'Gym was changed elsewhere. It is at 19:00 now.');
});

test('skips older than 30 days are forgotten', async () => {
  kept.set('ingesture.skips', JSON.stringify({ '2026-11-22/e1': 'old', '2026-11-23/e1': 'new' }));
  const w = setup();
  await w.changes.remove(planned('17:00', '18:00'));
  assert.deepEqual(skips(), { '2026-11-23/e1': 'new', [`${DAY}/e2`]: 'a1' });
});

// ---------- editing and making ----------

test('edit sends only what changed', async () => {
  const w = setup();
  const entry = entryOf(ev('d', '15:00', '16:00', { description: '<b>Bring</b> the card<br>and x-rays', place: 'Tartu' }));
  const same = { title: 'Dentist', description: 'Bring the card\nand x-rays', place: 'Tartu' }; // as the form shows it
  assert.equal(await w.changes.edit(entry, same), undefined);
  assert.deepEqual(w.sent, []);
  await w.changes.edit(entry, { ...same, place: 'Tallinn' });
  assert.deepEqual(w.sent[0], { kind: 'edit', calendar: MINE, event: 'd', etag: '"d"', name: 'Dentist', place: 'Tallinn', mail: false });
  assert.equal(w.line()[0], 'Dentist changed');
  await w.changes.edit(entry, { ...same, title: ' Doctor ', description: '' });
  assert.deepEqual([w.sent[1].title, w.sent[1].description, 'place' in w.sent[1]], ['Doctor', '', false]);
  assert.equal(w.line()[0], 'Dentist renamed to Doctor');
});

test('an empty name is not sent, but an event that has none can be edited', async () => {
  const w = setup();
  assert.equal(await w.changes.edit(entryOf(ev('d', '15:00', '16:00')), { title: '  ' }), 'Give it a name.');
  assert.deepEqual(w.sent, []);
  const nameless = entryOf(ev('n', '15:00', '16:00', { title: '' }));
  await w.changes.edit(nameless, { title: '(no title)', place: 'Tartu' });
  await w.changes.edit(nameless, { title: '', place: 'Tartu' });
  assert.deepEqual(w.sent.map((a) => 'title' in a), [false, false]);
});

test('a text the service cannot take is not told as a day that is too short', async () => {
  const w = setup({ answers: [{ ok: false, kind: 'bad' }] });
  await w.changes.edit(entryOf(ev('d', '15:00', '16:00')), { description: 'x'.repeat(9000) });
  await settle();
  assert.equal(w.line()[0], 'That text is too long for the calendar.');
});

test('a new event goes into his main calendar and can be taken back', async () => {
  const w = setup();
  assert.equal(await w.changes.create({ title: ' Walk ', start: `${DAY}T14:00`, end: `${DAY}T15:00` }), undefined);
  assert.deepEqual(w.sent, [{ kind: 'create', calendar: MINE, name: 'Walk', title: 'Walk', start: `${DAY}T14:00`, end: `${DAY}T15:00`, mail: false }]);
  assert.deepEqual(w.line(), ['Walk added, 14:00', 'ok', true]);
  w.lines.at(-1).undo();
  assert.deepEqual([w.undone, w.line()[0]], [['a1'], 'Walk is gone again']);
  await w.changes.create({ title: 'Walk', start: `${NEXT}T14:00`, end: `${NEXT}T15:00` });
  assert.equal(w.line()[0], 'Walk added, tomorrow 14:00');
});

test('a new event without a name, or that ends before it starts, is not sent', async () => {
  const w = setup();
  assert.equal(await w.changes.create({ title: ' ', start: `${DAY}T14:00`, end: `${DAY}T15:00` }), 'Give it a name.');
  assert.equal(await w.changes.create({ title: 'Walk', start: `${DAY}T14:00`, end: `${DAY}T14:00` }), 'It ends before it starts.');
  assert.equal(await w.changes.create({ title: 'Walk', start: '2027-03-28T03:15', end: '2027-03-28T05:00' }), 'The clock skips that hour in that night.');
  assert.deepEqual(w.sent, []);
});

// ---------- refused later ----------

test('what was refused later is a line for each, until he taps it', async () => {
  const item = (id, action, answer, path = 'change') => ({ id, path, action, refused: { ok: false, ...answer } });
  const w = setup({
    refused: [
      item('r1', { kind: 'move', name: 'Dentist' }, { kind: 'gone' }),
      item('r2', { of: 'x' }, { kind: 'changed', event: ev('c', '18:00', '19:00', { title: 'Choir' }) }, 'undo'),
      item('r3', { kind: 'delete', name: 'Gym' }, { kind: 'refused' }),
      item('r4', { of: 'y' }, { kind: 'gone' }, 'undo'),
    ],
  });
  const lines = await w.changes.refusals();
  assert.deepEqual(lines.map((l) => [l.id, l.text, l.kind]), [
    ['r1', 'Dentist is no longer in your calendar.', 'error'],
    ['r2', 'Choir was changed elsewhere. It is at 18:00 now.', 'error'],
    ['r3', 'Gym is not yours to change.', 'error'],
    ['r4', 'That can no longer be taken back.', 'error'],
  ]);
  assert.deepEqual(w.forgotten, []);
  await lines[0].dismiss();
  assert.deepEqual(w.forgotten, ['r1']);
});

const KEY = `${DAY}/e2`;
const refusedItem = (id, action, kind, path = 'change') => ({ id, path, action, refused: { ok: false, kind } });
/** Skipped without a connection, with a reason; `after` is the app opened again. */
async function skippedOffline(after, { undone = false } = {}) {
  const entry = planned('17:00', '18:00');
  const w = setup({ answers: [OFFLINE, OFFLINE], items: [entry.block] });
  await w.changes.remove(entry);
  w.changes.reason(entry, 'ill');
  await settle();
  if (undone) { w.lines.at(-1).undo(); await settle(); }
  return { entry, before: w, w: setup({ ticks: w.ticks, items: [entry.block], ...after }) };
}
const skippedLine = (block) => ({ ...block, state: 'skipped', reason: 'ill' });

test('a skip refused later does not become one by its unsaved reason', async () => {
  const { w } = await skippedOffline({ refused: [refusedItem('a1', { kind: 'delete', name: 'Gym' }, 'gone')], loaded: false });
  assert.equal(w.ticks.e2.state, 'skipped');
  await w.changes.refusals();
  assert.deepEqual([w.ticks, skips()], [{}, null]);
});

test('a skip refused later whose reason was saved is corrected once its day is loaded, also after he tapped the line away', async () => {
  const refused = [refusedItem('a1', { kind: 'delete', name: 'Gym' }, 'refused')];
  const { entry, w } = await skippedOffline({ refused, loaded: false });
  w.ticks = {}; // saved from another start of the app
  await (await w.changes.refusals())[0].dismiss();
  refused.length = 0;
  assert.deepEqual(w.ticks, {});
  w.loaded = true;
  w.items = [skippedLine(entry.block)];
  const shown = { ...entry, block: w.items[0] };
  assert.equal(w.changes.markOf(shown), 'open');
  assert.deepEqual([w.ticks, w.saves], [{ e2: { state: 'open' } }, [DAY]]);
  w.ticks = {};
  assert.equal(w.changes.markOf(shown), null); // once: a skip he makes later is one
});

test('the same when only refusals() looks again, and not over a mark he has made since', async () => {
  const refused = [refusedItem('a1', { kind: 'delete', name: 'Gym' }, 'refused')];
  const one = await skippedOffline({ refused, loaded: false });
  one.w.ticks = {};
  await one.w.changes.refusals();
  Object.assign(one.w, { loaded: true, items: [skippedLine(one.entry.block)] });
  await one.w.changes.refusals();
  assert.deepEqual(one.w.ticks, { e2: { state: 'open' } });
  kept.clear();
  const two = await skippedOffline({ refused });
  two.w.ticks = { e2: { state: 'done' } };
  await two.w.changes.refusals();
  assert.deepEqual(two.w.ticks, { e2: { state: 'done' } });
});

test('a skip and its undo, both refused later, are told once and leave the block open', async () => {
  const { entry, w } = await skippedOffline({ refused: [
    refusedItem('a1', { kind: 'delete', name: 'Gym' }, 'changed'), refusedItem('u1', { of: 'a1' }, 'gone', 'undo'),
  ] }, { undone: true });
  w.items = [skippedLine(entry.block)];
  const lines = await w.changes.refusals();
  assert.deepEqual(lines.map((l) => l.id), ['a1']);
  assert.deepEqual([w.ticks, skips()], [{ e2: { state: 'open' } }, null]);
  await lines[0].dismiss();
  assert.deepEqual(w.forgotten, ['a1', 'u1']);
});

test('a move refused later gives his unsaved mark back', async () => {
  const entry = planned('17:00', '18:00');
  const first = setup({ answers: [OFFLINE], items: [entry.block], ticks: { e2: { state: 'done' } } });
  await first.changes.place(entry, { day: DAY, start: '19:00' });
  await settle();
  const w = setup({ ticks: first.ticks, items: [entry.block], refused: [refusedItem('a1', { kind: 'move', name: 'Gym' }, 'changed')] });
  await w.changes.refusals();
  assert.deepEqual(w.ticks, { e2: { state: 'done' } });
});

// ---------- an undo that is refused ----------

for (const [kind, id] of [['changed', 'a1'], ['gone', undefined]]) {
  test(`Put it back refused (${kind}): the skip still stands`, async () => {
    const entry = planned('17:00', '18:00');
    const w = setup({ answers: [OK, { ok: false, kind }], items: [entry.block] });
    await w.changes.remove(entry);
    await settle();
    w.changes.reason(entry, 'ill');
    const skipped = { day: DAY, title: 'Gym', pieces: 0, block: { ...entry.block, state: 'skipped' } };
    w.changes.undoSkip(skipped);
    assert.equal(w.changes.markOf(skipped), 'open');
    await settle();
    assert.notEqual(w.changes.markOf(skipped), 'open');
    assert.equal(skips()?.[KEY], id);
    assert.deepEqual(w.ticks, { e2: { state: 'skipped', reason: 'ill' } });
  });
}

test('the undo of a move refused: his old mark does not come back, and the block is still open', async () => {
  const entry = planned('09:00', '10:00', 'done');
  const w = setup({ answers: [OK, { ok: false, kind: 'changed' }], items: [entry.block], ticks: { e2: { state: 'skipped' } } });
  await w.changes.place(entry, { day: DAY, start: '19:00' });
  await settle();
  w.lines.at(-1).undo();
  assert.equal(w.changes.markOf(entry), null);
  await settle();
  assert.deepEqual([w.ticks, w.saves], [{}, []]);
  assert.equal(w.changes.markOf(entry), 'open');
});

test('an undo refused later: the skip is known again, unless there is nothing to take back', async () => {
  for (const [kind, left] of [['changed', { [KEY]: 'a1' }], ['gone', null]]) {
    kept.clear();
    const { w } = await skippedOffline({ refused: [refusedItem('u1', { of: 'a1' }, kind, 'undo')] }, { undone: true });
    assert.equal(skips(), null);
    await w.changes.refusals();
    assert.deepEqual(skips(), left);
    assert.deepEqual(w.ticks, { e2: { state: 'skipped', reason: 'ill' } });
  }
});

test('an undo of a move refused later: his old mark goes again', async () => {
  const entry = planned('17:00', '18:00');
  const first = setup({ answers: [OK, OFFLINE], items: [entry.block], ticks: { e2: { state: 'done' } } });
  await first.changes.place(entry, { day: DAY, start: '19:00' });
  first.lines.at(-1).undo();
  await settle();
  const w = setup({ ticks: first.ticks, items: [entry.block], refused: [refusedItem('u1', { of: 'a1' }, 'changed', 'undo')] });
  await w.changes.refusals();
  assert.deepEqual(w.ticks, {});
});

test('that mark saved meanwhile stays: he may have made it himself', async () => {
  const entry = planned('17:00', '18:00');
  const first = setup({ answers: [OK, OFFLINE], items: [entry.block], ticks: { e2: { state: 'done' } } });
  await first.changes.place(entry, { day: DAY, start: '19:00' });
  first.lines.at(-1).undo();
  await settle();
  const w = setup({ loaded: false, refused: [refusedItem('u1', { of: 'a1' }, 'changed', 'undo')] });
  await w.changes.refusals();
  assert.deepEqual(w.ticks, {});
  Object.assign(w, { loaded: true, items: [{ ...entry.block, state: 'done' }] });
  await w.changes.refusals();
  assert.deepEqual(w.ticks, {});
});

test('a refusal and what waits stay in the line when a save says that it is done', async () => {
  const w = setup({ answers: [{ ok: false, kind: 'refused' }, OFFLINE] });
  const entry = entryOf(ev('d', '15:00', '16:00'));
  await w.changes.place(entry, { day: NEXT });
  await settle();
  assert.equal(w.lines.at(-1).stays, true);
  await w.changes.place(entry, { day: NEXT });
  await settle();
  assert.equal(w.lines.at(-1).stays, true);
});

// ---------- found in the review ----------

test('Skip of an ended block that has no line in this day sends nothing and says so', async () => {
  const { block, ...entry } = planned('09:00', '10:00');
  const w = setup();
  assert.equal(await w.changes.remove(entry), "Gym has ended and is not in this day's plan yet. Nothing was changed.");
  assert.deepEqual([w.sent, w.ticks, w.lines, skips()], [[], {}, [], null]);
});

test('a skip that is only a mark forgets an older skip of the block', async () => {
  kept.set('ingesture.skips', JSON.stringify({ [KEY]: 'old' }));
  const w = setup();
  await w.changes.remove(planned('09:00', '10:00'));
  assert.equal(skips(), null);
});

test('there is no question while the event stands where Google does not have it', async () => {
  const w = setup({ choice: 'all' });
  const waits = entryOf(ev('s_1', `${NEXT}T18:00`, `${NEXT}T19:00`, { repeats: true, waits: true }), NEXT); // dragged there from DAY
  assert.equal(await w.changes.place(waits, { day: NEXT, start: '20:00' }), undefined);
  assert.deepEqual([w.asked, w.sent[0].scope, w.line()[0]], [[], 'one', 'Dentist moved to 20:00, only this one']);
});

test('a form that is empty or half typed gives a text', async () => {
  const w = setup();
  const text = 'Choose a day, a start and an end.';
  for (const times of [{}, { start: '', end: '' }, { start: `${DAY}T`, end: `${DAY}T15:00` }, { start: DAY, end: `${DAY}T15:00` }, { start: 'T14:00', end: 'T15:00' }, { start: '2026-02-31T14:00', end: '2026-02-31T15:00' }]) {
    assert.equal(await w.changes.create({ title: 'Walk', ...times }), text);
  }
  const entry = entryOf(ev('d', '15:00', '16:00'));
  for (const to of [{ day: '' }, {}, { day: '2026-1' }, { day: DAY, start: '1' }, { day: DAY, start: '16:00', end: '17' }, { day: DAY, start: '25:00' }]) assert.equal(await w.changes.place(entry, to), text);
  assert.deepEqual(w.sent, []);
});

test('a name or place with a line break, as a one-line field shows it, was not touched', async () => {
  const w = setup();
  const entry = entryOf(ev('d', '15:00', '16:00', { title: 'Dentist\nroom 2', place: 'Street 1\r\nTartu', description: 'a\r\nb' }));
  await w.changes.edit(entry, { title: 'Dentistroom 2', place: 'Street 1Tartu', description: 'a\nb' });
  assert.deepEqual(w.sent, []);
});

test('events that are not known stay so while he is asked', async () => {
  const w = setup({ choice: () => new Promise(() => {}) });
  w.changes.place(entryOf(ev('s_1', '18:00', '19:00', { repeats: true })), { day: DAY, start: '19:00' });
  await settle();
  assert.equal(w.changes.withAsked(null), null);
});

// ---------- a kept note and what happened since ----------

const NOTES = 'ingesture.calendar-notes';
const notes = () => Object.keys(JSON.parse(kept.get(NOTES) ?? '{}'));

test('a skipped line is never opened again when the event has gone', async () => {
  for (const loaded of [true, false]) {
    kept.clear();
    const { entry, w } = await skippedOffline({ refused: [refusedItem('a1', { kind: 'delete', name: 'Gym' }, 'gone')], loaded });
    w.ticks = {};
    w.items = [skippedLine(entry.block)];
    await w.changes.refusals();
    w.loaded = true;
    await w.changes.refusals();
    assert.equal(w.changes.markOf({ day: DAY, block: w.items[0], pieces: 0 }), null);
    assert.deepEqual([w.ticks, w.saves, notes()], [{}, [], []]);
  }
});

test('a line is opened again only when the skip in it came from here', async () => {
  for (const [reason, opened] of [['ill', true], ['removed in the app', true], ['too tired', false], [undefined, false]]) {
    kept.clear();
    const { entry, w } = await skippedOffline({ refused: [refusedItem('a1', { kind: 'delete', name: 'Gym' }, 'changed')] });
    w.ticks = {};
    w.items = [{ ...entry.block, state: 'skipped', reason }];
    await w.changes.refusals();
    assert.deepEqual(w.ticks, opened ? { e2: { state: 'open' } } : {}, String(reason));
  }
});

test('an unsaved reason does not come back over what the file says since', async () => {
  const { entry, w } = await skippedOffline({ refused: [refusedItem('u1', { of: 'a1' }, 'changed', 'undo')], loaded: false }, { undone: true });
  await w.changes.refusals();
  assert.deepEqual(w.ticks, {}); // nothing is put back before the day is here
  Object.assign(w, { loaded: true, items: [{ ...entry.block, state: 'done' }] });
  await w.changes.refusals();
  assert.deepEqual([w.ticks, notes()], [{}, []]);
  assert.equal(w.changes.markOf({ day: DAY, block: w.items[0], pieces: 0 }), null); // done, not skipped
});

test('an old mark does not come back over a skip that was saved since, but over the same line it does', async () => {
  for (const [state, ticks] of [['skipped', {}], ['open', { e2: { state: 'done' } }]]) {
    kept.clear();
    const entry = planned('17:00', '18:00');
    const first = setup({ answers: [OFFLINE], items: [entry.block], ticks: { e2: { state: 'done' } } });
    await first.changes.place(entry, { day: DAY, start: '19:00' });
    await settle();
    const w = setup({ refused: [refusedItem('a1', { kind: 'move', name: 'Gym' }, 'changed')], loaded: false });
    await w.changes.refusals();
    assert.deepEqual(w.ticks, {});
    Object.assign(w, { loaded: true, items: [{ ...entry.block, state }] });
    await w.changes.refusals();
    assert.deepEqual(w.ticks, ticks);
  }
});

test('a move and then a skip, both refused later: his mark from before comes back', async () => {
  const entry = planned('17:00', '18:00');
  const first = setup({ answers: [OFFLINE, OFFLINE], items: [entry.block], ticks: { e2: { state: 'done' } } });
  await first.changes.place(entry, { day: DAY, start: '19:00' });
  await first.changes.remove(entry);
  first.changes.reason(entry, 'ill');
  await settle();
  const w = setup({ ticks: first.ticks, items: [entry.block], refused: [refusedItem('a1', { kind: 'move', name: 'Gym' }, 'changed'), refusedItem('a2', { kind: 'delete', name: 'Gym' }, 'changed')] });
  assert.deepEqual((await w.changes.refusals()).map((l) => l.id), ['a1', 'a2']);
  assert.deepEqual(w.ticks, { e2: { state: 'done' } });
});

test('the note of a change that waited and was accepted goes, one that still waits stays', async () => {
  const { w } = await skippedOffline({ list: [] });
  await w.changes.refusals();
  assert.deepEqual([notes(), skips()], [[], { [KEY]: 'a1' }]);
  for (const list of [[{ id: 'a1', path: 'change', action: {} }], null]) { // null: the list cannot be read
    kept.clear();
    const { w: still } = await skippedOffline({ list });
    await still.changes.refusals();
    assert.deepEqual(notes(), ['a1']);
  }
});

test('a change on its way to Google keeps its note, whatever the list says', async () => {
  const entry = planned('17:00', '18:00');
  const w = setup({ hold: true, items: [entry.block] });
  await w.changes.remove(entry);
  await w.changes.refusals();
  assert.deepEqual(notes(), ['a1']);
  await w.answerNow(OK);
  assert.deepEqual(notes(), []);
});

test('an undo that waited and was accepted: his old mark is saved then', async () => {
  const entry = planned('17:00', '18:00');
  const list = [{ id: 'u1', path: 'undo', action: { of: 'a1' } }];
  const w = setup({ answers: [OK, OFFLINE], items: [entry.block], ticks: { e2: { state: 'done' } }, list });
  await w.changes.place(entry, { day: DAY, start: '19:00' });
  await settle();
  w.lines.at(-1).undo();
  await settle();
  await w.changes.refusals();
  assert.ok(w.ticks.e2.held);
  list.length = 0;
  await w.changes.refusals();
  assert.deepEqual([w.ticks, w.saves, notes()], [{ e2: { state: 'done' } }, [DAY], []]);
});

test('notes that are damaged are left out', async () => {
  for (const text of ['{"a1":null}', '{"a1":{}}', '{"a1":{"day":"2026-12-23","keys":[]}}', '["x"]', '"x"', '{']) {
    kept.set(NOTES, text);
    const w = setup({ refused: [refusedItem('a1', { kind: 'delete', name: 'Gym' }, 'changed')] });
    assert.equal((await w.changes.refusals()).length, 1);
    w.changes.markOf(planned('17:00', '18:00'));
    await w.changes.remove(planned('17:00', '18:00'));
  }
});

test('clear, for signing out, leaves no note and no mark that waits for an undo', async () => {
  const entry = planned('17:00', '18:00');
  const w = setup({ answers: [OK, OFFLINE], items: [entry.block], ticks: { e2: { state: 'done' } } });
  await w.changes.place(entry, { day: DAY, start: '19:00' });
  await settle();
  w.lines.at(-1).undo();
  await settle();
  w.changes.clear();
  assert.deepEqual([w.ticks, w.saves, notes()], [{}, [], []]);
});

// ---------- the rest of the day ----------

const restWith = (blocks, back = 0) => ({ blocks: Array(blocks).fill({}), out: [], back: Array(back).fill({}), fill: [] });

test('the line says how many others moved, and then what the move breaks', async () => {
  const said = async (how, to = { day: DAY, start: '18:00' }) => {
    const w = setup(how);
    await w.changes.place(planned('16:00', '17:00'), { ...to, onTop: ['Film'] });
    return w.lines[0].text;
  };
  assert.equal(await said({ rest: restWith(2, 1), breaks: [] }), 'Gym moved to 18:00, 3 others moved');
  assert.equal(await said({ rest: restWith(1), breaks: ['30 minutes after dinner'] }), 'Gym moved to 18:00, 1 other moved, 30 minutes after dinner');
  assert.equal(await said({ breaks: ['past 23:00', 'on top of Shower', 'on top of Film'] }), 'Gym moved to 18:00, past 23:00, on top of Shower and Film');
  assert.equal(await said({ breaks: [] }), 'Gym moved to 18:00');
  assert.equal(await said({}), 'Gym moved to 18:00, on top of Film'); // nobody has looked: an older service
});

test('a repair sends one, with an Undo; with nothing to do it only says so', async () => {
  const none = setup();
  assert.equal(none.changes.repair(DAY), 'The day fits as it is.');
  assert.equal(none.sent.length, 0);
  const w = setup({ rest: restWith(2) });
  assert.equal(w.changes.repair(DAY), undefined);
  assert.deepEqual([w.sent[0].kind, w.sent[0].days], ['repair', [DAY]]);
  assert.deepEqual(w.line(), ['The day is in order, 2 moved', 'ok', true]);
  w.lines.at(-1).undo();
  assert.deepEqual(w.undone, ['a1']);
});

test('Done ends the block at the tap, tells of the rest, and can be taken back', async () => {
  const w = setup({ rest: restWith(2) });
  w.changes.end(planned('11:00', '12:30', 'open', 'Dinner'), { at: '12:00', began: '10:50' });
  const { kind, calendar, event, ended, began } = w.sent[0];
  assert.deepEqual({ kind, calendar, event, ended, began }, { kind: 'done', calendar: 'schedule', event: 'g', ended: `${DAY}T12:00`, began: `${DAY}T10:50` });
  assert.deepEqual(w.line(), ['Dinner done, 2 others moved', 'ok', true]);
  w.lines.at(-1).undo();
  assert.deepEqual([w.undone, w.lines.at(-1).text], [['a1'], 'Dinner is back as it was']);
});

test('a Done that Google cannot be told of is a plain tick', () => {
  const item = lineOf('e2', '11:00', '12:30', 'Dinner');
  const w = setup({ items: [item], signedIn: false });
  w.changes.end({ day: DAY, block: item, event: null, title: 'Dinner', start: '11:00', end: '12:30' }, { at: '12:00' });
  assert.deepEqual([w.sent, w.ticks.e2.state, w.line()], [[], 'done', ['Dinner done. Sign in to the calendar to move the rest.', 'ok', true]]);
  w.lines.at(-1).undo();
  assert.deepEqual(w.ticks, {});
  const older = setup({ items: [item], can: false });
  older.changes.end(planned('11:00', '12:30', 'open', 'Dinner'), { at: '12:00' });
  assert.deepEqual([older.sent, older.line()], [[], ['Dinner done', 'ok', true]]);
});

test('a day that has not been read is not said to fit', () => {
  const w = setup({ loaded: false });
  assert.equal(w.changes.repair(DAY), SAY.dayUnknown);
  assert.deepEqual([w.sent.length, w.lines.length], [0, 0]);
});

test('what a repair leaves without room is said too', () => {
  const items = [lineOf('e3', '18:00', '19:00', 'Essay'), lineOf('e4', '19:00', '20:00', 'Math')];
  const out = (...ids) => ({ blocks: [{}, {}], out: ids.map((id) => ({ block: `${DAY}/${id}` })), back: [], fill: [] });
  const one = setup({ items, rest: out('e3') });
  one.changes.repair(DAY);
  assert.equal(one.line()[0], 'The day is in order, 2 moved, no room for Essay');
  const two = setup({ items, rest: out('e3', 'e4') });
  two.changes.repair(DAY);
  assert.equal(two.line()[0], 'The day is in order, 2 moved, no room for 2');
});
