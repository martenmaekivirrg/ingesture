// Request status for the Schedule tab: what happened to the requests sent from the app.
// The schedule routine logs each request it handles to schedule/log.md by stem, e.g.
//   - 2026-11-30 11:40 request → [[2026-11-30]] rev 3: 2026-11-30-113945-schedule "6-7:30pm haircut" → Haircut added; no task changes
// and a request it has not handled yet is still a file in schedule/inbox/. Pure functions.

// A request's stem starts with its capture time: YYYY-MM-DD-HHmmss-<source>, maybe -2, -3 (putUnique).
export const STEM_RE = /\d{4}-\d{2}-\d{2}-\d{6}-[a-z]+(?:-\d+)?/;

const LINE_RE = /^- (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) \w+ → (.*)$/;
const DAY_REV_RE = /\[\[(\d{4}-\d{2}-\d{2})\]\] rev (\d+)/g;
// A stem followed by its gist in quotes: where one request's part of a log line starts.
const STEM_GIST_RE = new RegExp(`(${STEM_RE.source}) "((?:[^"\\\\]|\\\\.)*)"`, 'g');

/** One entry per request stem in the log, in file order; a stem logged twice keeps its last entry. */
export function parseLog(text) {
  const byStem = new Map();
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.match(LINE_RE);
    if (!line) continue;
    const [, handledAt, rest] = line;
    const colon = rest.indexOf(': ');
    if (colon < 0) continue;
    const days = [...rest.slice(0, colon).matchAll(DAY_REV_RE)].map((m) => ({ day: m[1], rev: Number(m[2]) }));
    const body = rest.slice(colon + 2);
    const starts = [...body.matchAll(STEM_GIST_RE)];
    starts.forEach((m, i) => {
      const end = i + 1 < starts.length ? starts[i + 1].index : body.length;
      const after = body.slice(m.index + m[0].length, end);
      const changed = after.replace(/^\s*→\s*/, '').trim().replace(/;$/, '').trim();
      byStem.delete(m[1]); // a later entry moves to the end, like the log line it came from
      byStem.set(m[1], { stem: m[1], gist: m[2], changed, handledAt, days });
    });
  }
  return [...byStem.values()];
}

/** How long to wait before checking a waiting request again; `since`: when it was first seen waiting. */
export function requestCheckMs(since, nowMs) {
  return nowMs - since < 5 * 60 * 1000 ? 8000 : 60000;
}

/** The request text: everything after the front matter, trimmed. */
export function requestBody(fileText) {
  const text = String(fileText ?? '').replace(/\r\n/g, '\n');
  const m = text.match(/^---\n[\s\S]*?\n---\n?/);
  return (m ? text.slice(m[0].length) : text).trim();
}

// The timed Calendar check in the vault (calendar-check.yml) sends the Re-plan text with its counts.
// The log may quote it cut short, without the closing bracket.
const AUTO_RE = /^re-plan from my calendar \(automatic check(?::\s*([^)]*?))?\)?$/i;

// His taps in the day, as changeRequest (lib/changes.mjs) writes them.
const TAPS_RE = /^changed in the app today: (.+?)(?:\. Rebuild the rest of today\.?)?$/;

/** How a request reads in the list: an automatic Calendar check as "Calendar changed (…)", his taps as what he did. */
export function requestLabel(text) {
  const taps = String(text ?? '').trim().match(TAPS_RE);
  if (taps) return taps[1].charAt(0).toUpperCase() + taps[1].slice(1);
  const m = String(text ?? '').trim().match(AUTO_RE);
  if (!m) return text;
  return m[1] ? `Calendar changed (${m[1]})` : 'Calendar changed';
}

/**
 * The newest `limit` requests, newest first. `waiting`: [{ stem, text }] from schedule/inbox/.
 * A request still in the inbox is waiting even if a log line names it (a run that stopped or never pushed).
 */
export function recentRequests({ log, waiting, limit = 5 }) {
  const all = new Map();
  for (const e of log) {
    const first = e.days[0];
    all.set(e.stem, {
      stem: e.stem, state: 'handled', text: requestLabel(e.gist), changed: e.changed,
      ...(first ? { day: first.day, rev: first.rev } : {}),
    });
  }
  for (const w of waiting) all.set(w.stem, { stem: w.stem, state: 'waiting', text: requestLabel(w.text) });
  return [...all.values()].sort((a, b) => (a.stem < b.stem ? 1 : a.stem > b.stem ? -1 : 0)).slice(0, limit);
}

/**
 * The text of the Requests button: how many are still waiting, and how many were answered since
 * the list was last opened. `seen`: stems already shown (null: this phone has not seen a list yet).
 */
export function requestSummary(list, seen) {
  const waiting = list.filter((r) => r.state === 'waiting').length;
  const fresh = seen ? list.filter((r) => r.state === 'handled' && !seen.includes(r.stem)).length : 0;
  const parts = ['Requests'];
  if (waiting) parts.push(`${waiting} waiting`);
  if (fresh) parts.push(waiting ? `${fresh} new` : `${fresh} new answer${fresh === 1 ? '' : 's'}`);
  return { label: parts.join(' · '), waiting, fresh };
}
