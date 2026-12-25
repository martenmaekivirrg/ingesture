// Pomodoro split for schedule blocks. Times are 'HH:MM' wall-clock in Europe/Tallinn, same day.
// A block of at least 50 min becomes 25 min work + 5 min break pieces, with a 15 min break
// after every 4th work piece. A leftover of 10 min or more is a last work piece; a shorter
// leftover is added to the last break.

const WORK = 25;
const SHORT_BREAK = 5;
const LONG_BREAK = 15;
const MIN_SPLIT = 50;
const MIN_LAST_WORK = 10;

export function toMinutes(hhmm) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm));
  if (!m) throw new Error(`time must be HH:MM, got ${JSON.stringify(hhmm)}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export function fromMinutes(min) {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

export function splitPomodoro(start, end) {
  const s = toMinutes(start);
  const e = toMinutes(end);
  if (e <= s) throw new Error(`end ${end} must be after start ${start}`);
  if (e - s < MIN_SPLIT) return [{ start, end, kind: 'work' }];

  const pieces = [];
  let cur = s;
  let works = 0;
  while (e - cur >= WORK) {
    pieces.push({ start: cur, end: cur + WORK, kind: 'work' });
    cur += WORK;
    works += 1;
    const len = Math.min(works % 4 === 0 ? LONG_BREAK : SHORT_BREAK, e - cur);
    if (len > 0) {
      pieces.push({ start: cur, end: cur + len, kind: 'break' });
      cur += len;
    }
  }
  const left = e - cur;
  if (left >= MIN_LAST_WORK) pieces.push({ start: cur, end: e, kind: 'work' });
  else if (left > 0) pieces.at(-1).end = e; // the loop always ends on a break when time is left

  return pieces.map((p) => ({ start: fromMinutes(p.start), end: fromMinutes(p.end), kind: p.kind }));
}
