// The one closed line under the day (`2 moved · 8 not placed · Notes`), and the questions in the
// day's notes that stay visible above it. Pure functions.

// A `?` that ends a word: not the one inside a link's address.
const QUESTION_RE = /\?(?=$|[\s)"'”*_])/;

/** A line with a question still needs his answer, unless its day has passed. */
export function splitNotes(notes, { past }) {
  if (past) return { questions: [], rest: notes };
  const lines = notes.split('\n');
  return {
    questions: lines.filter((l) => QUESTION_RE.test(l)).map((l) => l.trim()),
    rest: lines.filter((l) => !QUESTION_RE.test(l)).join('\n').trim(),
  };
}

/** `''` when there is nothing to open. `receipt`: the last run changed something else in the day. */
export function summaryText({ moved, unplaced, notes, receipt }) {
  const parts = [moved && `${moved} moved`, unplaced && `${unplaced} not placed`, notes && 'Notes'].filter(Boolean);
  return parts.join(' · ') || (receipt ? 'Last change' : '');
}
