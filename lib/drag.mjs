// From a finger's place in the day's list to a time, and back. Pure functions.
// While a block is held, the list shows the other blocks as rows, with the free time between them
// opened to 12 px for each quarter hour. A segment is one such piece of the list. The held block is
// not in it: leave it out of `entries`.
// An entry is { id, start, end, state, allDay }, times HH:MM on Tallinn's clock, an end up to 24:00.

import { tallinnIso } from './capture.mjs';
import { clock, minutes } from './day.mjs';

const STEP = 15;
export const QUARTER_PX = 12;
export const FIRST = 7 * 60; // the list begins here, or at the first block when that is earlier
export const LAST = 23 * 60 + 45; // the latest end a drag can give

const within = (low, m, high) => Math.max(low, Math.min(high, m));
const snap = (m) => Math.round(m / STEP) * STEP;

// What takes up time in the day. A skipped block does not: its time is free.
const timed = (entries) => entries.filter((e) => e.start && !e.allDay && e.state !== 'skipped');

/**
 * The list from top to bottom: `{ from, to, high, id }`, `id` null for free time. `heights` holds the
 * height of each block's row in px; one missing there is 0 px high, so its times cannot be pointed at.
 * A block that begins under an earlier one gets the time that is
 * left of it, which can be none; its row still takes its place.
 */
export function segments(entries, heights) {
  const list = timed(entries).sort((a, b) => a.start.localeCompare(b.start));
  let at = Math.min(FIRST, ...list.map((e) => minutes(e.start)));
  const out = [];
  const free = (to) => {
    if (to > at) out.push({ from: at, to, high: ((to - at) / STEP) * QUARTER_PX, id: null });
    at = Math.max(at, to);
  };
  for (const e of list) {
    free(minutes(e.start));
    const to = Math.max(at, minutes(e.end));
    out.push({ from: at, to, high: Math.max(0, heights.get(e.id) ?? 0), id: e.id });
    at = to;
  }
  free(LAST);
  return out;
}

/** The time at `y` px from the top of the list, in whole minutes; above and below it the first and last. */
export function timeAt(list, y) {
  let top = 0;
  for (const { from, to, high } of list) {
    if (y < top + high) return Math.round(from + (Math.max(0, y - top) / high) * (to - from));
    top += high;
  }
  return list.at(-1).to;
}

/** How far from the top of the list a time stands, in px. */
export function yOf(list, time) {
  let top = 0;
  for (const { from, to, high } of list) {
    if (time <= to) return top + (to > from ? Math.max(0, (time - from) / (to - from)) * high : 0);
    top += high;
  }
  return top;
}

// An event that already ends later than a drag can reach keeps its end as the limit.
const limit = (entry) => Math.max(LAST, minutes(entry.end));

// ---------- the night in March ----------
// `gap` is where the missing hour begins, in minutes, or null on every other day.

const HOURS = Array.from({ length: 24 }, (_, h) => h * 60);
const gapOf = (day) => (day && HOURS.find((m) => !isHour(day, clock(m)))) ?? null;

/** Minutes that have really passed since midnight at a time on the clock, and back. */
const passed = (m, gap) => (gap === null ? m : m - within(0, m - gap, 60));
const onClock = (m, gap) => (gap === null || m < gap ? m : m + 60);

// A time in the missing hour becomes the last quarter before it, or the first after it.
const outside = (m, gap, before) => (gap === null || m < gap || m >= gap + 60 ? m : before ? gap - STEP : gap + 60);

/**
 * The block with its start at `time` (minutes), on the clock's quarters and lasting as long as before.
 * With `after` (it goes on past midnight) only the start counts: the end stays 24:00, and the caller
 * knows the real length. With `before` (it began the day before) it cannot be moved here.
 * `day` is needed for the missing hour in March: going earlier than `from` leads over it to the time
 * before it, going later to the time after it. For steps in a row, `from` is the start after the last one.
 */
export function moveTo(entry, time, day, from = minutes(entry.start)) {
  if (entry.before) return { start: entry.start, end: entry.end };
  const gap = gapOf(day);
  const long = passed(minutes(entry.end), gap) - passed(minutes(entry.start), gap);
  const latest = entry.after ? LAST : Math.floor(onClock(passed(limit(entry), gap) - long, gap) / STEP) * STEP;
  const start = outside(within(0, snap(time), latest), gap, time < from);
  return { start: clock(start), end: entry.after ? '24:00' : clock(onClock(passed(start, gap) + long, gap)) };
}

/** The block with its end at `time` (minutes), on the clock's quarters and at least one long; `from` as in `moveTo`, for the end. */
export function resizeTo(entry, time, day, from = minutes(entry.end)) {
  const gap = gapOf(day);
  const shortest = Math.ceil((minutes(entry.start) + STEP) / STEP) * STEP;
  const end = Math.min(limit(entry), Math.max(shortest, snap(time)));
  return { start: entry.start, end: clock(outside(end, gap, time < from && gap - STEP >= shortest)) };
}

/** The blocks that `{ start, end }` lies on, without the block `id` itself. */
export const lying = (entries, id, { start, end }) => timed(entries).filter((e) => e.id !== id && e.start < end && e.end > start);

/** Whether that time exists in Tallinn on that day: one hour of one night in March does not. */
export function isHour(day, time) {
  const wall = Date.parse(`${day}T${time}:00Z`);
  const shownAt = (instant) => Date.parse(`${tallinnIso(new Date(instant)).slice(0, 19)}Z`);
  // The moment is found with the clock's distance from UTC a day before and a day after.
  return [wall - 864e5, wall + 864e5].some((near) => {
    const offset = shownAt(near) - near;
    return shownAt(wall - offset) === wall;
  });
}
