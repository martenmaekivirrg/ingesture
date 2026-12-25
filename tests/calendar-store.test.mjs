import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCalendarStore } from '../calendar-store.mjs';
import { createWaiting } from '../lib/calendar-queue.mjs';
import { memoryStore } from '../lib/queue.mjs';

const ME = 'me@example.test';
const CALENDARS = [
  { id: ME, title: 'Me', color: '#3f51b5', canEdit: true, schedule: false },
  { id: 'plan', title: 'Schedule', color: '#0b8043', canEdit: true, schedule: true },
];
const event = (id, start, end, more) => ({
  calendar: ME, id, title: id, start, end, description: '', place: '', block: null, repeats: false, guests: 0, canEdit: true, gone: false, ...more,
});
const DENTIST = event('dentist', '2026-12-24T15:00', '2026-12-24T16:00');
const NEW_YEAR = event('party', '2026-12-31T21:00', '2027-01-01T02:00');
const settle = async () => { for (let n = 0; n < 30; n++) await new Promise((done) => { setImmediate(done); }); };
const inRange = (e, { from, to }) => !e.gone && e.start.slice(0, 10) <= to && e.end > from && (e.end > `${from}T00:00` || e.start >= from);
const seriesOf = (id) => id.split('_')[0];

/** localStorage, as far as the store uses it. */
function pretendStorage() {
  const items = new Map();
  return {
    items, get length() { return items.size; }, key: (n) => [...items.keys()][n] ?? null,
    getItem: (k) => items.get(k) ?? null, setItem: (k, v) => { items.set(k, String(v)); }, removeItem: (k) => { items.delete(k); },
  };
}

/**
 * A small Google behind the service: versions, tokens, series, and answers that can be held back
 * (`hold`). A change is done when it is asked, before its answer arrives, as in the real one.
 */
function pretend(events) {
  const now = new Map();
  const log = []; // every version, for the tokens
  const done = new Map(); // the action's id → how its events were before
  const g = { asked: [], down: null, held: null, now, calendars: CALENDARS, failing: [] };
  g.put = (e) => {
    const is = { ...e, etag: `v${log.length + 1}` };
    now.set(e.id, is);
    log.push(is);
    return is;
  };
  g.drop = (id) => g.put({ ...now.get(id), gone: true });
  events.forEach(g.put);

  // As the service gives it after a change: without `canEdit`.
  function shaped({ canEdit, ...e }, was) {
    return e.gone ? { calendar: e.calendar, id: e.id, gone: true, was } : { ...e, was, schedule: e.calendar === 'plan' };
  }
  const answer = (list) => ({ ok: true, event: list[0], events: list, dayFile: 'none' });
  const refuse = (kind, e) => ({ ok: false, kind, event: shaped(e), events: [shaped(e)] });

  function change(a) {
    const calendar = a.calendar === 'schedule' ? 'plan' : a.calendar;
    if (a.kind === 'create') {
      const is = g.put(event(a.id.replaceAll('-', ''), a.start, a.end, { calendar, title: a.title }));
      done.set(a.id, [{ ...is, gone: true }]);
      return answer([shaped(is, null)]);
    }
    const old = now.get(a.event);
    if (old.gone) return refuse('gone', old);
    if (old.etag !== a.etag) return refuse('changed', old);
    const own = a.scope === 'all' ? [...now.values()].filter((e) => !e.gone && seriesOf(e.id) === seriesOf(a.event)) : [old];
    done.set(a.id, own);
    for (const e of own) {
      if (a.kind === 'delete') g.drop(e.id);
      else if (e === old) g.put({ ...e, start: a.start, end: a.end });
      else g.put({ ...e, start: e.start.slice(0, 11) + a.start.slice(11), end: e.end.slice(0, 11) + a.end.slice(11) });
    }
    if (a.scope !== 'all') return answer([shaped(now.get(a.event), old.etag)]);
    // Google answers with the series itself, which stands in no list of days.
    return answer([{ ...shaped(now.get(a.event), 's1'), id: seriesOf(a.event), etag: 's2', start: '2026-01-01T10:00', end: '2026-01-01T11:00' }]);
  }

  function undo({ of }) {
    return answer(done.get(of).map((e) => {
      const was = now.get(e.id).etag;
      return shaped(g.put(e), was);
    }));
  }

  function read({ from, to, sync = {} }) {
    if ((Date.parse(to) - Date.parse(from)) / 864e5 >= 370) return { ok: false, kind: 'bad' }; // as the service does
    const out = { ok: true, calendars: g.calendars, events: [], gone: [], full: [], failed: [], sync: {} };
    for (const { id: calendar } of g.calendars) {
      const token = sync[calendar];
      if (g.failing.includes(calendar)) { out.failed.push(calendar); continue; }
      if (!token) out.full.push(calendar);
      out.sync[calendar] = String(log.length);
      for (const id of new Set(log.slice(Number(token ?? 0)).filter((e) => e.calendar === calendar).map((e) => e.id))) {
        if (inRange(now.get(id), { from, to })) out.events.push(now.get(id));
        else if (token) out.gone.push({ calendar, id });
      }
    }
    return out;
  }

  const said = new Map();
  const ask = (path, work) => async (body) => {
    g.asked.push({ path, ...structuredClone(body) });
    if (g.down) return { ok: false, kind: g.down };
    const again = path !== 'read' && said.get(body.id); // a number is done once
    const given = again || structuredClone(work(body));
    said.set(body.id, given);
    if (g.held) await new Promise((go) => { g.held.push(go); });
    return given;
  };
  Object.assign(g, { change: ask('change', change), undo: ask('undo', undo), read: ask('read', read) });
  /** From now on answers are held: `next` lets go of the oldest, `letGo` of all, and holds no more. */
  g.hold = () => { g.held = []; };
  g.next = async () => { g.held.shift()(); await settle(); };
  g.letGo = async () => {
    const { held } = g;
    g.held = null;
    for (const go of held) go();
    await settle();
  };
  g.reads = () => g.asked.filter((a) => a.path === 'read');
  g.sent = () => g.asked.filter((a) => a.path !== 'read');
  return g;
}

// `months` and `queue` are the phone: they stay when the app is closed, and `open()` opens it again.
function setup({ events = [DENTIST], months = memoryStore(), queue = memoryStore(), storage = pretendStorage(), who = ME } = {}) {
  const google = pretend(events);
  const s = { google, queue, storage, clock: '2026-12-23T08:00:00Z', seen: () => {}, who, drawn: 0, answered: 0, months };
  const now = () => Date.parse(s.clock);
  s.open = () => {
    s.store = createCalendarStore({
      login: { who: () => s.who }, calendar: google, waiting: createWaiting({ calendar: google, store: queue, now, alone: (work) => work() }),
      months, onChange: () => { s.drawn += 1; s.seen(); }, onAnswer: (...what) => { s.answered += 1; s.told = what; }, now, storage,
    });
  };
  s.find = (id, from = '2026-12-01', to = '2026-12-31') => s.store.events(from, to).filter((e) => e.id === id);
  /** Where it stands; two times when it stands twice, '' when it is not there. */
  s.at = (id, ...days) => s.find(id, ...days).map((e) => e.start.slice(5)).join();
  s.move = (id, start, end, more) => s.store.change({ kind: 'move', calendar: ME, event: id, etag: s.find(id)[0].etag, start: `2026-${start}`, end: `2026-${end}`, ...more });
  // Until it is written to the phone too.
  s.december = async () => { await s.store.load('2026-12-23', '2026-12-24'); await settle(); };
  s.open();
  return s;
}

// ---------- reading ----------

test('opens from the phone before Google answers', async () => {
  const s = setup();
  await s.december();
  s.open();
  assert.equal(s.store.events('2026-12-23', '2026-12-24'), null);
  s.google.hold();
  const { drawn } = s;
  const loaded = s.december();
  await settle();
  assert.equal(s.at('dentist'), '12-24T15:00');
  assert.deepEqual(s.store.calendars, CALENDARS);
  assert.ok(s.drawn > drawn);
  await s.google.letGo();
  await loaded;
});

test("asks for changes with the month's own token", async () => {
  const s = setup({ events: [DENTIST, NEW_YEAR] });
  await s.store.load('2026-12-23', '2027-01-02');
  assert.deepEqual(s.google.reads().map(({ from, to, sync }) => ({ from, to, sync })), [
    { from: '2026-12-01', to: '2026-12-31', sync: {} }, { from: '2027-01-01', to: '2027-01-31', sync: {} },
  ]);
  s.google.put({ ...DENTIST, start: '2026-12-24T17:00', end: '2026-12-24T18:00' });
  s.open();
  await s.december();
  assert.deepEqual(s.google.reads().at(-1).sync, { [ME]: '2', plan: '2' });
  assert.equal(s.at('dentist'), '12-24T17:00');
  await s.december();
  assert.deepEqual(s.google.reads().at(-1).sync, { [ME]: '3', plan: '3' });
});

test('events() gives only what is in the days, and null when a month of them was never read', async () => {
  const s = setup({ events: [DENTIST, NEW_YEAR, event('trip', '2026-12-26', '2026-12-28')] });
  await s.december();
  const ids = (from, to) => s.store.events(from, to)?.map((e) => e.id) ?? null;
  assert.deepEqual(ids('2026-12-24', '2026-12-25'), ['dentist']);
  assert.deepEqual(ids('2026-12-27', '2026-12-27'), ['trip']);
  assert.deepEqual(ids('2026-12-28', '2026-12-28'), []); // a whole day's end is not part of it
  assert.equal(ids('2026-12-31', '2027-01-01'), null);
});

test('without an answer the phone keeps what it has, and its calendars', async () => {
  const s = setup();
  await s.december();
  s.google.down = 'network';
  s.open();
  await s.december();
  assert.equal(s.at('dentist'), '12-24T15:00');
  assert.deepEqual(s.store.calendars, CALENDARS);
});

test('the month he stopped at is read before the ones he only passed', async () => {
  const s = setup();
  const month = (m) => s.store.load(`2027-${m}-01`, `2027-${m}-28`);
  const months = () => s.google.reads().map((r) => r.from.slice(0, 7));
  s.google.hold();
  const all = [month('01')];
  await settle(); // on its way already
  for (const m of ['02', '03', '04', '02']) all.push(month(m)); // two months on, and back
  await settle();
  for (let n = 0; n < 4; n++) await s.google.next();
  await Promise.all(all);
  assert.deepEqual(months(), ['2027-01', '2027-02', '2027-04', '2027-03']);
  // The same when a change makes all of them be read again.
  s.google.held = null;
  await s.store.load('2027-01-01', '2027-01-28');
  await s.december();
  s.google.asked.length = 0;
  s.google.put(event('gym_1', '2026-12-23T10:00', '2026-12-23T11:00', { repeats: true }));
  await s.december();
  s.google.asked.length = 0;
  await s.move('gym_1', '12-23T12:00', '12-23T13:00', { scope: 'all' }).done;
  await settle();
  assert.deepEqual(months(), ['2026-12', '2027-01', '2027-02', '2027-04', '2027-03']);
});

test('an event over the end of a month stands once, and an old copy does not come back', async () => {
  const s = setup({ events: [NEW_YEAR] });
  const both = ['2026-12-01', '2027-01-31'];
  await s.store.load(...both);
  assert.equal(s.at('party', ...both), '12-31T21:00');
  s.google.put({ ...NEW_YEAR, start: '2026-12-31T22:00' });
  await s.december(); // only December is asked for
  assert.equal(s.at('party', ...both), '12-31T22:00');
  assert.equal(s.at('party', '2027-01-01', '2027-01-01'), '12-31T22:00');
  s.google.put({ ...NEW_YEAR, start: '2027-01-02T21:00', end: '2027-01-02T23:00' }); // out of December
  await s.december();
  assert.equal(s.at('party', ...both), '01-02T21:00');
  s.google.put({ ...NEW_YEAR, start: '2026-12-30T21:00', end: '2026-12-30T23:00' }); // out of January
  await s.december();
  assert.equal(s.at('party', ...both), '12-30T21:00');
  s.open();
  s.google.down = 'network';
  await s.store.load(...both);
  assert.equal(s.at('party', ...both), '12-30T21:00');
});

test('a calendar he no longer has takes its events with it', async () => {
  const s = setup({ events: [DENTIST, event('gym', '2026-12-24T09:00', '2026-12-24T10:00', { calendar: 'plan' })] });
  await s.december();
  s.google.calendars = [CALENDARS[0]];
  await s.december();
  assert.equal(s.at('gym'), '');
  assert.equal(s.at('dentist'), '12-24T15:00');
});

test('missing() names a calendar that was never read there, until it is', async () => {
  const gym = event('gym', '2026-12-24T09:00', '2026-12-24T10:00', { calendar: 'plan' });
  const s = setup({ events: [DENTIST, gym] });
  const missing = () => s.store.missing('2026-12-23', '2026-12-24');
  assert.deepEqual(missing(), []); // nothing is known yet: events() is null
  s.google.failing = ['plan'];
  await s.december();
  assert.deepEqual(s.store.events('2026-12-24', '2026-12-24').map((e) => e.id), ['dentist']);
  assert.deepEqual(missing(), ['Schedule']);
  await s.move('dentist', '12-24T16:00', '12-24T17:00').done;
  assert.deepEqual(missing(), ['Schedule']);
  s.google.down = 'network';
  s.open(); // the phone knows it too
  await s.december();
  assert.deepEqual(missing(), ['Schedule']);
  s.google.down = null;
  s.google.failing = [];
  await s.december();
  assert.deepEqual(missing(), []);
  assert.equal(s.at('gym'), '12-24T09:00');
  s.google.failing = ['plan']; // read once: what the phone has still stands there
  await s.december();
  assert.deepEqual(missing(), []);
  assert.equal(s.at('gym'), '12-24T09:00');
  await s.store.load('2027-01-01', '2027-01-02');
  assert.deepEqual(s.store.missing('2026-12-31', '2027-01-01'), ['Schedule']);
  assert.deepEqual(missing(), []);
  s.google.calendars = [CALENDARS[0]]; // he no longer has it
  await s.store.load('2027-01-01', '2027-01-02');
  assert.deepEqual(s.store.missing('2027-01-01', '2027-01-01'), []);
  s.who = null;
  assert.deepEqual(missing(), []);
});

test('missing() is not silenced by one event that came another way', async () => {
  const gym = event('gym', '2026-12-24T09:00', '2026-12-24T10:00', { calendar: 'plan' });
  const night = event('night', '2026-12-31T22:00', '2027-01-01T01:00', { calendar: 'plan' });
  for (const another of [
    (s) => s.store.change({ kind: 'create', calendar: 'plan', title: 'Essay', start: '2026-12-24T12:00', end: '2026-12-24T13:00' }).done, // he makes one
    (s) => { s.google.failing = []; return s.store.load('2027-01-01', '2027-01-02'); }, // January knows one that began in December
  ]) {
    const s = setup({ events: [DENTIST, gym, night] });
    s.google.failing = ['plan'];
    await s.december();
    await another(s);
    s.google.failing = ['plan'];
    await s.december();
    assert.equal(s.store.events('2026-12-24', '2026-12-24').some((e) => e.id === 'gym'), false);
    assert.deepEqual(s.store.missing('2026-12-24', '2026-12-24'), ['Schedule']);
  }
});

// ---------- changing ----------

test('a change shows at once', async () => {
  const s = setup();
  await s.december();
  s.google.hold();
  const { drawn } = s;
  const { id, done } = s.move('dentist', '12-24T16:00', '12-24T17:00');
  assert.equal(s.at('dentist'), '12-24T16:00');
  assert.ok(s.drawn > drawn);
  await settle();
  await s.google.letGo();
  assert.equal((await done).ok, true);
  assert.deepEqual(s.google.sent().map((a) => [a.id, a.by]), [[id, 'him']]);
  assert.equal(s.at('dentist'), '12-24T16:00');
  assert.equal(s.find('dentist')[0].waits, undefined);
  s.open();
  s.google.down = 'network';
  await s.december();
  assert.equal(s.at('dentist'), '12-24T16:00'); // the phone has it too
});

test('an answer brings the new version, and the event stays his to change', async () => {
  const s = setup();
  await s.december();
  await s.move('dentist', '12-24T16:00', '12-24T17:00').done;
  const [now] = s.find('dentist');
  assert.equal(now.etag, 'v2');
  assert.equal(now.canEdit, true);
  assert.ok(!('was' in now) && !('schedule' in now));
  assert.equal((await s.move('dentist', '12-24T18:00', '12-24T19:00').done).ok, true);
  assert.deepEqual(s.google.sent().map((a) => a.etag), ['v1', 'v2']);
});

test('what was drawn before the answer goes out for the version he made himself, not for another one', async () => {
  const s = setup();
  await s.december();
  const { etag } = s.find('dentist')[0];
  await s.move('dentist', '12-24T16:00', '12-24T17:00').done;
  assert.equal((await s.move('dentist', '12-24T18:00', '12-24T19:00', { etag }).done).ok, true);
  s.google.put({ ...DENTIST, start: '2026-12-24T08:00', end: '2026-12-24T09:00' }); // changed elsewhere
  await s.december();
  assert.equal((await s.move('dentist', '12-24T20:00', '12-24T21:00', { etag }).done).kind, 'changed');
});

test('two quick changes: the last one is shown all along and is what Google ends with', async () => {
  const s = setup();
  await s.december();
  s.google.hold();
  const first = s.move('dentist', '12-24T16:00', '12-24T17:00');
  await settle();
  const second = s.move('dentist', '12-24T18:00', '12-24T19:00');
  assert.equal(s.at('dentist'), '12-24T18:00');
  await s.google.next();
  assert.equal((await first.done).ok, true);
  assert.equal(s.at('dentist'), '12-24T18:00');
  await s.google.letGo();
  assert.equal((await second.done).ok, true);
  assert.equal(s.at('dentist'), '12-24T18:00');
  assert.equal(s.google.now.get('dentist').start, '2026-12-24T18:00');
});

test('a second quick change survives when the app is killed before the first is answered', async () => {
  const s = setup();
  await s.december();
  s.google.hold();
  s.move('dentist', '12-24T16:00', '12-24T17:00');
  await settle();
  s.move('dentist', '12-24T18:00', '12-24T19:00');
  await settle();
  assert.equal((await s.queue.all()).length, 2);
  s.google.held = null; // the answer never comes
  s.open();
  await s.december();
  assert.equal(s.at('dentist'), '12-24T18:00');
  await s.store.flush();
  assert.deepEqual(await s.store.refused(), []);
  assert.equal(s.at('dentist'), '12-24T18:00');
  assert.equal(s.google.now.get('dentist').start, '2026-12-24T18:00');
});

test('a read that began before the answer does not bring the old time back', async () => {
  const s = setup();
  await s.december();
  s.google.put({ ...DENTIST, title: 'Dentist' });
  s.google.hold();
  const loaded = s.december();
  await settle(); // Google has said how it was; that answer is still on its way
  const { done } = s.move('dentist', '12-24T16:00', '12-24T17:00', { etag: 'v2' });
  await settle();
  const [read, change] = s.google.held.splice(0);
  change();
  await done;
  read();
  await settle();
  assert.equal(s.at('dentist'), '12-24T16:00');
  await s.google.letGo();
  await loaded;
  assert.equal(s.at('dentist'), '12-24T16:00');
});

test('a new event is his to change, and stands in each month it touches', async () => {
  const s = setup();
  await s.store.load('2026-12-01', '2027-01-31');
  const { id, done } = s.store.change({ kind: 'create', calendar: ME, title: 'Walk', start: '2026-12-31T23:00', end: '2027-01-01T01:00' });
  const made = id.replaceAll('-', '');
  assert.equal(s.at(made), '12-31T23:00');
  await done;
  for (const day of ['2026-12-31', '2027-01-01']) assert.deepEqual(s.store.events(day, day).map((e) => [e.id, e.canEdit]), [[made, true]]);
  assert.equal((await s.move(made, '12-30T23:00', '12-30T23:30').done).ok, true);
  assert.deepEqual(s.store.events('2027-01-01', '2027-01-01'), []);
});

test('undo shows at once and stays, also while the change itself is on its way', async () => {
  const s = setup();
  await s.december();
  s.google.hold();
  const { id } = s.move('dentist', '12-24T16:00', '12-24T17:00');
  await settle();
  const undone = s.store.undo(id);
  assert.equal(s.at('dentist'), '12-24T15:00');
  await s.google.next();
  assert.equal(s.at('dentist'), '12-24T15:00');
  await s.google.letGo();
  assert.equal((await undone).ok, true);
  assert.equal(s.at('dentist'), '12-24T15:00');
});

test('a removed event is gone at once, and undo brings it back at once', async () => {
  const s = setup();
  await s.december();
  const { id, done } = s.store.change({ kind: 'delete', calendar: ME, event: 'dentist', etag: 'v1' });
  assert.equal(s.at('dentist'), '');
  assert.equal((await done).ok, true);
  assert.equal(s.at('dentist'), '');
  const back = s.store.undo(id);
  assert.equal(s.at('dentist'), '12-24T15:00');
  assert.equal((await back).ok, true);
  assert.equal(s.at('dentist'), '12-24T15:00');
  assert.equal(s.find('dentist')[0].canEdit, true);
});

test('all of a series is read again after its answer', async () => {
  const lesson = (day) => event(`lesson_${day}`, `2026-12-${day}T10:00`, `2026-12-${day}T11:00`, { repeats: true });
  const s = setup({ events: [lesson('16'), lesson('23')] });
  await s.december();
  const reads = s.google.reads().length;
  s.google.hold();
  const { done } = s.move('lesson_16', '12-16T12:00', '12-16T13:00', { scope: 'all' });
  await settle();
  await s.google.next();
  await done;
  // Answered, and not read again yet: the days already stand where they go.
  assert.equal(s.at('lesson_23'), '12-23T12:00');
  assert.equal(s.store.events('2026-12-01', '2026-12-31').length, 2);
  // The next change waits for the new versions.
  const second = s.move('lesson_23', '12-23T14:00', '12-23T15:00');
  await s.google.letGo();
  assert.equal((await second.done).ok, true);
  assert.ok(s.google.reads().length > reads);
  assert.equal(s.at('lesson_16'), '12-16T12:00');
  assert.equal(s.at('lesson_23'), '12-23T14:00');
});

// ---------- what does not go through ----------

test("a 'changed' answer puts the event as Google has it", async () => {
  const s = setup();
  await s.december();
  s.google.put({ ...DENTIST, start: '2026-12-24T08:00', end: '2026-12-24T09:00' });
  assert.equal((await s.move('dentist', '12-24T16:00', '12-24T17:00').done).kind, 'changed');
  assert.equal(s.at('dentist'), '12-24T08:00');
  assert.equal((await s.move('dentist', '12-24T16:00', '12-24T17:00').done).ok, true); // now he has seen it
  s.google.drop('dentist');
  assert.equal((await s.move('dentist', '12-24T18:00', '12-24T19:00').done).kind, 'gone');
  assert.equal(s.at('dentist'), '');
});

test('the answer to an undo says which change it took back', async () => {
  const s = setup();
  await s.december();
  const { id, done } = s.move('dentist', '12-24T16:00', '12-24T17:00');
  await done;
  assert.deepEqual(s.told, [id, undefined]);
  await s.store.undo(id);
  assert.equal(s.told[1], id);
  assert.notEqual(s.told[0], id);
});

test('a refused change is gone from events() and stands in refused()', async () => {
  const s = setup();
  await s.december();
  s.google.down = 'network';
  const { id, done } = s.move('dentist', '12-24T16:00', '12-24T17:00');
  assert.equal((await done).waiting, true);
  assert.equal(s.at('dentist'), '12-24T16:00');
  s.google.down = 'refused';
  await s.store.flush();
  assert.equal(s.answered, 0);
  assert.equal(s.at('dentist'), '12-24T15:00');
  assert.deepEqual((await s.store.refused()).map((i) => [i.id, i.refused.kind]), [[id, 'refused']]);
  await s.store.forget(id);
  assert.deepEqual(await s.store.refused(), []);
});

test('what waits is shown after the app was closed, in the Schedule calendar too, and goes out', async () => {
  const s = setup({ events: [event('gym', '2026-12-24T09:00', '2026-12-24T10:00', { calendar: 'plan', block: '2026-12-24/a1' })] });
  await s.december();
  s.google.down = 'network';
  await s.move('gym', '12-24T11:00', '12-24T12:00', { calendar: 'schedule' }).done;
  s.open();
  await s.december();
  assert.equal(s.at('gym'), '12-24T11:00');
  assert.equal(s.store.stateOf(s.find('gym')[0]), 'waiting');
  s.google.down = null;
  await s.store.flush();
  assert.equal(s.answered, 1);
  const [gym] = s.find('gym');
  assert.deepEqual([gym.start, gym.etag, s.store.stateOf(gym)], ['2026-12-24T11:00', 'v2', '']);
});

test('one that waited and went out with the next change is known again from Google', async () => {
  const s = setup({ events: [DENTIST, event('walk', '2026-12-24T09:00', '2026-12-24T10:00')] });
  await s.december();
  s.google.down = 'network';
  await s.move('dentist', '12-24T16:00', '12-24T17:00').done;
  s.google.down = null;
  assert.equal((await s.move('walk', '12-24T11:00', '12-24T12:00').done).ok, true);
  await settle();
  const [dentist] = s.find('dentist');
  assert.deepEqual([dentist.start, dentist.etag, s.store.stateOf(dentist)], ['2026-12-24T16:00', s.google.now.get('dentist').etag, '']);
});

test('what is only for showing a waiting change is never kept', async () => {
  const s = setup({ events: [DENTIST, event('gym', '2026-12-24T09:00', '2026-12-24T10:00', { calendar: 'plan', block: '2026-12-24/a1' })] });
  await s.december();
  s.google.down = 'network';
  await s.move('gym', '12-25T09:00', '12-25T10:00', { calendar: 'plan' }).done;
  assert.equal(s.find('gym')[0].soon.length, 1);
  s.google.down = null;
  s.google.read = async () => ({ ok: false, kind: 'network' });
  await s.move('dentist', '12-24T16:00', '12-24T17:00').done; // the gym went out with it, without its answer
  await settle();
  assert.equal(s.at('gym'), '12-25T09:00');
  const phone = (await s.months.all()).flatMap((m) => m.events ?? []);
  for (const e of [...s.store.events('2026-12-01', '2026-12-31'), ...phone]) assert.ok(!('waits' in e) && !('soon' in e), e.id);
});

/** From now on nothing can be read; the function makes it work again. */
function unreadable(s) {
  const { read } = s.google;
  s.google.read = async () => ({ ok: false, kind: 'network' });
  return () => { s.google.read = read; };
}

test('one that waited is never put over a later one, also when nothing can be read', async () => {
  const s = setup();
  await s.december();
  s.google.down = 'network';
  await s.move('dentist', '12-24T16:00', '12-24T17:00').done;
  s.google.down = null;
  unreadable(s);
  assert.equal((await s.move('dentist', '12-24T18:00', '12-24T19:00').done).ok, true);
  await settle();
  assert.equal(s.google.now.get('dentist').start, '2026-12-24T18:00');
  assert.equal(s.at('dentist'), '12-24T18:00');
  s.open();
  await s.december();
  assert.equal(s.at('dentist'), '12-24T18:00'); // on the phone too
});

test('one that waited and was then undone stays undone, also when nothing can be read', async () => {
  const s = setup();
  await s.december();
  s.google.down = 'network';
  const { id, done } = s.move('dentist', '12-24T16:00', '12-24T17:00');
  await done;
  s.google.down = null;
  unreadable(s);
  assert.equal((await s.store.undo(id)).ok, true);
  await settle();
  assert.equal(s.google.now.get('dentist').start, '2026-12-24T15:00');
  assert.equal(s.at('dentist'), '12-24T15:00');
});

test('a waiting change, and then all of its series: both are shown where they go', async () => {
  const lesson = (day) => event(`lesson_${day}`, `2026-12-${day}T10:00`, `2026-12-${day}T11:00`, { repeats: true });
  const s = setup({ events: [DENTIST, lesson('16'), lesson('23')] });
  await s.december();
  unreadable(s);
  s.google.hold();
  const first = s.move('lesson_16', '12-16T12:00', '12-16T13:00');
  await settle();
  const all = s.move('lesson_16', '12-16T14:00', '12-16T15:00', { scope: 'all' });
  await s.google.next();
  await s.google.letGo();
  assert.deepEqual([(await first.done).ok, (await all.done).ok], [true, true]);
  assert.equal(s.at('lesson_16'), '12-16T14:00');
});

test('sent by another window: what a later answer said of the event stays', async () => {
  const s = setup();
  await s.december();
  s.google.down = 'network';
  const { id, done } = s.move('dentist', '12-24T16:00', '12-24T17:00');
  await done;
  s.google.down = null;
  unreadable(s);
  const [waits] = await s.queue.all();
  await s.google.change(waits.action);
  await s.queue.remove(id);
  assert.equal((await s.move('dentist', '12-24T18:00', '12-24T19:00', { etag: 'v2' }).done).ok, true);
  await settle();
  assert.equal(s.at('dentist'), '12-24T18:00');
  assert.equal(s.store.stateOf(s.find('dentist')[0]), '');
});

test('a newer version from elsewhere, read while his own change was being answered, stays', async () => {
  const s = setup();
  await s.december();
  s.google.hold();
  const { done } = s.move('dentist', '12-24T16:00', '12-24T17:00');
  await settle();
  s.google.put({ ...DENTIST, start: '2026-12-24T08:00', end: '2026-12-24T09:00' });
  const loaded = s.december();
  await settle();
  const [change, read] = s.google.held.splice(0);
  s.google.held = null;
  read();
  await loaded;
  change();
  assert.equal((await done).ok, true);
  await settle();
  assert.equal(s.at('dentist'), '12-24T08:00');
});

test('all of a series, and the reading after it fails: the next good read links the versions', async () => {
  const lesson = (day) => event(`lesson_${day}`, `2026-12-${day}T10:00`, `2026-12-${day}T11:00`, { repeats: true });
  const s = setup({ events: [lesson('16'), lesson('23')] });
  await s.december();
  const { etag } = s.find('lesson_23')[0];
  const readable = unreadable(s);
  assert.equal((await s.move('lesson_16', '12-16T12:00', '12-16T13:00', { scope: 'all' }).done).ok, true);
  await settle();
  readable();
  s.google.put({ ...s.google.now.get('lesson_16'), start: '2026-12-16T08:00' }); // this day he did not make so himself
  await s.december();
  assert.equal((await s.move('lesson_23', '12-23T14:00', '12-23T15:00', { etag }).done).ok, true);
  assert.equal((await s.move('lesson_16', '12-16T14:00', '12-16T15:00', { etag: 'v1' }).done).kind, 'changed');
});

test('all of a series, and the reading after it fails: a change of one day reads first', async () => {
  const lesson = (day, more) => event(`lesson_${day}`, `2026-12-${day}T10:00`, `2026-12-${day}T11:00`, { repeats: true, calendar: 'plan', ...more });
  const s = setup({ events: [lesson('16'), lesson('23')] });
  await s.december();
  const readable = unreadable(s);
  assert.equal((await s.move('lesson_16', '12-16T12:00', '12-16T13:00', { calendar: 'schedule', scope: 'all' }).done).ok, true);
  await settle();
  readable();
  const reads = s.google.reads().length;
  s.google.hold();
  const { done } = s.move('lesson_23', '12-23T14:00', '12-23T15:00', { calendar: 'schedule' });
  await settle();
  assert.equal((await s.queue.all()).length, 1); // on the phone before anything is read
  assert.equal(s.google.reads().length, reads + 1);
  await s.google.letGo();
  assert.equal((await done).ok, true);
  assert.equal(s.at('lesson_23'), '12-23T14:00');
});

test('an error while drawing stops neither the reading nor a change', async (t) => {
  const said = t.mock.method(console, 'error', () => {});
  const s = setup();
  s.seen = () => { throw new Error('drawing'); };
  await s.december();
  assert.equal(s.at('dentist'), '12-24T15:00');
  assert.equal((await s.move('dentist', '12-24T16:00', '12-24T17:00').done).ok, true);
  s.google.put({ ...DENTIST, start: '2026-12-24T08:00', end: '2026-12-24T09:00' });
  await s.december();
  assert.equal(s.at('dentist'), '12-24T08:00');
  assert.ok(said.mock.callCount() > 0);
});

test('load says whether it could read', async () => {
  const s = setup();
  assert.equal(await s.store.load('2026-12-23', '2026-12-24'), true);
  const readable = unreadable(s);
  assert.equal(await s.store.load('2026-12-23', '2026-12-24'), false);
  readable();
  s.who = null;
  assert.equal(await s.store.load('2026-12-23', '2026-12-24'), false);
});

test('stateOf: saving only after two seconds, then what it waits for', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = setup();
  await s.december();
  const state = () => s.store.stateOf(s.find('dentist')[0]);
  assert.equal(state(), '');
  s.google.hold();
  const { done } = s.move('dentist', '12-24T16:00', '12-24T17:00');
  await settle();
  t.mock.timers.tick(1999);
  assert.equal(state(), '');
  const { drawn } = s;
  t.mock.timers.tick(1);
  assert.equal(state(), 'saving');
  assert.equal(s.drawn, drawn + 1);
  await s.google.letGo();
  await done;
  assert.equal(state(), '');
  s.google.down = 'network';
  await s.move('dentist', '12-24T18:00', '12-24T19:00').done;
  assert.equal(state(), 'waiting');
  s.google.down = 'service'; // there is a connection, but no answer
  await s.store.flush();
  assert.equal(state(), 'unanswered');
  s.google.down = 'signedOut';
  await s.store.flush();
  assert.equal(state(), 'signedOut');
});

test('unread: being read until it is here, and failed until a read goes well', async () => {
  const s = setup();
  const unread = () => s.store.unread('2026-12-23', '2026-12-24');
  assert.equal(unread(), 'reading');
  s.google.down = 'network';
  await s.december();
  assert.equal(unread(), 'failed');
  s.google.down = null;
  await s.december();
  assert.equal(unread(), '');
  s.google.down = 'network'; // what is on the phone stays known
  await s.december();
  assert.equal(unread(), '');
  s.google.down = null;
  await s.store.clear();
  assert.equal(unread(), 'reading');
  s.who = null;
  assert.equal(unread(), '');
});

// ---------- signed out ----------

test('signed out: events() is null and nothing is asked', async () => {
  const s = setup({ who: null });
  await s.december();
  await s.store.flush();
  assert.equal(s.store.signedIn, false);
  assert.equal(s.store.events('2026-12-23', '2026-12-24'), null);
  assert.deepEqual(s.google.asked, []);
});

test('the login ended while a change waits: it is still shown, with why', async () => {
  const s = setup();
  await s.december();
  s.google.down = 'signedOut';
  const { done } = s.move('dentist', '12-24T16:00', '12-24T17:00');
  s.who = null;
  assert.equal((await done).kind, 'signedOut');
  s.open(); // after a reload too
  await s.december();
  await s.store.flush();
  assert.equal(s.at('dentist'), '12-24T16:00');
  assert.equal(s.store.stateOf(s.find('dentist')[0]), 'signedOut');
});

test('signing out empties the months', async () => {
  const s = setup();
  await s.december();
  assert.deepEqual((await s.months.all()).map((m) => m.id).sort(), ['2026-12', 'calendars']);
  s.who = null;
  await s.store.clear();
  assert.deepEqual(await s.months.all(), []);
  assert.deepEqual(s.store.calendars, []);
  s.who = ME;
  assert.equal(s.store.events('2026-12-24', '2026-12-24'), null);
});

test('cleared before the phone was looked at, the old months do not come back', async () => {
  const s = setup();
  await s.december();
  s.open();
  s.google.drop('dentist');
  s.store.clear(); // he signs in again, and the last login ended by itself
  await s.december();
  assert.deepEqual(s.google.reads().at(-1).sync, {});
  assert.equal(s.at('dentist'), '');
});

test('an answer after he signed out puts nothing back on the phone', async () => {
  const s = setup();
  await s.december();
  s.google.hold();
  const loaded = s.december();
  const { done } = s.move('dentist', '12-24T16:00', '12-24T17:00');
  await settle();
  assert.equal(s.google.held.length, 2);
  s.who = null;
  await s.store.clear();
  await s.google.letGo();
  await Promise.all([loaded, done]);
  assert.deepEqual(await s.months.all(), []);
  s.who = ME;
  assert.equal(s.store.events('2026-12-24', '2026-12-24'), null);
});

test('a phone that keeps nothing still works', async () => {
  const no = async () => { throw new Error('no database'); };
  const nothing = { add: no, all: no, update: no, remove: no };
  const s = setup({ months: nothing, queue: nothing });
  await s.december();
  assert.equal(s.at('dentist'), '12-24T15:00');
  assert.equal((await s.move('dentist', '12-24T16:00', '12-24T17:00').done).ok, true);
  assert.equal(s.at('dentist'), '12-24T16:00');
  s.google.down = 'network';
  assert.deepEqual(await s.move('dentist', '12-24T18:00', '12-24T19:00').done, { ok: false, kind: 'network' });
  assert.equal(s.at('dentist'), '12-24T16:00');
  await s.store.flush();
  assert.deepEqual(await s.store.refused(), []);
  await s.store.clear();
});

// ---------- the year ----------

const SECRET = event('secret', '2026-12-24T10:00', '2026-12-24T12:00', { title: 'Something private' });

test('the year: hours of all its weeks, also of one with 53, and no more than hours is kept', async () => {
  const first = event('first', '2025-12-29T10:00', '2025-12-29T11:00'); // Monday of the first week
  const last = event('last', '2027-01-03T10:00', '2027-01-03T13:00'); // Sunday of the last one
  const s = setup({ events: [first, SECRET, last, event('next', '2027-01-04T10:00', '2027-01-04T11:00')] });
  const hours = await s.store.year(2026);
  assert.equal(hours.size, 53);
  assert.deepEqual(['2026-W01', '2026-W02', '2026-W52', '2026-W53'].map((w) => hours.get(w)), [1, 0, 2, 3]);
  assert.ok(s.google.reads().every((r) => !r.sync));
  assert.deepEqual([s.google.reads()[0].from, s.google.reads().at(-1).to], ['2025-12-29', '2027-01-03']);
  assert.deepEqual([...s.storage.items.keys()], ['ingesture.year.2026']);
  assert.doesNotMatch(s.storage.getItem('ingesture.year.2026'), /private|secret/);
  assert.deepEqual(await s.months.all(), []);
  assert.equal((await s.store.year(2025)).size, 52);
});

test('the year is read once a day, on his clock, also after the app was closed', async () => {
  const s = setup({ events: [SECRET] });
  const both = await Promise.all([s.store.year(2025), s.store.year(2025)]);
  assert.equal(s.google.reads().length, 1);
  assert.deepEqual(both[0], both[1]);
  s.open();
  s.clock = '2026-12-23T21:59:00Z'; // 23:59 in Tallinn
  assert.deepEqual(await s.store.year(2025), both[0]);
  assert.equal(s.google.reads().length, 1);
  s.clock = '2026-12-23T22:01:00Z';
  await s.store.year(2025);
  assert.equal(s.google.reads().length, 2);
});

test('the year without a connection is the kept one, however old, or null', async () => {
  const s = setup({ events: [SECRET] });
  await s.store.year(2026);
  s.clock = '2027-03-01T08:00:00Z';
  s.open();
  s.google.down = 'network';
  assert.equal((await s.store.year(2026)).get('2026-W52'), 2);
  assert.equal(await s.store.year(2027), null);
  s.google.read = async () => { throw new Error('broken'); };
  assert.equal((await s.store.year(2026)).get('2026-W52'), 2);
});

test('the year when signed out is null, and signing out or in again removes every year', async () => {
  const s = setup({ events: [SECRET] });
  await s.store.year(2025);
  await s.store.year(2026);
  s.storage.setItem('ingesture.settings', '{}');
  const { length } = s.google.asked;
  s.who = null;
  assert.equal(await s.store.year(2026), null);
  assert.equal(s.google.asked.length, length);
  await s.store.clear();
  assert.deepEqual([...s.storage.items.keys()], ['ingesture.settings']);
  s.who = ME;
  s.google.hold();
  const old = s.store.year(2025);
  await settle();
  s.store.clear();
  const fresh = s.store.year(2025); // not the answer that was asked for before
  await s.google.letGo();
  assert.equal(await old, null);
  assert.equal((await fresh).size, 52);
  assert.equal(s.google.asked.length, length + 2);
});

test('the year with a phone that keeps nothing, or nonsense', async () => {
  const no = () => { throw new Error('full'); };
  const s = setup({ events: [SECRET], storage: { get length() { return no(); }, key: no, getItem: no, setItem: no, removeItem: no } });
  assert.equal((await s.store.year(2026)).get('2026-W52'), 2);
  const { length } = s.google.reads();
  await s.store.year(2026);
  assert.equal(s.google.reads().length, length); // known until the app is closed
  await s.store.clear();
  const x = setup({ events: [SECRET] });
  for (const kept of ['{', 'null', '{"day":"2026-12-23"}']) {
    x.storage.setItem('ingesture.year.2026', kept);
    x.open();
    assert.equal((await x.store.year(2026)).get('2026-W52'), 2);
  }
});

test('a year with an unread calendar is given with its name, and asked for again', async () => {
  const s = setup({ events: [SECRET, event('run', '2026-12-24T13:00', '2026-12-24T14:00', { calendar: 'plan' })] });
  await s.store.year(2026);
  const whole = s.storage.getItem('ingesture.year.2026');
  s.clock = '2026-12-24T08:00:00Z';
  s.google.failing = ['plan'];
  assert.equal((await s.store.year(2026)).get('2026-W52'), 2);
  assert.deepEqual(s.store.yearMissing(2026), ['Schedule']);
  assert.deepEqual(s.store.yearMissing(2025), []);
  assert.equal(s.storage.getItem('ingesture.year.2026'), whole); // the phone keeps the last whole one
  s.google.down = 'network'; // what was given still has its name
  assert.equal((await s.store.year(2026)).get('2026-W52'), 2);
  assert.deepEqual(s.store.yearMissing(2026), ['Schedule']);
  s.google.down = null;
  s.google.failing = [];
  assert.equal((await s.store.year(2026)).get('2026-W52'), 3); // the same day
  assert.deepEqual(s.store.yearMissing(2026), []);
  const { length } = s.google.reads();
  await s.store.year(2026);
  assert.equal(s.google.reads().length, length);
});

test('a calendar unread in one part of the year is named once, and not when signed out', async () => {
  const s = setup({ events: [SECRET] });
  const { read } = s.google;
  s.google.read = (body) => { s.google.failing = body.to === '2027-01-03' ? ['plan'] : []; return read(body); };
  await s.store.year(2026);
  assert.deepEqual(s.store.yearMissing(2026), ['Schedule']);
  assert.equal(s.storage.getItem('ingesture.year.2026'), null);
  s.who = null;
  assert.deepEqual(s.store.yearMissing(2026), []);
  s.who = ME;
  await s.store.clear();
  assert.deepEqual(s.store.yearMissing(2026), []);
});

test('reading the year holds back no change, and leaves the months their tokens', async () => {
  const s = setup();
  await s.december();
  const { sync } = s.google.reads()[0];
  assert.deepEqual(sync, {});
  const kept = (await s.months.all()).find((m) => m.id === '2026-12').sync;
  s.google.hold();
  const year = s.store.year(2025);
  await settle();
  const [read] = s.google.held.splice(0);
  s.google.held = null;
  assert.equal((await s.move('dentist', '12-24T16:00', '12-24T17:00').done).ok, true);
  read();
  assert.equal((await year).size, 52);
  await settle();
  assert.deepEqual((await s.months.all()).find((m) => m.id === '2026-12').sync, kept);
});
