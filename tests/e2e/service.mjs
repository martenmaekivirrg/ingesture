// A pretend calendar service for the browser tests. It is the real service (calendar/handler.mjs) with
// a pretend Google behind it (tests/calendar-world.mjs), so its answers and refusals are the real ones.
//
//   const service = await pretendService(page, { events: [{ id: 'gym', title: 'Gym', start: '2026-12-23T17:00',
//     end: '2026-12-23T18:00', block: '2026-12-23/e1' }], files: { [DAY]: FILE } });
//   await page.goto('/');

import { createHash } from 'node:crypto';
import { handle } from '../../calendar/handler.mjs';
import { minutesBetween, shape, shift, wall } from '../../calendar/event.mjs';
import { PROJECT } from '../../lib/calendar-login.mjs';
import { dayPath } from '../../lib/schedule.mjs';
import { APP, NOW, SCHEDULE, envWith, makeKeys, world } from '../calendar-world.mjs';

const SETTINGS = { owner: 'martenmaekivirrg', repo: 'm6nsa-vault', branch: 'main', token: 'test-token' };
const CONTENTS = `/repos/${SETTINGS.owner}/${SETTINGS.repo}/contents/`;
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
const googleUrl = ({ calendar, id }) => `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendar)}/events/${encodeURIComponent(id)}`;

const ME = 'me@example.test';
const TOKEN = 'pretend-login';
// Good on whatever day the test's clock stands.
const LOGIN = { access: TOKEN, refresh: 'pretend-renewal', email: ME, got: 0, until: Date.parse('2100-01-01T00:00:00Z') };

const CALENDARS = [
  { id: ME, title: 'Me', color: '#3f51b5', canEdit: true },
  { id: SCHEDULE, title: 'Schedule', color: '#0b8043', canEdit: true, schedule: true },
  { id: 'lessons@example.test', title: 'Lessons', color: '#8e24aa', canEdit: false },
];
// Refusals of one change; the others can also be the answer to reading.
const OF_A_CHANGE = ['changed', 'gone', 'series', 'refused', 'bad'];

const { sign, jwks } = await makeKeys();
const SIGNED = await sign({ exp: NOW / 1000 + 86400 }); // good for as long as a test lets the time pass

// ---------- events, from the short way to Google's ----------

const googleTime = (s) => (s.length === 10 ? { date: s, dateTime: null } : { date: null, dateTime: `${s}:00`, timeZone: 'Europe/Tallinn' });

// Only the fields that are given, as Google names them.
function fieldsOf({ title, description, place, start, end, guests, canEdit }) {
  const given = {
    summary: title, description, location: place, start: start && googleTime(start), end: end && googleTime(end),
    attendees: guests === undefined ? undefined : [{ self: true }, ...Array.from({ length: guests }, (_, n) => ({ email: `guest${n + 1}@example.test` }))],
    locked: canEdit === undefined ? undefined : !canEdit,
  };
  return Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined));
}

const seriesOf = (id) => id.split('_')[0];
const uidOf = (series) => `${series}@pretend`;

/** What the pretend Google starts with: `{ '<calendar>/<id>': event }`. */
function googleEvents(events, calendars) {
  const schedule = calendars.find((c) => c.schedule)?.id;
  const own = calendars.find((c) => c.canEdit && !c.schedule)?.id;
  const out = {};
  for (const e of events) {
    const calendar = e.calendar === 'schedule' || (!e.calendar && e.block) ? schedule : e.calendar ?? own;
    if (!calendars.some((c) => c.id === calendar)) throw new Error(`the event ${e.id} is in no calendar of this test`);
    // Only a Pomodoro block is several events with numbers of their own. Copies have the very same label.
    const same = e.block ? events.filter((x) => x.block === e.block) : [];
    const pieces = same.some((x) => x.title === 'Break') ? same : [];
    const { start, end, ...rest } = fieldsOf(e);
    const event = {
      id: e.id, ...rest, start: clean(start), end: clean(end), ...(e.etag ? { etag: e.etag } : {}),
      ...(e.repeats ? { recurringEventId: seriesOf(e.id) } : {}),
      ...(e.block ? { extendedProperties: { private: { ingesture: '1', ingestureId: e.block + (pieces.length > 1 ? `/p${pieces.indexOf(e) + 1}` : '') } } } : {}),
    };
    out[`${calendar}/${e.id}`] = event;
    // Google keeps the series itself as one more event, which is never in a list of days.
    const series = `${calendar}/${seriesOf(e.id)}`;
    if (e.repeats && !out[series]) out[series] = { ...event, id: seriesOf(e.id), recurringEventId: undefined, iCalUID: uidOf(seriesOf(e.id)), recurrence: ['RRULE:FREQ=WEEKLY'] };
  }
  return out;
}
const clean = (time) => Object.fromEntries(Object.entries(time).filter(([, v]) => v !== null));

// ---------- the vault on GitHub ----------

// Git's id for a file's content, as GitHub reports it in `sha`.
const blobSha = (text) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex');

/** GitHub's contents API on `files`; the same way as `mockRepo` in changes.spec.mjs, and an old `sha` is refused. */
function answerContents(request, files, puts) {
  const path = decodeURIComponent(new URL(request.url()).pathname.slice(CONTENTS.length));
  const old = files[path];
  if (request.method() === 'PUT') {
    const body = request.postDataJSON();
    if (old !== undefined && !body.sha) return [422, { message: 'Invalid request. "sha" wasn\'t supplied.' }];
    if (old !== undefined && body.sha !== blobSha(old)) return [409, { message: `${path} does not match ${body.sha}` }];
    const text = Buffer.from(body.content, 'base64').toString('utf8');
    puts.push({ path, text });
    files[path] = text;
    return [201, { content: { path } }];
  }
  if (old !== undefined) return [200, { path, sha: blobSha(old), encoding: 'base64', content: Buffer.from(old, 'utf8').toString('base64') }];
  // A folder answers with its files; one with none does not exist (git keeps no empty folders).
  const inFolder = Object.keys(files).filter((f) => f.startsWith(`${path}/`) && !f.slice(path.length + 1).includes('/'));
  if (!inFolder.length) return [404, { message: 'Not Found' }];
  return [200, inFolder.map((f) => ({ name: f.split('/').pop(), path: f, type: 'file', sha: blobSha(files[f]) }))];
}

// ---------- the service ----------

/**
 * Call it before `page.goto`. It also signs the app in: to GitHub, and to the calendar unless
 * `signedIn` is false.
 *
 * `events`: `{ id, title, start, end }`, and what else matters of `calendar` (an id, or 'schedule'),
 * `description`, `place`, `block` ('<day>/<line id>'), `repeats`, `guests`, `canEdit`. An event with a
 * block is in Schedule, another one in his own calendar. Events with the same block are its pieces, in
 * their order. The days of one repeating event are named `<series>_<anything>`.
 * `calendars`: `{ id, title, color, canEdit, schedule }`. `files`: `{ path: text }` in the vault; it is
 * kept up to date, with what the app writes and what the service writes. `can`: what else the service says it
 * can do ('rest', 'done'); without it, it is an older one. `now`: its clock, for a test that lets the time pass.
 *
 * Gives:
 * - `sent`: the changes and undos that arrived, as the app sent them. `asked`: every request, `{ path, body }`.
 * - `events`: a Map by id of the events as they are now, in the shape the app gets them.
 * - `puts`: `{ path, text }` for each file the app wrote.
 * - `fail(kind)`: every answer is this refusal, until `fail(null)`. 'signedOut' ends the login too.
 * - `unreadable(calendar)`: Google does not give that calendar, until `unreadable(null)`.
 * - `offline(true)`: nothing gets through, to GitHub neither, until `offline(false)`.
 * - `delay(ms)`: answers come so much later (the change itself is done at once). `delay(0)` also lets
 *   go of those still held, so a test can hold an answer for as long as it needs.
 * - `await outside(id, fields)`: he changes the event in Google itself, or the planner does (`block`: its new
 *   label); `{ gone: true }` deletes it.
 */
export async function pretendService(page, { events = [], calendars = CALENDARS, files = {}, signedIn = true, can = [], now: clock = () => NOW } = {}) {
  const sent = [];
  const asked = [];
  const puts = [];
  const now = new Map();
  const keep = {};
  const held = new Set();
  let failing = null;
  let unread = null;
  let isOffline = false;
  let late = 0;

  const canWrite = (calendar) => !!calendars.find((c) => c.id === calendar)?.canEdit;
  const keyIn = (url) => {
    const m = new URL(url).pathname.match(/\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/);
    return m && { calendar: decodeURIComponent(m[1]), id: m[2] && decodeURIComponent(m[2]) };
  };

  const google = world({
    events: googleEvents(events, calendars),
    calendars: calendars.map((c) => ({ id: c.id, summary: c.title, backgroundColor: c.color, accessRole: c.canEdit ? 'owner' : 'reader' })),
    // Google's own no to what is not his to change. `outside` comes without a login and may do anything.
    fail: ({ url, method, headers }) => {
      if (method === 'GET' && unread && keyIn(url)?.calendar === unread) return 404;
      const at = method !== 'GET' && headers.authorization && keyIn(url);
      return at && (!canWrite(at.calendar) || google.event(at.id, at.calendar)?.locked) ? 403 : null;
    },
  });
  const env = { ...envWith(jwks), SCHEDULE_CALENDAR_ID: calendars.find((c) => c.schedule)?.id ?? SCHEDULE };

  function look() {
    now.clear();
    for (const [key, e] of google.google) {
      const calendar = key.slice(0, key.lastIndexOf('/'));
      if (e.status !== 'cancelled' && !e.recurrence) now.set(e.id, { ...shape(e, { calendar }), canEdit: canWrite(calendar) && !e.locked });
    }
  }
  look();

  const write = (method, at, body) => google.fetchFn(googleUrl(at), { method, ...(body ? { body: JSON.stringify(body) } : {}) });

  // The days of a series follow it. A day changed by itself carries the series' iCalUID from then on:
  // that is how the service finds out that the series no longer goes as one.
  async function follow(at, before) {
    const event = google.event(at.id, at.calendar);
    if (event?.recurringEventId && event.recurringEventId !== event.id) {
      google.google.set(`${at.calendar}/${at.id}`, { ...event, iCalUID: uidOf(event.recurringEventId) });
    }
    if (!event?.recurrence) return;
    const { summary = null, description = null, location = null } = event;
    const by = { start: minutesBetween(wall(before.start), wall(event.start)), end: minutesBetween(wall(before.end), wall(event.end)) };
    const days = [...google.google].filter(([k, e]) => k === `${at.calendar}/${e.id}` && e.recurringEventId === event.id && !e.iCalUID);
    await Promise.all(days.map(([, e]) => (event.status === 'cancelled'
      ? write('DELETE', { ...at, id: e.id })
      : write('PATCH', { ...at, id: e.id }, {
        status: 'confirmed', summary, description, location,
        start: googleTime(shift(wall(e.start), by.start)), end: googleTime(shift(wall(e.end), by.end)),
      }))));
  }

  // The service reads and commits the same files that the app sees on GitHub.
  async function vault(url, init) {
    for (const [path, text] of Object.entries(files)) {
      const day = path.match(/(\d{4}-\d{2}-\d{2})\.md$/)?.[1];
      if (day && dayPath(day) === path && google.day(day) !== text) google.putDay(day, text);
    }
    const had = google.commits.length;
    const res = await google.fetchFn(url, init);
    for (const { fileChanges } of google.commits.slice(had)) {
      for (const { path, contents } of fileChanges.additions) files[path] = Buffer.from(contents, 'base64').toString('utf8');
      for (const { path } of fileChanges.deletions) delete files[path];
    }
    return res;
  }

  async function fetchFn(url, init = {}) {
    if (new URL(url).hostname === 'api.github.com') return vault(url, init);
    const at = (init.method ?? 'GET') !== 'GET' && keyIn(url);
    const before = at?.id && google.event(at.id, at.calendar);
    const res = await google.fetchFn(url, init);
    if (at && res.ok) {
      if (at.id) await follow(at, before);
      look();
    }
    return res;
  }

  function refusal(path, body) {
    if (!failing || (OF_A_CHANGE.includes(failing) && !['change', 'undo'].includes(path))) return null;
    // The real one also says how the event is now.
    const event = now.get(body?.event);
    const is = failing === 'gone' && event ? { calendar: event.calendar, id: event.id, gone: true } : event;
    const { canEdit, ...known } = is ?? {};
    return { ok: false, kind: failing, ...(is && OF_A_CHANGE.includes(failing) && failing !== 'bad' ? { event: known, events: [known] } : {}) };
  }

  async function answer(path, body, authorization) {
    asked.push({ path, body });
    if (path === 'change' || path === 'undo') sent.push(body);
    const no = refusal(path, body);
    if (no) return [no.kind === 'signedOut' ? 401 : 409, no];
    const res = await handle(new Request(`${PROJECT}/functions/v1/ingesture-calendar/${path}`, {
      method: 'POST', headers: { Origin: APP, Authorization: authorization === `Bearer ${TOKEN}` ? `Bearer ${SIGNED}` : '' }, body: JSON.stringify(body),
    }), env, { fetchFn, keep, now: clock });
    const json = await res.json();
    return [res.status, path === 'read' && json.ok ? { ...json, can } : json];
  }

  const wait = (ms) => new Promise((done) => {
    held.add(done);
    setTimeout(done, ms).unref();
  });
  // An answer that was held may come after the test has ended; then nobody is there to take it.
  const say = (route, status, json) => route.fulfill({ status, contentType: 'application/json', headers: CORS, body: JSON.stringify(json) }).catch(() => {});

  await page.route('https://api.github.com/**', (route) => (isOffline ? route.abort('internetdisconnected') : say(route, ...answerContents(route.request(), files, puts))));
  await page.route(`${PROJECT}/**`, async (route) => {
    if (isOffline) return route.abort('internetdisconnected');
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers: CORS });
    if (pathname === '/auth/v1/token') {
      if (failing === 'signedOut' && searchParams.get('grant_type') === 'refresh_token') return say(route, 400, { error_code: 'refresh_token_not_found' });
      return say(route, 200, { access_token: TOKEN, refresh_token: LOGIN.refresh, expires_in: 3600, user: { email: ME } });
    }
    const ms = late;
    const [status, json] = await answer(pathname.split('/').pop(), request.postDataJSON(), await request.headerValue('authorization'));
    if (ms) await wait(ms);
    return say(route, status, json);
  });

  // Signed in once per tab, so that a login he ended stays ended after a reload.
  await page.addInitScript(([settings, login]) => {
    localStorage.setItem('ingesture.settings', JSON.stringify(settings));
    if (login && !sessionStorage.getItem('pretend.signedIn')) localStorage.setItem('ingesture.calendar', JSON.stringify(login));
    sessionStorage.setItem('pretend.signedIn', 'yes');
  }, [SETTINGS, signedIn ? LOGIN : null]);

  return {
    sent, asked, puts, events: now,
    fail(kind) { failing = kind; },
    unreadable(calendar) { unread = calendar; },
    offline(is) { isOffline = is; },
    delay(ms) {
      late = ms;
      if (!ms) { for (const letGo of held) letGo(); held.clear(); }
    },
    async outside(id, { gone, block, ...fields }) {
      const label = block ? { extendedProperties: { private: { ingesture: '1', ingestureId: block } } } : {};
      await fetchFn(googleUrl(now.get(id)), gone ? { method: 'DELETE' } : { method: 'PATCH', body: JSON.stringify({ ...fieldsOf(fields), ...label }) });
    },
  };
}
