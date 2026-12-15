// What the schedule routine proposes after a skip pattern (schedule/suggestions.md). The app only
// reads this file: his decision goes back as a Schedule request. Pure functions.

const SUGGESTION_RE = /^- \[ \] (.*?)\s*%%(.*?)%%\s*$/;

const lines = (text) => String(text ?? '').split(/\r?\n/);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** The open suggestions in file order: `[{ id, text }]`. Decided ones (`[x]`, `[-]`) and lines without an id are skipped. */
export function parseSuggestions(text) {
  const out = [];
  for (const line of lines(text)) {
    const m = line.match(SUGGESTION_RE);
    const id = m?.[2].match(/\bid:(s\d+)\b/)?.[1];
    if (id) out.push({ id, text: m[1] });
  }
  return out;
}

/** The request that carries his decision; the suggestion text travels with it in case the file moved on. */
export function suggestionRequest({ id, text }, decision) {
  const head = `suggestion ${id}`;
  const what = oneLine(text);
  if (decision === 'yes' || decision === 'no') return `${head} ${decision} (${what})`;
  return `${head} edit (${what}): ${oneLine(decision.edit)}`;
}
