// The day as one list: the vault's day file says what was planned and what became of it, Google says
// when things are and whether they exist. Pure functions.
//
// An event is as the calendar service gives it (calendar/README.md): { calendar, id, etag, title, start,
// end, description, place, block, repeats, guests, canEdit, gone }. Its times are Tallinn's clock:
// '2026-12-24T15:00', or '2026-12-24' for a whole day, whose end day is not part of it. As text they
// sort as time does. `block` is '<day>/<line id>' on the planner's own events.

import { fromMinutes, splitPomodoro, toMinutes } from './pomodoro.mjs';
import { addDays, timeline } from './schedule.mjs';

const BREAK = 'Break'; // the planner's title for the pauses of a Pomodoro block
const NO_TITLE = '(no title)';
const MIDNIGHT = 'T00:00';

const dayOf = (time) => time.slice(0, 10);
const isWhole = (time) => time.length === 10;
const keyOf = (e) => `${e.calendar} ${e.id}`;

// Times on the wall's clock, as the service counts them: no time zone.
const utc = (time) => Date.parse(`${isWhole(time) ? time + MIDNIGHT : time}Z`);
const minutesBetween = (a, b) => (utc(b) - utc(a)) / 60000;
const shift = (time, minutes) => new Date(utc(time) + minutes * 60000).toISOString().slice(0, time.length);

/** What of the event is on this day, or null. `before`, `after`: it goes on past that midnight. */
export function onDay({ start, end }, day) {
  const next = addDays(day, 1);
  if (isWhole(start)) return start <= day && end > day ? { start: null, end: null, allDay: true, before: start < day, after: end > next } : null;
  const [from, to] = [day + MIDNIGHT, next + MIDNIGHT];
  // One without a length, at midnight, is still in the day it starts on.
  if (start >= to || (end <= from && start < from)) return null;
  return {
    start: start < from ? '00:00' : start.slice(11), end: end >= to ? '24:00' : end.slice(11),
    allDay: false, before: start < from, after: end > to,
  };
}

// ---------- joining ----------

/** One event, or the pieces of one Pomodoro block, as one: { event, events, start, end }. A pause never speaks for it. */
const whole = (events) => ({ event: events.find((e) => e.title !== BREAK) ?? events[0], events, start: events[0].start, end: events.at(-1).end });

const addTo = (map, key, value) => { if (map.has(key)) map.get(key).push(value); else map.set(key, [value]); };

/**
 * The events as blocks. The same label alone does not make them one: a block that he copied in Google,
 * or made weekly, has it on every copy. The pieces of a Pomodoro block begin on one day, follow on
 * from each other, and have a pause among them.
 */
function groups(events) {
  const labels = new Map();
  for (const e of events) if (e.block) addTo(labels, e.block, e);
  const out = events.filter((e) => !e.block).map((e) => [e]);
  for (const same of labels.values()) {
    const rows = [];
    for (const e of same.sort((a, b) => a.start.localeCompare(b.start))) {
      const row = rows.find((r) => r.at(-1).end === e.start && dayOf(r[0].start) === dayOf(e.start));
      if (row) row.push(e); else rows.push([e]);
    }
    for (const row of rows) out.push(...(row.some((e) => e.title === BREAK) ? [row] : row.map((e) => [e])));
  }
  return out.map(whole);
}

const titleOf = (block) => block.text.replace(/^\d{2}:\d{2}\s*[–-]\s*\d{2}:\d{2}\s*/, '');
const POMODORO = /\s+·\s+\d+×25$/; // how a line says that it is several events
// A line's title as the event has it: the service writes titles into the file this way.
const bare = (title) => title.replace(POMODORO, '').replace(/%{2,}/g, '%').replace(/\s+/g, ' ').trim();

// How far a block's event is from its line, in minutes. One that he is moving comes before all others,
// because only the original can be moved; then one on the line's own day.
const far = (group, day, time) => (group.events.some((e) => e.waits) ? 0 : 2e9) + (onDay(group, day) ? 0 : 1e9)
  + Math.abs(minutesBetween(`${day}T${time}`, group.start));

/**
 * Whether the event only has the label of a planned block: he copied the block in Google, or made it
 * weekly. The calendar service goes by the label, so a change to a copy would change the original's line.
 * `same`: the groups with its label. `time`: when the line starts, if this day's file is the one that has it.
 * `skipped`: whether that line is skipped; null when nobody knows.
 */
function isCopy(group, same, time, skipped) {
  const label = group.event.block;
  if (!label) return false;
  const day = dayOf(label);
  if (skipped || (skipped === null && !onDay(group, day))) return true; // the original is gone, or may be
  if (group.event.repeats && !onDay(group, day)) return true;
  const others = same.filter((g) => g !== group);
  // Without the line's time it is the original only if it is that for the first and the last minute of
  // the day. As near as another one is not enough.
  return !(time ? [time] : ['00:00', '23:59']).every((t) => others.every((g) => far(group, day, t) < far(g, day, t)));
}

let last = { of: null }; // the events that were sorted last, and what came of it

/**
 * The events in groups, for any day: `{ all, byLabel, named }`. `named` also finds a group by a label it
 * may get soon. A week or a month asks for each of its days with the same events, mostly in a new list:
 * they are sorted again only when the list holds another event. An event is replaced, never changed.
 */
function sorted(events) {
  if (events.length === last.of?.length && events.every((e, i) => e === last.of[i])) return last;
  const all = groups(events.filter((e) => !e.gone));
  const [byLabel, named] = [new Map(), new Map()];
  for (const g of all) {
    const { block, soon = [] } = g.event;
    if (block) addTo(byLabel, block, g);
    for (const label of new Set([block, ...soon])) if (label) addTo(named, label, g);
  }
  last = { of: [...events], all, byLabel, named };
  return last;
}

// Whether something of the group can be on this day: a quick look before onDay(), which has to count.
const isNear = ({ start, end }, day) => dayOf(start) <= day && end >= day;

/** Which events belong to which line: `{ list: { line, group }[], rest: group[] }`; `rest` is of this day only. A group that is a copy says so. */
function match(day, blocks, events, setAside = [], skipped = () => false) {
  const { all, byLabel, named } = sorted(events);
  const times = new Map([...setAside.map((l) => [l.id, l.start]), ...blocks.map((l) => [l.block.id, l.start])].map(([id, start]) => [`${day}/${id}`, start]));
  const marked = (g, isSkipped) => ({ ...g, copy: isCopy(g, byLabel.get(g.event.block), times.get(g.event.block), isSkipped) });
  const near = all.filter((g) => isNear(g, day) && onDay(g, day));
  const taken = new Set();
  const take = (line, from) => {
    // Only he skips, and a skip stays one: what else has its label is never that block moved.
    const fits = (g) => !taken.has(g) && !(line.skipped && (line.removed || !onDay(g, day)));
    const [group] = from.filter(fits).sort((a, b) => far(a, day, line.start ?? '00:00') - far(b, day, line.start ?? '00:00'));
    if (group) taken.add(group);
    return { line, group };
  };
  const own = (id) => named.get(`${day}/${id}`) ?? [];
  const list = blocks.map((line) => take(line, own(line.block.id)));
  // What he skipped after it ended is still in Google. An event whose line says "moved" or "not placed"
  // is shown when it stands here: it came back, and the file on the phone does not know it yet.
  for (const line of setAside) if (line.state === 'skipped' && !blocks.some((b) => b.block.id === line.id)) take(line, own(line.id));
  // The file is saved before the event gets its new label. In between, the line and the event of a
  // block that came from another day know nothing of each other, but they say the same.
  const alike = (line) => near.filter((g) => {
    const here = onDay(g, day);
    return g.event.block && line.block.state !== 'skipped' && !line.skipped && here.start === line.start && here.end === line.end && bare(g.event.title) === bare(titleOf(line.block));
  });
  return {
    list: list.map((m) => (m.group ? m : take(m.line, alike(m.line)))).map(({ line, group }) => ({ line, group: group && marked(group, false) })),
    rest: near.filter((g) => !taken.has(g)).map((g) => marked(g, !!g.event.block && skipped(g.event.block))),
  };
}

const entry = ({ start, end, allDay, title }, more) => ({ ...more, start: start ?? null, end: end ?? null, allDay: !!allDay, title: title.trim() ? title : NO_TITLE });
const fromLine = ({ block, start, end }) => entry({ start, end, title: titleOf(block) }, { block, pieces: 0 });
const fromGoogle = ({ event, events, copy }, here, more) => entry({ ...here, title: event.title }, { ...more, event, pieces: events.length, ...(copy ? { copy } : {}) });

const inOrder = (a, b) => b.allDay - a.allDay || (a.start ?? '').localeCompare(b.start ?? '') || (a.end ?? '').localeCompare(b.end ?? '');

/**
 * The day in order: `{ block?, event?, copy?, pieces, start, end, allDay, title }[]`. No `block`: an event
 * the file has no line for. No `event`: nothing in Google to change. `copy: true`: a copy of a planned
 * block, which `can` does not let him change. A whole day has no times (null).
 *
 * `blocks`: { block, start, end, skipped?, removed? } of the file's lines that are in the day, `skipped` with the
 * mark that counts now and `removed` when its event was taken out by that; `fileEvents`: the file's
 * `## Events`, used only while Google's own are not known (`events: null`). `setAside`: { id, state, start } of
 * this day's lines that are not in `blocks`, with the state that counts now. `events` must hold more than
 * this day: a copy is known by the original. `skipped(label)`: whether that line is skipped, null while the
 * file of its day is not known.
 */
export function joinDay({ day, blocks, fileEvents, events, setAside, skipped }) {
  if (!events) return timeline(blocks, fileEvents).map(({ item, event }) => (item ? fromLine(item) : entry(event, { pieces: 0 })));
  const { list, rest } = match(day, blocks, events, setAside, skipped);
  const out = [];
  for (const { line, group } of list) {
    const here = group && onDay(group, day);
    if (here) out.push(fromGoogle(group, here, { block: line.block }));
    else if (!group) out.push(fromLine(line));
  }
  for (const group of rest) out.push(fromGoogle(group, onDay(group, day)));
  return out.sort(inOrder);
}

/** The blocks of this day whose event stands on another day: `{ block, to, at }[]`; `at` null: a whole day. */
export function awayFrom({ day, blocks, events }) {
  return match(day, blocks, events ?? []).list
    .filter(({ group }) => group && !onDay(group, day))
    .map(({ line, group: { start } }) => ({ block: line.block, to: dayOf(start), at: isWhole(start) ? null : start.slice(11) }));
}

/** Which events hold the labels of this day's lines: line id → the events' keys. leftDay() compares with it later. */
export function labelled(day, events) {
  const out = new Map();
  for (const e of events) if (e.block?.startsWith(`${day}/`)) out.set(e.block.slice(day.length + 1), [...(out.get(e.block.slice(day.length + 1)) ?? []), keyOf(e)]);
  return out;
}

/**
 * The lines whose event had their label (`had`, from labelled()) and has another one now: `{ id, to, at }[]`.
 * Google has answered a move to another day, and the file on the phone is from before it. Without
 * this such a line would find no event, and stand in its old day as well.
 */
export function leftDay({ day, had, events }) {
  return [...had].flatMap(([id, keys]) => {
    if (events.some((e) => e.block === `${day}/${id}`)) return [];
    const start = events.filter((e) => keys.includes(keyOf(e))).map((e) => e.start).sort()[0];
    return start ? [{ id, to: dayOf(start), at: isWhole(start) ? null : start.slice(11) }] : [];
  });
}

/** What he can do to an entry in Google itself. `days`: to another day; `text`: name, place, description. */
export function can({ block, event, copy, pieces, allDay }) {
  const his = !!event?.canEdit && !copy;
  const oneDay = his && (dayOf(event.start) === dayOf(event.end) || event.end === addDays(dayOf(event.start), 1) + MIDNIGHT);
  return {
    move: his && !allDay,
    resize: his && !allDay && pieces === 1 && !POMODORO.test(block?.text ?? '') && oneDay,
    days: his,
    text: his && !block && !event.block, // what a planned block is called is the plan's
    remove: his,
  };
}

// ---------- what waits on the phone ----------

// One day of a series is `<series>_<its day>`. An id that begins with `_` is an imported event's.
const seriesOf = (id) => id.replace(/(?<=.)_[^_]*$/, '');

const numberOf = (id) => id.replaceAll('-', ''); // the service makes the ids of new events from the action's in this way
const made = ({ id, calendar, title, start, end, description = '', place = '', block = null }) => ({
  calendar, id: numberOf(id), etag: null, title, start, end, description, place, block, repeats: false, guests: 0, canEdit: true, gone: false,
});

/** `news` put among the events, as waiting. One that is there already was made, and only the answer was lost: Google's own is the better one. */
function withMade(events, news) {
  const ids = new Set(news.map(keyOf));
  const there = new Set(events.map(keyOf));
  return [...events.map((e) => (ids.has(keyOf(e)) ? { ...e, waits: true } : e)), ...news.filter((e) => !there.has(keyOf(e))).map((e) => ({ ...e, waits: true }))];
}

/** The pieces of a Pomodoro block with these times, cut as the service does it (calendar/repair.mjs): { title, start, end }[]. */
function cut({ title, start, end }) {
  return splitPomodoro('00:00', fromMinutes(minutesBetween(start, end)))
    .map((p) => ({ title: p.kind === 'break' ? BREAK : title, start: shift(start, toMinutes(p.start)), end: shift(start, toMinutes(p.end)) }));
}

/** The events with this block ended at `ended`; as they were when that is no end of it: the service says no then. */
function ended(events, block, { id, ended: end }) {
  const long = minutesBetween(block.start, end);
  if (isWhole(block.start) || long <= 0 || long >= 24 * 60) return events;
  if (block.events.length === 1) return events.map((e) => (e === block.event ? { ...e, end, waits: true } : e));
  const parts = cut({ title: block.event.title, start: block.start, end });
  const now = new Map(block.events.map((e, i) => [e, parts[i] ? { ...e, ...parts[i], waits: true } : null]));
  const more = parts.slice(block.events.length).map((p, i) => made({ ...block.event, ...p, id: `${numberOf(id)}p${block.events.length + i + 1}` }));
  return withMade(events.map((e) => (now.has(e) ? now.get(e) : e)).filter(Boolean), more);
}

/** What else changes with an action (`rest`, see calendar/README.md), in the Schedule calendar. */
function applyRest(events, { id, rest: { blocks = [], out = [], back = [], fill = [] } }, calendar) {
  const all = groups(events.filter((e) => e.calendar === calendar));
  const groupOf = ({ event }) => all.find((g) => g.events.some((e) => e.id === event));
  const now = new Map(); // event → how it is now, null when it goes
  for (const b of blocks) {
    const g = groupOf(b);
    const by = g && minutesBetween(g.start, b.start);
    for (const e of g?.events ?? []) now.set(e, { ...e, ...(g.events.length > 1 ? { start: shift(e.start, by), end: shift(e.end, by) } : { start: b.start, end: b.end }), waits: true });
  }
  for (const o of out) for (const e of groupOf(o)?.events ?? []) now.set(e, null);
  const entries = [
    ...back,
    ...fill.map((f, i) => ({ ...f, block: `${dayOf(f.start)}/f${numberOf(id).slice(0, 6)}${i + 1}` })),
  ];
  const news = entries.flatMap((entry, n) => {
    const title = bare(entry.title);
    const parts = POMODORO.test(entry.title) ? cut({ ...entry, title }) : [{ ...entry, title }];
    return parts.map((p, i) => made({ ...p, calendar, block: entry.block, id: `${numberOf(id)}r${blocks.length + out.length + n + 1}p${i + 1}` }));
  });
  return withMade(events.map((e) => (now.has(e) ? now.get(e) : e)).filter(Boolean), news);
}

function moved(event, named, pieces, { id, start, end }) {
  const by = { start: minutesBetween((pieces ?? named).start, start), end: minutesBetween((pieces ?? named).end, end) };
  if (pieces) by.end = by.start; // he gave the times of the whole block, which keeps its length
  const to = event === named && !pieces ? { start, end } : { start: shift(event.start, by.start), end: shift(event.end, by.end) };
  // The label stays until Google answers, but the new day's file may have its line before that. The
  // service makes that line's id from the action's in this way (calendar/days.mjs).
  const day = dayOf(to.start);
  const last = event.soon?.at(-1) ?? event.block;
  return last && dayOf(last) !== day ? { ...to, soon: [...(event.soon ?? []), `${day}/c${id.replaceAll('-', '').slice(0, 6)}`] } : to;
}

function apply(events, action) {
  const { kind, event: id, calendar, scope } = action;
  if (kind === 'create') return withMade(events, [made(action)]);
  const named = events.find((e) => e.id === id && e.calendar === calendar);
  if (!named) return events;
  const here = events.filter((e) => e.calendar === calendar);
  const block = groups(here).find((g) => g.events.includes(named));
  if (kind === 'done') return ended(events, block, action);
  const pieces = block.events.length > 1 ? block : null;
  const own = scope === 'all' ? here.filter((e) => block.events.includes(e) || seriesOf(e.id) === seriesOf(id)) : block.events;
  const touched = new Set(kind === 'edit' && pieces ? own.filter((e) => e.title !== BREAK) : own);
  if (kind === 'delete') return events.filter((e) => !touched.has(e));
  const texts = Object.fromEntries(['title', 'description', 'place'].filter((k) => action[k] !== undefined).map((k) => [k, action[k]]));
  return events.map((e) => (touched.has(e) ? { ...e, ...(kind === 'move' ? moved(e, named, pieces, action) : texts), waits: true } : e));
}

/**
 * The events with his changes that Google has not answered yet: `items` as the waiting list gives them
 * (lib/calendar-queue.mjs). Each event they touch gets `waits: true`, and a planned block that goes to
 * another day `soon`: the labels it may have there. What changes with it (`rest`) is shown too. `calendars`
 * (from the service) says which one an action means by 'schedule'.
 */
export function applyWaiting(events, items, calendars = []) {
  const scheduleId = calendars.find((c) => c.schedule)?.id;
  // The last first, because an undo can be undone too. One whose change is not in the list any more
  // cannot be shown before Google answers.
  const undone = new Set();
  const waiting = items.filter((i) => !i.refused);
  for (const { id, path, action } of [...waiting].reverse()) if (path === 'undo' && !undone.has(id)) undone.add(action.of);
  return waiting
    .filter((i) => i.path === 'change' && !undone.has(i.id))
    .reduce((list, { action }) => {
      const own = apply(list, action.calendar === 'schedule' ? { ...action, calendar: scheduleId } : action);
      return action.rest && scheduleId ? applyRest(own, action, scheduleId) : own;
    }, events.filter((e) => !e.gone));
}

// ---------- reading ----------

/** What the phone has (`{ events: [], sync: {} }` at first) with an answer of `/read` put into it. */
export function mergeRead(old, { calendars, events, gone, full, sync }) {
  const news = new Set([...events, ...gone].map(keyOf));
  // A calendar that is read whole starts again, and one that he no longer has leaves. One that could
  // not be read is in neither, so it stays as it was.
  const stays = (id) => !full.includes(id) && calendars.some((c) => c.id === id);
  return {
    events: [...old.events.filter((e) => stays(e.calendar) && !news.has(keyOf(e))), ...events],
    sync: { ...Object.fromEntries(Object.entries(old.sync).filter(([id]) => stays(id))), ...sync },
  };
}

/** The calendar a new event goes to: his own, whose id is his address, or the first one that is a person's. */
export function mainCalendar(calendars, email) {
  const own = calendars.find((c) => c.id === email) ?? calendars.find((c) => c.canEdit && !c.id.endsWith('calendar.google.com'));
  return own?.id ?? null;
}

// ---------- text ----------

// Only HTML's own tags, written as tags are: in `a<b then c` nothing is one.
const tag = (names, open = '<\\/?') => `${open}(?:${names})(?:\\s+[\\w-]+\\s*=\\s*(?:"[^"]*"|'[^']*'|[^\\s<>"']+))*\\s*\\/?>`;
const LINES = tag('p|div|ul|ol|li');
const IS_HTML = new RegExp(`<\\/(?:b|i|u|a|p|ul|ol|li|span)\\s*>|${tag('br', '<')}`, 'i');
const SEVERAL_LINES = new RegExp(`${LINES}(?:\\s*${LINES})*`, 'gi');
const BREAKS = new RegExp(tag('br'), 'gi');
const OTHER_TAGS = new RegExp(tag('a|abbr|b|big|blockquote|code|em|font|h[1-6]|hr|html-blob|i|img|pre|s|small|span|strike|strong|sub|sup|table|tbody|td|th|thead|tr|u'), 'gi');

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function character(whole, name, decimal, hex) {
  if (name) return ENTITIES[name.toLowerCase()];
  const code = decimal ? Number(decimal) : parseInt(hex, 16);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
}

/** A description as text. Google writes some in HTML; one that only holds a `<` is left as it is. */
export function plainText(description) {
  if (!IS_HTML.test(description)) return description;
  return description
    .replace(SEVERAL_LINES, '\n') // several in a row are one new line
    .replace(BREAKS, '\n')
    .replace(OTHER_TAGS, '')
    .replace(/&(?:(amp|lt|gt|quot|apos|nbsp)|#(\d+)|#x([\da-f]+));/gi, character)
    .trim();
}
