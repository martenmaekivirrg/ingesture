// The week: seven strips of film, and under them a line for each day, which opens in its place. What
// a day holds is read by schedule-tab.mjs, which also puts the open day under its line (homeOf).

import { minutes, shortTitle } from './lib/day.mjs';
import { shortDay } from './day-files.mjs';

const MAIN_ROUTINES = ['gym', 'running-cardio']; // what a day is about, beside goals and events

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// A strip runs from 07:00 to midnight, in minutes.
export const DAY0 = 7 * 60;
export const SPAN = 17 * 60;
const down = (t) => Math.max(0, ((minutes(t) - DAY0) / SPAN) * 100);
/** Whether an entry is what its day is about, and not a meal or another small routine. */
export const isMain = (e) => e.kind === 'event' || e.goal || MAIN_ROUTINES.includes(e.item?.routine) || !e.item?.routine;

const DOWN = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
function arrow() {
  const box = document.createElement('template');
  box.innerHTML = DOWN;
  return box.content.firstChild;
}

/** A day as a strip of film: one mark for each entry with a time, and a line at `now` when it is given. */
export function film(list, now) {
  const strip = document.createElement('i');
  const mark = (className, top) => {
    const u = document.createElement('u');
    u.className = className;
    u.style.top = `${down(top)}%`;
    strip.append(u);
    return u;
  };
  for (const e of list) {
    if (!e.start) continue;
    // What began before the strip does is drawn from its top, only as long as it goes on there.
    const long = Math.max(0, minutes(e.end) - Math.max(DAY0, minutes(e.start)));
    mark(`${e.kind} ${e.state}`.trim(), e.start).style.height = `max(4px, calc(${(long / SPAN) * 100}% - 2px))`;
  }
  if (now) mark('at', now);
  return strip;
}

/**
 * @param {{ el: object, h: Function, days(at: { week: string, today: string, now: string }): { d: string, list: object[], known: boolean }[],
 *   onOpen(day: string): void, onStep(by: number): void }} deps
 *   days: what the seven days hold; known is false until the day's file was looked for and his calendar read. by: 7 or -7 days.
 */
export function createWeekView({ el, h, days: daysOf, onOpen, onStep }) {
  el.prev.addEventListener('click', () => onStep(-7));
  el.next.addEventListener('click', () => onStep(7));

  function draw({ week, openDay, today, now }) {
    const days = daysOf({ week, today, now });
    const had = el.strip.contains(document.activeElement) && document.activeElement.dataset.day;
    el.strip.replaceChildren(...days.map(({ d, list, known }) => {
      const b = h('button', 'ray');
      b.type = 'button';
      b.dataset.day = b.dataset.drop = d; // a held block can be dropped here (drag.mjs)
      b.dataset.today = String(d === today);
      b.setAttribute('aria-pressed', String(d === openDay));
      b.setAttribute('aria-label', [shortDay(d), list.length ? plural(list.length, 'activity', 'activities') : known && 'nothing planned'].filter(Boolean).join(', '));
      const name = h('span', '', shortDay(d)[0]);
      name.append(h('b', '', shortDay(d).slice(1, 3))); // goes when there is no room (app.css)
      name.append(h('small', '', String(Number(d.slice(8)))));
      b.append(name, film(list, d === today ? now : undefined));
      b.addEventListener('click', () => onOpen(d));
      return b;
    }));
    if (had) el.strip.querySelector(`[data-day="${had}"]`)?.focus({ preventScroll: true });
    // Built once per week, so the open day keeps its place while its rows are drawn again.
    if (el.weekDays.dataset.week !== week) {
      if (el.day.parentNode !== el.dayHome) el.dayHome.append(el.day);
      el.weekDays.dataset.week = week;
      el.weekDays.replaceChildren(...days.map(({ d }) => {
        const section = h('section', 'week-day');
        section.dataset.day = d;
        const line = h('button', 'line');
        line.type = 'button';
        line.dataset.drop = d;
        line.append(h('b', '', `${shortDay(d).slice(0, 3)} ${Number(d.slice(8))}`), h('span', 'names'), arrow());
        line.addEventListener('click', () => onOpen(d));
        section.append(line);
        return section;
      }));
    }
    days.forEach(({ d, list, known }, i) => {
      const section = el.weekDays.children[i];
      const names = section.querySelector('.names');
      const main = list.filter(isMain);
      const said = (main.length || list.length > 2 ? main : list).map((e) => shortTitle(e.title)); // one or two are simply named
      names.textContent = said.join(', ') || (list.length ? `${list.length} activities` : known ? 'Not planned' : '');
      names.classList.toggle('quiet', !said.length);
      section.firstChild.setAttribute('aria-expanded', String(d === openDay));
    });
  }

  /** The part of the list a day opens in. */
  const homeOf = (day) => el.weekDays.querySelector(`[data-day="${day}"]`);

  return { draw, homeOf };
}
