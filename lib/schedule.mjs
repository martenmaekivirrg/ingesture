// Day file library: parse and edit schedule/YYYY/MM-Mon/YYYY-MM-DD.md (the contract between
// the app and the schedule routine). Pure functions, work in the browser and in Node.
// A "day" is a YYYY-MM-DD string in Europe/Tallinn time.

import { tallinnParts } from './capture.mjs';

const BOX_TO_STATE = { ' ': 'open', x: 'done', '-': 'skipped' };
const STATE_TO_BOX = { open: ' ', done: 'x', skipped: '-' };

// - [ ] <text> %%<meta>%%
const ITEM_RE = /^- \[( |x|-)\] (.*?)\s*%%(.*?)%%\s*$/;
const TIME_RE = /^(\d{2}:\d{2})\s*[–-]\s*(\d{2}:\d{2})\b/;
const META_RE = /([A-Za-z_][\w-]*):(?:"((?:[^"\\]|\\.)*)"|(\S+))/g;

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

function parseMeta(meta) {
  const out = {};
  for (const m of meta.matchAll(META_RE)) {
    out[m[1]] = m[2] !== undefined ? unquote(m[2]) : m[3];
  }
  return out;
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

export function parseDay(text) {
  const lines = text.split(/\r?\n/);
  const { fm, body } = frontMatter(lines);
  const items = [];
  const notes = [];
  let section = 'schedule';
  let inNotes = false;
  for (let i = body; i < lines.length; i++) {
    const line = lines[i];
    const h = line.match(/^##\s+(.*?)\s*$/);
    if (h) {
      inNotes = /^notes$/i.test(h[1]);
      section = /^goals$/i.test(h[1]) ? 'goals' : 'schedule';
      continue;
    }
    if (inNotes) { notes.push(line); continue; }
    const m = line.match(ITEM_RE);
    if (!m) continue;
    const meta = parseMeta(m[3]);
    if (!meta.id) continue;
    const item = { id: meta.id, state: BOX_TO_STATE[m[1]], text: m[2], section };
    const t = m[2].match(TIME_RE);
    if (t) { item.start = t[1]; item.end = t[2]; }
    if (meta.goal !== undefined) item.goal = meta.goal;
    if (meta.routine !== undefined) item.routine = meta.routine;
    if (meta.skip !== undefined) item.reason = meta.skip;
    items.push(item);
  }
  const revision = parseInt(fm.revision, 10);
  return {
    date: fm.date || null,
    revision: Number.isFinite(revision) ? revision : 0,
    items,
    notes: notes.join('\n').trim(),
  };
}

function quote(reason) {
  return JSON.stringify(String(reason).replace(/%+/g, '%'));
}

export function setState(text, id, state, reason) {
  if (!Object.hasOwn(STATE_TO_BOX, state)) return text;
  // Split keeping each line's own ending, so mixed LF/CRLF files survive byte for byte.
  const lines = text.split(/(\r?\n)/);
  for (let i = 0; i < lines.length; i += 2) {
    const m = lines[i].match(/^(- \[)( |x|-)(\] .*?)(\s*)%%(.*?)%%(\s*)$/);
    if (!m || parseMeta(m[5]).id !== id) continue;
    let meta = m[5];
    if (state !== 'skipped' || reason !== undefined) {
      meta = meta.replace(/\s*\bskip:(?:"(?:[^"\\]|\\.)*"|\S+)/, '');
    }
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
