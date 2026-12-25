// The one conversation: what he wrote to the planner, asked his notes and put into the vault, by time.
// Pure functions. The three still travel as three kinds of files; `routeOf` picks which.

import { askState } from './ask.mjs';
import { requestLabel } from './requests.mjs';

const ASKS = /^(what|who|whom|whose|when|where|why|how|which|did|does|do|is|are|was|were|has|have|can|could|should|will|mis|mida|kes|keda|kus|kust|millal|miks|kuidas|kas|milline|millise|millist|mitu|kui)\b/i;
// Words of the plan: with one of these even a question is for the planner.
const PLAN = /\b(\d{1,2}[:.]\d{2}|\d{1,2} ?(am|pm)|today|tonight|tomorrow|now|(next|this) (week|weekend)|weekend|mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?|sun|(mon|tues|wednes|thurs|fri|satur|sun)day|morning|afternoon|evening|move|resched\w*|re-?plan|schedule|calendar|skip|cancel|postpone|next (gym|run|bike|session|workout)|(my|the) (day|plan|evening)|täna|homme|ülehomme|nädal\w*|hommiku\w*|õhtu\w*|kalend\w*|graafik\w*|liiguta|lükka|tõsta|jäta vahele|jõuan)(?![\wäöõü])/i;

/** 'ask' for a question his notes could answer, else 'schedule'. A guess: the message can go to the other. */
export function routeOf(text) {
  const t = String(text ?? '').trim();
  const isQuestion = /\?\s*$/.test(t) || ASKS.test(t);
  return isQuestion && !PLAN.test(t) ? 'ask' : 'schedule';
}

// Nothing but the wish to have the day put in order: that needs no planner.
const REORGANIZE = /^(please )?((re-?organi[sz]e|re-?plan)( (my|the))?( (day|rest of (the|my) day))?( today)?|plan (my|the) day again|korralda( (mu|minu))? päev( uuesti)? ümber)( please)?[.!]*$/i;
export const isReorganize = (text) => REORGANIZE.test(String(text ?? '').trim());

const AUTO = /^Calendar changed/;
// What a button sent for him: his taps in the day, and Re-plan.
const TAPPED = /^((Skipped|Moved|Put back|Kept) "|re-plan from my calendar$)/i;
const ofPlanner = (text) => ({ auto: AUTO.test(text), typed: !AUTO.test(text) && !TAPPED.test(text) });

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** `2026-12-07-180211-ask` → `18:02`, with the day before it when it is not `today`. */
export function whenOf(stem, today) {
  const m = /^(\d{4}-(\d{2})-(\d{2}))-(\d{2})(\d{2})\d{2}/.exec(stem ?? '');
  if (!m) return '';
  const at = `${m[4]}:${m[5]}`;
  return m[1] === today ? at : `${WEEKDAYS[new Date(`${m[1]}T12:00:00Z`).getUTCDay()]} ${Number(m[3])}.${Number(m[2])}, ${at}`;
}

/**
 * Oldest first: `{ key, stem, kind, text, state, reply?, answer? }`. `state`: unsent, waiting, late,
 * handled, answered or sent. `reorganized`: what was done on the phone at once. A request also has `auto` (the calendar check sent it) and `typed`. `outbox`: requests this phone sent that GitHub has not listed yet.
 */
export function mergeTalk({ requests, questions, captures, outbox, reorganized = [] }, nowMs) {
  const listed = new Set(requests.map((r) => r.stem));
  return [
    ...requests.map((r) => ({ key: r.stem, stem: r.stem, kind: 'schedule', text: r.text, ...ofPlanner(r.text), state: r.state, reply: r.changed })),
    ...reorganized.map((r) => ({ key: r.id, stem: r.stem, kind: 'schedule', text: r.text, auto: false, typed: false, state: 'handled', reply: r.reply })),
    ...outbox.filter((o) => !listed.has(o.stem)).map((o) => ({ key: o.id, stem: o.stem, kind: 'schedule', text: requestLabel(o.text), ...ofPlanner(requestLabel(o.text)), state: o.sent ? 'waiting' : 'unsent' })),
    ...questions.map((q) => ({ key: q.id, stem: q.stem, kind: 'ask', text: q.answer?.question || q.text, state: askState(q, nowMs), answer: q.answer })),
    ...captures.map((c) => ({ key: c.id, stem: c.stem, kind: 'ingest', text: c.text, state: c.sent ? 'sent' : 'unsent' })),
  ].sort((a, b) => (a.stem < b.stem ? -1 : a.stem > b.stem ? 1 : 0));
}

const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What the box in the footer says. `files`: photos and files chosen for the vault, not sent yet. */
export function boxLabel({ draft, questions, answers, files = 0 }) {
  if (draft.trim()) return draft.trim();
  if (files) return `${count(files, 'file')} to send`;
  if (questions) return `${count(questions, 'question')} for you`;
  if (answers) return count(answers, 'new answer');
  return 'Write anything…';
}
