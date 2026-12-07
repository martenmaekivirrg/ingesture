// Gym split files (routines/gym/<Name>.md in the vault): read the program and the last values,
// and write a session the way the schedule routine does (SKILL.md step 3b). Pure functions.
//   ## Exercises: | Exercise | Sets × reps | Last weight | Last reps | Last done |
//   ## Log:       - 2026-12-07: Bench press 100 kg × 5, 4; Incline DB press 27.5 kg × 10, 9, 9
// A set is { weight, reps }: weight in kg, null for bodyweight (BW); reps null when not known.

import { lineEnding, upsertLogLine } from './notefile.mjs';

const DATED = /^- (\d{4}-\d{2}-\d{2}):\s*(.*)$/;

function sections(text) {
  const out = new Map(); // lower-case heading -> line indexes
  let cur = null;
  text.split(/\r?\n/).forEach((l, i) => {
    const h = l.match(/^##\s+(.*?)\s*$/);
    if (h) { cur = h[1].toLowerCase(); out.set(cur, []); return; }
    if (cur) out.get(cur).push(i);
  });
  return out;
}

const cellsOf = (line) => line.split('|').slice(1, -1).map((c) => c.trim());
const isRow = (line) => /^\|/.test(line) && !/^\|\s*:?-/.test(line);

/** The `## Exercises` table rows (header skipped) and the `## Log` lines with their dates. */
export function parseSplit(text) {
  const lines = text.split(/\r?\n/);
  const secs = sections(text);
  const exercises = [];
  let header = true;
  for (const i of secs.get('exercises') ?? []) {
    if (!isRow(lines[i])) continue;
    if (header) { header = false; continue; }
    const [name, scheme = '', lastWeight = '', lastReps = '', lastDone = ''] = cellsOf(lines[i]);
    if (name) exercises.push({ name, scheme, lastWeight, lastReps, lastDone });
  }
  const log = [];
  for (const i of secs.get('log') ?? []) {
    const m = lines[i].match(DATED);
    if (m) log.push({ date: m[1], line: lines[i] });
  }
  return { exercises, log };
}

/** A typed weight: '' or BW → null (bodyweight), `27,5` / `27.5 kg` → 27.5, anything else → undefined. */
export function parseWeight(s) {
  const t = String(s ?? '').trim().replace(/\s*kg$/i, '').replace(',', '.');
  if (t === '' || /^bw$/i.test(t)) return null;
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : undefined;
}

/** The sets to show before he lifts: last time's, or the scheme's count with no values. */
export function prefillSets(ex) {
  const reps = ex.lastReps.split(',').map((r) => r.trim()).filter(Boolean).map(Number).filter(Number.isFinite);
  if (reps.length) {
    const weights = ex.lastWeight.replace(/kg/i, '').split('/').map((w) => parseWeight(w) ?? null);
    return reps.map((r, i) => ({ weight: weights.length === reps.length ? weights[i] : weights[0] ?? null, reps: r }));
  }
  const n = Number(ex.scheme.match(/^(\d+)\s*×/)?.[1] ?? 1);
  return Array.from({ length: n }, () => ({ weight: null, reps: null }));
}

const num = (w) => String(Number(w));
const weightText = (w) => (w === null ? 'BW' : `${num(w)} kg`);

/** `27.5 kg × 10, 9, 9`; a new weight starts a new group: `40 kg × 13, 45 kg × 9`. */
export function formatSets(sets) {
  const groups = [];
  for (const { weight, reps } of sets) {
    const g = groups.at(-1);
    if (g && g.weight === weight) g.reps.push(reps);
    else groups.push({ weight, reps: [reps] });
  }
  return groups.map((g) => `${weightText(g.weight)} × ${g.reps.join(', ')}`).join(', ');
}

/** A `## Log` line back into its sessions' sets, or null when it is not a dated line. */
export function parseLogLine(line) {
  const m = line.match(DATED);
  if (!m) return null;
  const entries = [];
  for (const seg of m[2].split('; ')) {
    const e = seg.match(/^(.*?) ((?:BW|\d+(?:\.\d+)?)(?: kg)? ×.*)$/);
    if (!e) continue;
    const sets = [];
    let weight = null;
    for (const tok of e[2].split(', ')) {
      let reps = tok;
      if (tok.includes('×')) {
        const [w, r] = tok.split('×');
        weight = parseWeight(w) ?? null;
        reps = r;
      }
      const n = Number(reps.trim());
      sets.push({ weight, reps: Number.isFinite(n) ? n : null });
    }
    entries.push({ name: e[1], sets });
  }
  return { date: m[1], entries };
}

/** The `Last weight` and `Last reps` cells: one weight, or one per set when they differ. */
export function lastCells(sets) {
  const same = sets.every((s) => s.weight === sets[0].weight);
  const weight = same ? weightText(sets[0].weight) : `${sets.map((s) => (s.weight === null ? 'BW' : num(s.weight))).join(' / ')} kg`;
  return { weight, reps: sets.map((s) => s.reps).join(', ') };
}

/**
 * The split file with a session logged: its `## Log` line (one per date: a second save of the
 * same date replaces it) and the `Last …` cells of each exercise done, unless they already hold
 * a later date. Exercises go in the table's order.
 */
export function logWorkout(text, { date, entries }) {
  const { exercises } = parseSplit(text);
  const order = new Map(exercises.map((e, i) => [e.name, i]));
  const done = entries.filter((e) => e.sets.length)
    .sort((a, b) => (order.get(a.name) ?? Infinity) - (order.get(b.name) ?? Infinity));
  const line = `- ${date}: ${done.map((e) => `${e.name} ${formatSets(e.sets)}`).join('; ')}`;
  const logged = upsertLogLine(text, line, (l) => l.startsWith(`- ${date}:`));

  const byName = new Map(done.map((e) => [e.name, e]));
  const nl = lineEnding(logged);
  const lines = logged.split(/\r?\n/);
  const rows = sections(logged).get('exercises') ?? [];
  for (const i of rows) {
    if (!isRow(lines[i])) continue;
    const cells = cellsOf(lines[i]);
    const e = byName.get(cells[0]);
    if (!e || cells.length < 5 || (cells[4] && cells[4] > date)) continue;
    const last = lastCells(e.sets);
    cells[2] = last.weight;
    cells[3] = last.reps;
    cells[4] = date;
    lines[i] = `| ${cells.join(' | ')} |`;
  }
  return lines.join(nl);
}
