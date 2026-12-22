// Week plan library: read schedule/weeks/<YYYY-Www>-plan.md, the routine's draft of the week
// (one section per day, day-file lines without the box and the id). Pure functions, browser and Node.
// A "day" is a YYYY-MM-DD string; a "week" an ISO week like 2026-W50 (Monday first).

import { addDays, parseMeta } from './schedule.mjs';

const DAY_HEADING = /^##\s+(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+(\d{4}-\d{2}-\d{2})\s*$/;
// - HH:MM–HH:MM <title> [%%<meta>%%]   (no tick box: a draft cannot be ticked)
const LINE = /^- (\d{2}:\d{2})\s*[–-]\s*(\d{2}:\d{2})\s+(.*?)\s*(?:%%(.*?)%%)?\s*$/;

const utcNoon = (day) => { const [y, m, d] = day.split('-').map(Number); return Date.UTC(y, m - 1, d, 12); };

/** `2026-12-07` → `2026-W50`. The week belongs to the year of its Thursday (ISO 8601). */
export function isoWeek(day) {
  const t = new Date(utcNoon(day));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7)); // that week's Thursday
  const year = t.getUTCFullYear();
  const n = Math.ceil(((t - Date.UTC(year, 0, 1, 12)) / 864e5 + 1) / 7);
  return `${year}-W${String(n).padStart(2, '0')}`;
}

/** `2026-W50` → the 7 dates Monday to Sunday. Week 1 is the week holding 4 January. */
export function weekDays(week) {
  const [year, n] = week.split('-W').map(Number);
  const jan4 = `${year}-01-04`;
  const monday1 = addDays(jan4, 1 - (new Date(utcNoon(jan4)).getUTCDay() || 7));
  const monday = addDays(monday1, (n - 1) * 7);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** `2026-W50` → `7–13 December`; across months `30 November–6 December`. */
export function weekRange(week) {
  const days = weekDays(week);
  const [, m1, d1] = days[0].split('-').map(Number);
  const [, m2, d2] = days[6].split('-').map(Number);
  return `${m1 === m2 ? d1 : `${d1} ${MONTHS[m1 - 1]}`}–${d2} ${MONTHS[m2 - 1]}`;
}

export function weekPlanPath(week) {
  return `schedule/weeks/${week}-plan.md`;
}

/** The plan's week, revision, `## Focus` text and blocks per day (`{ start, end, text, routine?, goal? }`). */
export function parseWeekPlan(text) {
  const lines = text.split(/\r?\n/);
  const fm = {};
  let i = 0;
  if (lines[0] === '---') {
    const close = lines.indexOf('---', 1);
    if (close > 0) {
      for (const l of lines.slice(1, close)) {
        const m = l.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
        if (m) fm[m[1]] = m[2].trim();
      }
      i = close + 1;
    }
  }
  const days = {};
  const focus = [];
  let section = null; // 'focus', a date, or null (any other section)
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (/^##\s/.test(line)) {
      const d = line.match(DAY_HEADING);
      section = d ? d[1] : /^##\s+focus\s*$/i.test(line) ? 'focus' : null;
      if (d) days[d[1]] ??= [];
      continue;
    }
    if (section === 'focus') { if (line.trim()) focus.push(line.trim()); continue; }
    if (!section) continue;
    const m = line.match(LINE);
    if (!m) continue;
    const item = { start: m[1], end: m[2], text: `${m[1]}–${m[2]} ${m[3]}` };
    const meta = m[4] ? parseMeta(m[4]) : {};
    if (meta.routine !== undefined) item.routine = meta.routine;
    if (meta.goal !== undefined) item.goal = meta.goal;
    if (meta.split !== undefined) item.split = meta.split;
    days[section].push(item);
  }
  const revision = parseInt(fm.revision, 10);
  return { week: fm.week || null, revision: Number.isFinite(revision) ? revision : 0, focus: focus.join('\n'), days };
}

/**
 * Where a day's blocks come from. The routine plans the whole week into day files, so the file
 * wins; the plan's draft only stands in for a day that has none yet.
 */
export function daySource({ hasFile, hasPlan }) {
  return hasFile ? 'file' : hasPlan ? 'plan' : 'none';
}
