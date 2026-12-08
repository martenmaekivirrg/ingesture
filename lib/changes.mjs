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

// One line, safe to put inside the day files the routine writes from it.
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/%+/g, '%').replace(/"/g, "'").trim();

/** One request for every change: `[{ type: 'skip'|'back'|'move', title, start, reason?, to? }]`. */
export function changeRequest(changes) {
  const parts = changes.map((c) => {
    if (c.type === 'move') return `moved "${clean(c.title)}" from ${c.start} to ${c.to}`;
    if (c.type === 'back') return `put back "${clean(c.title)}" (${c.start})`;
    const reason = clean(c.reason);
    return `skipped "${clean(c.title)}" (${c.start})${reason ? `, reason: ${reason}` : ''}`;
  });
  return `changed in the app today: ${parts.join('; ')}. Rebuild the rest of today.`;
}
