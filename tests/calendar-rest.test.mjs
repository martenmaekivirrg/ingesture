// A change of his and what else moves with it, from the phone to the calendar and back: the store
// (calendar-store.mjs), its waiting list and the real service (calendar/handler.mjs) with a pretend Google.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCalendarStore } from '../calendar-store.mjs';
import { handle } from '../calendar/handler.mjs';
import { createWaiting } from '../lib/calendar-queue.mjs';
import { joinDay } from '../lib/events.mjs';
import { memoryStore } from '../lib/queue.mjs';
import { restOf } from '../lib/rest.mjs';
import { addDays, parseDay } from '../lib/schedule.mjs';
import { APP, NOW, SCHEDULE, envWith, makeKeys, world } from './calendar-world.mjs';

const DAY = '2026-12-23';
const NEXT = addDays(DAY, 1);
const { sign, jwks } = await makeKeys();
const SIGNED = await sign({ exp: NOW / 1000 + 30 * 86400 });
let running = 0; // requests on their way that nobody holds
/** Until nothing has been on its way for a while. Not a fixed time: checking a login takes longer on a busy machine. */
async function settle() {
  for (let quiet = 0; quiet < 60; quiet = running ? 0 : quiet + 1) await new Promise((done) => { setImmediate(done); });
}
const at = (t) => (t.length > 5 ? t : `${DAY}T${t}`);

const FILE = [
  '---', `date: ${DAY}`, 'until: 23:00', '---',
  '- [ ] 14:00–15:30 Gym %%id:e1 routine:gym%%',
  '- [ ] 18:00–19:00 Essay %%id:e2 routine:essay%%',
  '- [ ] 19:30–20:00 Dinner %%id:e3 routine:meal-prep%%',
  '- [ ] 20:15–21:15 Sums %%id:e4 routine:sums%%',
  '- [ ] 22:00–22:30 Reading %%id:e5 routine:reading evening:yes%%', '',
].join('\n');

/** The planner's events for the lines of a file. */
function eventsOf(file) {
  return Object.fromEntries(parseDay(file).items.map((i) => [`${SCHEDULE}/g-${i.id}`, {
    id: `g-${i.id}`, summary: i.text.replace(/^\S+ /, ''), start: { dateTime: `${at(i.start)}:00`, timeZone: 'Europe/Tallinn' }, end: { dateTime: `${at(i.end)}:00`, timeZone: 'Europe/Tallinn' },
    extendedProperties: { private: { ingesture: '1', ingestureId: `${DAY}/${i.id}` } },
  }]));
}

/**
 * What the app gives useRepair(): the day as it is with his change, read when the change goes out. `file()`: the
 * day file. `clock()`: 'HH:MM' now. `asked`: gets what restOf() was given.
 */
const repairWith = ({ file, clock, asked }) => (action, { before, events, schedule, still }) => {
  const parsed = parseDay(file());
  const entries = (list) => joinDay({
    day: DAY, fileEvents: [], events: list, setAside: [],
    blocks: parsed.items.filter((i) => !['moved', 'unplaced'].includes(i.state)).map((block) => ({ block, start: block.start, end: block.end, skipped: block.state === 'skipped' })),
  });
  const [was, is] = [before, events].map((read) => entries(read(DAY, NEXT)));
  const his = (list) => list.find((e) => e.event?.id === (action.own ?? action.event));
  const [old, now] = [his(was), his(is)];
  const again = action.kind === 'repair';
  const next = again ? action.next : action.ended;
  const given = {
    date: DAY, today: DAY, now: clock(), parsed, entries: is, night: [], nextWake: undefined, schedule, fill: false, again, still: still.map((label) => label.split('/')[1]),
    ...(next ? { ended: old.block.id, next: next.slice(11) } : { own: now?.block?.id ?? null }),
    was: action.kind === 'move' ? { start: old.start, end: old.end } : null,
  };
  asked.push(given);
  return restOf(given);
};

/** `s` is the phone, `s.g` Google, the table and the vault behind the service. */
async function setup({ file = FILE, more = {}, can = ['rest', 'done'], ...how } = {}) {
  const s = { asked: [], given: [], offline: false, lose: () => false, clock: '12:50', time: NOW, down: false, busy: 0, queue: memoryStore(), months: memoryStore() };
  s.g = world({
    events: { ...eventsOf(file), ...more }, days: { [DAY]: file }, calendars: [{ id: SCHEDULE, summary: 'Schedule', accessRole: 'owner' }], clock: () => s.time,
    fail: ({ url, method, body }) => (s.down && url.hostname === 'api.github.com' && (method !== 'POST' || body.query.startsWith('mutation')) ? 502 : null), ...how,
  });
  const keep = {};
  const ask = (path) => async (body) => {
    running += 1;
    try { return await answerTo(path, body); } finally { running -= 1; }
  };
  const answerTo = async (path, body) => {
    if (s.offline) return { ok: false, kind: 'network', unsent: true };
    if (path !== 'read') s.asked.push({ path, ...structuredClone(body) });
    if (path !== 'read' && s.busy-- > 0) return { ok: false, kind: 'busy' };
    const later = [];
    const request = new Request(`https://project.example.test/functions/v1/ingesture-calendar/${path}`, { method: 'POST', headers: { Origin: APP, Authorization: `Bearer ${SIGNED}` }, body: JSON.stringify(body) });
    const answer = await (await handle(request, envWith(jwks), { fetchFn: s.g.fetchFn, keep, now: () => s.time, later: (work) => later.push(work), pause: async (ms) => { s.time += ms; } })).json();
    await Promise.all(later);
    if (path === 'read') { if (can) answer.can = can; else delete answer.can; }
    if (s.held) {
      running -= 1;
      await new Promise((go) => { s.held.push(go); });
      running += 1;
    }
    s.answer = answer;
    return s.lose(path, body) ? { ok: false, kind: 'network' } : answer;
  };
  const calendar = { change: ask('change'), undo: ask('undo'), read: ask('read') };
  s.open = () => {
    s.waiting = createWaiting({ calendar, store: s.queue, now: () => s.time, alone: (work) => work() });
    s.store = createCalendarStore({
      login: { who: () => 'me@example.test' }, calendar, waiting: s.waiting, months: s.months, now: () => s.time, storage: { length: 0, getItem: () => null, setItem() {} },
    });
    s.store.useRepair(repairWith({ file: () => s.g.day(DAY), clock: () => s.clock, asked: s.given }));
  };
  s.find = (id) => s.store.events(DAY, NEXT).find((e) => e.id === `g-${id}`);
  /** The day on the phone: each event with its times. */
  s.day = () => s.store.events(DAY, NEXT).map((e) => `${e.title} ${e.start.slice(11)}–${e.end.slice(11)}`).sort((a, b) => a.split(' ').at(-1).localeCompare(b.split(' ').at(-1)));
  /** And in Google. */
  s.real = () => [...s.g.google.values()].filter((e) => e.status !== 'cancelled').map((e) => `${e.summary} ${e.start.dateTime.slice(11, 16)}–${e.end.dateTime.slice(11, 16)}`).sort((a, b) => a.split(' ').at(-1).localeCompare(b.split(' ').at(-1)));
  s.move = (id, start, end) => s.store.change({ kind: 'move', calendar: 'schedule', event: `g-${id}`, etag: s.find(id).etag, start: at(start), end: at(end) });
  s.done = (id, ended) => s.store.change({ kind: 'done', calendar: 'schedule', event: `g-${id}`, etag: s.find(id).etag, ended: at(ended) });
  /** Somebody changes it in Google itself. */
  s.outside = (id, start, end) => s.g.fetchFn(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(SCHEDULE)}/events/g-${id}`, {
    method: 'PATCH', body: JSON.stringify({ start: { dateTime: `${at(start)}:00`, timeZone: 'Europe/Tallinn' }, end: { dateTime: `${at(end)}:00`, timeZone: 'Europe/Tallinn' } }),
  });
  s.sent = () => s.asked.map((a) => a.kind ?? a.path);
  s.open();
  await s.store.load(DAY, NEXT);
  await settle();
  return s;
}

const BEFORE = ['Gym 14:00–15:30', 'Essay 18:00–19:00', 'Dinner 19:30–20:00', 'Sums 20:15–21:15', 'Reading 22:00–22:30'];
const GYM_AT_SIX = ['Essay 16:45–17:45', 'Gym 18:00–19:30', 'Dinner 19:30–20:00', 'Sums 20:15–21:15', 'Reading 22:00–22:30'];

// ---------- one change with its rest ----------

test('he moves the gym: the others go with it, at once on the screen and as one action with one undo', async () => {
  const s = await setup();
  const { id, done } = s.move('e1', '18:00', '19:30');
  assert.deepEqual(s.day(), GYM_AT_SIX, 'before anything has gone out');
  assert.equal((await done).rest, 'done');
  assert.equal(s.asked.length, 1);
  assert.deepEqual(s.asked[0].rest.blocks.map((b) => b.block), [`${DAY}/e2`]);
  assert.deepEqual([s.day(), s.real()], [GYM_AT_SIX, GYM_AT_SIX]);
  const back = s.store.undo(id);
  assert.deepEqual(s.day(), BEFORE);
  assert.equal((await back).ok, true);
  assert.deepEqual([s.day(), s.real()], [BEFORE, BEFORE]);
  assert.equal(s.g.day(DAY), FILE);
});

test('the one who works out the rest gets the Schedule calendar, the events before and after, and the clock of now', async () => {
  const s = await setup();
  await s.move('e1', '18:00', '19:30').done;
  const given = s.given.at(-1);
  assert.equal(given.schedule, SCHEDULE);
  assert.deepEqual(given.was, { start: '14:00', end: '15:30' });
  assert.equal(given.own, 'e1');
  assert.equal(given.entries.find((e) => e.block?.id === 'e1').start, '18:00');
});

test('a skip, an edit and a change that is taken back before it goes have no rest', async () => {
  const s = await setup();
  await s.store.change({ kind: 'delete', calendar: 'schedule', event: 'g-e2', etag: s.find('e2').etag }).done;
  assert.equal(s.given.length, 0);
  s.offline = true;
  const { id, done } = s.move('e1', '19:00', '20:30');
  await done;
  await s.store.undo(id);
  s.offline = false;
  await s.store.flush();
  assert.ok(s.asked.every((a) => !a.rest));
  assert.deepEqual(s.real(), BEFORE.filter((e) => !e.startsWith('Essay')));
});

test('an older service gets no rest, no Done and no repair', async () => {
  for (const can of [null, []]) {
    const s = await setup({ can });
    assert.deepEqual([s.store.can('rest'), s.store.can('done')], [false, false]);
    assert.equal((await s.move('e1', '18:00', '19:30').done).ok, true);
    assert.equal(s.asked[0].rest, undefined);
    assert.equal((await s.done('e3', '20:25').done).ok, false);
    await s.store.change({ kind: 'repair', calendar: 'schedule', days: [DAY] }).done;
    assert.deepEqual(s.sent(), ['move']);
    assert.deepEqual(s.day(), s.real());
  }
});

test('what the service can do is kept on the phone, and asked for when it is not known', async () => {
  const s = await setup();
  assert.equal(s.store.can('done'), true);
  s.open();
  assert.equal(s.store.can('done'), false);
  s.offline = true;
  await s.store.load(DAY, NEXT);
  assert.equal(s.store.can('done'), true);
  await s.move('e1', '18:00', '19:30').done;
  // He signs in anew: the phone is empty, but his change waits.
  await s.store.clear();
  s.offline = false;
  await s.store.flush();
  await settle();
  assert.equal(s.asked.at(-1).rest.blocks.length, 1);
});

test('when working out the rest breaks, his own change is made all the same', async (t) => {
  t.mock.method(console, 'error', () => {});
  const s = await setup();
  s.store.useRepair(() => { throw new Error('broken'); });
  assert.equal((await s.move('e1', '18:00', '19:30').done).ok, true);
  assert.equal(s.asked[0].rest, undefined);
});

// ---------- offline, and answers that get lost ----------

test('offline two moves wait and are shown with all that moves; each rest is worked out when it goes', async () => {
  const s = await setup();
  s.offline = true;
  assert.equal((await s.move('e1', '18:00', '19:30').done).waiting, true);
  assert.deepEqual(s.day(), GYM_AT_SIX);
  await s.move('e3', '20:15', '20:45').done;
  const both = s.day();
  assert.ok(both.includes('Dinner 20:15–20:45') && !both.includes('Sums 20:15–21:15'), String(both));
  s.open(); // closed and opened again
  await s.store.load(DAY, NEXT);
  assert.deepEqual(s.day(), both);
  assert.ok((await s.waiting.list()).every((i) => !i.action.rest));
  await s.outside('e2', '10:00', '11:00'); // meanwhile somebody made room
  s.offline = false;
  await s.store.load(DAY, NEXT);
  await s.store.flush();
  await settle();
  assert.deepEqual(s.sent(), ['move', 'move']);
  assert.equal(s.asked[0].rest, undefined, 'nothing is in the way of the gym any more');
  assert.deepEqual(s.asked[1].rest.blocks.map((b) => b.block), [`${DAY}/e4`]);
  assert.deepEqual(s.day(), s.real());
});

test('a change whose answer got lost goes again word for word, also after the app was closed', async () => {
  const s = await setup();
  s.lose = () => true;
  assert.equal((await s.move('e1', '18:00', '19:30').done).waiting, true);
  assert.deepEqual(s.day(), GYM_AT_SIX);
  s.clock = '17:00'; // another rest by now
  s.lose = () => false;
  s.open();
  await s.store.load(DAY, NEXT);
  assert.deepEqual(s.day(), GYM_AT_SIX);
  await s.store.flush();
  assert.equal(s.asked.length, 2);
  assert.deepEqual(s.asked[1], s.asked[0]);
  assert.equal(s.answer.rest, 'done');
  assert.deepEqual([s.day(), s.real(), await s.queue.all()], [GYM_AT_SIX, GYM_AT_SIX, []]);
});

test('Done tapped offline at 20:25 and sent at 21:40 ends at 20:25, and nothing is placed before 21:40', async () => {
  const file = FILE.replace('20:15–21:15 Sums', '20:15–20:45 Sums').replace('- [ ] 22:00', '- [ ] 21:00–21:30 Walk %%id:e6 routine:walk%%\n- [ ] 22:00');
  const s = await setup({ file });
  s.clock = '20:25';
  s.offline = true;
  await s.done('e3', '20:25').done;
  assert.deepEqual(s.day().slice(2, 4), ['Dinner 19:30–20:25', 'Sums 20:25–20:55'], 'on the screen it is as if it had gone out now');
  s.clock = '21:40';
  s.offline = false;
  await s.store.flush();
  await settle();
  assert.equal(s.asked[0].ended, at('20:25'));
  assert.ok(s.real().includes('Dinner 19:30–20:25'));
  const { blocks = [], back = [], fill = [] } = s.asked[0].rest ?? {};
  assert.ok([...blocks, ...back, ...fill].every((b) => b.start >= at('21:40')));
  assert.deepEqual(s.day(), s.real());
});

test('busy: it is being saved, not refused, and goes again by itself with the same number', async (t) => {
  const s = await setup();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  s.busy = 3;
  assert.equal((await s.move('e1', '18:00', '19:30').done).waiting, true);
  assert.equal(s.store.stateOf(s.find('e1')), 'saving');
  for (let n = 0; n < 3; n++) { t.mock.timers.tick(30000); await settle(); }
  assert.ok(s.asked.length > 3);
  for (const a of s.asked) assert.deepEqual(a, s.asked[0]);
  assert.deepEqual([s.day(), s.real(), await s.store.refused()], [GYM_AT_SIX, GYM_AT_SIX, []]);
});

test('busy: nothing goes out by itself while the app is hidden or offline', async (t) => {
  const s = await setup();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => { delete globalThis.document; });
  globalThis.document = { hidden: true };
  s.busy = 9;
  await s.move('e1', '18:00', '19:30').done;
  const before = s.asked.length;
  t.mock.timers.tick(30000);
  await settle();
  assert.equal(s.asked.length, before);
  globalThis.document.hidden = false;
  await s.store.flush(); // the app does this when it is shown again
  const shown = s.asked.length;
  t.mock.timers.tick(30000);
  await settle();
  assert.ok(s.asked.length > shown);
});

// ---------- two changes in a row ----------

test('two drags, the second before the first is answered: the day ends as after the second, and each undo takes back its own', async () => {
  const s = await setup();
  s.held = [];
  const first = s.move('e1', '18:00', '19:30');
  await settle();
  const second = s.move('e3', '20:15', '20:45'); // dinner, onto the sums
  const both = s.day();
  assert.ok(['Gym 18:00–19:30', 'Essay 16:45–17:45', 'Dinner 20:15–20:45'].every((e) => both.includes(e)), String(both));
  const { held } = s;
  s.held = null;
  for (const go of held) go();
  assert.deepEqual([(await first.done).rest, (await second.done).rest], ['done', 'done']);
  assert.deepEqual([s.day(), s.real()], [both, both]);
  const undone = s.store.undo(second.id);
  assert.deepEqual(s.day(), GYM_AT_SIX);
  await undone;
  assert.deepEqual([s.day(), s.real()], [GYM_AT_SIX, GYM_AT_SIX]);
  await s.store.undo(first.id);
  assert.deepEqual([s.day(), s.real()], [BEFORE, BEFORE]);
});

test('the first of two undone: what the second one placed since stays, on the screen as in Google', async () => {
  const s = await setup();
  const first = s.move('e1', '18:00', '19:30');
  await first.done;
  await s.move('e2', '16:00', '17:00').done; // the essay, which had moved with the gym
  const undone = s.store.undo(first.id);
  const shown = s.day();
  assert.ok(shown.includes('Essay 16:00–17:00') && shown.includes('Gym 14:00–15:30'), String(shown));
  assert.equal((await undone).rest, 'left');
  assert.deepEqual([s.day(), s.real()], [shown, shown]);
});

test('a block that he moves himself next is not taken out by the change before it', async () => {
  // A day so full that the essay has no other place.
  const file = FILE.replace('- [ ] 18:00–19:00 Essay', '- [ ] 13:00–14:00 Call %%id:e7 fixed:yes%%\n- [ ] 14:30–18:00 Trip %%id:e8 fixed:yes%%\n- [ ] 18:00–19:00 Essay').replace('19:30–20:00 Dinner %%id:e3 routine:meal-prep', '19:30–22:00 Dinner %%id:e3 fixed:yes').replace(/.*Sums.*\n/, '')
    .replace('14:00–15:30 Gym', '14:00–14:30 Gym');
  const s = await setup({ file });
  s.offline = true;
  await s.move('e1', '18:00', '19:30').done;
  assert.equal(s.find('e2'), undefined, 'alone it has no room');
  s.open();
  await s.store.load(DAY, NEXT);
  s.store.useRepair(() => null);
  await s.move('e2', '14:15', '15:15').done;
  s.store.useRepair(repairWith({ file: () => s.g.day(DAY), clock: () => s.clock, asked: s.given }));
  s.offline = false;
  await s.store.flush();
  await settle();
  assert.deepEqual(await s.store.refused(), []);
  assert.ok(s.real().includes('Essay 14:15–15:15'), String(s.real()));
  assert.deepEqual(s.day(), s.real());
});

// ---------- left: once more, as a repair of its own ----------

const later = async (s) => { await settle(); await s.store.flush(); await settle(); };

test('left: the days are read again and repaired once more, once', async () => {
  const s = await setup();
  await s.outside('e2', '18:30', '19:30'); // the phone does not know it
  const { id, done } = s.move('e1', '18:00', '19:30');
  assert.equal((await done).rest, 'left');
  await settle();
  assert.deepEqual(s.sent(), ['move', 'repair']);
  const [move, repair] = s.asked;
  assert.deepEqual([repair.after, repair.own, repair.days, repair.ended], [id, 'g-e1', [DAY], undefined]);
  assert.notEqual(repair.id, move.id);
  assert.ok(s.real().includes('Gym 18:00–19:30') && !s.real().includes('Essay 18:30–19:30'), String(s.real()));
  assert.deepEqual(s.day(), s.real());
  // One undo for him: the repair goes back with the change it belongs to.
  const undone = s.store.undo(id);
  const shown = s.day();
  assert.equal((await undone).ok, true);
  assert.deepEqual([shown, s.day()], [s.real(), s.real()]);
  assert.ok(s.real().includes('Essay 18:30–19:30') && s.real().includes('Gym 14:00–15:30'), String(s.real()));
});

/** On the clock of the phone and of the app it is this time now. */
const itIs = (s, clock) => { s.clock = clock; s.time = Date.parse(`${DAY}T${clock}:00+02:00`); };

test('left after a late Done: the repair knows what he ended and when, and the service is not told', async () => {
  const s = await setup();
  await s.outside('e4', '20:15', '21:10'); // the phone does not know it
  itIs(s, '20:25');
  const { id, done } = s.done('e3', '20:25');
  assert.equal((await done).rest, 'left');
  await later(s);
  assert.deepEqual(s.sent(), ['done', 'repair']);
  assert.deepEqual([s.asked[1].after, 'next' in s.asked[1], 'still' in s.asked[1]], [id, false, false]);
  assert.deepEqual(s.real().slice(2, 4), ['Dinner 19:30–20:25', 'Sums 20:25–21:20']);
  assert.deepEqual(s.day(), s.real());
});

test('left after an early Done: the repair pulls no meal forward', async () => {
  const file = FILE.replace('20:15–21:15 Sums %%id:e4 routine:sums', '20:15–20:45 Snack %%id:e4 routine:meal-prep');
  const s = await setup({ file });
  await s.outside('e4', '20:20', '20:50');
  itIs(s, '19:40');
  assert.equal((await s.done('e3', '19:40').done).rest, 'left');
  await later(s);
  assert.deepEqual(s.sent(), ['done']);
  assert.ok(s.real().includes('Snack 20:20–20:50'), String(s.real()));
});

test('a Done of 20:25 that is answered at 21:40: what it put in the past is placed once more, from now', async () => {
  const s = await setup();
  itIs(s, '20:25');
  s.lose = () => true;
  const { id, done } = s.done('e3', '20:25');
  await done;
  assert.ok(s.real().includes('Sums 20:25–21:25'));
  itIs(s, '21:38');
  s.lose = () => false;
  await later(s);
  assert.deepEqual(s.sent(), ['done', 'done', 'repair']);
  assert.deepEqual(s.asked[1], s.asked[0]);
  assert.equal(s.given.at(-1).next, '21:40');
  assert.ok(!s.real().some((e) => e.startsWith('Sums') && e < 'Sums 21:40'), String(s.real()));
  assert.deepEqual(s.day(), s.real());
  await s.store.undo(id);
  await later(s);
  assert.deepEqual(s.day(), s.real());
  assert.ok(s.real().includes('Dinner 19:30–20:00'), String(s.real()));
});

test('a Done that is answered within some minutes has no second repair', async () => {
  const s = await setup();
  itIs(s, '20:25');
  s.lose = () => true;
  await s.done('e3', '20:25').done;
  itIs(s, '20:29');
  s.lose = () => false;
  await later(s);
  assert.deepEqual(s.sent(), ['done', 'done']);
});

test('left, and he has moved another block since: the repair keeps that one still', async () => {
  const s = await setup({ file: FILE.replace('e3 routine:meal-prep', 'e3 fixed:yes') });
  await s.outside('e2', '18:30', '19:30');
  s.held = [];
  s.move('e1', '18:00', '19:30');
  await settle();
  const second = s.move('e4', '19:30', '20:30'); // the sums, onto a dinner that stays
  const { held } = s;
  s.held = null;
  for (const go of held) go();
  await second.done;
  await later(s);
  assert.ok(s.sent().includes('repair'));
  assert.ok(s.real().includes('Sums 19:30–20:30'), String(s.real()));
  assert.deepEqual(s.day(), s.real());
});

test('left again: that was all, and nobody is told of a refusal', async () => {
  const s = await setup();
  await s.outside('e2', '18:30', '19:30');
  const given = repairWith({ file: () => s.g.day(DAY), clock: () => s.clock, asked: s.given });
  s.store.useRepair((action, view) => { // changed once more, just before the repair goes out
    const rest = given(action, view);
    return rest && { ...rest, blocks: rest.blocks.map((b) => ({ ...b, etag: '"0"' })) };
  });
  const { id, done } = s.move('e1', '18:00', '19:30');
  await done;
  await later(s);
  assert.deepEqual(s.sent(), ['move', 'repair']);
  assert.deepEqual(s.day(), s.real());
  assert.equal((await s.store.undo(id)).ok, true);
  await later(s);
  assert.deepEqual([await s.store.refused(), await s.queue.all()], [[], []]);
  assert.deepEqual(s.sent(), ['move', 'repair', 'undo']);
});

test('left, and by then the day fits: no repair goes out', async () => {
  const s = await setup();
  await s.outside('e2', '10:00', '11:00');
  assert.equal((await s.move('e1', '18:00', '19:30').done).rest, 'left');
  await later(s);
  assert.deepEqual(s.sent(), ['move']);
  assert.deepEqual([s.day(), await s.queue.all()], [s.real(), []]);
});

test('left because the day file failed: the same request first, the new repair only when that is over', async () => {
  // The essay has no place, so it goes out of the calendar, and that needs the day file.
  const file = FILE.replace('- [ ] 18:00–19:00 Essay', '- [ ] 13:00–18:00 Trip %%id:e8 fixed:yes%%\n- [ ] 18:00–19:00 Essay').replace('19:30–20:00 Dinner %%id:e3 routine:meal-prep', '19:30–22:00 Dinner %%id:e3 fixed:yes').replace(/.*Sums.*\n/, '').replace('14:00–15:30 Gym', '12:55–13:00 Gym');
  const s = await setup({ file });
  s.down = true;
  const answer = await s.move('e1', '18:00', '19:30').done;
  assert.deepEqual([answer.rest, answer.dayFile, s.asked[0].rest.out.length], ['left', 'failed', 1]);
  await settle();
  assert.deepEqual(s.sent(), ['move']);
  assert.ok(s.real().includes('Essay 18:00–19:00'), 'no room, but still in the calendar');
  s.open(); // also after the app was closed
  await s.store.load(DAY, NEXT);
  s.down = false;
  s.time += 1000;
  await s.store.flush();
  await settle();
  assert.deepEqual(s.sent(), ['move', 'move', 'repair']);
  assert.deepEqual(s.asked[1], s.asked[0]);
  assert.ok(!s.real().some((e) => e.startsWith('Essay')));
  assert.match(s.g.day(DAY), /- \[>\] 18:00–19:00 Essay/);
  assert.deepEqual([s.day(), await s.queue.all()], [s.real(), []]);
});

test('taken back before the repair went out: there is no repair', async () => {
  const s = await setup();
  await s.outside('e2', '18:30', '19:30');
  s.held = [];
  const { id } = s.move('e1', '18:00', '19:30');
  await settle();
  const undone = s.store.undo(id);
  const { held } = s;
  s.held = null;
  for (const go of held) go();
  await undone;
  await later(s);
  assert.deepEqual(s.sent(), ['move', 'undo']);
  assert.deepEqual(s.day(), s.real());
});

// ---------- a repair he asks for ----------

test('a repair with nothing to do does not go out and is no refusal', async () => {
  const s = await setup();
  const answer = await s.store.change({ kind: 'repair', calendar: 'schedule', days: [DAY] }).done;
  assert.deepEqual([answer.ok, s.asked, s.day()], [true, [], BEFORE]);
});
