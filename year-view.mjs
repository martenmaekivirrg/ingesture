// The year: one spine with a bone for each week, the wider the busier. Its months are the rows, with
// their deadlines beside them, and a tap on one opens it. Nothing can be moved here.

import { MONTHS, isoWeek, weekRange } from './lib/week.mjs';
import { weeksByMonth, wide } from './lib/year.mjs';

const make = (tag, props) => Object.assign(document.createElement(tag), props);

/**
 * @param {{ el: object, onOpen(month: string): void, onStep(by: number): void }} deps
 *   month: like 2026-12. by: 1 or -1 year.
 *   draw() takes `year` as a number, `hours` as hoursPerWeek() gives them (null: not known, then no
 *   week has a bone) and `deadlines` as `{ day, title }[]`, in the order they are to stand.
 */
export function createYearView({ el, onOpen, onStep }) {
  el.yearPrev.addEventListener('click', () => onStep(-1));
  el.yearNext.addEventListener('click', () => onStep(1));

  function draw({ year, today, hours, deadlines }) {
    const had = el.yearMonths.contains(document.activeElement) && document.activeElement.dataset.month;
    const most = hours ? Math.max(...hours.values()) : 0;
    el.yearMonths.replaceChildren(...weeksByMonth(year).map(({ month, weeks }) =>
      monthRow({ month, weeks, today, hours, most, titles: deadlines.filter((d) => d.day.startsWith(month)).map((d) => `${Number(d.day.slice(8))} ${d.title}`) })));
    if (had) el.yearMonths.querySelector(`[data-month="${had}"]`)?.focus({ preventScroll: true });
  }

  function monthRow({ month, weeks, today, hours, most, titles }) {
    const name = MONTHS[Number(month.slice(5)) - 1];
    const b = make('button', { type: 'button', className: 'mo' });
    b.dataset.month = month;
    if (today.startsWith(month)) b.setAttribute('aria-current', 'date');
    b.style.setProperty('--weeks', weeks.length);

    const spine = make('span', { className: 'weeks' });
    if (hours) spine.append(...weeks.map((week) => bone(week, isoWeek(today), wide(hours.get(week) ?? 0, most))));
    const dues = make('span', { className: 'dues' });
    dues.append(...titles.map((title) => make('span', { textContent: title })));
    b.append(make('b', { textContent: name.slice(0, 3) }), spine, dues);

    const busiest = hours && busiestOf(weeks, hours);
    b.setAttribute('aria-label', [
      name,
      titles.length && `${titles.length === 1 ? 'deadline' : 'deadlines'}: ${titles.join(', ')}`,
      busiest && `busiest week ${weekRange(busiest)}`,
    ].filter(Boolean).join('; '));
    b.addEventListener('click', () => onOpen(month));
    return b;
  }

  function bone(week, thisWeek, percent) {
    const i = make('i', { className: week === thisWeek ? 'is' : week < thisWeek ? 'past' : '' });
    i.style.width = `${percent}%`;
    return i;
  }

  /** The week with the most hours, the first of equals; none when the month is empty. */
  function busiestOf(weeks, hours) {
    const top = Math.max(...weeks.map((w) => hours.get(w) ?? 0));
    return top > 0 ? weeks.find((w) => hours.get(w) === top) : null;
  }

  return { draw };
}
