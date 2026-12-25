// One door for every change he makes in the calendar: a drag, a button and a form all end here. It
// makes one change for the calendar store (calendar-store.mjs) of what he did, and says in the status
// line how it went. Nothing that goes through here is also sent to the planner as a request.
//
// An `entry` is one of joinDay's (lib/events.mjs) with the `day` it stands on: { day, block?, event,
// pieces, start, end, allDay, title }. All times are Tallinn's clock.

import { tallinnIso } from './lib/capture.mjs';
import { minutes, shortTitle } from './lib/day.mjs';
import { isHour } from './lib/drag.mjs';
import { applyWaiting, mainCalendar, onDay, plainText } from './lib/events.mjs';
import { addDays, effectiveState, todayTallinn } from './lib/schedule.mjs';
import { dateIn, dayInText, isAside, nowTallinn, readJson, splitItem, writeJson } from './day-files.mjs';

const SKIPS_KEY = 'ingesture.skips'; // { '<day>/<line id>': the action that took it out }
const NOTES_KEY = 'ingesture.calendar-notes'; // { action: how its block was before }, to put back after a refusal
const KEEP_DAYS = 30; // as long as the service can take an action back
const DAY_MS = 864e5;

export const FITS = 'The day fits as it is.';
export const SAY = {
  signIn: 'Sign in to the calendar in Settings.', // app.js makes a button of this sentence, and of the next one
  signInHere: 'Sign in to the calendar.',
  dayUnknown: 'Today is not read yet.',
  noDay: 'That does not fit in one day.',
  tooLong: 'That text is too long for the calendar.',
  tooLate: 'That can no longer be taken back.',
  year: 'Check the year.',
  noTime: 'Choose a day, a start and an end.',
  noHour: 'The clock skips that hour in that night.',
  order: 'It ends before it starts.',
  noName: 'Give it a name.',
  noCalendar: 'Your calendars are not on this phone yet.',
  dayPassed: 'That day has passed.',
  timePassed: 'That time has passed. Choose a later one.',
  session: 'Finish or clear the session first.',
  noAnswer: 'The calendar does not answer; it is sent again later.',
  doneHere: (name) => `${name} done. Sign in to the calendar to move the rest.`,
  noLine: (name) => `${name} has ended and is not in this day's plan yet. Nothing was changed.`,
};

/** The name of an undo's note, of the mark that waits for it, and of the line that tells about it. */
export const undoOf = (id) => `undo ${id}`;

const dayOf = (time) => time.slice(0, 10);
const isWhole = (time) => time.length === 10;

// ---------- what an answer means ----------

// '' for a whole series: its own start is that of its first day, maybe years ago.
function whereNow(events, today) {
  const first = [...events].sort((a, b) => a.start.localeCompare(b.start))[0];
  if (first.repeats && !/._[^_]*$/.test(first.id)) return '';
  const day = dayOf(first.start);
  const name = dayInText(day, today);
  const on = /^to/.test(name) ? name : `on ${name}`;
  if (isWhole(first.start)) return ` It is ${on} now, all day.`;
  return ` It is ${day === today ? '' : `${on} `}at ${first.start.slice(11)} now.`;
}

/** Why a change was not made, for the status line: `{ text, kind }`. */
export function sayAnswer(answer, title, today = todayTallinn(new Date())) {
  const events = (answer.events ?? [answer.event]).filter((e) => e?.start);
  const not = (why) => `${title} was not changed: ${why}.`;
  const text = {
    changed: () => (events.length ? `${title} was changed elsewhere.${whereNow(events, today)}` : `${title} is no longer in your calendar.`),
    gone: () => `${title} is no longer in your calendar.`,
    left: () => `${title} is not on ${dateIn(answer.day, today)} any more. It may be in another month.`,
    series: () => 'This only works for one of them: single days of it were changed before.',
    refused: () => `${title} is not yours to change.`,
    bad: () => SAY.noDay,
    signedOut: () => SAY.signIn,
    network: () => not('there is no connection'),
    login: () => not('the calendar service cannot get into Google'),
  }[answer.kind] ?? (() => not('the calendar does not answer'));
  return { text: text(), kind: 'error' };
}

// The same, knowing what was asked: an undo can be too late, and only a time can miss its day.
function whyNot(answer, title, asked, today) {
  if (asked === 'undo' && answer.kind === 'gone') return { text: SAY.tooLate, kind: 'error' };
  if (['edit', 'create'].includes(asked) && answer.kind === 'bad') return { text: SAY.tooLong, kind: 'error' };
  return sayAnswer(answer, title, today);
}

// ---------- times ----------

const wallMs = (time) => Date.parse(`${isWhole(time) ? `${time}T00:00` : time}Z`);
const shownAt = (ms) => tallinnIso(new Date(ms)).slice(0, 16);

// The moment of a time on the wall, found with the clock's distance from UTC a day before and after it.
function momentOf(time) {
  const wall = wallMs(time);
  const [first, second] = [wall - DAY_MS, wall + DAY_MS].map((near) => wall - (wallMs(shownAt(near)) - near));
  return shownAt(first) === time ? first : second;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const isDay = (day) => DAY_RE.test(day ?? '') && !Number.isNaN(wallMs(day)) && new Date(wallMs(day)).toISOString().slice(0, 10) === day;
const isMoment = (time) => typeof time === 'string' && isDay(dayOf(time)) && time[10] === 'T' && CLOCK_RE.test(time.slice(11));

const lengthOf = ({ start, end }) => momentOf(end) - momentOf(start);
const daysBetween = (a, b) => Math.round((wallMs(b) - wallMs(a)) / DAY_MS);

/** The start and end to send for an entry put at `{ day, start, end }`; without times it keeps its own. */
function newTimes(entry, { day, start: chosen, end }) {
  const { event } = entry;
  const by = daysBetween(entry.day, day);
  const start = chosen || entry.start;
  if (entry.allDay) return { start: addDays(event.start, by), end: addDays(event.end, by) };
  // The service moves a Pomodoro block only at the length it has on the clock.
  if (entry.pieces > 1) {
    const from = `${day}T${start}`;
    const long = (minutes(entry.end) - minutes(entry.start)) * 60000;
    return { start: from, end: new Date(wallMs(from) + long).toISOString().slice(0, 16) };
  }
  const { before, after } = onDay(event, entry.day);
  if (before || after || !end) {
    // Its second day begins at 00:00 on the screen only: moved by days, it keeps its real start.
    const from = before && start === entry.start ? `${addDays(dayOf(event.start), by)}${event.start.slice(10)}` : `${day}T${start}`;
    return { start: from, end: shownAt(momentOf(from) + lengthOf(event)) };
  }
  return { start: `${day}T${start}`, end: end === '24:00' ? `${addDays(day, 1)}T00:00` : `${day}T${end}` };
}

/** What is wrong with these times, or undefined. */
function wrongTimes({ start, end }) {
  // The hour first: an end counted from an hour that is not there lies before it.
  if (!isWhole(start) && ![start, end].every((t) => isHour(dayOf(t), t.slice(11)))) return SAY.noHour;
  if (start >= end) return SAY.order;
  return undefined;
}

// ---------- what a refusal puts back ----------

// The file writes several % as one (lib/schedule.mjs).
const words = (reason) => (reason ?? '').replace(/%+/g, '%');
const sameMark = (a, b) => a.state === b.state && words(a.reason) === words(b.reason);

export const SKIP_BY_SERVICE = { state: 'skipped', reason: 'removed in the app' };

/**
 * The mark that a block's line in the file gets after a refusal, or null to leave it as it is. A note
 * can be days old, so the line is touched only when it still says what it said then (`item`), or a skip
 * that this very change put there (`wrote`). `tick`: his unsaved mark from then.
 */
function markAfter({ item, tick, wrote }, line, gone) {
  if (!line || (gone && line.state === 'skipped')) return null; // no event any more: a skip is right
  const ours = wrote.some((m) => sameMark(m, line));
  if (!ours && !sameMark(item, line)) return null;
  return tick ?? (ours ? item : null);
}

const isNote = (n) => isDay(n?.day) && Array.isArray(n.keys) && Array.isArray(n.wrote) && !!n.lifted && (n.item === null || typeof n.item?.id === 'string');

// ---------- the changes ----------

/**
 * @param {{ store: object, waiting: object, files: object, setStatus: Function, who(): string | null, now?(): Date,
 *   ask(entry: object, kind: 'move' | 'edit' | 'delete'): Promise<'one' | 'all' | null>,
 *   dropWaiting(day: string, item: object): void, reopen?(refusal: object): boolean,
 *   onChange(what?: { days: string[], writing: boolean }): void, breaksOf?(id: string): string[] | null }} deps
 *   store: calendar-store.mjs. waiting: the list the store sends through (lib/calendar-queue.mjs). files: day-files.mjs. who: the email he is signed in with.
 *   ask: which of a repeating event he means; null when he left without saying.
 *   reopen: an edit or a new event was refused while he looks on, as refusals() has them: shows his words
 *   again and gives true, or false when he is busy with something else. Then it is one of the refusals().
 *   dropWaiting: takes the block's moves and skips that wait on the phone out of the next request.
 *   breaksOf: what the change with this id breaks, in words; null when nobody has looked (lib/repair-day.mjs).
 *   onChange: draw again; with `days`, Google has answered and the service corrects these day files
 *   (`writing`: it goes on doing so after its answer).
 *
 * `mail`, whether the guests get one, can be a function: it is asked when the change goes out.
 *
 * place, remove, edit and create resolve once the change has been handed over, with a text when
 * something is wrong with what he gave: then nothing was sent and nothing was said.
 */
export function createCalendarChanges({ store, waiting, files, setStatus, who, ask, dropWaiting, onChange, reopen = () => true, breaksOf = () => null, now = () => new Date() }) {
  const today = () => todayTallinn(now());

  // ---------- the marks in the day file ----------

  // The file and Google disagree for a moment after each change. What the phone knows better: the skips
  // it made, and the marks that a change has lifted, by the state that the file still has.
  const lifted = new Map();

  // The file is saved before the event gets its new label, so for a moment a block has two names.
  const keysOf = ({ day, block, event }) => [...new Set([event?.block, block && `${day}/${block.id}`].filter(Boolean))];
  const isPlanned = (entry) => keysOf(entry).length > 0;
  const lift = (entry, state) => { for (const key of keysOf(entry)) lifted.set(key, state); };
  const unlift = (entry) => { for (const key of keysOf(entry)) lifted.delete(key); };

  // A list on the phone whose old days are left out: `dayIn` finds the day of one of it.
  function storeRecent(key, list, dayIn) {
    const oldest = addDays(today(), -KEEP_DAYS);
    const kept = Object.entries(list).filter((one) => dayIn(one) >= oldest);
    writeJson(key, kept.length ? Object.fromEntries(kept) : null);
  }
  const loadSkips = () => readJson(SKIPS_KEY) ?? {};
  const storeSkips = (skips) => storeRecent(SKIPS_KEY, skips, ([key]) => dayOf(key));
  function dropSkips(fits) {
    const skips = loadSkips();
    const left = Object.entries(skips).filter(([key, id]) => !fits(key, id));
    if (left.length < Object.keys(skips).length) storeSkips(Object.fromEntries(left));
  }

  const loadNotes = () => Object.fromEntries(Object.entries(readJson(NOTES_KEY) ?? {}).filter(([, note]) => isNote(note)));
  const storeNotes = (notes) => storeRecent(NOTES_KEY, notes, ([, note]) => note.day);
  const keepNote = (id, note) => { if (note) storeNotes({ ...loadNotes(), [id]: note }); };
  function dropNotes(fits) {
    const notes = loadNotes();
    const left = Object.entries(notes).filter(([id, note]) => !fits(id, note));
    if (left.length < Object.keys(notes).length) storeNotes(Object.fromEntries(left));
  }
  const dropNote = (id) => dropNotes((other) => other === id);

  const inFile = (day, id) => files.parsed(day)?.items.find((i) => i.id === id);

  function mark(day, item, state, reason) {
    files.storeTick(day, inFile(day, item.id) ?? item, state, reason);
    files.scheduleSave(day);
  }
  function dropTick(day, item) {
    const now = inFile(day, item.id) ?? item;
    if (files.ticks(day)[item.id]) files.storeTick(day, now, now.state, now.reason);
  }

  // The service corrects the block's line itself. A mark he made before and that is not saved yet, or a
  // request that waits, would contradict it a minute later.
  function clearWaiting({ day, block }) {
    if (!block) return;
    dropTick(day, block);
    dropWaiting(day, block);
  }

  // ---------- when Google refuses ----------

  // A refusal can come days later, when the app has been closed in between. So how a planned block is
  // on this phone before a change, and before its undo, is written down with it (a note): `tick`, his
  // unsaved mark; `item`, what the file says; `lifted`, the marks lifted; `wrote`, the skips that may get
  // into the file by it. Only a skip that Google accepted, or one of an ended block, is a skip.
  const onTheirWay = new Set(); // the notes whose change or undo has no answer yet, not even that it waits

  function noteOf({ day, block, event }, more) {
    const keys = keysOf({ day, block, event });
    if (!keys.length) return null;
    const item = block && (inFile(day, block.id) ?? block);
    return {
      day, keys, wrote: [], ...more, lifted: Object.fromEntries(keys.map((key) => [key, lifted.get(key) ?? null])),
      item: item ? { id: item.id, state: item.state, reason: item.reason } : null,
      tick: (block && files.ticks(day)[block.id]) ?? null,
    };
  }

  /** Puts back what the note says, as far as nothing newer is there. `why`: the kind of the refusal. */
  function putBack(name, note, why) {
    const { day, item, wrote, held } = note;
    for (const [key, state] of Object.entries(note.lifted)) if (!state) lifted.delete(key);
    dropNote(name);
    if (!item) return;
    const now = files.ticks(day)[item.id];
    if (now && now.held !== held && !wrote.some((m) => sameMark(m, now))) return; // he has marked it since
    dropTick(day, item);
    if (!files.has(day)) { keepNote(name, { ...note, refused: why }); return; } // the rest once its file is here
    const line = inFile(day, item.id);
    const to = markAfter(note, line, why === 'gone');
    if (to) mark(day, item, to.state, to.reason);
    if (line && sameMark(item, line)) for (const [key, state] of Object.entries(note.lifted)) if (state) lifted.set(key, state);
  }

  const kindOf = (answer) => (answer.event?.gone ? 'gone' : answer.kind);
  // The service names the event that was changed elsewhere, as long as there is one.
  const isNowhere = (answer) => kindOf(answer) === 'gone' || (answer.kind === 'changed' && !answer.event);

  /** The change was refused, now or later: nothing of it happened. */
  function changeRefused(id, answer, own) {
    const note = loadNotes()[id] ?? own;
    dropSkips((_, by) => by === id);
    dropNote(undoOf(id)); // he took back what never was
    if (note && !note.refused) putBack(id, note, kindOf(answer));
  }

  /** The undo of this change was refused: the change still stands. */
  function undoRefused(id, answer, own) {
    const note = loadNotes()[undoOf(id)] ?? own;
    if (!note || note.refused) return;
    // With 'gone' there is nothing that could be taken back another time.
    if (note.skip && kindOf(answer) !== 'gone') storeSkips({ ...Object.fromEntries(note.keys.map((key) => [key, id])), ...loadSkips() });
    putBack(undoOf(id), note, kindOf(answer));
  }

  /** Google took it back, so his old mark counts again and can be saved. */
  function undoDone(id) {
    dropNote(undoOf(id));
    files.release(undoOf(id));
  }

  /** Corrects the files that were not here at a refusal. `fits`: which of them. Gives whether there were any. */
  function correct(fits) {
    const due = Object.entries(loadNotes()).filter(([, note]) => note.refused && files.has(note.day) && fits(note));
    for (const [name, note] of due) putBack(name, note, note.refused);
    return due.length > 0;
  }

  // One that waited and is in the list no more was accepted while nobody here was told.
  async function settleAccepted() {
    const names = Object.entries(loadNotes()).filter(([name, note]) => !note.refused && !onTheirWay.has(name)).map(([name]) => name);
    if (!names.length) return;
    const list = await waiting.list().catch(() => null);
    if (!list) return;
    const there = new Set(list.map(({ id, path, action }) => (path === 'undo' ? undoOf(action.of) : id)));
    for (const name of names) {
      if (there.has(name)) continue;
      if (name.startsWith(undoOf(''))) undoDone(name.slice(undoOf('').length)); else dropNote(name);
    }
  }

  // ---------- his words ----------

  // What he wrote in a change that was refused here, or in a form whose event went away, until he has
  // done something with it: id → an item as the waiting list has them. The list has most of them too, for
  // when the app is closed.
  const written = new Map();

  function forget(ids) {
    for (const id of ids) written.delete(id);
    return Promise.all(ids.map((id) => store.forget(id)));
  }

  // An item of the list as refusals() gives it. `undos`: the undos of it, when he had taken it back.
  function refusalOf({ id, path, action, refused }, undos = []) {
    const name = action.name ?? shortTitle(refused.event?.title || 'An event');
    const hasWords = path === 'change' && ['edit', 'create'].includes(action.kind) && !undos.length;
    return {
      id, ...whyNot(refused, name, path === 'undo' ? 'undo' : action.kind, today()), ...(hasWords ? { words: action, now: refused.event, gone: isNowhere(refused) } : {}),
      dismiss: () => forget([id, ...undos]),
    };
  }

  // ---------- sending ----------

  // What became of a change or an undo after it was handed over. When the line tells about something
  // newer by then, it is left alone, except for a refusal: that one must not be missed. `moot`: whether
  // there is nothing left to say, because what it takes back was refused itself.
  // `stays`: the save of a day file must not put its own "saved" in the place of this line.
  // `way`: the name of its note. `words`: gives the action when what he wrote in it is still wanted.
  async function follow(done, { way, text, name, asked, days, undo, moot, words, onDone, onRefused }) {
    onTheirWay.add(way);
    const answer = await done.catch(() => ({ ok: false, kind: 'service' }));
    onTheirWay.delete(way);
    if (answer.ok) {
      onDone();
      if (answer.dayFile !== 'none') onChange({ days, writing: answer.dayFile === 'writing' });
      return;
    }
    if (answer.waiting) {
      if (answer.kind === 'signedOut') setStatus(`${name} waits. ${SAY.signInHere}`, 'error', { undo, only: [text], stays: true, way });
      else setStatus(`${text}. ${answer.kind === 'network' ? 'Waits for a connection.' : SAY.noAnswer}`, '', { undo, only: [text], stays: true, way });
      onChange({ days, writing: true }); // the files follow when it has been answered
      return;
    }
    if (moot?.()) return;
    onRefused(answer);
    const { text: why, kind } = whyNot(answer, name, asked, today());
    const action = words?.();
    if (action) written.set(way, { id: way, path: 'change', action: { ...action, name }, refused: answer });
    else if (words) forget([way]);
    if (!action || reopen(refusalOf(written.get(way)))) setStatus(why, kind, { stays: true });
    onChange();
  }

  /**
   * Takes an action back in Google. `text`: what the line says about it. `entry`: its planned block, if
   * it has one; `skip`: the action was its skip; `wasDone`: it was its Done; `tick`: his unsaved mark from before the action.
   */
  function takeBack(id, { text, name, days, entry, skip = false, wasDone = false, tick, moot }) {
    const held = undoOf(id);
    const note = entry ? noteOf(entry, { held, skip }) : null;
    if (note) {
      keepNote(held, note);
      if (skip) { dropSkips((_, by) => by === id); lift(entry, 'skipped'); } else if (wasDone) lift(entry, 'done'); else unlift(entry);
    }
    if (note?.item) {
      dropTick(entry.day, entry.block);
      // Shown at once, but saved only when Google agrees: the service puts the line back first.
      if (tick) files.storeTick(entry.day, inFile(entry.day, entry.block.id) ?? entry.block, tick.state, tick.reason, held);
    }
    setStatus(text, 'ok');
    follow(store.undo(id), {
      way: held, text, name, asked: 'undo', days, moot,
      onDone() { undoDone(id); },
      onRefused(answer) { undoRefused(id, answer, note); },
    });
    onChange();
  }

  const others = ({ blocks = [], back = [] } = {}) => blocks.length + back.length;
  /** `no room for Essay`, or how many, of the blocks that a rest takes out of the day; '' for none. */
  function noRoom({ out = [] } = {}) {
    if (out.length !== 1) return out.length ? `no room for ${out.length}` : '';
    const [day, id] = out[0].block.split('/');
    const item = inFile(day, id);
    return `no room for ${item ? shortTitle(splitItem(item).title.replace(/\s+·\s+\d+×25$/, '')) : '1'}`;
  }
  /** What the line says after his own change: how many others moved with it, and what it breaks. `onTop`: what it lies on, for when that was not worked out. */
  function withRest(id, onTop = []) {
    const n = others(store.restOf(id) ?? {});
    const wrong = breaksOf(id) ?? onTop.map((name) => `on top of ${name}`);
    const under = wrong.filter((text) => text.startsWith('on top of '));
    const said = [...wrong.filter((text) => !under.includes(text)), ...(under.length ? [`on top of ${under.map((text) => text.slice(10)).join(' and ')}`] : [])];
    return [n && `${n} ${n === 1 ? 'other' : 'others'} moved`, noRoom(store.restOf(id) ?? undefined), ...said].filter(Boolean).map((text) => `, ${text}`).join('');
  }

  // One change: out, said, and with a way back. `undone`: the line after Undo. `entry`, for a planned
  // block: what the phone has of it is cleared, and comes back when Google refuses. `lifts`: the mark in
  // the file that does not count any more.
  function send(action, { text: own, undone, name, days, entry, skip = false, lifts, onTop, onUndo }) {
    const before = entry ? noteOf(entry) : null;
    if (entry) clearWaiting(entry);
    if (lifts) lift(entry, lifts);
    const mail = typeof action.mail === 'function' ? action.mail() : action.mail;
    const { id, done } = store.change({ ...action, mail, name }); // the name is for a refusal that comes days later
    const said = ['create', 'move', 'done'].includes(action.kind) ? own + withRest(id, onTop) : own;
    const text = mail ? `${said}, guests get an email` : said;
    const note = before && { ...before, held: undoOf(id), wrote: skip ? [SKIP_BY_SERVICE] : [] };
    keepNote(id, note);
    if (skip) storeSkips({ ...loadSkips(), ...Object.fromEntries(note.keys.map((key) => [key, id])) });
    let refused = false;
    let takenBack = false;
    const undo = () => { takenBack = true; onUndo?.(); if (!refused) takeBack(id, { text: undone, name, days, entry, skip, wasDone: action.kind === 'done', tick: note?.tick, moot: () => refused }); };
    setStatus(text, 'ok', { undo });
    follow(done, {
      way: id, text, name, asked: action.kind, days, undo,
      ...(['edit', 'create'].includes(action.kind) ? { words: () => (takenBack ? null : action) } : {}),
      onDone() { dropNote(id); },
      onRefused(answer) { refused = true; changeRefused(id, answer, note); },
    });
    onChange();
  }

  // ---------- repeating events ----------

  let asking = null; // the move he is being asked about, which the day already shows
  let askedOf = null; // and what he is moving, as it was before that

  // The planner's own events never ask.
  const mustAsk = (entry) => entry.event.repeats && !isPlanned(entry);

  // The action with what he means by it, or null when he left.
  async function scoped(entry, action) {
    if (!mustAsk(entry)) return action;
    if (action.kind === 'move') { asking = action; askedOf = entry; onChange(); }
    let scope = null;
    try {
      scope = await ask(entry, action.kind);
    } finally {
      if (asking === action) asking = null;
      if (!scope) onChange();
    }
    return scope && { ...action, scope };
  }

  const named = ({ calendar, id, etag }) => ({ calendar, event: id, etag });
  const nameOf = (entry) => shortTitle(entry.title);
  const allOf = ({ scope }) => (scope === 'all' ? ', all of them' : '');

  // ---------- what he can do ----------

  const hasEnded = (entry) => effectiveState({ state: 'open', end: entry.end }, entry.day, today(), nowTallinn(now())) === 'done';

  // A plan is for what comes, so its blocks follow the planner's rules; his own events go anywhere.
  function wrongForPlan(entry, was, { start, end }) {
    if (dayOf(start) !== dayOf(end)) return SAY.noDay;
    if (start === was.start) return undefined; // only its length
    if (dayOf(start) < today()) return SAY.dayPassed;
    // Within today he may put it earlier: that is how he says when he really did it.
    const settled = dayOf(start) === entry.day && !hasEnded(entry) && entry.block?.state !== 'skipped' && !isAside(entry.block?.state);
    return !settled && dayOf(start) === today() && start.slice(11) <= nowTallinn(now()) ? SAY.timePassed : undefined;
  }

  /** Why that day does not take it at the time it has, or undefined: said while he still holds it. */
  function wrongDay(entry, day) {
    const times = newTimes(entry, { day });
    return wrongTimes(times) ?? (isPlanned(entry) ? wrongForPlan(entry, entry.event, times) : undefined);
  }

  // `alone`: of a repeating event only this one, and he was not asked.
  function sayPlace(entry, action, alone) {
    const { event } = entry;
    const name = nameOf(entry);
    const [day, at] = [dayOf(action.start), action.start.slice(11)];
    const longer = !entry.allDay && entry.pieces === 1 && lengthOf(action) !== lengthOf(event);
    if (longer && action.start === event.start) return `${name} ends at ${action.end.slice(11)} now`;
    const when = [day !== dayOf(event.start) && dayInText(day, today()), longer ? `${at}–${action.end.slice(11)}` : at];
    if (alone && day !== dayOf(event.start) && at === event.start.slice(11) && !longer) when.pop(); // it keeps its time: that goes without saying
    return `${name} moved to ${when.filter(Boolean).join(' ')}${alone ? ', only this one' : ''}`;
  }

  /** Puts it at `{ day, start, end }`: every drag, button and form. Without times it keeps its own. */
  async function place(shown, { mail = false, onTop = [], ...to }) {
    // A second try, while he is asked about the first, is one from where it really is.
    const again = asking && asking.event === shown.event.id && asking.calendar === shown.event.calendar;
    const entry = again ? askedOf : shown;
    const { event } = entry;
    if (!isDay(to.day) || ![to.start, to.end].every((t) => !t || t === '24:00' || CLOCK_RE.test(t))) return SAY.noTime;
    if (to.day < '1900') return SAY.year; // he typed 27: that is the year 27
    const times = newTimes(entry, to);
    const was = entry.pieces > 1 ? { start: `${entry.day}T${entry.start}`, end: `${entry.day}T${entry.end}` } : event;
    if (times.start === was.start && times.end === was.end) return undefined;
    const wrong = wrongTimes(times) ?? (isPlanned(entry) ? wrongForPlan(entry, was, times) : undefined);
    if (wrong) return wrong;

    // Only within its day can all of them move. While it waits it stands where he put it, and which day
    // Google has it on is not known here. One possible answer is no question.
    const asks = mustAsk(entry);
    const all = asks && !event.waits && dayOf(times.start) === dayOf(event.start);
    // Without a question nothing is awaited: a block that he lets go of has to stand there at once.
    const move = { kind: 'move', ...named(event), ...times, mail, ...(asks && !all ? { scope: 'one' } : {}) };
    const action = all ? await scoped(entry, move) : move;
    if (!action) return undefined;
    // Moved in its day, it is still to come, whatever the file says until it is read again.
    const state = dayOf(times.start) === entry.day ? entry.block?.state : 'open';
    send(action, {
      text: sayPlace(entry, action, asks && !all) + allOf(action), onTop, undone: `${nameOf(entry)} is back as it was`, name: nameOf(entry),
      days: [...new Set([entry.day, dayOf(times.start)])], entry, lifts: state === 'open' ? undefined : state,
    });
    return undefined;
  }

  // What an older skip of this block left here does not count for a new one.
  function forgetSkips(entry) {
    const keys = keysOf(entry);
    dropSkips((key) => keys.includes(key));
    dropNotes((_, note) => note.refused && note.keys.some((key) => keys.includes(key)));
  }

  // An ended block stays in Google: that it was skipped is only the plan's to know.
  function markSkipped(entry) {
    const { day, block, title } = entry;
    forgetSkips(entry);
    unlift(entry);
    const old = files.ticks(day)[block.id] ?? block;
    mark(day, block, 'skipped', '');
    setStatus(`${shortTitle(title)} skipped`, 'ok', { undo() { mark(day, block, old.state, old.reason); onChange(); } });
    onChange();
  }

  /** Remove for an event, Skip for a planned block. */
  async function remove(entry, { mail = false } = {}) {
    const planned = isPlanned(entry);
    const name = nameOf(entry);
    if (planned && hasEnded(entry)) {
      if (!entry.block) return SAY.noLine(name); // he moved it in Google, and the planner has not seen it yet
      markSkipped(entry);
      return undefined;
    }

    const action = await scoped(entry, { kind: 'delete', ...named(entry.event), mail });
    if (!action) return undefined;
    if (planned) forgetSkips(entry);
    send(action, {
      text: planned ? `${name} skipped` : `${name} removed${allOf(action)}`, undone: `${name} is back`, name, days: [entry.day],
      entry: planned ? entry : undefined, skip: planned,
    });
    return undefined;
  }

  /** The action that took this block out, if this phone knows it. */
  function skipOf(entry) {
    const skips = loadSkips();
    return keysOf(entry).map((key) => skips[key]).find(Boolean);
  }

  /** Why he skipped it, as he types: saved in the day file. Without a word there is nothing to save. */
  function reason(entry, text) {
    const { day, block } = entry;
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean && !files.ticks(day)[block.id] && !inFile(day, block.id)?.reason) return;
    // Any of these can be the one that is saved, and has to go again if Google refuses the skip.
    const id = skipOf(entry);
    const note = loadNotes()[id];
    if (note) keepNote(id, { ...note, wrote: [...note.wrote, { state: 'skipped', reason: clean }] });
    mark(day, block, 'skipped', clean);
  }

  /** Takes back the very skip that this phone made; false when it knows of none: then it is a request. */
  function undoSkip(entry) {
    const id = skipOf(entry);
    if (!id) return false;
    if (entry.block) dropWaiting(entry.day, entry.block);
    const name = nameOf(entry);
    takeBack(id, { text: `${name} is back`, name, days: [entry.day], entry, skip: true });
    return true;
  }

  /** Changes the name, description or place. Only what differs from what he was shown is sent. */
  async function edit(entry, { title, description, place: where, mail = false }) {
    const { event } = entry;
    // As the fields give them back: a large one with its own line ends, a small one without any.
    const lines = (s) => s.replace(/\r\n?/g, '\n');
    const line = (s) => s.replace(/[\r\n]/g, '');
    const texts = {};
    if (title !== undefined && line(title) !== line(entry.title) && line(title).trim() !== line(event.title).trim()) texts.title = title.trim();
    if (description !== undefined && lines(description) !== lines(plainText(event.description))) texts.description = description;
    if (where !== undefined && line(where) !== line(event.place)) texts.place = where;
    if (texts.title === '') return SAY.noName;
    if (!Object.keys(texts).length) return undefined;

    const action = await scoped(entry, { kind: 'edit', ...named(event), ...texts, mail });
    if (!action) return undefined;
    const name = nameOf(entry);
    send(action, {
      text: (texts.title ? `${name} renamed to ${texts.title}` : `${name} changed`) + allOf(action),
      undone: `${name} is back as it was`, name, days: [entry.day],
    });
    return undefined;
  }

  /** A new event in his main calendar: `{ title, start, end, place?, description? }`, times as '2026-12-24T15:00'. */
  async function create({ title, start, end, place: where, description, mail = false }) {
    const name = title.trim();
    if (!name) return SAY.noName;
    if (![start, end].every(isMoment)) return SAY.noTime;
    const wrong = wrongTimes({ start, end });
    if (wrong) return wrong;
    const calendar = mainCalendar(store.calendars, who());
    if (!calendar) return SAY.noCalendar;
    const day = dayOf(start);
    const when = [day !== today() && dayInText(day, today()), start.slice(11)].filter(Boolean).join(' ');
    send({ kind: 'create', calendar, title: name, start, end, ...(where ? { place: where } : {}), ...(description ? { description } : {}), mail }, {
      text: `${name} added, ${when}`, undone: `${name} is gone again`, name, days: [day],
    });
    return undefined;
  }

  /** Whether Google can be told of it; else a Done is only a tick. */
  const canEnd = ({ event, copy }) => store.signedIn && store.can('done') && !!event && !copy;

  /**
   * He is done with a planned block: it ends `at` this time, HH:MM, and the rest of the day counts from there.
   * `began`: when he got to it (beganOf in lib/done.mjs), or null.
   */
  function end(entry, { at, began = null }) {
    const { day, block } = entry;
    const name = nameOf(entry);
    if (canEnd(entry)) {
      if (keysOf(entry).some((key) => store.marks().get(key)?.state === 'done')) return undefined; // tapped twice
      const about = { ended: `${day}T${at}`, ...(began && began <= at ? { began: `${day}T${began}` } : {}) };
      send({ kind: 'done', ...named(entry.event), calendar: 'schedule', ...about }, { text: `${name} done`, undone: `${name} is back as it was`, name, days: [day], entry });
      return undefined;
    }
    if (!block) return SAY.noLine(name);
    const old = files.ticks(day)[block.id] ?? block;
    mark(day, block, 'done');
    setStatus(store.signedIn ? `${name} done` : SAY.doneHere(name), 'ok', { undo() { mark(day, block, old.state, old.reason); onChange(); } });
    onChange();
    return undefined;
  }

  /** His workout runs longer than planned: it ends `at` this time and the rest moves. `onUndo`: he did not want that. */
  function goOn(entry, at, onUndo) {
    const { event, day } = entry;
    const name = nameOf(entry);
    const action = { kind: 'move', ...named(event), start: event.start, end: `${day}T${at}`, goOn: true, mail: false, ...(event.repeats ? { scope: 'one' } : {}) };
    send(action, { text: `${name} goes on until ${at}`, undone: `${name} is back as it was`, name, days: [day], entry, onUndo });
  }

  /** Puts the rest of this day in order as it stands now; gives a text when there is nothing to do, or no way. */
  function repair(day, said) {
    if (!store.signedIn) return SAY.signInHere;
    // Without the day nothing is known to be in order.
    if (!files.parsed(day) || !store.events(day, day)) return SAY.dayUnknown;
    const action = { kind: 'repair', calendar: 'schedule', days: [day] };
    const rest = store.preview(action);
    if (!rest) return FITS;
    const n = others(rest);
    const text = ['The day is in order', n && `${n} moved`, noRoom(rest)].filter(Boolean).join(', ');
    send(action, { text, undone: 'The day is back as it was', name: 'The day', days: [day] });
    said?.(text);
    return undefined;
  }

  return {
    place, wrongDay, remove, edit, create, end, canEnd, goOn, repair, reason, undoSkip,
    /** For signing out: what was written down about his changes goes. */
    clear() {
      for (const { day, item, held } of Object.values(loadNotes())) if (item && held && files.ticks(day)[item.id]?.held === held) dropTick(day, item);
      writeJson(NOTES_KEY, null);
      lifted.clear();
      written.clear();
    },
    /**
     * The event went away while he wrote: what he had changed, `texts`, becomes one of the refusals().
     * `day`: where he had it; `is`: the event as it is now, if the phone has it; `known`: his calendar is on the phone; `id`: of the refused change that he was writing on.
     */
    keepWords({ calendar, id: event }, name, texts, { day, is, known, id = `typed ${calendar} ${event}` }) {
      const refused = { ok: false, kind: !store.signedIn ? 'signedOut' : !known ? 'service' : is ? 'changed' : 'left', day, ...(is ? { event: is } : {}) };
      written.set(id, { id, path: 'change', action: { kind: 'edit', calendar, event, day, ...texts, name }, refused });
    },
    /** The events with the move he is being asked about: the block stands there until he leaves. */
    withAsked: (events) => (asking && events ? applyWaiting(events, [{ id: '', path: 'change', action: asking }], store.calendars) : events),
    /**
     * What a planned block's mark is while the day file does not know it yet: 'skipped', 'open', or null
     * when the file is right.
     */
    markOf(entry) {
      const keys = keysOf(entry);
      const { day, block } = entry;
      if (block && correct((note) => note.day === day && note.item.id === block.id)) return files.ticks(day)[block.id]?.state ?? null;
      // What is done or on another day in the file keeps that mark, as the service leaves it.
      // His skip stands until the planner has placed the block again, at its line's time. Any other event
      // with its label is a copy.
      const placed = entry.event && entry.event.start === `${day}T${block?.start}`;
      if (!placed && (block?.state ?? 'open') === 'open' && skipOf(entry)) return 'skipped';
      const old = keys.map((key) => lifted.get(key)).find(Boolean);
      if (!old) return null;
      if (entry.block?.state === old) return 'open';
      unlift(entry); // the file has been corrected
      return null;
    },
    /** Whether this block's skip on this phone took its event out of Google. */
    hasRemoved: (entry) => !!skipOf(entry),
    /**
     * What was refused after it had waited, and what he wrote that is not in Google:
     * `{ id, text, kind, words?, now?, gone?, dismiss }[]`, each a line that stays until he has done something with
     * it. `words`: the edit or the new event as he wrote it; `now`: the event as the answer has it; `gone`: it is deleted. What the phone still had of such a change goes back to how it was.
     */
    async refusals() {
      correct(() => true);
      await settleAccepted();
      const items = [...(await store.refused()).filter((i) => !written.has(i.id)), ...written.values()];
      // A change that was refused, and its undo as well: that is one thing to tell.
      const undosOf = (id) => items.filter((i) => i.path === 'undo' && i.action.of === id).map((i) => i.id);
      const told = new Set(items.filter((i) => i.path !== 'undo').flatMap((i) => undosOf(i.id)));
      // One whose answer has only just come is told by follow().
      const own = items.filter((i) => !told.has(i.id) && !onTheirWay.has(i.path === 'undo' ? undoOf(i.action.of) : i.id));
      // The last first, so that each finds the block as it was after the one before it.
      for (const { id, path, action, refused } of [...own].reverse()) {
        if (path === 'undo') undoRefused(action.of, refused); else changeRefused(id, refused);
      }
      return own.map((i) => refusalOf(i, i.path === 'undo' ? [] : undosOf(i.id)));
    },
  };
}
