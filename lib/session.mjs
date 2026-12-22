// Today's gym session: the split's plan as he actually does it today. He may move exercises,
// skip one, or add one that is not in the plan; none of that changes the split's `## Exercises`
// table (the schedule routine owns the plan). Added exercises are logged in the `## Log` line
// only. Pure functions; the sheet (block-sheet.mjs) keeps the result in its draft.

import { prefillSets, parseLogLine } from './gym.mjs';

/** A weight as the sheet shows it: '' for bodyweight (and for none). */
export const weightText = (w) => (w === null || w === undefined ? '' : String(w));

const asRows = (sets, done) => sets.map((s) => ({ w: weightText(s.weight), r: s.reps === null ? '' : String(s.reps), done }));

/**
 * The draft a workout starts from: the day's Log line if it has one (a session already logged),
 * else last time's sets. Exercises in that Log line that are not in the plan were added that day,
 * so they come back too, after the plan's.
 */
export function startingDraft(split, day) {
  const today = split.log.find((l) => l.date === day);
  const logged = today ? parseLogLine(today.line).entries : [];
  const sets = {};
  const order = [];
  for (const ex of split.exercises) {
    const fromLog = logged.find((e) => e.name === ex.name);
    sets[ex.name] = asRows(fromLog ? fromLog.sets : prefillSets(ex), !!fromLog);
    order.push(ex.name);
  }
  for (const e of logged) {
    if (sets[e.name]) continue;
    sets[e.name] = asRows(e.sets, true);
    order.push(e.name);
  }
  return { sets, order, skipped: [], added: order.filter((n) => !split.exercises.some((ex) => ex.name === n)), finished: false };
}

/**
 * Today's order: the saved one, keeping names still in the plan, those he added today, and any
 * with a ticked set (done, so it is logged); then plan rows it does not have yet. So when the
 * routine renames a row meanwhile, the old name goes and the new one comes in at the end.
 * A draft saved before sessions had an order is the plan's order.
 */
export function sessionOrder(planNames, draft) {
  const plan = new Set(planNames);
  const keep = (n) => plan.has(n) || (draft.added ?? []).includes(n) || !!draft.sets?.[n]?.some((s) => s.done);
  const kept = (draft.order ?? planNames).filter(keep);
  return [...kept, ...planNames.filter((n) => !kept.includes(n))];
}

/** The order with `name` one place up (-1) or down (1); unchanged at either end. */
export function moveName(order, name, delta) {
  const i = order.indexOf(name);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= order.length) return [...order];
  const next = [...order];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** What he lifted last time before `day`: the newest Log line before it, else the plan row's `Last …` cells. */
export function lastSets(split, name, day) {
  for (let i = split.log.length - 1; i >= 0; i--) {
    if (split.log[i].date >= day) continue;
    const e = parseLogLine(split.log[i].line)?.entries.find((x) => x.name === name);
    if (e) return e.sets;
  }
  const ex = split.exercises.find((x) => x.name === name);
  return ex?.lastDone && ex.lastDone < day ? prefillSets(ex).filter((s) => s.reps !== null) : [];
}

/** Names to suggest when adding: the plan's, then those in the log, newest first. */
export function exerciseSuggestions(split) {
  const names = split.exercises.map((e) => e.name);
  for (let i = split.log.length - 1; i >= 0; i--) {
    for (const e of parseLogLine(split.log[i].line)?.entries ?? []) {
      if (!names.includes(e.name)) names.push(e.name);
    }
  }
  return names;
}

/**
 * A name typed to add: refused when empty or with a `;` (the Log line separates exercises with
 * it), `existing` when today's session already has it (any case), else the name: spelled as a
 * `known` exercise (plan or log) when it is one, so its history stays under one name.
 */
export function checkName(name, current, known = []) {
  const t = String(name ?? '').trim();
  if (!t) return { ok: false, reason: 'Type a name.' };
  if (t.includes(';')) return { ok: false, reason: 'A name can’t contain “;”.' };
  const same = (n) => n.toLowerCase() === t.toLowerCase();
  const existing = current.find(same);
  return existing ? { ok: true, existing } : { ok: true, name: known.find(same) ?? t };
}
