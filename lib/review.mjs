// The weekly vault check-up's Review list: the pure part. The Sunday schedule run writes
// schedule/weeks/<YYYY-Www>-review.md, one line per item:
//   - [ ] <what is wrong> → <suggested fix> %%id:r1 kind:broken path:"concepts/A.md"%%
// Märten's Keep and Fix decisions go back as one Schedule request (decisionsText), which the
// schedule routine applies and ticks (`decision:keep|fix`).

import { addDays, parseMeta } from './schedule.mjs';
import { isoWeek } from './week.mjs';

const BOX_TO_STATE = { ' ': 'open', x: 'done', '-': 'skipped' };
const ITEM_RE = /^- \[( |x|-)\] (.*?)\s*%%(.*?)%%\s*$/;

export function reviewPath(week) {
  return `schedule/weeks/${week}-review.md`;
}

/** This ISO week and last week: the app shows the newer review file that exists. */
export function reviewWeeks(today) {
  return [isoWeek(today), isoWeek(addDays(today, -7))];
}

export function parseReview(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  let week = null;
  let body = 0;
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) {
      body = end + 1;
      for (const l of lines.slice(1, end)) {
        const m = l.match(/^week:\s*(\S+)\s*$/);
        if (m) week = m[1];
      }
    }
  }
  const items = [];
  for (const line of lines.slice(body)) {
    const m = line.match(ITEM_RE);
    if (!m) continue;
    const meta = parseMeta(m[3]);
    if (!meta.id) continue;
    const arrow = m[2].lastIndexOf(' → ');
    const item = {
      id: meta.id,
      state: BOX_TO_STATE[m[1]],
      kind: meta.kind ?? '',
      path: meta.path ?? '',
      text: arrow < 0 ? m[2] : m[2].slice(0, arrow),
      suggestion: arrow < 0 ? '' : m[2].slice(arrow + 3),
    };
    if (meta.decision) item.decision = meta.decision;
    items.push(item);
  }
  return { week, items };
}

const idNumber = (id) => Number(String(id).replace(/\D/g, '')) || 0;
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** The Schedule request text for a batch of decisions, e.g. `Vault review 2026-W50:\nr1 fix: …\nr2 keep`. */
export function decisionsText(week, decisions) {
  const lines = [...decisions]
    .sort((a, b) => idNumber(a.id) - idNumber(b.id))
    .map((d) => (d.action === 'fix' ? `${d.id} fix: ${oneLine(d.text)}` : `${d.id} keep`));
  return [`Vault review ${week}:`, ...lines].join('\n');
}
