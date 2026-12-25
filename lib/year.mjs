// The year: how busy each of its weeks is. Pure functions. A "week" is an ISO week like 2026-W50,
// and it belongs to the year and the month of its Thursday.

import { isoWeek, weekDays } from './week.mjs';

const HOUR = 3600000;
const WEEK = 7 * 24 * HOUR;
const NARROW = 12; // percent: an empty week is still a bone

const weeksOf = (year) => {
  const last = Number(isoWeek(`${year}-12-28`).slice(6)); // 28 December is always in the last week
  return Array.from({ length: last }, (_, i) => `${year}-W${String(i + 1).padStart(2, '0')}`);
};

/** The twelve months with their weeks: `{ month: '2026-12', weeks: ['2026-W49', …] }`. */
export function weeksByMonth(year) {
  const weeks = weeksOf(year);
  return Array.from({ length: 12 }, (_, i) => {
    const month = `${year}-${String(i + 1).padStart(2, '0')}`;
    return { month, weeks: weeks.filter((w) => weekDays(w)[3].startsWith(month)) };
  });
}

/**
 * The hours of events in each week of the year, empty weeks too. Whole days count nothing and hours
 * that overlap count once. The breaks of a Pomodoro block are events of their own, so they count.
 */
export function hoursPerWeek(events, year) {
  // Times are Tallinn's clock, so they are compared as they stand, without a time zone.
  const spans = events.filter((e) => !e.gone && e.start.length > 10)
    .map((e) => [Date.parse(`${e.start}Z`), Date.parse(`${e.end}Z`)])
    .sort((a, b) => a[0] - b[0]);
  const busy = [];
  for (const [from, to] of spans) {
    const last = busy.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else busy.push([from, to]);
  }
  return new Map(weeksOf(year).map((week) => {
    const monday = Date.parse(`${weekDays(week)[0]}T00:00Z`);
    const inside = busy.map(([from, to]) => Math.max(0, Math.min(to, monday + WEEK) - Math.max(from, monday)));
    return [week, inside.reduce((sum, ms) => sum + ms, 0) / HOUR];
  }));
}

/** How wide a week's bone is, 12 to 100 percent; `most` is the hours of the busiest week. */
export function wide(hours, most) {
  const part = most > 0 ? Math.min(1, hours / most) : 0;
  return Math.round(NARROW + part * (100 - NARROW));
}
