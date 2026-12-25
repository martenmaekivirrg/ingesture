// Day file library: parse and edit schedule/YYYY/MM-Mon/YYYY-MM-DD.md (the contract between
// the app and the schedule routine). Pure functions, work in the browser and in Node.
// A "day" is a YYYY-MM-DD string in Europe/Tallinn time.

import { tallinnParts } from './capture.mjs';

// `[>]` is an activity that is not at its old time any more and that he did not skip: moved to
// another day (`to:`) or not placed. Only the schedule routine writes it; the app writes the rest.
const BOX_TO_STATE = { ' ': 'open', x: 'done', '-': 'skipped', '>': 'unplaced' };
const STATE_TO_BOX = { open: ' ', done: 'x', skipped: '-' };

// - [ ] <text> %%<meta>%%
export const ITEM_RE = /^- \[( |x|-|>)\] (.*?)\s*%%(.*?)%%\s*$/;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^(\d{2}:\d{2})\s*[–-]\s*(\d{2}:\d{2})\b/;
const EVENT_RE = /^- (?:(\d{2}:\d{2})\s*[–-]\s*(\d{2}:\d{2})|all day:)\s+(.*?)\s*$/;
const SECTIONS = { goals: 'goals', evening: 'evening', 'recent cardio': 'cardio', events: 'events', calendar: 'record', receipt: 'receipt', matters: 'matters' };
const RECEIPT_RE = /^- (moved|not placed|skipped|new|changed|gone): (.*?)\s*(?:%%(.*?)%%)?\s*$/;
// An unquoted value runs up to the next `key:` word, because the schedule routine writes
// multi-word values bare (`split:Shoulders and biceps fixed:yes`).
const META_RE = /([A-Za-z_][\w-]*):(?:"((?:[^"\\]|\\.)*)"|(\S+(?:\s+(?![A-Za-z_][\w-]*:)\S+)*))/g;

// The marks a repair of the day needs. A value that is not of its form is left out, as if not there.
const CLOCK = '(?:[01]\\d|2[0-3]):[0-5]\\d';
const CLOCK_RE = new RegExp(`^${CLOCK}$`);
const RANGE_RE = new RegExp(`^(${CLOCK})-(${CLOCK})$`);
const PRIORITY_RE = /^([1-4](\.5)?|5)$/; // 1 to 5, half steps allowed
const LATE_RE = /^(bar|chill)$/;
const KIND_RE = /^(training|study|food|recovery)$/;
const MATTER_RE = /^[1-3]\.\s+(\S+)\s*$/;

const formed = (re, value) => (re.test(value ?? '') ? value : undefined);

function range(value) {
  const m = String(value).trim().match(RANGE_RE);
  return m && m[1] < m[2] ? { start: m[1], end: m[2] } : undefined;
}

function ranges(value) {
  const all = value?.split(',').map(range);
  return all?.every(Boolean) ? all : undefined;
}

// Only what is there: a key with no value is not set at all.
function assignFound(target, found) {
  for (const [key, value] of Object.entries(found)) if (value !== undefined) target[key] = value;
}

function marksOf(meta) {
  return {
    pr: PRIORITY_RE.test(meta.pr ?? '') ? Number(meta.pr) : undefined,
    win: ranges(meta.win),
    pc: meta.pc === 'yes' || undefined,
    after: formed(/^\S+$/, meta.after),
    evening: meta.evening === 'yes' || undefined,
    asked: formed(CLOCK_RE, meta.asked),
    fill: meta.fill === 'yes' || undefined,
    began: formed(CLOCK_RE, meta.began),
    ended: formed(CLOCK_RE, meta.ended),
    len: /^[1-9]\d*$/.test(meta.len ?? '') ? Number(meta.len) : undefined,
  };
}

// In a file from before `evening:`, the evening routines are told by what they are.
function looksEvening(item) {
  if (item.routine === 'meditation' || item.routine === 'journaling') return true;
  // Bedtime can be after midnight, so an early-morning reading is one too.
  const late = item.start >= '20:00' || item.start < '05:00';
  return item.routine === 'reading' && late && !/^extra reading\b/i.test(item.text.replace(TIME_RE, '').trim());
}

/** Whether a block of `parseDay` is an evening routine, which only he moves. */
export function isEvening(item) {
  return item.evening === true;
}

/**
 * Whether what starts at `start` before five belongs to the night after its day: a planned block of a day
 * file does, unless he is up by then (`wake`, the file's own); what he asked for stands on the file's date.
 * Without a `line`, for an event on a date: whether it still belongs to the night of the day before,
 * where `wake` is that of the event's date.
 */
export function isNightAfter(start, wake, line) {
  const planned = !line || line.routine !== undefined || line.goal !== undefined;
  return start < '05:00' && planned && !(wake && wake <= start);
}

export function todayTallinn(date) {
  const p = tallinnParts(date);
  return `${p.year}-${p.month}-${p.day}`;
}

export function addDays(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d, 12) + n * 86400000);
  return t.toISOString().slice(0, 10);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `2026-12-06` → `schedule/2026/12-Dec/2026-12-06.md` (one folder per year, one per month). */
export function dayPath(day) {
  const [y, m] = day.split('-');
  return `schedule/${y}/${m}-${MONTHS[Number(m) - 1]}/${day}.md`;
}

/**
 * What a line means now. Done by default: an open schedule block counts as done once it has
 * ended (or its day has passed), unless it was skipped. Goal lines are tasks: only a tick
 * completes them. `day`, `today`: YYYY-MM-DD; `now`: HH:MM, both Europe/Tallinn.
 */
export function effectiveState(item, day, today, now) {
  if (item.state !== 'open' || item.section === 'goals') return item.state;
  if (day < today) return 'done';
  if (day === today && item.end && item.end <= now) return 'done';
  return 'open';
}

/** `routine:gym split:"Legs"` → `{ routine: 'gym', split: 'Legs' }` (also used by lib/week.mjs). */
export function parseMeta(meta) {
  const out = {};
  for (const m of meta.matchAll(META_RE)) {
    out[m[1]] = m[2] !== undefined ? unquote(m[2]) : m[3];
  }
  return out;
}

// The comment without the given keys. A key's name inside a quoted value is text and stays.
export function dropMeta(meta, keys) {
  let out = '';
  let at = 0;
  for (const m of meta.matchAll(META_RE)) {
    if (!keys.includes(m[1])) continue;
    out += meta.slice(at, m.index).trimEnd();
    at = m.index + m[0].length;
  }
  return out + meta.slice(at);
}

/** The comment's keys, each with its words as they stand in the line: `split` → `split:"Legs"`. */
export const metaParts = (meta) => new Map([...meta.matchAll(META_RE)].map((m) => [m[1], m[0]]));

/**
 * What a line's mark means, with the day it moved to and the reason. In files from before `[>]` the
 * routine wrote its own drops (`by:planner`) and moves (`moved to <day>`) as skipped: they are not.
 */
function markOf(box, meta) {
  const state = BOX_TO_STATE[box];
  if (box === '>') return { state: DAY_RE.test(meta.to ?? '') ? 'moved' : state, to: meta.to, why: meta.why };
  if (box !== '-') return { state };
  const to = meta.skip?.match(/^moved to (\d{4}-\d{2}-\d{2})\b/)?.[1];
  if (to) return { state: 'moved', to };
  return meta.by === 'planner' ? { state: 'unplaced', why: meta.skip } : { state, reason: meta.skip };
}

function unquote(s) {
  try { return JSON.parse(`"${s}"`); } catch { return s; }
}

function frontMatter(lines) {
  const fm = {};
  if (lines[0] !== '---') return { fm, body: 0 };
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === '---') return { fm, body: i + 1 };
    const m = lines[i].match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (m) fm[m[1]] = m[2].trim();
  }
  return { fm: {}, body: 0 }; // unterminated front matter: treat everything as body
}

/**
 * The day in order: blocks as the file lists them, each calendar event before the first block
 * that starts later (all day first). Returns `{ item }` and `{ event }` entries.
 */
export function timeline(items, events) {
  const rest = [...events];
  const out = [];
  for (const item of items) {
    while (rest.length && (rest[0].start ?? '') < (item.start ?? '')) out.push({ event: rest.shift() });
    out.push({ item });
  }
  return out.concat(rest.map((event) => ({ event })));
}

export function parseDay(text) {
  const lines = text.split(/\r?\n/);
  const { fm, body } = frontMatter(lines);
  const items = [];
  const notes = [];
  let section = 'schedule';
  let inNotes = false;
  let evening = null;
  const recentCardio = []; // ## Recent cardio: Strava sessions the routine wrote from Wellness Project
  const calendar = []; // ## Events: what his other calendars hold, written by the planner
  let record = null; // ## Calendar: what a past day held; wins over ## Events
  let receipt = null; // ## Receipt: what the last run that changed the day did, written by a script
  let eveningLine = 0; // content lines seen in ## Evening
  const matters = []; // ## Matters: the ids of what matters today, written by the planner
  let marked = false; // some line carries `evening:yes`, so only that mark counts
  for (let i = body; i < lines.length; i++) {
    const line = lines[i];
    const h = line.match(/^##\s+(.*?)\s*$/);
    if (h) {
      inNotes = /^notes$/i.test(h[1]);
      section = SECTIONS[h[1].toLowerCase()] ?? 'schedule';
      if (section === 'record') record = [];
      if (section === 'receipt') receipt = { at: null, lines: [], stayed: 0 };
      if (section === 'evening') { evening = { energy: null, note: '' }; eveningLine = 0; }
      continue;
    }
    if (inNotes) { notes.push(line); continue; }
    if (section === 'evening') {
      if (!line.trim()) continue;
      // Only the section's first line can be the energy: a sentence starting "Energy: low" stays the sentence.
      const e = eveningLine++ === 0 && line.match(/^energy:\s*(\S*)\s*$/i);
      if (e) evening.energy = /^[1-5]$/.test(e[1]) ? Number(e[1]) : null;
      else if (!evening.note) evening.note = line.trim();
      continue;
    }
    if (section === 'matters') {
      const id = line.match(MATTER_RE)?.[1];
      if (id && matters.length < 3) matters.push(id);
      continue;
    }
    if (section === 'cardio') { if (line.startsWith('- ')) recentCardio.push(line.slice(2).trim()); continue; }
    if (section === 'events' || section === 'record') {
      const e = line.match(EVENT_RE);
      if (e) (section === 'record' ? record : calendar).push(e[1] ? { start: e[1], end: e[2], title: e[3] } : { allDay: true, title: e[3] });
      continue;
    }
    if (section === 'receipt') {
      const r = line.match(RECEIPT_RE);
      if (r) receipt.lines.push({ kind: r[1], text: r[2], id: parseMeta(r[3] ?? '').id });
      else if (/^at: \S/.test(line)) receipt.at = line.slice(4).trim();
      else if (/^- stayed: \d+$/.test(line)) receipt.stayed = Number(line.slice(10));
      continue;
    }
    const m = line.match(ITEM_RE);
    if (!m) continue;
    const meta = parseMeta(m[3]);
    if (!meta.id) continue;
    const mark = markOf(m[1], meta);
    const item = { id: meta.id, state: mark.state, text: m[2], section };
    const t = m[2].match(TIME_RE);
    if (t) { item.start = t[1]; item.end = t[2]; }
    if (meta.goal !== undefined) item.goal = meta.goal;
    if (meta.routine !== undefined) item.routine = meta.routine;
    if (meta.split !== undefined) item.split = meta.split;
    if (mark.reason !== undefined) item.reason = mark.reason;
    if (mark.state === 'moved') item.to = mark.to;
    else if (mark.to !== undefined) item.unread = true; // it went somewhere, but nobody can say where
    if (mark.why !== undefined) item.why = mark.why;
    else if (mark.state === 'open' && meta.why !== undefined) item.why = meta.why; // the planner moved what he had put
    if (mark.state === 'unplaced' && meta.left === 'yes') item.left = true; // he left it out for this day
    if (meta.was !== undefined) item.was = meta.was;
    assignFound(item, marksOf(meta));
    if (item.evening) marked = true;
    if (meta.fixed === 'yes') {
      // A planned block he moved is not locked: older files said `fixed:yes` where `asked:` is meant.
      const planned = meta.routine !== undefined || meta.goal !== undefined;
      if (planned && item.start) item.asked ??= item.start;
      else item.fixed = true;
    }
    if (item.asked) delete item.fixed;
    items.push(item);
  }
  if (!marked) for (const item of items) if (looksEvening(item)) item.evening = true;
  const revision = parseInt(fm.revision, 10);
  const day = {
    date: fm.date || null,
    revision: Number.isFinite(revision) ? revision : 0,
    items,
    notes: notes.join('\n').trim(),
    evening,
    recentCardio,
    events: record ?? calendar,
    receipt,
    matters,
  };
  assignFound(day, {
    until: formed(CLOCK_RE, fm.until),
    home: formed(CLOCK_RE, fm.home), // 30 minutes after the last lesson
    wake: formed(CLOCK_RE, fm.wake),
    lateNight: formed(LATE_RE, fm.late_night),
    away: range(fm.away),
    kind: formed(KIND_RE, fm.kind),
  });
  return day;
}

// ---------- evening line ----------
// The last section of a day file, written by the app and never by the routine:
//   ## Evening
//   energy: 3
//   Long day, the gym felt heavy.
// Both lines are optional; a section with neither is not written.

const EVENING_MAX = 200;

/** The sentence as stored: one line, at most 200 characters, never starting like a heading. */
export function cleanNote(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim().replace(/^#+\s*/, '').slice(0, EVENING_MAX).trim();
}

/** The file with its `## Evening` section replaced (always placed last), or removed when empty. */
export function setEvening(text, { energy, note }) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^##\s+evening\s*$/i.test(l));
  let head = text;
  if (start >= 0) {
    // Cut the section out by character offsets, so every other line keeps its own line ending.
    const offset = (n) => lines.slice(0, n).reduce((sum, l) => sum + l.length + (text.startsWith('\r\n', sum + l.length) ? 2 : 1), 0);
    const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
    head = text.slice(0, offset(start)) + (end >= 0 ? text.slice(offset(end)) : '');
  }
  head = head.replace(/(\r?\n)*$/, '');
  const body = [];
  const clean = cleanNote(note);
  if (Number.isInteger(energy) && energy >= 1 && energy <= 5) body.push(`energy: ${energy}`);
  // A sentence starting "energy:" alone would read as the energy line: an empty one goes first.
  else if (/^energy:/i.test(clean)) body.push('energy:');
  if (clean) body.push(clean);
  if (!body.length) return head + nl;
  return [head, '', '## Evening', ...body].join(nl) + nl;
}

function quote(reason) {
  return JSON.stringify(String(reason).replace(/%+/g, '%'));
}

export function setState(text, id, state, reason) {
  if (!Object.hasOwn(STATE_TO_BOX, state)) return text;
  // Split keeping each line's own ending, so mixed LF/CRLF files survive byte for byte.
  const lines = text.split(/(\r?\n)/);
  for (let i = 0; i < lines.length; i += 2) {
    const m = lines[i].match(/^(- \[)( |x|-|>)(\] .*?)(\s*)%%(.*?)%%(\s*)$/);
    if (!m || parseMeta(m[5]).id !== id) continue;
    // Any change made in the app is his own, so the planner's marks for its drops and moves go:
    // a block he puts back and later skips must count as his skip.
    const gone = ['by', 'to', 'why', 'left'];
    if (state !== 'skipped' || reason !== undefined || parseMeta(m[5]).by === 'planner') gone.push('skip');
    let meta = dropMeta(m[5], gone);
    if (state === 'skipped' && reason) meta = `${meta} skip:${quote(reason)}`;
    lines[i] = `${m[1]}${STATE_TO_BOX[state]}${m[3]}${m[4]}%%${meta}%%${m[6]}`;
    return lines.join('');
  }
  return text;
}

/** He leaves out a block that has no place: it is not skipped, but nothing brings it back that day. */
export function setLeft(text, id) {
  return text.replace(/^(- \[>\] .*?%%)(.*?)(%%\s*)$/gm, (line, head, meta, tail) => {
    const is = parseMeta(meta);
    return is.id !== id || is.to || is.left ? line : `${head}${meta.trimEnd()} left:yes${tail}`;
  });
}

/**
 * The file with his marks: `{ text, missing, early }`. `missing`: ids that are not in it. `early`: what he left
 * out while the file still has it in the day: the calendar service is about to write that it has no place.
 */
export function applyTicks(text, ticks) {
  const known = new Map(parseDay(text).items.map((i) => [i.id, i]));
  const missing = [];
  const early = [];
  let out = text;
  for (const [id, t] of Object.entries(ticks)) {
    if (!known.has(id)) { missing.push(id); continue; }
    if (t.state !== 'left') out = setState(out, id, t.state, t.reason);
    else if (known.get(id).state === 'open') early.push(id);
    else out = setLeft(out, id);
  }
  return { text: out, missing, early };
}
