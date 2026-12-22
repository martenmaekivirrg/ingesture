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
const SECTIONS = { goals: 'goals', evening: 'evening', 'recent cardio': 'cardio', events: 'events', calendar: 'record', receipt: 'receipt' };
const RECEIPT_RE = /^- (moved|not placed|skipped|new|changed|gone): (.*?)\s*(?:%%(.*?)%%)?\s*$/;
// An unquoted value runs up to the next `key:` word, because the schedule routine writes
// multi-word values bare (`split:Shoulders and biceps fixed:yes`).
const META_RE = /([A-Za-z_][\w-]*):(?:"((?:[^"\\]|\\.)*)"|(\S+(?:\s+(?![A-Za-z_][\w-]*:)\S+)*))/g;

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
    if (mark.why !== undefined) item.why = mark.why;
    if (meta.was !== undefined) item.was = meta.was;
    if (meta.fixed === 'yes') item.fixed = true;
    items.push(item);
  }
  const revision = parseInt(fm.revision, 10);
  return {
    date: fm.date || null,
    revision: Number.isFinite(revision) ? revision : 0,
    items,
    notes: notes.join('\n').trim(),
    evening,
    recentCardio,
    events: record ?? calendar,
    receipt,
  };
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
    const gone = ['by', 'to', 'why'];
    if (state !== 'skipped' || reason !== undefined || parseMeta(m[5]).by === 'planner') gone.push('skip');
    let meta = dropMeta(m[5], gone);
    if (state === 'skipped' && reason) meta = `${meta} skip:${quote(reason)}`;
    lines[i] = `${m[1]}${STATE_TO_BOX[state]}${m[3]}${m[4]}%%${meta}%%${m[6]}`;
    return lines.join('');
  }
  return text;
}

export function applyTicks(text, ticks) {
  const known = new Set(parseDay(text).items.map((i) => i.id));
  const missing = [];
  let out = text;
  for (const [id, t] of Object.entries(ticks)) {
    if (!known.has(id)) { missing.push(id); continue; }
    out = setState(out, id, t.state, t.reason);
  }
  return { text: out, missing };
}
