// Cardio (routines/running-cardio/running-cardio.md in the vault): the target for each kind of
// session from the note's week table, and sessions logged in its `## Log`. Pure functions.
//   - 2026-12-07: Tempo run 5.2 km · 30:00 · 5:46/km · effort 7
//   - 2026-12-07: Bike 18 km · 40:00 · 27.0 km/h · effort 7
// The routine writes Strava sessions (from Wellness Project) in the same form into the day file's
// `## Recent cardio`, labelled `Run` or `Bike`.

import { upsertLogLine } from './notefile.mjs';

export const KINDS = { easy: 'Easy run', tempo: 'Tempo run', long: 'Long run', bike: 'Bike' };
const KIND_OF_LABEL = new Map(Object.entries(KINDS).map(([k, l]) => [l, k]));
const PACE = /(\d{1,2}:\d{2})\s*\/km/;

/** The kind of session a block title names; a plain run is easy. */
export function kindOf(title) {
  if (/bike|ride|ratas/i.test(title)) return 'bike';
  if (/tempo/i.test(title)) return 'tempo';
  if (/long/i.test(title)) return 'long';
  return 'easy';
}

const pad = (n) => String(n).padStart(2, '0');

/** `30` (minutes), `27.5`, `27:40` or `1:02:03` → seconds; null when it is none of these. */
export function parseDuration(s) {
  const t = String(s ?? '').trim().replace(',', '.');
  if (/^\d+(\.\d+)?$/.test(t)) return Math.round(Number(t) * 60) || null;
  let m = t.match(/^(\d+):(\d{2})$/);
  if (m && Number(m[2]) < 60) return Number(m[1]) * 60 + Number(m[2]) || null;
  m = t.match(/^(\d+):(\d{2}):(\d{2})$/);
  if (m && Number(m[2]) < 60 && Number(m[3]) < 60) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) || null;
  return null;
}

export function formatDuration(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.round(sec % 60);
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** `5:46/km` for a run, `27.0 km/h` for the bike; '' without both distance and time. */
export function pace(kind, km, sec) {
  if (!km || !sec) return '';
  if (kind === 'bike') return `${(km / (sec / 3600)).toFixed(1)} km/h`;
  const perKm = Math.round(sec / km);
  return `${Math.floor(perKm / 60)}:${pad(perKm % 60)}/km`;
}

const kmText = (km) => String(Number(km.toFixed(2)));

export function cardioLine({ date, kind, km, sec, effort }) {
  const time = formatDuration(sec);
  const head = km ? `${KINDS[kind]} ${kmText(km)} km · ${time}` : `${KINDS[kind]} ${time}`;
  const rest = [pace(kind, km, sec), effort ? `effort ${effort}` : ''].filter(Boolean);
  return `- ${date}: ${[head, ...rest].join(' · ')}`;
}

/** A logged or Strava line (with or without the leading `- `), or null. */
export function parseCardioLine(line) {
  const m = String(line).replace(/^- /, '').match(/^(\d{4}-\d{2}-\d{2}):\s*(.*)$/);
  if (!m) return null;
  const parts = m[2].split(' · ');
  let label;
  let km = null;
  let time;
  let rest;
  const withKm = parts[0].match(/^(.*?) (\d+(?:\.\d+)?) km$/);
  if (withKm) {
    [, label] = withKm;
    km = Number(withKm[2]);
    time = parts[1];
    rest = parts.slice(2);
  } else {
    const noKm = parts[0].match(/^(.*?) (\d+:\d{2}(?::\d{2})?)$/);
    if (!noKm) return null;
    [, label, time] = noKm;
    rest = parts.slice(1);
  }
  const effort = rest.map((p) => p.match(/^effort (\d+)$/)?.[1]).find(Boolean);
  return {
    date: m[1],
    kind: KIND_OF_LABEL.get(label),
    label,
    sport: /bike|ride/i.test(label) ? 'bike' : 'run',
    km,
    sec: parseDuration(time ?? ''),
    effort: effort ? Number(effort) : null,
    line,
  };
}

function sectionLines(text, name) {
  const out = [];
  let inside = false;
  for (const l of text.split(/\r?\n/)) {
    const h = l.match(/^##\s+(.*?)\s*$/);
    if (h) { inside = h[1].toLowerCase() === name; continue; }
    if (inside) out.push(l);
  }
  return out;
}

/** Each kind's target (`{ text, pace }`) and the sessions in `## Log`. */
export function parseCardioNote(text) {
  const targets = Object.fromEntries(Object.keys(KINDS).map((k) => [k, { text: '', pace: null }]));
  const rows = sectionLines(text, 'week plan').filter((l) => /^\|/.test(l) && !/^\|\s*:?-/.test(l))
    .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));
  const header = (rows.shift() ?? []).map((h) => h.toLowerCase());
  for (const row of rows) {
    row.forEach((cell, i) => {
      if (i && cell && targets[header[i]]) targets[header[i]] = { text: cell, pace: cell.match(PACE)?.[1] ? `${cell.match(PACE)[1]}/km` : null };
    });
  }
  // A long run is run "at easy pace" unless its cell says otherwise.
  if (!targets.long.pace) targets.long.pace = targets.easy.pace;
  const bike = sectionLines(text, 'notes').map((l) => l.match(/Bike:\s*(.*)$/)?.[1]).find(Boolean);
  if (bike) targets.bike = { text: bike.trim(), pace: null };
  const log = sectionLines(text, 'log').map(parseCardioLine).filter(Boolean);
  return { targets, log };
}

/** The note with the session logged: one line per date and kind (saving again replaces it). */
export function logCardio(text, entry) {
  const label = KINDS[entry.kind];
  return upsertLogLine(text, cardioLine(entry), (l) => {
    const p = parseCardioLine(l);
    return p?.date === entry.date && p.label === label;
  });
}

/**
 * The newest sessions, Strava's first: a session logged here is left out when Strava has one of
 * the same sport on the same date (Märten: rely on Wellness when it has the session).
 */
export function recentCardio({ strava, logged, limit = 5 }) {
  const fromStrava = strava.map(parseCardioLine).filter(Boolean).map((e) => ({ ...e, source: 'strava' }));
  const seen = new Set(fromStrava.map((e) => `${e.date}|${e.sport}`));
  const fromLog = logged.filter((e) => e && !seen.has(`${e.date}|${e.sport}`)).map((e) => ({ ...e, source: 'logged' }));
  return [...fromStrava, ...fromLog].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, limit);
}
