// The month: its days as whole weeks, and what in it is not every week. Pure functions.
// A "month" is a string like 2026-12, a "day" one like 2026-12-23.

import { addDays } from './schedule.mjs';
import { isoWeek, weekDays } from './week.mjs';

const MORNING = '06:00';
const DUE = /\s*·\s*due (\d{4}-\d{2}-\d{2})\s*$/;

/** `2026-12`, 1 → `2027-01`. */
export function stepMonth(month, by) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + by, 1)).toISOString().slice(0, 7);
}

/** The days of all weeks that the month touches, Monday first. */
export function monthDays(month) {
  const next = `${stepMonth(month, 1)}-01`;
  const out = [];
  for (let monday = weekDays(isoWeek(`${month}-01`))[0]; monday < next; monday = addDays(monday, 7)) out.push(...weekDays(isoWeek(monday)));
  return out;
}

// An event stands once, on its first day. One that began before this month stands on the first, all
// day or until it ends: a party that only ended in the night belongs to the month it began in.
function eventNote({ title, start, end }, month) {
  const first = `${month}-01`;
  const day = start.slice(0, 10);
  const name = title.trim() || '(no title)';
  if (day < first) {
    if (end.slice(0, 10) > first) return { day: first, title: name, at: 'all day' };
    return end >= `${first}T${MORNING}` ? { day: first, title: name, at: `until ${end.slice(11)}` } : null;
  }
  return { day, title: name, at: start.slice(11) || 'all day' };
}

/** What an open goal still has to be ready for: its own deadline and its steps with a date. */
function deadlines({ name, status, deadline, milestones }) {
  if (status === 'done') return [];
  const steps = milestones.filter((m) => !m.done && DUE.test(m.text)).map((m) => ({ day: DUE.exec(m.text)[1], title: m.text.replace(DUE, ''), at: 'deadline' }));
  return deadline ? [...steps, { day: deadline, title: name, at: 'deadline' }] : steps;
}

/**
 * What to look for in a month: `{ day, title, at }`, `at` a time, `until <time>`, `all day` or `deadline`. Events that
 * repeat and the planner's own (with a `block`, or in the calendar `scheduleId`) are left out.
 * `events` as the calendar service gives them, or null when they are not known; `goals` as `parseGoal` does.
 */
export function notEveryWeek({ month, events, goals, scheduleId }) {
  const his = (events ?? []).filter((e) => !e.gone && !e.repeats && !e.block && !(scheduleId && e.calendar === scheduleId));
  const time = ({ at }) => (/^\d/.test(at) ? at : ''); // what has no time comes first in its day
  return [...goals.flatMap(deadlines), ...his.map((e) => eventNote(e, month))]
    .filter((n) => n?.day.startsWith(month))
    .sort((a, b) => a.day.localeCompare(b.day) || time(a).localeCompare(time(b)));
}
