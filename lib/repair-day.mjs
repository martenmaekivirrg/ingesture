// What the calendar store asks when he changes something (useRepair in calendar-store.mjs): the days around
// the change as they count now go into restOf() (rest.mjs), and what they give for each day comes back as one.

import { minutes } from './day.mjs';
import { nextStart } from './done.mjs';
import { joinDay } from './events.mjs';
import { breaksOf, restOf } from './rest.mjs';
import { addDays, isNightAfter } from './schedule.mjs';

/** The service writes this on a line that a change left without a place (calendar/dayfile.mjs). */
export const NO_ROOM = 'no room after a change';

const LISTS = ['blocks', 'out', 'back', 'fill'];
const isAside = (state) => state === 'moved' || state === 'unplaced';
const idIn = (label, day) => (label?.startsWith(`${day}/`) ? label.slice(day.length + 1) : null);

/**
 * A day file with what the phone knows better, until the file says it too: `marks`, what his changes made of
 * blocks (marks() of the calendar store), and `ticks`, his unsaved marks, of which only 'left' counts here.
 */
export function withMarks(parsed, day, marks, ticks = {}) {
  if (!parsed) return parsed;
  const items = parsed.items.map((item) => {
    if (item.section === 'goals') return item;
    const mark = marks.get(`${day}/${item.id}`);
    let is = item;
    if (mark?.state === 'unplaced' && item.state === 'open') is = { ...item, state: 'unplaced', why: NO_ROOM };
    if (mark?.state === 'done' && ['open', 'unplaced', 'done'].includes(item.state) && !item.ended) {
      const planned = item.start && item.end ? (minutes(item.end) - minutes(item.start) + 1440) % 1440 : undefined;
      is = { ...item, state: 'done', ended: mark.ended, len: item.len ?? planned };
    }
    return is.state === 'unplaced' && ticks[item.id]?.state === 'left' ? { ...is, left: true } : is;
  });
  return { ...parsed, items };
}

/** The day whose plan an event is in: that of its date, or the one before for a planned block in the night. */
function planDay({ start, block }) {
  const date = start.slice(0, 10);
  const before = addDays(date, -1);
  return idIn(block, before) && isNightAfter(start.slice(11)) ? before : date;
}

/**
 * @param {{ clock(): { today: string, now: string }, parsedOf(day: string): object | null,
 *   ticksOf(day: string): object, stateOf(day: string, item: object, event: object | null): string }} deps
 *   parsedOf: the day file as last read. stateOf: the mark of a line that counts now, with the event it has or null.
 *   None of them may ask the calendar store: that would ask for the rest again.
 */
export function createRepair({ clock, parsedOf, ticksOf, stateOf }) {
  const broken = new Map(); // a change's id → what it breaks

  /** The day with these events: its lines as they count now, and what stands in it; null when that is not known. */
  function dayWith(day, read, marks, to = addDays(day, 1)) {
    const events = read(addDays(day, -1), to);
    if (!events) return null;
    const file = withMarks(parsedOf(day), day, marks, ticksOf(day));
    const eventOf = (id) => events.filter((e) => e.block === `${day}/${id}`);
    const items = (file?.items ?? []).map((item) => {
      if (item.section === 'goals') return item;
      if (marks.get(`${day}/${item.id}`)?.state === 'moved') return { ...item, state: 'moved' }; // the file may still have it here
      const same = eventOf(item.id);
      return { ...item, state: stateOf(day, item, same.find((e) => e.start === `${day}T${item.start}`) ?? same[0] ?? null) };
    });
    const lines = items.filter((i) => i.section !== 'goals');
    const isSkipped = (label) => {
      const [d, id] = label.split('/');
      const item = parsedOf(d)?.items.find((i) => i.id === id);
      return item ? stateOf(d, item, events.find((e) => e.block === label) ?? null) === 'skipped' : null;
    };
    const entries = joinDay({
      day, events, fileEvents: [], skipped: isSkipped,
      blocks: lines.filter((i) => !isAside(i.state)).map((block) => ({ block, start: block.start, end: block.end, skipped: block.state === 'skipped' })),
      setAside: lines.filter((i) => isAside(i.state)).map(({ id, start, state }) => ({ id, start, state })),
    });
    return { parsed: file && { ...file, items }, entries };
  }

  const isIt = (event) => ({ event: e, copy }) => !!e && !!event && (e.id === event.id || (!copy && !!event.block && e.block === event.block));

  /** What else changes with a change, for useRepair() of the store. */
  function work(action, { before, events, was, is, schedule, still = [], marks = new Map() }) {
    const { today, now } = clock();
    const isRepair = action.kind === 'repair';
    const next = action.kind === 'done' ? action.ended : action.next;
    const days = isRepair ? action.days : [...new Set([was, is].filter(Boolean).map(planDay))];
    const rests = [];
    const broke = [];
    for (const day of days) {
      const here = dayWith(day, events, marks);
      if (!here) return null;
      const mine = here.entries.find(isIt(is));
      const old = action.kind === 'move' && planDay(was) === day ? dayWith(day, before, marks)?.entries.find(isIt(was)) : null;
      const ended = next ? idIn(is?.block, day) : null;
      const args = {
        date: day, today, now, schedule, parsed: here.parsed, entries: here.entries,
        night: dayWith(addDays(day, 1), events, marks, addDays(day, 1))?.entries ?? [], nextWake: parsedOf(addDays(day, 1))?.wake,
        still: still.map((label) => idIn(label, day)).filter(Boolean), again: isRepair && !!ended,
      };
      const own = mine?.block?.id ?? mine?.event.id ?? null;
      const rest = restOf({
        ...args, ...(ended ? { ended, next: nextStart(next.slice(11)) } : { own }),
        was: old?.start ? { start: old.start, end: old.end } : null,
      });
      if (rest) rests.push(rest);
      // After a Done only what now lies on something is news: an evening routine stays where it is.
      if (!isRepair && mine) {
        // What the rest moves out of the way is not lain on.
        const gone = new Set([...rest?.blocks ?? [], ...rest?.out ?? []].map((b) => b.block));
        const moved = new Set(here.entries.filter((e) => e.block && gone.has(`${day}/${e.block.id}`)).map((e) => `on top of ${e.title}`));
        broke.push(...breaksOf({ ...args, own }).filter((text) => !ended || (text.startsWith('on top of ') && !moved.has(text))));
      }
    }
    if (action.id) broken.set(action.id, broke);
    return rests.length ? Object.fromEntries(LISTS.map((k) => [k, rests.flatMap((r) => r[k])])) : null;
  }

  return {
    work,
    /** What this change breaks, in words, or null when nobody could look. */
    breaksOf: (id) => broken.get(id) ?? null,
  };
}
