// What the schedule routine learned (schedule/preferences.md) and what it wants to ask
// (schedule/questions.md). The app only reads these files: answers and removals go back as
// Schedule requests. Pure functions.

const RULE_RE = /^- (.*?)\s*%%(.*?)%%\s*$/;
const QUESTION_RE = /^- \[ \] (.*?)\s*%%(.*?)%%\s*$/;

const lines = (text) => String(text ?? '').split(/\r?\n/);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** `[{ id, date, rule, removed }]` for every rule line with an id. */
export function parsePreferences(text) {
  const out = [];
  for (const line of lines(text)) {
    const m = line.match(RULE_RE);
    const id = m?.[2].match(/\bid:(p\d+)\b/)?.[1];
    if (!id) continue;
    const dated = m[1].match(/^(\d{4}-\d{2}-\d{2}):\s*(.*)$/);
    out.push({ id, date: dated?.[1] ?? '', rule: dated?.[2] ?? m[1], removed: /\bremoved:/.test(m[2]) });
  }
  return out;
}

/** The open questions, oldest first as written: `[{ id, kind, text }]`. */
export function parseQuestions(text) {
  const out = [];
  for (const line of lines(text)) {
    const m = line.match(QUESTION_RE);
    const id = m?.[2].match(/\bid:(q\d+)\b/)?.[1];
    // A question about times says so in its comment; the others by their first word.
    const kind = m?.[2].match(/\bkind:(times|free-time)\b/)?.[1] ?? m?.[1].match(/^(moved|removed|skipped) /)?.[1];
    if (id && kind) out.push({ id, kind, text: m[1] });
  }
  return out;
}

/** The request that answers a question; the question travels with it in case the file moved on. */
export function whyRequest({ id, text }, answer) {
  return `why ${id} (${text}): ${oneLine(answer)}`;
}

export function removeRequest({ id, rule }) {
  return `remove preference ${id}: ${oneLine(rule)}`;
}
