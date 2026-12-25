// The month: the week's strips from further away, one row for each week, and under them what is not
// every week. A tap on a day makes the rows lower and leaves room under them for that day, which
// schedule-tab.mjs puts there.

import { MONTHS, isoWeek, weekDays } from './lib/week.mjs';
import { monthDays } from './lib/month.mjs';
import { addDays } from './lib/schedule.mjs';
import { film } from './week-view.mjs';

const STEPS = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const make = (tag, props) => Object.assign(document.createElement(tag), props);

const weekday = (day) => WEEKDAYS[weekDays(isoWeek(day)).indexOf(day)];
const dateOf = (day) => Number(day.slice(8));

/** `2026-12-25` → `Friday 25 December`. */
const fullDay = (day) => `${weekday(day)} ${dateOf(day)} ${MONTHS[Number(day.slice(5, 7)) - 1]}`;

/**
 * @param {{ el: object, onOpen(day: string): void, onStep(by: number): void }} deps
 *   onOpen: a day of the grid or of the list was tapped, the open one too. by: 1 or -1 month.
 *   draw() takes `days`, a Map from a day to its entries as film() draws them, `{ kind, state, start, end }`.
 *   One with `main: false` (a meal, the evening's reading) is counted but not drawn: strips this small
 *   show only what a day is about. A day that is not in the Map is not known yet, so nothing is said
 *   about it. `notes` is what notEveryWeek() gives; its deadlines are underlined in the grid.
 */
export function createMonthView({ el, onOpen, onStep }) {
  el.monthPrev.addEventListener('click', () => onStep(-1));
  el.monthNext.addEventListener('click', () => onStep(1));

  // The grid is one stop for Tab; in it the arrow keys go from day to day.
  el.monthGrid.addEventListener('keydown', (event) => {
    const { day } = event.target.dataset;
    if (!day || !STEPS[event.key] || event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    const next = el.monthGrid.querySelector(`[data-day="${addDays(day, STEPS[event.key])}"]`);
    if (!next) return;
    event.target.tabIndex = -1;
    next.tabIndex = 0;
    stop = next.dataset.day;
    next.focus();
  });
  let stop = null;  // the day that Tab comes to, once he has been in the grid
  let shown = null; // the month as last drawn

  // By key the day that opens is a whole grid away, so the focus goes to its name.
  function open(event) {
    onOpen(event.currentTarget.dataset.day);
    if (event.detail === 0 && !el.monthDay.hidden) el.monthDayName.focus({ preventScroll: true });
  }

  function draw({ month, openDay, today, days, notes }) {
    // Whoever is here by keyboard stays where they were; a line of the list leads to the day it opened.
    const active = document.activeElement;
    const inGrid = el.monthGrid.contains(active) && active.dataset.day;
    const lines = () => [...el.monthNotes.querySelectorAll('.stands button')];
    const line = lines().indexOf(active);

    if (shown !== month) { stop = null; el.monthEarlier.open = false; }
    shown = month;
    const grid = monthDays(month);
    stop = inGrid || openDay || stop || (today.startsWith(month) ? today : `${month}-01`);
    // In the month he is in, what is over is behind one line.
    const over = notes.filter((n) => today.startsWith(month) && n.day < today);

    const due = new Set(notes.filter((n) => n.at === 'deadline').map((n) => n.day));
    el.monthGrid.classList.toggle('small', !!openDay);
    el.monthGrid.replaceChildren(
      ...WEEKDAYS.map((name) => {
        const head = make('span', { className: 'wd', textContent: name[0] });
        head.append(make('b', { textContent: name.slice(1, 3) })); // goes when there is no room (app.css)
        head.setAttribute('aria-hidden', 'true'); // every day says its own weekday
        return head;
      }),
      ...grid.map((day) => cell(day, { month, openDay, today, list: days.get(day), due: due.has(day) })),
    );

    el.monthDay.hidden = !openDay;
    el.monthDayName.textContent = openDay ? fullDay(openDay) : '';
    el.monthNotes.hidden = !!openDay;
    el.monthListName.hidden = !notes.length;
    el.monthEarlier.hidden = !over.length;
    el.monthEarlier.querySelector('summary').textContent = `${over.length} earlier`;
    el.monthEarlier.querySelector('ol').replaceChildren(...over.map(noteLine));
    el.monthList.replaceChildren(...notes.slice(over.length).map(noteLine));

    if (inGrid) el.monthGrid.querySelector(`[data-day="${inGrid}"]`)?.focus({ preventScroll: true });
    else if (line >= 0 && openDay) el.monthGrid.querySelector(`[data-day="${openDay}"]`)?.focus({ preventScroll: true });
    else if (line >= 0) lines()[line]?.focus({ preventScroll: true });
  }

  function cell(day, { month, openDay, today, list, due }) {
    const b = make('button', { type: 'button', className: 'cell', tabIndex: day === stop ? 0 : -1 });
    b.classList.toggle('other', !day.startsWith(month));
    b.classList.toggle('due', due);
    Object.assign(b.dataset, { day, drop: day, today: String(day === today) });
    b.setAttribute('aria-pressed', String(day === openDay));
    if (day === today) b.setAttribute('aria-current', 'date');
    const planned = list && (list.length ? `${list.length} planned` : 'nothing planned');
    b.setAttribute('aria-label', [fullDay(day), planned, due && 'deadline'].filter(Boolean).join(', '));
    b.append(make('span', { className: 'num', textContent: String(dateOf(day)) }), film((list ?? []).filter((e) => e.main !== false)));
    b.addEventListener('click', open);
    return b;
  }

  function noteLine({ day, title, at }) {
    const b = make('button', { type: 'button' });
    b.dataset.day = day;
    b.append(
      make('b', { textContent: `${weekday(day).slice(0, 3)} ${dateOf(day)}` }),
      make('span', { textContent: title }),
      make('span', { className: 'quiet', textContent: at }),
    );
    b.addEventListener('click', open);
    const li = make('li', {});
    li.append(b);
    return li;
  }

  return { draw };
}
