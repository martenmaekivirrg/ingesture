// What a repair of the day asks of the calendar: the day as the app knows it (joinDay in lib/events.mjs)
// goes into replan(), and its answer comes back as events to change. Pure functions.
//
// What cannot be read for sure is never moved: it stands where it is, and the rest goes around it.

import { can } from './events.mjs';
import { replan, ownBreaks } from './replan.mjs';
import { addDays, isEvening, isNightAfter } from './schedule.mjs';

const MIDNIGHT = 24 * 60;
const DAY_STARTS = '05:00'; // as in replan(): what is earlier belongs to the night after the day before
const LESSON = { from: 45, to: 90, before: 17 * 60 }; // minutes long, and it starts before 17:00
const WAY_HOME = 30;
const OVERLAP = 15; // what the plan let start so many minutes before a block's end was to come after it
const STILL_NOW = 5; // a Done that reaches the calendar so many minutes later is still a Done of now
const TRAINING = ['gym', 'running-cardio', 'stretching'];
const AT_HOME = ['meal-prep', 'stretching'];
const FILLER = 'Extra reading';

const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const toClock = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const up = (m) => Math.ceil(m / 5) * 5;
const dayOf = (time) => time.slice(0, 10);
const utc = (time) => Date.parse(`${time}Z`);

/** The day's own clock: from five in the morning, or from when he is up if that is earlier, to the next morning. */
function clockOf(date, wake) {
  const first = wake && wake < DAY_STARTS ? wake : DAY_STARTS;
  const from = toMin(first);
  return {
    from,
    to: from + MIDNIGHT - 1,
    read: (t) => (toMin(t) < from ? toMin(t) + MIDNIGHT : toMin(t)),
    since: (time) => (utc(time) - utc(`${date}T00:00`)) / 60000,
    write: (t) => `${toMin(t) < from ? addDays(date, 1) : date}T${t}`,
  };
}

/** The minute of the day it is: null on a day to come, undefined when the day is over. */
function nowOn(clock, date, today, now) {
  if (date === today) return toMin(now) < clock.from ? null : toMin(now); // before five nothing of the day has begun
  if (date > today) return null;
  return date === addDays(today, -1) && toMin(now) < clock.from ? toMin(now) + MIDNIGHT : undefined;
}

// ---------- what an entry is ----------

const titleOf = (item) => item.text.replace(/^\d{2}:\d{2}\s*[–-]\s*\d{2}:\d{2}\s*/, '').trim();
const isFiller = (item) => item.routine === 'reading' && /^extra reading\b/i.test(titleOf(item));
const isPlanned = (item) => item.routine !== undefined || item.goal !== undefined;

/** What replan() has to know of a line besides its times. */
function facts(item) {
  const title = titleOf(item);
  const { routine } = item;
  const eats = routine === 'meal-prep';
  const reading = routine === 'reading' || /^(extra )?reading\b/i.test(title) || /^reading\b/i.test(item.goal ?? '');
  return {
    pr: item.pr, win: item.win, after: item.after, asked: item.asked,
    // A goal is work at the computer unless it is reading; a file may not say so.
    pc: item.pc || (item.goal !== undefined && !reading),
    meal: eats && (!/^meal[ -]prep\b/i.test(title) || /\beat\b/i.test(title)), // a batch to cook is no meal
    dinner: /^dinner\b/i.test(title),
    run: routine === 'running-cardio' && /\brun\b/i.test(title),
    training: TRAINING.includes(routine),
    atHome: AT_HOME.includes(routine),
    reading,
  };
}

/**
 * When the entry is, in minutes of the day, or null when it is not in it. `cut`: it goes on past the
 * day. `oneDay`: it has one date, which every line and every move needs.
 */
function timesOf(entry, clock, wake) {
  const { event, block, pieces } = entry;
  if (entry.allDay || !entry.start || !entry.end) return null;
  let s;
  let e;
  let oneDay = false;
  if (event) {
    const day = dayOf(event.start);
    // An entry's own times are cut at midnight. A Pomodoro block has no other for all its pieces.
    const [start, end] = pieces > 1 ? [`${day}T${entry.start}`, entry.end === '24:00' ? `${addDays(day, 1)}T00:00` : `${day}T${entry.end}`] : [event.start, event.end];
    [s, e] = [clock.since(start), clock.since(end)];
    oneDay = dayOf(end) === day || (pieces === 1 && end === `${addDays(day, 1)}T00:00`);
  } else {
    const night = block && isNightAfter(entry.start, wake, block) ? MIDNIGHT : 0;
    s = toMin(entry.start) + night;
    e = toMin(entry.end) + night;
    if (e < s) e += MIDNIGHT;
  }
  if (e < clock.from || (e === clock.from && s < e) || s > clock.to) return null;
  const cut = s < clock.from || e > clock.to;
  return { s: Math.max(s, clock.from), e: Math.min(e, clock.to), cut, oneDay };
}

const countOf = (list, keyOf) => {
  const out = new Map();
  for (const x of list) out.set(keyOf(x), (out.get(keyOf(x)) ?? 0) + 1);
  return out;
};

const isOn = (day) => ({ event }) => !!event && dayOf(event.start) === day;
const hasLabel = ({ event }, date) => !!event?.block?.startsWith(`${date}/`);

/** Of the next date's entries those that are this night: this day's own blocks, and what is not that day's own early start. */
const ofThisNight = (night, date, nextWake) => night.filter(isOn(addDays(date, 1)))
  .filter((x) => !x.allDay && isNightAfter(x.event.start.slice(11), hasLabel(x, date) ? undefined : nextWake, hasLabel(x, date) ? undefined : x.block))
  .map(({ block, ...x }) => x); // its line, if it has one, is in the other day's file

/** The entries of the day with their times and lines: `{ entry, item?, s, e, ... }[]`, in the order of the day. */
function readEntries(entries, lines, clock, date, wake) {
  const byId = new Map(lines.map((i) => [i.id, i]));
  const idOf = ({ block, event, copy }) => block?.id ?? (!copy && hasLabel({ event }, date) ? event.block.slice(date.length + 1) : undefined);
  const [events, ids] = [new Set(), new Set()];
  const out = [];
  for (const entry of entries) {
    const { event } = entry;
    const key = event && `${event.calendar} ${event.id}`;
    const at = events.has(key) ? null : timesOf(entry, clock, wake); // one over midnight can be in the lists of two days
    if (!at) continue;
    if (key) events.add(key);
    const id = idOf(entry);
    const item = ids.has(id) ? undefined : byId.get(id) ?? entry.block;
    if (item) ids.add(id);
    out.push({ entry, item, ...at });
  }
  return out.sort((a, b) => a.s - b.s || a.e - b.e);
}

/** Half an hour after the last lesson: on a weekday with at least two events as long as lessons, the last of those. */
function homeFrom(all, date) {
  const weekday = new Date(`${date}T12:00Z`).getUTCDay();
  const lessons = all.filter((x) => !x.item && !x.entry.event?.block && !x.cut && x.s < LESSON.before && x.e - x.s >= LESSON.from && x.e - x.s <= LESSON.to);
  if (weekday === 0 || weekday === 6 || lessons.length < 2) return null;
  return Math.max(...lessons.map((x) => x.e)) + WAY_HOME;
}

/**
 * The planned blocks that wait for `last`, the block he ends now: he was not free for them, so they have
 * not begun, even when their own time is over. They start at its planned end or later, or a little before
 * when the plan overlapped. An event in between ends the row: it had its own time, and so had what follows. One
 * that was over by the planned end came during the block, and says nothing of what was planned after it.
 */
function heldUp(all, last, plannedEnd) {
  const row = all.filter((x) => x !== last && x.s > last.s && x.s >= plannedEnd - OVERLAP
    && !['done', 'skipped'].includes(x.item?.state) && !x.entry.copy);
  const event = row.findIndex((x) => (!x.item || !isPlanned(x.item)) && x.e > plannedEnd);
  return new Set(event < 0 ? row : row.slice(0, event));
}

/**
 * Lines that are not placed and may get a place. `[-]` is his: he removed it, for a break or for any
 * reason, and then the same routine or goal is not planned again that day (all meals are one routine,
 * so of those only the same meal). `[>]` gave way; with `to:` it stands on another day, and with `left:yes`
 * he has left it out for this day.
 */
function waiting(lines, there, unique) {
  const removed = lines.filter((i) => i.state === 'skipped');
  const same = (a, b) => (a.goal !== undefined && a.goal === b.goal)
    || (a.routine !== undefined && a.routine === b.routine && (a.routine !== 'meal-prep' || titleOf(a) === titleOf(b)));
  return lines.filter((i) => i.state === 'unplaced' && !i.left && !i.unread && i.start && i.end && !there.has(i.id) && unique(i)
    && isPlanned(i) && !i.fixed && !isEvening(i) && !removed.some((r) => same(i, r)));
}

// ---------- to replan() ----------

/** The day as replan() takes it, with what is needed to read its answer; null for a day that is not repaired. */
function readDay({ date, today, now, parsed, entries, night = [], nextWake, next = null, ended = null, again = false, still = [], fill = true, schedule }) {
  if (!parsed) return null;
  const clock = clockOf(date, parsed.wake);
  const minute = nowOn(clock, date, today, now);
  if (minute === undefined) return null;
  const lines = parsed.items.filter((i) => i.section !== 'goals');
  const here = entries.filter((x) => !isOn(addDays(date, 1))(x));
  const all = readEntries([...here, ...ofThisNight(night, date, nextWake)], lines, clock, date, parsed.wake);
  // A file with `until:` says all there is to say: without `home:` it is a day without school.
  const guessed = parsed.until ? null : homeFrom(all, date);
  const home = parsed.home ? toMin(parsed.home) : guessed;
  const events = all.filter((x) => !x.item);
  const done = minute !== null && next ? clock.read(next) : null;

  const [perId, perLabel] = [countOf(lines, (i) => i.id), countOf(all, (x) => x.entry.event?.block)];
  const unique = (item) => (perId.get(item.id) ?? 1) === 1;
  const atSchool = ({ s, e }) => home !== null && events.some((x) => x.e <= s) && events.some((x) => x.s >= e && x.e <= home);

  function movable(x) {
    const { entry: { event }, item } = x;
    return item.state === 'open' && item.id !== ended && !still.includes(item.id) && isPlanned(item) && !item.fixed && !isEvening(item) && !!item.start && !!item.end && unique(item)
      && !!event?.id && !!event.etag && can(x.entry).move && !event.repeats && !!schedule && event.calendar === schedule
      && event.block === `${date}/${item.id}` && perLabel.get(event.block) === 1 // the service finds it by its label
      && x.oneDay && !x.cut
      && (minute === null || x.s > minute || waits.has(x))
      && !(facts(item).meal && atSchool(x));
  }

  /** The block he ends now: its real end, and the minutes it was planned for. */
  function endedAt({ item, s, e }) {
    const planned = item.len ?? (item.start && item.end ? (clock.read(item.end) - clock.read(item.start) + MIDNIGHT) % MIDNIGHT : e - s);
    // The entry can still have the planned end: Google, or the list that waits, does not know of the Done.
    return up(e) === up(done) ? { e, long: planned } : { e: done, long: item.len ?? e - s };
  }

  const last = done === null ? undefined : all.find((x) => x.item?.id === ended && x.s < done);
  const end = last && endedAt(last);
  const waits = last && minute <= up(done) + STILL_NOW ? heldUp(all, last, last.s + end.long) : new Set();

  function blockOf(x) {
    const { item, s } = x;
    const isEnded = x === last;
    // An event that stands here is in the day, whatever its line still says.
    const state = isEnded ? 'done' : ['moved', 'unplaced'].includes(item.state) ? 'open' : item.state;
    const { e, long } = isEnded ? end : { e: x.e, long: item.state === 'done' ? item.len ?? x.e - s : x.e - s };
    return { ...facts(item), id: item.id, title: x.entry.title, start: toClock(s), end: toClock(e), long: isEnded && again ? Math.min(long, e - s) : long, state, movable: !isEnded && movable(x) };
  }

  const standing = [...entries, ...night].filter((x) => hasLabel(x, date)).map((x) => x.event.block.slice(date.length + 1));
  const there = new Set([...all.filter((x) => x.item).map((x) => x.item.id), ...standing]);
  const unplaced = waiting(lines, there, unique);
  const input = {
    day: {
      now: minute === null ? null : toClock(minute), until: parsed.until, wake: parsed.wake, bar: parsed.lateNight === 'bar',
      home: home === null ? null : toClock(home), away: parsed.away ?? null,
    },
    blocks: [
      ...all.filter((x) => x.item).map(blockOf),
      ...unplaced.map((i) => ({ ...facts(i), id: i.id, title: titleOf(i), long: (clock.read(i.end) - clock.read(i.start) + MIDNIGHT) % MIDNIGHT, state: 'unplaced', movable: true })),
    ],
    busy: events.map(({ entry, s, e }) => ({ start: toClock(s), end: toClock(e), title: entry.title })),
    next: done === null ? null : next,
    ended: done === null ? null : ended,
    // Reading he has removed today is not offered again either.
    fill: fill && !lines.some((i) => i.state === 'skipped' && isFiller(i)),
  };
  return { clock, all, lines, input };
}

/**
 * What else changes after his move or his Done, for the calendar service; null when nothing does.
 * Called once for each day: a move to another day has two.
 *
 * date: the day; today, now: 'YYYY-MM-DD' and 'HH:MM', Tallinn's clock.
 * parsed: parseDay's, each line with the state that counts now (a tick may not be saved yet).
 * entries: joinDay's for `date` as they are after his change. night: joinDay's for the next date, all of
 *   them: some of what lies before five there is still this night. nextWake: `wake` of that day's file.
 * own: the id of the line he has just put on this day, or of an event of his own.
 * was: { start, end } | null, HH:MM, where the block he moved stood before on this day.
 * next: 'HH:MM', where the next block may start after a Done; ended: the id of the block it was for.
 * again: this repairs the day once more after that Done. When he was early nothing is pulled forward now:
 *   the first time did that. still: the ids of lines that stay where they are, as he has put them there since.
 * fill: whether gaps get reading. schedule: the id of the Schedule calendar; without it nothing can move.
 *
 * Gives { blocks: { event, etag, block, start, end }[], out: { event, etag, block }[],
 *   back: { block, title, start, end }[], fill: { title, start, end }[] }, times as '2026-12-24T18:00'.
 *   A `title` in `back` is the line's, with the count of a Pomodoro block: `Essay · 2×25`.
 */
export function restOf({ own = null, was = null, ...args }) {
  const read = readDay(args);
  if (!read) return null;
  const { clock, all, lines, input } = read;
  const { moved, placed, out, filled } = replan({ ...input, own, was });
  if (![moved, placed, out, filled].some((list) => list.length)) return null;
  const named = (id) => {
    const { event } = all.find((x) => x.item?.id === id).entry;
    return { event: event.id, etag: event.etag, block: `${args.date}/${id}` };
  };
  const times = ({ start, end }) => ({ start: clock.write(start), end: clock.write(end) });
  const other = lines.find(isFiller);
  return {
    blocks: moved.map((m) => ({ ...named(m.id), ...times(m) })),
    out: out.map(({ id }) => named(id)),
    back: placed.map((p) => ({ block: `${args.date}/${p.id}`, title: titleOf(lines.find((i) => i.id === p.id)), ...times(p) })),
    fill: filled.map((f) => ({ title: other ? titleOf(other) : FILLER, ...times(f) })),
  };
}

/** What his own move breaks, in words, from the same arguments as restOf(). An event of his own only lies on things. */
export function breaksOf({ own = null, ...args }) {
  const read = own === null ? null : readDay(args);
  if (!read) return [];
  const { all, input: { day, blocks, busy } } = read;
  const once = (list) => [...new Set(list)];
  if (blocks.some((b) => b.id === own)) return once(ownBreaks({ day, blocks, busy, own }));
  const his = all.find((x) => !x.item && x.entry.event?.id === own);
  if (!his) return [];
  const event = { id: own, title: his.entry.title, start: toClock(his.s), end: toClock(his.e), state: 'open', movable: false };
  const others = all.filter((x) => !x.item && x !== his).map(({ entry, s, e }) => ({ start: toClock(s), end: toClock(e), title: entry.title }));
  // The rules are the plan's: none of them holds for it, so the day has no limits here.
  return once(ownBreaks({ day: { until: '04:59', wake: day.wake }, blocks: [...blocks, event], busy: others, own }).filter((text) => text.startsWith('on top of')));
}
