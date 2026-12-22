// Today's Skip and Move taps: the screen changes at once, and one request tells the schedule
// routine afterwards, so the calendar and the rest of the day follow. Pure functions.

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const clock = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** The block at its new start, as long as before; null when it would not fit in the day. */
export function shiftBlock(start, end, newStart) {
  if (![start, end, newStart].every((t) => TIME_RE.test(t ?? ''))) return null;
  const to = minutes(newStart) + minutes(end) - minutes(start);
  return to > 23 * 60 + 59 ? null : { start: newStart, end: clock(to) };
}

/** The first quarter hour at least 15 minutes ahead, or null when the day has none left. */
export function nextQuarter(now) {
  const m = Math.ceil((minutes(now) + 15) / 15) * 15;
  return m > 23 * 60 + 45 ? null : clock(m);
}

/**
 * The first quarter hour from now where a block as long as `start`–`end` fits, clear of `busy`
 * (`[{ start, end }]`); null when there is none before midnight.
 */
export function freeStart(now, start, end, busy) {
  for (let at = nextQuarter(now); at; at = minutes(at) < 23 * 60 + 45 ? clock(minutes(at) + 15) : null) {
    const block = shiftBlock(start, end, at);
    if (block && !busy.some((b) => block.start < b.end && block.end > b.start)) return at;
  }
  return null;
}

/** What is still worth sending of an older day's taps: the moves to a day that has not passed. */
export function stillWanted(items, today) {
  return Object.fromEntries(Object.entries(items ?? {}).filter(([, c]) => ['later', 'stay'].includes(c.type) && c.to >= today));
}

// One line, safe to put inside the day files the routine writes from it.
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/%+/g, '%').replace(/"/g, "'").trim();

/**
 * One request for every change: `[{ type: 'skip'|'back'|'move', title, start, reason?, to? }]`, or
 * `{ type: 'later', title, day, start, to, at }` for a move to another day (`at`: its time, if he said);
 * `{ type: 'stay', title, day, start, to }` takes such a move back after it was sent.
 */
export function changeRequest(changes) {
  const parts = changes.map((c) => {
    if (c.type === 'move') return `moved "${clean(c.title)}" from ${c.start} to ${c.to}`;
    if (c.type === 'later') return `moved "${clean(c.title)}" (${c.day} ${c.start}) to ${c.to}${c.at ? ` at ${c.at}` : ''}`;
    if (c.type === 'stay') return `kept "${clean(c.title)}" (${c.day} ${c.start}) on its day, not on ${c.to}`;
    if (c.type === 'back') return `put back "${clean(c.title)}" (${c.start})`;
    const reason = clean(c.reason);
    return `skipped "${clean(c.title)}" (${c.start})${reason ? `, reason: ${reason}` : ''}`;
  });
  return `changed in the app today: ${parts.join('; ')}. Rebuild the rest of today.`;
}
