// His Google Calendar's events on this phone, and the one way to change them. A month that was read
// once is there at once and without a connection; after that only what changed is asked for. A change
// shows the moment he makes it and goes out through the waiting list (lib/calendar-queue.mjs).

import { newId } from './lib/calendar-api.mjs';
import { tallinnParts } from './lib/capture.mjs';
import { applyWaiting, mergeRead } from './lib/events.mjs';
import { stepMonth } from './lib/month.mjs';
import { addDays, isNightAfter, todayTallinn } from './lib/schedule.mjs';
import { weekDays } from './lib/week.mjs';
import { hoursPerWeek, weeksByMonth } from './lib/year.mjs';

const SLOW_MS = 2000; // a change that takes longer says so
const CALENDARS = 'calendars'; // kept beside the months, under this id
const YEAR_KEY = 'ingesture.year.';
const RETRY_MS = 30000; // the service was busy, or a day file could not be saved
const LATE_MS = 5 * 60000; // a start that a Done gave out so long ago has passed without him
const WITH_REST = ['create', 'move', 'done', 'repair']; // the changes that other blocks may move for
const READY_MS = 8000; // so long a change waits for the day files its rest is worked out from
const WEEKS_AT_ONCE = 52; // the service reads at most 370 days in one go, and a year can have 53 weeks

const keyOf = (e) => `${e.calendar} ${e.id}`;
const daysOf = (month) => [`${month}-01`, addDays(`${stepMonth(month, 1)}-01`, -1)];

/** Whether something of the event is in these days, both included. The service counts the same way. */
function touches({ start, end }, [from, to]) {
  const day = start.slice(0, 10);
  return day <= to && (day >= from || end > (end.length === 10 ? from : `${from}T00:00`));
}

function monthsOf(from, to) {
  const out = [];
  for (let month = from.slice(0, 7); month <= to.slice(0, 7); month = stepMonth(month, 1)) out.push(month);
  return out;
}

const sameEvent = (a, b) => ['start', 'end', 'title', 'description', 'place'].every((k) => a[k] === b[k]);

/**
 * `list` with the events of one change as they were before it (`{ keys, events, made, rest }`). What moved with
 * it (`rest`: those keys) and is no longer as it made them (`made`) stays: Undo leaves that too.
 */
function restored(list, { keys, events, made, rest }) {
  const is = new Map(list.map((e) => [keyOf(e), e]));
  const isAsMade = (key) => (is.has(key) && made.has(key) ? sameEvent(is.get(key), made.get(key)) : is.has(key) === made.has(key));
  const back = new Set([...keys].filter((key) => !rest.has(key) || isAsMade(key)));
  return [...list.filter((e) => !back.has(keyOf(e))), ...events.filter((e) => back.has(keyOf(e)))];
}

/**
 * @param {{ login: object, calendar: object, waiting: object, months: object, onChange(): void,
 *   onAnswer(id: string, of?: string): void, now(): number, storage: object }} deps
 *   `login`, `calendar` and `waiting` as lib/calendar-login.mjs, -api.mjs and -queue.mjs make them.
 *   `months` is a store as in lib/queue.mjs: one item per month, and one with his calendars.
 *   `storage` is localStorage: the hours of the years.
 *   onChange runs whenever events(), stateOf(), refused() or signedIn may give something new.
 *   onAnswer runs when Google has done one of his changes, with its id, and for an undo that of the change it took back: the service corrects the day file after that.
 *   An error in one of them is only logged: what is drawn must not decide what is kept or sent.
 */
export function createCalendarStore({ login, calendar, waiting, months, onChange = () => {}, onAnswer = () => {}, now = () => Date.now(), storage = globalThis.localStorage }) {
  let kept = new Map();   // month → { id, events, sync, missing, createdAt }; `missing`: calendars never read there
  let calendars = [];
  let can = null;         // what the service can do beside single changes, null when it was not asked yet
  let repair = null;      // works out what else changes with a change, see useRepair()
  let getReady = null;    // and what has to be read before that
  let retry = null;       // the timer for what could not be finished
  let mine = [];          // his changes without an answer, in their order: { id, path, action, sent, refused, waits, slow, timer }
  let shown = null;       // the events with these changes, worked out once: { events, by, marks, rests }
  let opening = null;
  let life = 0;           // signing out ends one: what was asked in it is not kept any more
  let answers = 0;        // how many changes were answered: a read that began before one may be from before it
  let writing = Promise.resolve();
  let pumping = null;
  const wanted = new Set(); // months still to be read, the newest wish first
  const asked = new Set();  // months a view wanted since the app opened, in the same order
  const unlinked = new Map(); // event → { was, as }: its version from before a change whose answer did not name the new one, and how it should be now
  const failed = new Set();  // months whose last read did not go well
  const settled = new Set(); // ids of answered changes: the waiting list may still have named one when it was read
  const years = new Map();  // year → { day, hours, missing }: when it was read, the hours of each week, and the titles of calendars not in them
  const yearsAsked = new Map(); // year → the read that is on its way
  const before = new Map(); // a change's id → how its events were, so that undo shows at once
  const takenBack = new Set(); // ids of changes he undid
  const his = []; // his changes in their order, answered or not: { id, event }
  const repairs = new Map(); // a change's id → the id of the repair that the app sent after it
  const made = new Map(); // what his answered changes made of planned blocks, see marks()
  const doneRests = new Map(); // an answered change's id → the rest that was made with it, or null
  const unfiled = new Set(); // ids of changes whose day file is still to be saved

  const signedIn = () => !!login.who();
  // A login that ended by itself while changes wait still shows them: a block says what it waits for.
  const isShown = () => signedIn() || mine.length > 0;
  const scheduleId = () => calendars.find((c) => c.schedule)?.id;
  function tell(callback, ...what) {
    try { callback(...what); } catch (e) { console.error('calendar: a view failed', e); }
  }
  function changed() { shown = null; tell(onChange); }

  // ---------- on the phone ----------

  // A phone that keeps nothing has them until the app is closed.
  function save(item) {
    const of = life;
    writing = writing.then(() => (of === life ? months.update(item) : null)).catch(() => {});
  }
  function keep(month, events, sync, missing = kept.get(month)?.missing ?? []) {
    const item = { id: month, events, sync, missing, createdAt: now() };
    kept.set(month, item);
    save(item);
  }

  function open() {
    opening ??= (async () => {
      await writing; // signing in may just have emptied it
      const of = life;
      const list = await months.all().catch(() => []);
      if (of === life) {
        for (const item of list) {
          if (item.id === CALENDARS) { calendars = item.calendars; can = item.can ?? null; }
          else kept.set(item.id, item);
        }
      }
      await lookAtWaiting();
      changed();
    })();
    return opening;
  }

  /** Every event once: one over the end of a month stands under both. */
  const all = () => [...new Map([...kept.values()].flatMap((m) => m.events).map((e) => [keyOf(e), e])).values()];

  /** The events are `next` from now on. Gives those that differ: `{ keys, events, made }`, as they were and as they are. */
  function become(next) {
    const old = all();
    const [was, is] = [new Set(old), new Set(next)];
    const left = old.filter((e) => !is.has(e));
    const came = next.filter((e) => !was.has(e));
    const keys = new Set([...left, ...came].map(keyOf));
    for (const { id, events, sync } of [...kept.values()]) {
      const here = came.filter((e) => touches(e, daysOf(id)));
      const stay = events.filter((e) => !keys.has(keyOf(e)));
      if (here.length || stay.length < events.length) keep(id, [...stay, ...here], sync);
    }
    return { keys, events: left, made: new Map(came.map((e) => [keyOf(e), e])) };
  }

  // ---------- reading ----------

  /** False when there is no use in asking for the next month now: no connection, or no login. */
  async function readMonth(month) {
    const [of, at] = [life, answers];
    const days = daysOf(month);
    const had = kept.get(month) ?? { events: [], sync: {} };
    const answer = await calendar.read({ from: days[0], to: days[1], sync: had.sync });
    if (of !== life) return true; // he signed out meanwhile; what is wanted now was asked for after that
    if (!answer.ok || !answer.calendars) return false;
    // Changed by him meanwhile: this may say how it was before, and its token would hide that. The old
    // token still gives everything.
    if (at !== answers) { wanted.add(month); return true; }
    // Google may have done a change of his that has no answer yet, and somebody else another one after
    // it. When his answer comes, only the token from before this read still brings the later one.
    for (const item of mine) if (!item.tokens.has(month)) item.tokens.set(month, had.sync);
    calendars = answer.calendars;
    can = answer.can ?? [];
    save({ id: CALENDARS, calendars, can, createdAt: now() });
    const { events, sync } = mergeRead(had, answer);
    // One without a token was never read here. The next read asks for it whole, as it has none.
    keep(month, events, sync, answer.failed.filter((id) => !had.sync[id] && (had.missing?.includes(id) || !had.events.some((e) => e.calendar === id))));
    // What Google says of this month is newer than the copies under the months beside it.
    const read = new Set(events.map(keyOf));
    for (const other of [...kept.values()]) {
      if (other.id === month) continue;
      const old = other.events.filter((e) => !answer.failed.includes(e.calendar) && (read.has(keyOf(e)) || touches(e, days)));
      const here = events.filter((e) => !answer.failed.includes(e.calendar) && touches(e, daysOf(other.id)));
      if (!old.length && !here.length) continue;
      keep(other.id, [...other.events.filter((e) => !old.includes(e)), ...here], other.sync);
      // It left this month; where it went only its own month can say.
      if (old.some((e) => !read.has(keyOf(e)))) wanted.add(other.id);
    }
    await link(events);
    return true;
  }

  /** What his change of a whole series made of its days is known now: the waiting list learns it. */
  async function link(events) {
    const versions = [];
    for (const e of events) {
      const { was, as } = unlinked.get(keyOf(e)) ?? {};
      // Not as he made it: somebody else was there after him, and that stays a conflict.
      if (was && was !== e.etag && sameEvent(as, e)) versions.push({ calendar: e.calendar, id: e.id, was, etag: e.etag, schedule: e.calendar === scheduleId() });
      unlinked.delete(keyOf(e));
    }
    if (versions.length) await waiting.learn(versions).catch(() => {});
  }

  async function pump() {
    await null; // so that `pumping` is set before this ends
    let good = true;
    while (wanted.size && signedIn()) {
      const [month] = wanted;
      wanted.delete(month);
      const went = await readMonth(month).catch(() => false);
      if (went) failed.delete(month);
      else {
        for (const m of [month, ...wanted]) failed.add(m);
        wanted.clear();
        good = false;
      }
      changed();
    }
    pumping = null;
    return good && signedIn();
  }
  /** These come first now: the month on screen goes before the ones he only passed. */
  function putFirst(months, list) {
    const next = new Set([...list, ...months]);
    months.clear();
    for (const month of next) months.add(month);
  }
  /** Whether all of it was read. */
  function read(list) {
    putFirst(wanted, list);
    pumping ??= pump();
    return pumping;
  }

  // ---------- the year ----------

  function yearKept(year) {
    if (years.has(year)) return years.get(year);
    let is = null;
    try { is = JSON.parse(storage.getItem(YEAR_KEY + year)); } catch { /* nothing that can be read */ }
    return is?.hours ? is : null;
  }

  // By itself, not in the line of the months: a year takes long, and nothing has to wait for it.
  async function readYear(year) {
    const of = life;
    const weeks = weeksByMonth(year).flatMap((m) => m.weeks);
    const events = [];
    const missing = new Set();
    for (let n = 0; n < weeks.length; n += WEEKS_AT_ONCE) {
      const part = weeks.slice(n, n + WEEKS_AT_ONCE);
      const answer = await calendar.read({ from: weekDays(part[0])[0], to: weekDays(part.at(-1))[6] }).catch(() => ({ ok: false }));
      if (of !== life || !answer.ok || !answer.events) return;
      events.push(...answer.events); // one that is in both parts counts once: its hours are the same
      for (const id of answer.failed) missing.add(answer.calendars.find((c) => c.id === id)?.title || id);
    }
    const hours = Object.fromEntries(hoursPerWeek(events, year));
    // Not today's reading without all of his calendars: the next visit asks again, and the phone keeps
    // the last whole one.
    if (missing.size) { years.set(year, { day: null, hours, missing: [...missing] }); return; }
    const is = { day: todayTallinn(new Date(now())), hours };
    years.set(year, is);
    try { storage.setItem(YEAR_KEY + year, JSON.stringify(is)); } catch { /* full: known until the app is closed */ }
  }

  function forgetYears() {
    years.clear();
    yearsAsked.clear();
    try {
      const keys = Array.from({ length: storage.length }, (_, n) => storage.key(n));
      for (const key of keys) if (key.startsWith(YEAR_KEY)) storage.removeItem(key);
    } catch { /* nothing was kept */ }
  }

  // ---------- what else changes with a change ----------

  const canDo = (what) => !!can?.includes(what);
  /** The ids of what he takes back with an undo that waits. An undo that is taken back itself does not count. */
  function undone() {
    const ids = new Set();
    for (const { id, path, action } of [...mine].reverse()) if (path === 'undo' && !ids.has(id)) ids.add(action.of);
    return ids;
  }

  const isHis = ({ path, action }) => path === 'change' && !action.after;
  const eventOf = ({ id, action }) => action.event ?? id.replaceAll('-', '');
  /** The events that he changed himself after the change with this id. */
  function laterThan(id) {
    const taken = undone();
    return his.slice(his.findIndex((c) => c.id === id) + 1).filter((c) => !takenBack.has(c.id) && !taken.has(c.id)).map((c) => c.event);
  }

  function clockAt(ms) {
    const p = tallinnParts(new Date(ms));
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  }
  const isLate = (time) => time < clockAt(now() - LATE_MS);
  /** Where the next block may start: at `time`, and when that is too long ago at the next five minutes from now. */
  const startFrom = (time) => (isLate(time) ? clockAt(Math.ceil(now() / 300000) * 300000) : time);

  /** Puts into `marks` what this change makes of planned blocks. `events`: without it. */
  function markWith(marks, { id, path, action: { kind, event, start, ended, rest } }, events) {
    if (path !== 'change') return;
    const label = event && events.find((e) => e.id === event)?.block;
    if (label && kind !== 'edit') marks.delete(label);
    if (label && kind === 'done') marks.set(label, { state: 'done', by: id, ended: ended.slice(11) });
    if (label && kind === 'move') {
      const [day, to] = [label.split('/')[0], start.slice(0, 10)];
      if (to !== day && !(to === addDays(day, 1) && isNightAfter(start.slice(11)))) marks.set(label, { state: 'moved', by: id });
    }
    for (const b of [...rest?.blocks ?? [], ...rest?.back ?? []]) marks.delete(b.block);
    for (const o of rest?.out ?? []) marks.set(o.block, { state: 'unplaced', by: id });
  }
  /** What his answered changes made of planned blocks, without those that he takes back now. */
  const standing = (taken) => new Map([...made].filter(([, m]) => !taken.has(m.by)));

  /** The rest of the day for a change that has not gone out, or null. `events`, `marks`: without it. */
  function restOf(item, events, marks) {
    const { action } = item;
    if (!repair || !canDo('rest') || !WITH_REST.includes(action.kind)) return null;
    const withIt = applyWaiting(events, [{ ...item, action }], calendars);
    const during = (list) => (from, to) => (monthsOf(from, to).every((m) => kept.has(m)) ? list.filter((e) => touches(e, [from, to])) : null);
    let rest = null;
    const now = new Map(marks);
    markWith(now, item, events);
    const own = action.kind === 'repair' ? action.own : eventOf(item);
    const [was, is] = [events, withIt].map((list) => (own && list.find((e) => e.id === own)) || null);
    const blockOf = new Map(events.map((e) => [e.id, e.block]));
    const still = action.after ? [...new Set([...action.still ?? [], ...laterThan(action.after)].map((e) => blockOf.get(e)).filter(Boolean))] : [];
    const asked = action.next ? { ...action, next: startFrom(action.next) } : action;
    try { rest = repair(asked, { before: during(events), events: during(withIt), was, is, marks: now, schedule: scheduleId(), still }); } catch (e) { console.error('calendar: the rest of the day was not worked out', e); }
    if (!rest) return null;
    // A block that he changed himself after this one has its place: it must be there still when that goes out.
    const place = mine.findIndex((i) => i.id === item.id);
    const taken = undone();
    const later = new Set(mine.slice(place + 1).filter((i) => place >= 0 && i.path === 'change' && !taken.has(i.id)).map((i) => i.action.event));
    const blocks = new Set(events.filter((e) => later.has(e.id) && e.block).map((e) => e.block));
    const whole = { ...rest, out: (rest.out ?? []).filter((o) => !blocks.has(o.block)) };
    return ['blocks', 'out', 'back', 'fill'].some((k) => whole[k]?.length) ? whole : null;
  }

  /** The days that a change is about, as far as it says so itself. */
  const daysOfAction = ({ start, end, ended, days = [] }) => [...days, ...[start, end, ended].filter(Boolean).map((t) => t.slice(0, 10))];

  /** The final words of a change that goes out for the first time, or an answer when it need not go: see listen() of the waiting list. */
  async function lastWords({ id, path, action }) {
    // The version of this event is not known since he changed its whole series: read it first.
    const of = action.calendar === 'schedule' ? scheduleId() : action.calendar;
    if (unlinked.has(`${of} ${action.event}`)) await read(asked);
    if (path !== 'change' || !WITH_REST.includes(action.kind)) return undefined;
    const item = mine.find((i) => i.id === id);
    const needs = { done: 'done', repair: 'rest' }[action.kind]; // without this an older service does not know the change
    if (repair || needs) {
      const near = daysOfAction(action).flatMap((day) => monthsOf(addDays(day, -1), addDays(day, 1)));
      // The rest is for the day as it is now, not as it was when he made the change.
      if (can === null || action.after || item?.waits || near.some((m) => !kept.has(m))) {
        const good = await read([...new Set([...near, ...asked])]);
        if (!good && needs && (can === null || action.after)) return { ok: false, kind: signedIn() ? 'network' : 'signedOut', unsent: true };
      }
    }
    if (needs && !canDo(needs)) return { ok: false, kind: 'unable' };
    if (getReady && canDo('rest')) {
      const from = all().find((e) => e.id === (action.event ?? action.own))?.start.slice(0, 10);
      const days = [...new Set([from, ...daysOfAction(action)].filter(Boolean))];
      let timer;
      await Promise.race([
        getReady(days, { again: !!(action.after || item?.waits) }).catch(() => {}),
        new Promise((go) => { timer = setTimeout(go, READY_MS); }),
      ]);
      clearTimeout(timer);
    }
    let events = all();
    const taken = undone();
    const marks = standing(taken);
    for (const i of mine) {
      if (i.id === id) break;
      if (taken.has(i.id)) continue;
      markWith(marks, i, events);
      events = withChange(events, i);
    }
    const rest = taken.has(id) ? null : restOf(item ?? { id, path, action, refused: null }, events, marks);
    if (action.kind === 'repair' && !rest) return { ok: true, events: [], rest: 'none', dayFile: 'none' };
    const { next, still, ...own } = action; // these two are only for working it out
    const words = rest ? { ...own, rest } : own;
    if (item) { item.action = words; item.sent = true; }
    changed();
    return words;
  }

  /**
   * Nothing of this change is sent any more. The days are repaired once more, once, when only his own part was
   * made, and when a Done was answered so late that what it placed should have begun already.
   */
  function finished({ id, path, action }, answer) {
    unfiled.delete(id);
    if (path !== 'change' || action.kind === 'repair' || !action.rest || !answer.ok) return;
    if (takenBack.has(id) || undone().has(id) || repairs.has(id) || mine.some((i) => i.action.after === id)) return;
    const { blocks = [], out = [], back = [], fill = [] } = action.rest;
    const isPast = action.kind === 'done' && [...blocks, ...back, ...fill].some((b) => isLate(b.start));
    if (answer.rest !== 'left' && !isPast) return;
    const days = new Set([
      ...daysOfAction(action), ...(before.get(id)?.events ?? []).map((e) => e.start.slice(0, 10)),
      ...[...blocks, ...out, ...back].map((b) => b.block.split('/')[0]), ...fill.map((f) => f.start.slice(0, 10)),
    ]);
    // `own`: his event stays where he put it. `next`: he ended it, and what follows may start then.
    const about = { own: eventOf({ id, action }), after: id, still: laterThan(id), ...(action.kind === 'done' ? { next: action.ended } : {}) };
    const sent = add('change', { kind: 'repair', calendar: 'schedule', days: [...days].sort(), ...about, id: newId(), by: 'him' });
    repairs.set(id, sent.id);
  }

  /** The service was busy, or a day file is not saved yet: nothing else would send that again. */
  function tryLater() {
    if (retry || !signedIn() || !(unfiled.size || mine.some((i) => i.waits === 'busy'))) return;
    retry = setTimeout(() => {
      retry = null;
      // The app sends what waits when it is shown again, and when there is a connection again.
      if (!globalThis.document?.hidden && globalThis.navigator?.onLine !== false) flush();
    }, RETRY_MS);
    retry.unref?.(); // a test in Node may end before it
  }

  async function flush() {
    await open();
    const done = await waiting.flush().catch(() => []);
    if (done.answer) for (const i of mine) if (i.waits) i.waits = done.answer.kind;
    await lookAtWaiting();
    changed();
    tryLater();
  }

  // ---------- his changes ----------

  /** The events with one change of his, or without the one he took back. */
  function withChange(events, item) {
    if (item.path === 'change') return applyWaiting(events, [item], calendars);
    const was = before.get(item.action.of);
    return was ? restored(events, { ...was, events: was.events.map((e) => ({ ...e, waits: true })) }) : events;
  }

  /** The events with what has no answer yet, and which change each of them waits for. */
  function look() {
    if (shown) return shown;
    const taken = undone();
    const [by, marks, rests] = [new Map(), standing(taken), new Map()];
    let events = all();
    for (const item of mine) {
      if (taken.has(item.id)) continue;
      // Until it goes out, what moves with it is only what would move now.
      const rest = item.sent === false && item.path === 'change' ? restOf(item, events, marks) : null;
      const whole = rest ? { ...item, action: { ...item.action, rest } } : item;
      markWith(marks, whole, events);
      rests.set(item.id, whole.action.rest ?? null);
      const next = withChange(events, whole);
      const old = new Set(events);
      for (const e of next) if (!old.has(e)) by.set(keyOf(e), item);
      events = next;
    }
    // One that stands in the calendar has its place again, whoever gave it.
    const there = new Set(events.map((e) => e.block));
    for (const [label, m] of marks) if (m.state === 'unplaced' && there.has(label)) marks.delete(label);
    shown = { events, by, marks, rests };
    return shown;
  }

  /** A repair that is answered without events changed nothing. */
  const didNothing = ({ action }, events) => action.kind === 'repair' && events?.length === 0;

  /** The keys of what changed with a change, not by himself. `were`: what become() gave. */
  function keysOfRest({ id, action: { rest } }, { events, made }) {
    if (!rest) return new Set();
    const blocks = new Set([...rest.blocks ?? [], ...rest.out ?? [], ...rest.back ?? []].map((b) => b.block));
    const news = `${id.replaceAll('-', '')}r`; // so the service begins the ids of what it adds
    return new Set([...events, ...made.values()].filter((e) => blocks.has(e.block) || e.id.startsWith(news)).map(keyOf));
  }

  /** The events after this answer. `known`: it names each event as it stands in a day. */
  function after(item, { ok, events = [] }, known) {
    const old = all();
    if (known) {
      const had = new Map(old.map((e) => [keyOf(e), e]));
      const named = new Set(events.map(keyOf));
      // Only reading says whether an event is his to change. One he has just changed or made is.
      const now = events.filter((e) => !e.gone).map(({ was, schedule, ...e }) => ({ ...had.get(keyOf(e)), ...e, canEdit: had.get(keyOf(e))?.canEdit ?? true }));
      return [...old.filter((e) => !named.has(keyOf(e))), ...now];
    }
    if (!ok || didNothing(item, events)) return old;
    if (item.path === 'undo') return before.has(item.action.of) ? restored(old, before.get(item.action.of)) : old;
    return applyWaiting(old, [item], calendars).map((e) => {
      if (!e.waits) return e;
      const { waits, soon, ...rest } = e; // these two are only for showing what waits
      return rest;
    });
  }

  /**
   * An answer has come: the events are as it says, and the change is no longer one that waits. Gives a
   * promise when the answer did not name the new versions: they are read before the next change goes out.
   */
  function settle(item, answer) {
    clearTimeout(item.timer);
    const place = mine.indexOf(item);
    const older = place < 0 ? mine.filter((i) => i.waits) : mine.slice(0, place);
    mine = mine.filter((i) => i !== item);
    settled.add(item.id);
    answers += 1;
    const events = answer.events ?? [];
    const on = new Set(all().map(keyOf));
    // For all of a series Google answers with the series itself, which stands in no day. Then the days
    // are put as he asked, and read again.
    const strange = events.some((e) => !on.has(keyOf(e)) && (e.gone || e.repeats));
    const known = events.length > 0 && !strange;
    const next = after(item, answer, known);
    // What the answer to a later change said of an event is newer than what is known of this one.
    const { over } = item;
    const were = become(over ? [...next.filter((e) => !over.has(keyOf(e))), ...all().filter((e) => over.has(keyOf(e)))] : next);
    for (const i of older) i.over = new Set([...(i.over ?? []), ...were.keys, ...events.map(keyOf)]);
    const nothing = answer.ok && didNothing(item, answer.events);
    if (nothing) repairs.delete(item.action.after); // so there is nothing to take back
    else if (answer.ok) {
      const { rest, ...own } = item.action;
      const isWhole = answer.rest !== 'left';
      if (item.path === 'undo') for (const [label, m] of made) { if (m.by === item.action.of) made.delete(label); }
      markWith(made, isWhole ? item : { ...item, action: own }, [...were.events, ...all()]);
      doneRests.set(item.id, (isWhole && rest) || null);
      before.set(item.id, { ...were, rest: keysOfRest(item, were) });
      tell(onAnswer, item.id, item.action.of);
    }
    for (const [month, sync] of item.tokens ?? []) if (kept.has(month)) { keep(month, kept.get(month).events, sync); wanted.add(month); }
    // Something of the rest of the day is no longer as it is known here.
    if (answer.ok && answer.rest === 'left') for (const month of asked) wanted.add(month);
    if (strange || (answer.ok && !known && !nothing)) {
      const is = new Map(all().map((e) => [keyOf(e), e]));
      for (const e of were.events) {
        const [was, as] = [unlinked.get(keyOf(e))?.was ?? e.etag, is.get(keyOf(e))];
        if (was && as) unlinked.set(keyOf(e), { was, as });
      }
      return read(asked);
    }
    if (wanted.size) read([]);
    return undefined;
  }

  // Each answer as it comes, also of a change that waited, or that another window made.
  waiting.listen((item, answer) => {
    if (item.path === 'task' || settled.has(item.id)) return undefined;
    if (answer.dayFile === 'failed') unfiled.add(item.id);
    const own = mine.find((i) => i.id === item.id);
    if (own) own.action = item.action; // as it was sent
    const reading = settle(own ?? item, answer);
    changed();
    return reading;
  }, lastWords, finished);

  // What the waiting list says of changes whose answer did not come here: another window sent them, or
  // the app was closed meanwhile.
  async function lookAtWaiting() {
    const list = await waiting.list().catch(() => null);
    if (!list) return;
    for (const item of mine.filter((i) => i.waits)) {
      const is = list.find((i) => i.id === item.id);
      if (!is) settle(item, { ok: true });
      else if (is.refused) settle(item, is.refused);
      else { item.action = is.action; item.sent = is.sent; }
    }
    const have = new Set(mine.map((i) => i.id));
    const found = list.filter((i) => i.path !== 'task' && !i.refused && !have.has(i.id) && !settled.has(i.id));
    his.unshift(...found.filter(isHis).map((i) => ({ id: i.id, event: eventOf(i) })));
    mine = [...found.map((i) => ({ ...i, tokens: new Map(), waits: signedIn() ? 'network' : 'signedOut' })), ...mine];
  }

  async function send(item) {
    // The waiting list keeps it before anything else happens, and gives it its version when it goes out.
    const answer = await waiting[item.path](item.action).catch(() => ({ ok: false, kind: 'network' }));
    if (!settled.has(item.id)) {
      if (answer.waiting) {
        clearTimeout(item.timer);
        item.waits = answer.kind;
        for (const i of mine) if (i.waits) i.waits = answer.kind;
      } else settle(item, answer);
    }
    if (mine.some((i) => i.waits)) await lookAtWaiting();
    changed();
    tryLater();
    return answer;
  }

  function add(path, action) {
    const item = { id: action.id, path, action, sent: false, refused: null, waits: null, slow: false, tokens: new Map() };
    item.timer = setTimeout(() => { item.slow = true; changed(); }, SLOW_MS);
    mine.push(item);
    if (isHis(item)) his.push({ id: item.id, event: eventOf(item) });
    const done = send(item); // on its way to the phone's list before anything is drawn
    changed();
    return { id: action.id, done };
  }

  return {
    get signedIn() { return signedIn(); },
    /** The address he is signed in with, or null. */
    get email() { return login.who(); },
    /** His calendars, as the service lists them; also without a connection. */
    get calendars() { return calendars; },

    /**
     * The events in these days, both included, with his unanswered changes (those have `waits: true`).
     * Null when signed out, or when a month of them was never read. A login that ended by itself while
     * changes wait still gives them: the block has to say what it waits for.
     */
    events(from, to) {
      if (!isShown() || !monthsOf(from, to).every((m) => kept.has(m))) return null;
      return look().events.filter((e) => touches(e, [from, to]));
    },

    /** Why events() is null for these days while he is signed in: 'reading', or 'failed' when that did not go well; '' when it is not. */
    unread(from, to) {
      const list = signedIn() ? monthsOf(from, to).filter((m) => !kept.has(m)) : [];
      return list.some((m) => failed.has(m)) ? 'failed' : list.length ? 'reading' : '';
    },

    /** The titles of calendars whose events are not in events() because they could not be read for these days. */
    missing(from, to) {
      if (!isShown()) return [];
      const ids = new Set(monthsOf(from, to).flatMap((m) => kept.get(m)?.missing ?? []));
      return calendars.filter((c) => ids.has(c.id)).map((c) => c.title || c.id);
    },

    /** From the phone first, then what changed since. onChange runs after each. Gives whether it could be read. */
    async load(from, to) {
      const list = monthsOf(from, to);
      putFirst(asked, list);
      await open();
      return signedIn() && read(list);
    },

    /**
     * The hours of events in each week of the year, `Map<'2026-W50', number>`. Read once a day, so his
     * changes of today may be missing. Without a connection the last ones; null when there are none, or
     * when signed out. When a calendar could not be read, yearMissing() names it, and the next call asks again.
     */
    async year(year) {
      if (!signedIn()) return null;
      const of = life;
      if (yearKept(year)?.day !== todayTallinn(new Date(now()))) {
        if (!yearsAsked.has(year)) yearsAsked.set(year, readYear(year));
        const reading = yearsAsked.get(year);
        await reading;
        if (yearsAsked.get(year) === reading) yearsAsked.delete(year);
      }
      const is = of === life ? yearKept(year) : null;
      return is && new Map(Object.entries(is.hours));
    },
    /** The titles of calendars whose hours are not in what year() gave last for this year. */
    yearMissing: (year) => (signedIn() ? years.get(year)?.missing ?? [] : []),

    /** One change, as calendar/README.md has them, without `id` and `by`. `done` never rejects. */
    change: (action) => add('change', { ...action, id: newId(), by: 'him' }),
    /** Takes back the change with this id, and first the repair that the app sent after it. */
    async undo(id) {
      takenBack.add(id);
      const after = repairs.get(id) ?? mine.find((i) => i.path === 'change' && i.action.after === id)?.id;
      if (after) add('undo', { id: newId(), of: after, after: id });
      const answer = await add('undo', { id: newId(), of: id }).done;
      if (!answer.ok && !answer.waiting) takenBack.delete(id);
      return answer;
    },

    /**
     * Whether the service can do this: 'rest' (other blocks change with a change, and a repair) or 'done'
     * (he is done with a block). False too as long as it is not known.
     */
    can: canDo,
    /**
     * `work(action, { before, events, was, is, marks, schedule, still })` works out what else changes with a change: a `rest` as
     * calendar/README.md has it, or null. `before(from, to)` and `events(from, to)` are the events without
     * and with this change, but without his later ones; null as events() of the store. `schedule` is the id of the Schedule calendar.
     * Asked each time the day is drawn while a change waits, and a last time just before it goes out: so it
     * is quick, gives the same for the same day and minute, and calls nothing of this store. A repair the app sends
     * by itself after a change has `after` (the change), `own` (the id of his event, which stays) and `days`. After a
     * Done `own` is what he ended, and `next` ('YYYY-MM-DDTHH:MM') is where the next block may start. `still`: the
     * blocks ('<day>/<line id>') that he changed since, which stay too. `was`, `is`: his event without and with this
     * change, or null. `marks`: as marks() below, with this change.
     * `ready(days, { again })` reads what `work` needs of these days before a change goes out; `again`: also what is known.
     */
    useRepair(work, ready = null) { repair = work; getReady = ready; changed(); },
    /** What else changes with this change of his (a `rest`), as far as it is known now, or null. */
    restOf: (id) => (doneRests.has(id) ? doneRests.get(id) : look().rests.get(id) ?? null),
    /** The same for a change that he has not made. */
    preview: (action) => restOf({ id: 'preview', path: 'change', action, refused: null }, look().events, look().marks),
    /**
     * What his changes made of planned blocks, which their day files may not say yet: a Map of '<day>/<line id>' to
     * `{ state, ended }`: 'done' (he ended it at `ended`), 'unplaced' (another change left no room) or 'moved' to another day.
     */
    marks: () => look().marks,
    /** The day file says it now, or he has said something newer: what his answered change made of this block no longer counts. */
    filed(label) { if (made.delete(label)) shown = null; },

    /** Sends what waits. */
    flush,

    /** What was refused after he had gone on, until he has seen it: items of the waiting list. */
    refused: async () => (await waiting.list().catch(() => [])).filter((i) => i.refused),
    /** He has seen it, or no longer wants it. */
    async forget(id) {
      settled.add(id);
      mine = mine.filter((i) => i.id !== id);
      await waiting.forget(id).catch(() => {});
      changed();
    },

    /** Why an event of events() is not yet as shown: 'saving' (after two seconds), 'waiting' for a connection, 'unanswered' by the service, 'signedOut', or ''. */
    stateOf(event) {
      const item = look().by.get(keyOf(event));
      if (!item) return '';
      if (item.waits) return { network: 'waiting', signedOut: 'signedOut', busy: 'saving' }[item.waits] ?? 'unanswered';
      return item.slow ? 'saving' : '';
    },

    /** He signs out, or in again: no event stays on the phone. What waits does, and goes out when he is signed in. */
    async clear() {
      life += 1;
      kept = new Map();
      calendars = [];
      can = null;
      for (const memory of [wanted, asked, failed, before, unlinked, repairs, made, doneRests]) memory.clear();
      forgetYears();
      writing = writing.then(async () => { for (const { id } of await months.all()) await months.remove(id); }).catch(() => {});
      changed();
      await writing;
    },
  };
}
