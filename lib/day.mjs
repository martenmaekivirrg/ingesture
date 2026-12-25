// What the day view says and offers, from the day's entries. Pure functions.
// An entry is { id, title, start, end, state, goal?, allDay? } in the order of the day;
// `until`: the time it really ends, when that is after midnight and `end` is 24:00.
// `state` is what counts now: open, done, skipped, moved or unplaced. Times are HH:MM.

import { addDays } from './schedule.mjs';

export const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
export const clock = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const LATE = '21:30'; // from here on the evening looks back

/** 90 → `1 h 30 min` */
export function duration(min) {
  const h = Math.floor(min / 60);
  return [h && `${h} h`, min % 60 && `${min % 60} min`].filter(Boolean).join(' ') || '0 min';
}

/** The title without what stands in brackets at its end. */
export const shortTitle = (title) => title.replace(/(\S)\s*\([^)]*\)$/, '$1');

/** What stands in those brackets, unless it only says when the block ends. */
export const titleDetail = (title) => { const inside = /\S\s*\(([^)]*)\)$/.exec(title)?.[1] ?? ''; return /^until \d\d:\d\d$/.test(inside) ? '' : inside; };

/** What ends after midnight is cut there: in the plan its title knows better, and `until` for an event. */
export const endOf = (entry) => /\(until (\d\d:\d\d)\)/.exec(entry.title)?.[1] ?? entry.until ?? entry.end;

const isNext = (now) => (e) => e.state === 'open' && e.start && e.end > now;

/** What is now or next: `big` is the time that comes, the start before a block and the end during it. */
export function headline(entries, now) {
  const n = entries.find(isNext(now));
  if (!n) return { lead: 'Free now', big: '', title: 'Nothing more today', sub: '', id: null };
  const end = endOf(n);
  const title = shortTitle(n.title);
  if (n.start > now) return { lead: 'Free now, next is', big: n.start, title, sub: `in ${duration(minutes(n.start) - minutes(now))}, until ${end}`, id: n.id };
  const left = (minutes(end) - minutes(now) + 24 * 60) % (24 * 60);
  return { lead: 'Now, until', big: end, title, sub: `since ${n.start}, ${duration(left)} left`, id: n.id };
}

/** Time to look back: late, or in the evening with nothing left to do. */
export const isOver = (entries, now) => now >= LATE || (now >= '18:00' && !entries.some(isNext(now)));

/** Free gaps of 30 minutes or more from `now` on, between what is still in the day. */
export function gaps(entries, now) {
  const out = [];
  let from = now;
  for (const e of entries) {
    if (!e.start || e.end <= now || e.state === 'skipped') continue;
    const min = minutes(e.start) - minutes(from);
    if (min >= 30) out.push({ start: from, end: e.start, min });
    if (e.end > from) from = e.end;
  }
  return out;
}

/** Quarter hours later today where `entry` fits without touching anything else; its own time only when it is `out` of the day. */
export function freeTimes(entries, entry, now) {
  const long = minutes(entry.end) - minutes(entry.start);
  const others = entries.filter((e) => e.id !== entry.id && e.start && e.state !== 'skipped');
  const out = [];
  for (let m = Math.ceil((minutes(now) + 1) / 15) * 15; m <= 23 * 60 && m + long < 24 * 60; m += 15) {
    if (clock(m) === entry.start && !entry.out) continue;
    if (others.every((e) => m + long <= minutes(e.start) || m >= minutes(e.end))) out.push(clock(m));
  }
  return out;
}

/** The time so many minutes after this one, past midnight too; '' when there is none. */
export const later = (time, long) => (time ? clock((minutes(time) + long) % 1440) : '');

/** Where a new event of an hour is offered: the next free quarter hour, or just the next one late in the evening. */
export function nextFree(entries, now) {
  return freeTimes(entries, { start: '00:00', end: '01:00', out: true }, now)[0]
    ?? clock(Math.min(Math.ceil((minutes(now) + 1) / 15) * 15, 23 * 60 + 45));
}

/** The start and end of a new event. An end that only `follows` the start may be after midnight; one he chose, at midnight at the latest. */
export function eventTimes(day, { start, end, follows }) {
  const next = end === '00:00' || (follows && end < start);
  return { start: `${day}T${start}`, end: `${next ? addDays(day, 1) : day}T${end}` };
}

const DUE = /\s*·\s*due (\d{4})-(\d{2})-(\d{2})\s*$/;

const blockOfGoal = (entries, g) => entries.find((e) => e.goal && e.goal === g.goal && e.state === 'open' && e.start);
const byDate = (due) => (due ? `by ${Number(due[3])}.${Number(due[2])}` : '');

// The planner's own order, `ids` of blocks or goal steps (## Matters). What is over or off the day is left out.
function named(goalItems, entries, ids) {
  return ids.flatMap((id) => {
    const block = entries.find((e) => e.id === id);
    if (block) return ['open', 'unplaced'].includes(block.state) ? [{ id, text: shortTitle(block.title), when: (block.state === 'open' && block.start) || '' }] : [];
    const g = goalItems.find((x) => x.id === id);
    if (!g || g.state !== 'open') return [];
    return [{ id, text: g.text.replace(DUE, ''), when: blockOfGoal(entries, g)?.start ?? byDate(DUE.exec(g.text)) }];
  }).slice(0, 3);
}

/** With `ids`, those. Else at most three goal steps, the ones due first: `when` is the time of that goal's block today, or the date. */
export function matters(goalItems, entries, ids = []) {
  if (ids.length) return named(goalItems, entries, ids);
  return goalItems.map((g) => ({ g, due: DUE.exec(g.text) }))
    .filter(({ g, due }) => due && g.state === 'open')
    .sort((a, b) => a.due.slice(1).join('').localeCompare(b.due.slice(1).join('')))
    .slice(0, 3)
    .map(({ g, due }) => {
      return { id: g.id, text: g.text.replace(DUE, ''), when: blockOfGoal(entries, g)?.start ?? byDate(due) };
    });
}
