// What the schedule routine proposes after a skip pattern (schedule/suggestions.md). The app only
// reads this file: his decision goes back as a Schedule request. Pure functions.

import { parseMeta } from './schedule.mjs';

const SUGGESTION_RE = /^- \[ \] (.*?)\s*%%(.*?)%%\s*$/;

const lines = (text) => String(text ?? '').split(/\r?\n/);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// The indented lines right under a suggestion: `old: "…"` and `new: "…"`, JSON strings (the planner's apply.mjs).
function textsUnder(all, at) {
  const texts = {};
  for (let i = at + 1; /^\s+\S/.test(all[i] ?? ''); i++) {
    const m = all[i].match(/^\s+(old|new):\s*(.*?)\s*$/);
    if (!m) continue;
    try { const value = JSON.parse(m[2]); if (typeof value === 'string') texts[m[1]] = value; } catch { /* not shown */ }
  }
  return texts;
}

/** The open suggestions in file order: `[{ id, text, target?, old?, new? }]`, the last three for a change to a note. Decided ones (`[x]`, `[-]`) and lines without an id are skipped. */
export function parseSuggestions(text) {
  const out = [];
  const all = lines(text);
  for (const [at, line] of all.entries()) {
    const m = line.match(SUGGESTION_RE);
    const id = m?.[2].match(/\bid:(s\d+)\b/)?.[1];
    if (!id) continue;
    const texts = textsUnder(all, at);
    const { target } = parseMeta(m[2]);
    out.push({ id, text: m[1], ...(Object.keys(texts).length ? { target: target ?? '', ...texts } : {}) });
  }
  return out;
}

// A line of preferences.md ends in `%% id:p4 %%`: that is the planner's, not his to read or retype.
const NOTE_RE = /\s*%%\s*id:[^%]*%%/g;
export const shownText = (text) => String(text ?? '').replace(NOTE_RE, '');

/** What Edit starts from: the new text, the old one when the new takes it away, else the sentence. */
export const editStart = (s) => shownText((s.new === '' ? s.old : s.new) ?? s.text);

/** The request that carries his decision, as the planner reads it: 'yes', 'no', or `{ edit }`, his own text. */
export function suggestionRequest({ id, text, old, new: next }, decision) {
  const head = `suggestion ${id}`;
  const what = oneLine(text);
  if (decision === 'no') return `${head} no`;
  if (decision === 'yes') return `${head} yes (${what})`;
  const notes = (next || old || '').match(NOTE_RE) ?? [];
  const kept = notes.filter((note) => !decision.edit.includes(note.trim()));
  return `${head} yes, with: ${oneLine(decision.edit + kept.join(''))}`;
}
