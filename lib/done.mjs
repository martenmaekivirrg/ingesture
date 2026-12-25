// What the one Done button in the header names, and what the calendar is told with it. Pure functions.
// An entry is one of the day as the app draws it (readDay in schedule-tab.mjs): `mark` is what he or the
// planner said of it, and a block that is only over by the clock has the mark 'open'. Times are HH:MM.

import { tallinnIso } from './capture.mjs';
import { clock, minutes } from './day.mjs';

const FREE = 30; // with more free time than this before a block, the time since the last Done says nothing of it
const isPlanned = (e) => e.kind !== 'event' && !e.copy && !e.draft && !e.allDay && !!e.start && ['open', 'done'].includes(e.mark);

/**
 * The block that Done ends now, or null: the earliest one that has begun and has no Done. It stays until the planned
 * end of the block after it has passed as well. What came before a block that has its Done is long over.
 */
export function toEnd(entries, now) {
  const blocks = entries.filter(isPlanned);
  const from = blocks.findLastIndex((e) => e.mark === 'done' && e.start < now) + 1; // one ticked ahead says nothing
  return blocks.slice(from).find((e, i, list) => e.start < now && !(list[i + 1]?.end <= now)) ?? null;
}

/** When he got to this block: the time of the Done before it, or null when anything else came between. */
export function beganOf(entries, entry) {
  const before = entries.slice(0, entries.findIndex((e) => e.id === entry.id)).filter((e) => !e.allDay && e.start && e.state !== 'skipped');
  const last = before.at(-1);
  const at = last && isPlanned(last) && last.mark === 'done' && last.item?.ended;
  if (!at || minutes(entry.start) - minutes(at) > FREE) return null;
  return before.some((e) => e !== last && e.end > at) ? null : at; // an event that lay over it
}

const TICKED = 45 * 60000; // a set so lately: he is still at it
const MORE = 30;
const LONGEST = 180;
const LAST = 23 * 60 + 55;

/**
 * The new end, HH:MM, of a workout that has run out its time while he is still ticking sets, or null.
 * entry: its block; draft: the logger's (block-sheet.mjs), with `undone` when he took this back; now: in ms.
 */
export function stillGoing({ entry, draft, now, today }) {
  if (entry.day !== today || !draft || draft.finished || draft.undone) return null;
  const ticked = Math.max(0, ...Object.values(draft.sets ?? {}).flat().filter((s) => s.done).map((s) => s.at ?? 0));
  const time = tallinnIso(new Date(now)).slice(11, 16);
  if (time < entry.end || now - ticked > TICKED) return null;
  let end = minutes(entry.end);
  while (end <= minutes(time)) end += MORE;
  end = Math.min(end, minutes(entry.start) + LONGEST, LAST);
  return end > minutes(entry.end) ? clock(end) : null;
}

/** The next five-minute mark, or now when it is one: there the next block may start after a Done. */
export const nextStart = (now) => clock((Math.ceil(minutes(now) / 5) * 5) % 1440);
