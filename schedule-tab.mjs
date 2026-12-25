// The day, the week, the month, the year and the goals: what is open, what is in focus, and the day itself with its
// blocks. day-files.mjs reads and saves the vault's day files, calendar-store.mjs has his Google
// Calendar while he is signed in to it, requests-out.mjs tells the routine what
// he moved and skipped, week-view.mjs, month-view.mjs, year-view.mjs and goals-view.mjs draw their pages.
// Done by default: a block that has ended counts as done. One block at a time can be in focus; it
// grows in the list, or gets the screen when it has more to show than the list has room for.

import { getFile, listDir } from './lib/github.mjs';
import { todayTallinn, addDays, effectiveState } from './lib/schedule.mjs';
import { joinDay, awayFrom, labelled, leftDay, onDay, can, plainText } from './lib/events.mjs';
import { monthDays, notEveryWeek, stepMonth } from './lib/month.mjs';
import { freeStart } from './lib/changes.mjs';
import { splitNotes, summaryText } from './lib/daysummary.mjs';
import { isoWeek, weekDays, daySource, weekRange, MONTHS } from './lib/week.mjs';
import { bone, boneHeight } from './lib/bone.mjs';
import { minutes, duration, shortTitle, titleDetail, endOf, headline, gaps, freeTimes, isOver, matters, nextFree, eventTimes } from './lib/day.mjs';
import { createLearned } from './learned.mjs';
import { createBlockSheet, hasLogger, workoutDraft } from './block-sheet.mjs';
import { parseGoal, goalRequest } from './lib/goals.mjs';
import { EASE, isCalm } from './shell.mjs';
import { createWeekView, isMain } from './week-view.mjs';
import { createMonthView } from './month-view.mjs';
import { createYearView } from './year-view.mjs';
import { createGoalsView } from './goals-view.mjs';
import { createDayFiles, COPY, shortDay, dayName, dayInText, splitItem, isAside, nowTallinn, readJson, writeJson } from './day-files.mjs';
import { createRequestsOut } from './requests-out.mjs';
import { createCalendarChanges, SAY, SKIP_BY_SERVICE, undoOf } from './calendar-changes.mjs';
import { createEventForm } from './event-form.mjs';
import { createDrag } from './drag.mjs';
import { lying } from './lib/drag.mjs';
import { NO_ROOM, createRepair, withMarks } from './lib/repair-day.mjs';
import { createNoRoom } from './no-room.mjs';
import { beganOf, stillGoing, toEnd } from './lib/done.mjs';

export { COPY };

const FULL_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const READ_AGAIN_MS = 60000; // coming back sooner than this shows the day as it was
const MOVE_DAYS = 14; // how far ahead "Do it later" offers a day
const [MONTHS_BACK, MONTHS_AHEAD] = [12, 24]; // how far from today an event is looked for among the months on the phone
const NOT_HERE = 'Your calendars are not on this phone yet.';
const READING = 'Reading your calendar…';
const READING_MS = 500; // a read that is over sooner shows no line, or it would only flicker
const MOST_AT_TOP = 0.6; // how much of the view the week's strips or the month's grid may keep
const FINDING = 'Looking for it in your calendar…';
const FILE_LATER_MS = 4000; // the calendar service writes the day file after its answer, in a second or two
const KEEPS_LINE_MS = 60000; // about as long as Undo is offered
const TWICE_MS = 800; // a second tap on Done so soon is not meant for the block it names by then
const TOUCH_MS = 350; // a little longer than it takes to hold a block (drag.mjs)
// Under the day each view lies on the one it was opened from; this is how deep, and where Back leads.
const DEPTH = { day: 0, week: 1, goals: 2, month: 2, year: 3 };
const OUTER = { week: 'day', goals: 'week', month: 'week', year: 'month' };
const LENS = 1.5; // how much larger the bone of the block in focus is (app.css: --bw)

function h(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The shape is fixed text and numbers (lib/bone.mjs), never words from the vault. */
function shape(entry, high) {
  const box = document.createElement('template');
  box.innerHTML = bone(entry, high);
  return box.content.firstChild;
}

/**
 * @param {{ getSettings(): object, fetchFn: Function, setStatus: Function, dropUndo(): void,
 *   enqueueRequest(text: string, onQueued?: Function): Promise<object>, onRequests(list: object[]): void,
 *   onDraw(): void, store: object, waiting: object }} deps  onQueued runs once the request is stored on the phone.
 *   store: see calendar-store.mjs; its onChange and onAnswer are for calendarChanged and calendarAnswered below.
 *   waiting: the list the store sends through (lib/calendar-queue.mjs).
 */
export function createScheduleTab({ getSettings, fetchFn, enqueueRequest, setStatus, dropUndo, onRequests, onDraw, onApply, store, waiting }) {
  const app = document.getElementById('app');
  const q = (sel) => app.querySelector(sel);
  const el = {
    bar: q('.bar'), lead: q('#lead'), today: q('#today'), huge: q('#huge'), headline: q('#headline'), subline: q('#subline'), done: q('#done-now'),
    arrows: q('#week-arrows'), prev: q('#week-prev'), next: q('#week-next'),
    agenda: q('#agenda'), agendaToggle: q('#agenda-toggle'), agendaBody: q('#agenda-body'), agendaList: q('#agenda-list'), openGoals: q('#open-goals'),
    dayView: q('#day-view'), dayHome: q('#day-home'), day: q('#day'), items: q('#schedule-items'), empty: q('#day-empty'), missing: q('#day-missing'), refusals: q('#refusals'), newEvent: q('#new-event'), newHome: q('#new-event-home'), draft: q('#day-draft'),
    more: q('#day-more'), moved: q('#aside-moved'), movedHeading: q('#aside-moved-heading'),
    unplaced: q('#aside-unplaced'), unplacedHeading: q('#aside-unplaced-heading'), changes: q('#day-changes'),
    notes: q('#day-notes'), notesHeading: q('#day-notes-heading'), questions: q('#day-questions'), replan: q('#replan'),
    weekView: q('#week-view'), strip: q('#week-strip'), weekFocus: q('#week-focus'), weekDays: q('#week-days'), weekMissing: q('#week-missing'),
    monthView: q('#month-view'), monthArrows: q('#month-arrows'), monthPrev: q('#month-prev'), monthNext: q('#month-next'), monthGrid: q('#month-grid'),
    monthDay: q('#month-day'), monthDayName: q('#month-day-name'), monthNotes: q('#month-notes'), monthListName: q('#month-list-name'), monthList: q('#month-list'),
    monthEarlier: q('#month-earlier'), stepped: q('#stepped'),
    monthSignIn: q('#month-sign-in'), monthMissing: q('#month-missing'),
    yearView: q('#year-view'), yearArrows: q('#year-arrows'), yearPrev: q('#year-prev'), yearNext: q('#year-next'), yearMonths: q('#year-months'), yearSignIn: q('#year-sign-in'), yearMissing: q('#year-missing'),
    goalsView: q('#goals-view'), goals: q('#goal-items'), goalsHeading: q('#goals-heading'), allHeading: q('#all-goals-heading'), allGoals: q('#all-goals'),
    goalsNone: q('#goals-none'), doneGoals: q('#done-goals'), doneList: q('#done-goal-list'),
    addGoal: q('#add-goal'), goalForm: q('#goal-form'), goalName: q('#goal-name'), goalDeadline: q('#goal-deadline'), goalPriority: q('#goal-priority'),
    page: q('#block-page'), pageRoll: q('#block-page .roll'), pageBone: q('#block-bone'), pageTitle: q('#block-title'), pageWhen: q('#block-when'), pageState: q('#block-state'),
    pageHome: q('#block-home'), footHome: q('#foot-home'), before: q('#block-before'), after: q('#block-after'),
    evening: q('#evening'), eveningHome: q('#evening-home'), eveningHeading: q('#evening-heading'), eveningNote: q('#evening-note'), energy: [...app.querySelectorAll('.energy')],
    out: q('#nav-out'), now: q('#nav-now'), park: q('#block-park'),
  };

  let mode = 'day';      // 'day', 'week', 'goals' and 'month' (reached from the week), or 'year' (from the month)
  let day = null;        // the day whose blocks are drawn: today, or the one open in the week or the month
  let week = null;       // the week on screen
  let month = null;      // the month on screen
  let year = null;       // the year on screen, a number
  let openDay = null;    // the day open in the week or the month
  let focus = null;      // { id, page, event }: the block in focus, whether it has the screen, its id in Google
  let sync = () => {};   // the shell's: tells the phone's Back what is open
  let readAt = 0;        // when what is on screen was last read from the vault
  let lastToday = null;  // the day it was at the last look at the clock
  let goalNotes = null;  // parsed goals/*.md as last loaded; null = not loaded yet
  let goalsToken = 0;
  // The blocks of a draft day (from the week plan), or null when the day comes from its file.
  function draftItems(d) {
    const plan = files.plan(isoWeek(d));
    const src = daySource({ hasFile: files.text(d) != null, hasPlan: !!plan?.days[d] });
    return src === 'plan' ? plan.days[d].map((it, i) => ({ ...it, id: `p${i + 1}`, state: 'open', section: 'schedule' })) : null;
  }

  const files = createDayFiles({ getSettings, fetchFn, setStatus, onChange: () => draw() });
  const requests = createRequestsOut({
    files, getSettings, fetchFn, setStatus, dropUndo, enqueueRequest, onRequests,
    onHandled: () => { reloadView(); readShown(); },
    onChange: ({ left } = {}) => { if (left) focus = null; draw(); },
    keepInView: (id) => keepInView(id),
  });

  // What he changes while signed in goes straight to Google, and never to the routine as well.
  let waits = null; // the line that says a change or an undo waits: { way, text, said, undo }
  function say(text, kind, options = {}) {
    waits = options.way ? { way: options.way, text, said: options.only[0], undo: options.undo } : null;
    setStatus(text, kind, options);
  }
  const changes = createCalendarChanges({
    store, waiting, files, setStatus: say, ask, reopen, breaksOf: (id) => repair.breaksOf(id), who: () => store.email, dropWaiting: requests.dropWaiting,
    // With `writing` the file is corrected in a moment: calendarAnswered() has set the time for that.
    onChange(what) {
      for (const d of what?.days ?? []) touchedDays.add(d);
      if (what && !what.writing) readFiles();
      draw();
    },
  });

  // "Why did you move this?" and the learned rules; an answer is a request like any other.
  const learned = createLearned({ root: app, getSettings, fetchFn, setStatus, send: (text) => request(text), onChange: () => onDraw(), onApply });

  // What else changes with a change of his: the store asks, at every draw while one waits.
  const repair = createRepair({
    clock: () => nowParts(), parsedOf: (d) => files.parsed(d), ticksOf: (d) => files.ticks(d),
    stateOf: (d, item, event) => markNow(d, item, files.ticks(d)[item.id], event),
  });
  const noRoom = createNoRoom({ root: app, onChoose: answerNoRoom });
  let withoutRoom = []; // the blocks that wait for his answer

  const eventForm = createEventForm({
    setStatus,
    onClose() { setStatus('', '', { only: [refusedText] }); showRefusals(); }, // from now on its line says it, or nothing
  });
  const sheet = createBlockSheet({
    eventForm,
    getSettings, fetchFn, setDone: (d, item) => markDone(d, item), end: endSession,
    // The line that says what moved after Finish, with its Undo, stays when the session is saved as well.
    setStatus(text, kind, options) { if (kind !== 'ok' || Date.now() - sessionEnded > KEEPS_LINE_MS) setStatus(text, kind, options); },
    close: () => { focusOn(null); },
    grew: () => { if (!focus?.page) fit(); },
  });

  const drag = createDrag({
    place: q('#place'), day: () => day, entriesOf: () => view.list, entryOf: (id) => entryOf(id),
    modeOf: dragOf, canResize: (e) => mode === 'day' && e.can.resize,
    refuses: (e, to) => sessionStays(e.day, e.item, to) ?? changes.wrongDay(forGoogle(e), to) ?? '', header: dragHeader, onDrop: dropped,
    onCancel(e, why) { if (why) setStatus(why, 'error'); draw(); },
  });

  const goalsView = createGoalsView({ el, h, onTick: (item, state) => setTick(item, state) });

  const nowParts = () => { const date = new Date(); return { today: todayTallinn(date), now: nowTallinn(date) }; };

  // The mark that counts now: a move to another day not planned yet, a tap not saved yet, what a change
  // in Google made of it, the file. `event`: the block's own, or null; undefined while they are not known.
  function markNow(d, item, tick, event) {
    const move = requests.pendingMove(d, item);
    if (move?.to) return 'moved';
    if (tick && tick.state !== 'left') return tick.state; // one he left out has no place, as before
    const known = event !== undefined && changes.markOf({ day: d, block: item, event });
    if (known) return known;
    return move && isAside(item.state) ? 'open' : item.state;
  }

  // Of the events with the line's label, the one at its time: the others can be copies. Null when there is none.
  const ownEvent = (d, item, same = []) => same.find((e) => e.start === `${d}T${item.start}`) ?? same[0] ?? null;

  // Whether the line that an event is named after is skipped; null while the file of its day is not known.
  // Then that file is read: lookBeside().
  const beside = new Set();
  function isSkipped(label) {
    const [d, id] = label.split('/');
    if (!files.has(d)) {
      beside.add(d);
      return changes.hasRemoved({ day: d, block: { id } }) || null;
    }
    const item = files.parsed(d)?.items.find((i) => i.id === id);
    return !!item && markNow(d, item, files.ticks(d)[id], ownEvent(d, item, eventsNear(d)?.filter((e) => e.block === label))) === 'skipped';
  }
  // The days on screen are read anyway. One that could not be read is tried again after a minute at the soonest.
  const lookedAt = new Map();
  async function lookBeside() {
    const shown = mode === 'week' ? weekDays(week) : [day];
    const days = [...beside].filter((d) => !files.has(d) && !shown.includes(d) && !(Date.now() - lookedAt.get(d) < 60000));
    beside.clear();
    for (const d of days) lookedAt.set(d, Date.now());
    if (days.length && await files.look(days)) draw();
  }

  // What the day itself shows, as { block, start, end }; a block moved here stands at its new time.
  function placed(d, blocks, markOf) {
    const list = blocks.filter((i) => !isAside(markOf(i)))
      .map((block) => { const m = requests.pendingMove(d, block); return { block, start: m?.start ?? block.start, end: m?.end ?? block.end, moved: !!m }; });
    return list.some((i) => i.moved) ? list.sort((a, b) => (a.start ?? '').localeCompare(b.start ?? '')) : list;
  }

  // Where a moved activity went, or why it is not in the day.
  function whereText({ item, went }, today) {
    const move = went ?? requests.pendingMove(day, item);
    if (move?.to) return `to ${dayInText(move.to, today)}${move.at ? ` ${move.at}` : ''}`;
    return [item.to && `to ${dayInText(item.to, today)}`, item.why].filter(Boolean).join(' · ');
  }

  // ---------- one day as entries ----------

  // His calendar around the day, or null when it is not known. The months beside it too, as far as
  // they were read: a block that went to another day has to be found there.
  // One list per month for the whole of a draw, which reads up to nine days.
  let near = new Map();
  const daysOfMonth = (month) => [`${month}-01`, addDays(`${stepMonth(month, 1)}-01`, -1)];
  function eventsNear(d) {
    const month = d.slice(0, 7);
    if (!near.has(month)) {
      const months = [-1, 0, 1].map((by) => store.events(...daysOfMonth(stepMonth(month, by))));
      near.set(month, months[1] && changes.withAsked([...new Set(months.flatMap((list) => list ?? []))]));
    }
    return near.get(month);
  }

  // day → { text, had }: which events its lines had while the file on the phone said this (leftDay).
  const labels = new Map();
  function leftSince(d, events) {
    const text = files.text(d);
    const known = labels.get(d);
    const had = new Map([...(known && known.text === text ? known.had : []), ...labelled(d, events)]);
    labels.set(d, { text, had });
    return leftDay({ day: d, had, events });
  }

  // A line whose event was here and is in no month that was read: it may have gone to the next one.
  // Asked once for each such line, so that a failed read is not tried again at once.
  const lookedFor = new Set();
  function lookForLost() {
    const events = eventsNear(day);
    if (!events) return;
    const [ids, own] = [new Set(events.map((e) => `${e.calendar} ${e.id}`)), new Set(events.map((e) => e.block))];
    for (const [id, keys] of labels.get(day)?.had ?? []) {
      const name = `${day}/${id}`;
      if (own.has(name) || keys.some((k) => ids.has(k)) || lookedFor.has(name)) continue;
      lookedFor.add(name);
      readUnknown(...daysOfMonth(stepMonth(day.slice(0, 7), 1)));
    }
  }

  // What a day holds, in order: { list, away, unplaced, within, parsed, draft }. An entry is what the
  // screen shows of a block or an event: { id, item, shown, title, start, end, state, kind, goal }, and
  // from Google { event, pieces, copy, before, after, can } (lib/events.mjs). An entry without an `item` has no
  // line in the file. Of those only the planner's own, whose line is still to come, are not of the kind 'event'.
  function readDay(d, today, now) {
    const draft = draftItems(d);
    const ticks = files.ticks(d);
    const file = draft ? null : files.parsed(d);
    const marks = store.marks();
    for (const i of file?.items ?? []) if (i.state === marks.get(`${d}/${i.id}`)?.state) store.filed(`${d}/${i.id}`);
    const parsed = withMarks(file, d, marks, ticks);
    const blocks = draft ?? (parsed?.items ?? []).filter((i) => i.section !== 'goals');
    const events = eventsNear(d);
    const byLabel = new Map();
    for (const e of events ?? []) if (e.block) byLabel.set(e.block, [...(byLabel.get(e.block) ?? []), e]);
    const markOf = (item) => (draft ? 'open' : markNow(d, item, ticks[item.id], events ? ownEvent(d, item, byLabel.get(`${d}/${item.id}`)) : undefined));
    let n = 0;
    // An invitation that stands in two of his calendars has one id in both.
    const taken = new Set();
    const idOf = ({ id, calendar }) => {
      const free = taken.has(id) ? `cal-${id} ${calendar}` : `cal-${id}`;
      taken.add(id);
      return free;
    };
    const entry = (joined, went) => {
      const { block: item, event } = joined;
      const move = item && !draft ? requests.pendingMove(d, item) : undefined;
      const { start, end } = move?.start ? move : joined; // asked of the routine: Google does not know it yet
      const shown = item && { ...item, start, end };
      const mark = went ? 'moved' : !item || draft ? 'open' : markNow(d, item, ticks[item.id], events ? event ?? ownEvent(d, item, byLabel.get(`${d}/${item.id}`)) : undefined);
      const here = event && onDay(event, d);
      if (!item && !event) n += 1;
      return {
        id: item?.id ?? (event ? idOf(event) : `cal-${n}`), item, shown, day: d, start, end, allDay: joined.allDay,
        title: item && !event ? splitItem(item).title : joined.title,
        goal: item?.goal, kind: item || event?.block ? '' : 'event', mark, went,
        state: effectiveState({ ...(shown ?? { start, end }), state: mark }, d, today, now), draft: !!draft,
        event, pieces: joined.pieces, copy: !!joined.copy, before: !!here?.before, after: !!here?.after, can: can(joined),
        until: here?.after && event.end.slice(0, 10) === addDays(d, 1) ? event.end.slice(11) : undefined,
      };
    };
    const line = (item) => ({ block: item, start: item.start, end: item.end, pieces: 0, allDay: false, title: '' });
    // The routine was asked to move it before he signed in: its event is still here, and he can change that.
    function asked(item) {
      const own = events && requests.pendingMove(d, item) ? events.filter((e) => e.block === `${d}/${item.id}`) : [];
      const [joined] = own.length ? joinDay({ day: d, blocks: [{ block: item, start: item.start, end: item.end }], fileEvents: [], events: own, setAside: [] }) : [];
      return joined?.event ? joined : line(item);
    }

    // What he skipped went nowhere: another event with its label may have, a copy.
    const left = events && !draft ? leftSince(d, events).filter((l) => !blocks.some((i) => i.id === l.id && markOf(i) === 'skipped')) : [];
    const lines = (draft ? blocks.map((block) => ({ block, start: block.start, end: block.end })) : placed(d, blocks, markOf))
      .filter(({ block }) => !left.some((l) => l.id === block.id))
      .map((l) => (draft || markOf(l.block) !== 'skipped' ? l : { ...l, skipped: true, removed: changes.hasRemoved({ day: d, block: l.block }) || l.block.reason === SKIP_BY_SERVICE.reason }));
    // A move to another day that only the routine was asked for has not reached Google: its event waits out of sight.
    const setAside = blocks.filter((i) => isAside(markOf(i))).map((i) => ({ id: i.id, start: i.start, state: requests.pendingMove(d, i)?.to ? 'skipped' : markOf(i) }));
    const list = joinDay({ day: d, blocks: lines, fileEvents: parsed?.events ?? [], events, setAside, skipped: isSkipped }).map((j) => entry(j));
    if (events && lines.some((l) => l.moved)) list.sort((a, b) => b.allDay - a.allDay || (a.start ?? '').localeCompare(b.start ?? ''));

    // On another day in Google, while the file still has it here.
    const gone = events && !draft ? [
      ...awayFrom({ day: d, blocks: lines, events }),
      ...left.filter((l) => l.to !== d).map((l) => ({ ...l, block: blocks.find((i) => i.id === l.id) })).filter((l) => l.block && !isAside(markOf(l.block))),
    ].map(({ block, to, at }) => entry(line(block), { to, at })) : [];
    // Not one whose event stands in the day: it came back, and only the file does not know it yet.
    const aside = (state) => blocks.filter((i) => markOf(i) === state && !list.some((e) => !e.copy && e.event?.block === `${d}/${i.id}`)).map((i) => entry(asked(i)));
    return {
      list, parsed, draft: !!draft, away: [...gone, ...aside('moved')], unplaced: aside('unplaced'),
      // Still in the day, at another time than it was planned for.
      within: list.filter((e) => e.item?.was && e.item.was !== e.item.start && !requests.pendingMove(d, e.item) && ['open', 'done'].includes(e.mark)),
    };
  }

  // ---------- drawing ----------

  // Replaces a list's rows but leaves the one he is typing in where it is: a row taken out and put
  // back would lose the cursor, and with it the phone's keyboard.
  function fill(list, nodes) {
    const keep = nodes.find((n) => n.parentNode === list && n.contains(document.activeElement));
    if (!keep) { list.replaceChildren(...nodes); return; }
    for (const n of [...list.childNodes]) if (n !== keep) n.remove();
    const i = nodes.indexOf(keep);
    keep.before(...nodes.slice(0, i));
    keep.after(...nodes.slice(i + 1));
  }
  const put = (home, node) => { if (node.parentNode !== home) home.append(node); };

  let view = null; // the day on screen, as last read

  // The row under his finger has to stay in the page, or a phone ends the touch. So a finger that comes
  // down is given the time to take hold: after a drag the answers draw the day a few times more, just
  // when he may want to drag again.
  let touched = 0; // when it came down
  let later = null;
  q('#place').addEventListener('pointerdown', (e) => { if (e.target.closest('.top-row')) touched = Date.now(); }, true);
  for (const end of ['pointerup', 'pointercancel']) addEventListener(end, () => { touched = 0; }, true);
  function mustWait() {
    clearTimeout(later);
    const left = touched + TOUCH_MS - Date.now();
    if (left <= 0 || left > TOUCH_MS) return false;
    later = setTimeout(draw, left);
    return true;
  }

  function draw() {
    if (drag.holding || mustWait()) return; // it is drawn when he lets go
    const { today, now } = nowParts();
    if (day === null) day = today;
    near = new Map();
    isReading = false;
    const at = document.activeElement?.closest?.('.place [data-id]')?.dataset.id;
    const rows = at && nearIds(at);
    view = readDay(day, today, now);
    if (focus && !isFocus(entryOf(focus.id))) focus = sameEvent(focus) ?? keepTyped(focus); // it is not in the day any more, or has got its line
    if (!focus) sheet.hide();
    app.dataset.view = focus?.page ? 'block' : mode;
    app.dataset.focus = String(!!focus && !focus.page);
    const todays = day === today ? view : readDay(today, today, now);
    drawHeader(todays, today, now);
    drawEvening(todays, today, now);
    drawQuestions(todays.parsed);
    drawNoRoom(todays, today, now);
    drawNav(todays, now);
    learned.draw();
    el.page.hidden = !focus?.page;
    el.dayView.hidden = !!focus?.page || mode !== 'day';
    el.weekView.hidden = !!focus?.page || mode !== 'week';
    el.monthView.hidden = !!focus?.page || mode !== 'month';
    el.yearView.hidden = mode !== 'year';
    el.goalsView.hidden = mode !== 'goals';
    if (mode === 'goals') goalsView.draw({ steps: (view.parsed?.items ?? []).filter((i) => i.section === 'goals'), ticks: files.ticks(today), goals: goalNotes, today });
    else {
      if (mode === 'week') drawWeek(today, now); else if (mode === 'month') drawMonth(today, now); else put(el.dayHome, el.day);
      if (mode === 'year') drawYear(today);
      drawDay(today, now);
    }
    if (focus?.page) drawPage(today); else for (const e of [el.before, el.after]) e.hidden = true;
    timeReading();
    if (rows) land(rows);
    sync();
    onDraw();
  }

  // What is on screen and not on the phone yet: said when reading it takes long, and when it went wrong.
  let isReading = false; // whether this draw shows something that is being read
  let reading = null;    // { timer, long } while the draws do
  function timeReading() {
    if (isReading) {
      reading ??= { long: false, timer: setTimeout(() => { reading.long = true; draw(); }, READING_MS) };
      return;
    }
    clearTimeout(reading?.timer);
    reading = null;
  }
  /** `state`: 'reading', 'failed' or '', as the store's unread() gives it. */
  function unreadText(state, failed) {
    if (state === 'failed') return failed;
    if (!state) return '';
    isReading = true;
    return reading?.long ? READING : '';
  }
  /** Not before the calendar has been read, or has failed to: what is next and what is free would be a guess. */
  const isRead = (d) => store.unread(d, d) !== 'reading';

  // A change or a redraw may take away what had the focus. It goes to the block's row, else to the next one
  // that is still there, else to New event: never to the top of the page.
  function nearIds(id) {
    const ids = [...rowOf(id)?.closest('.roll').querySelectorAll('li[data-id]') ?? []].map((li) => li.dataset.id);
    const i = Math.max(ids.indexOf(id), 0);
    return [id, ...ids.slice(i + 1), ...ids.slice(0, i).reverse()];
  }
  function land(ids) {
    const has = document.activeElement;
    if (has && has !== document.body && has.checkVisibility()) return;
    const row = ids.map(rowOf).find((li) => li?.checkVisibility());
    (focus?.page ? el.pageTitle : row?.querySelector('button, input') ?? el.newEvent).focus({ preventScroll: true });
  }
  let changed = []; // the rows for the Undo of his last change, its own first
  const noteChange = (e) => { changed = nearIds(e.id); };

  const entryOf = (id) => [...view.list, ...view.away, ...view.unplaced].find((e) => e.id === id);
  // A row's id is not enough: one invitation in two calendars is two rows, and which of them has the short
  // id goes by their order in the day.
  const isFocus = (e) => !!e && focus?.id === e.id && (!!e.item || !focus.event || (e.event?.id === focus.event && e.event.calendar === focus.calendar));
  // Read from the phone, a block is there before its file is: its event is the same one.
  function sameEvent({ event, calendar, page }) {
    const e = event && view.list.find((x) => x.event?.id === event && x.event.calendar === calendar);
    return e ? { id: e.id, event, calendar, title: shortTitle(e.title), page: page || hasLogger(e.item ?? {}) } : null;
  }

  // The event he writes about has gone from this day: his words wait in a line of their own.
  function keepTyped({ event, calendar, title }) {
    const typed = event && eventForm.typed();
    if (typed) {
      changes.keepWords({ calendar, id: event }, title, typed, { day, is: eventNow(event, calendar), known: !!eventsNear(day), id: eventForm.of });
      showRefusals();
    }
    return null;
  }
  /** An event as it is now: near the day on screen, or in any other month that the phone has. */
  function eventNow(id, calendar) {
    const isIt = (e) => e.id === id && e.calendar === calendar && !e.gone;
    const near = eventsNear(day)?.find(isIt);
    if (near) return near;
    const month = nowParts().today.slice(0, 7);
    for (let by = -MONTHS_BACK; by <= MONTHS_AHEAD; by++) {
      const found = store.events(...daysOfMonth(stepMonth(month, by)))?.find(isIt);
      if (found) return found;
    }
    return undefined;
  }

  // ---------- Done ----------

  let ending = null; // the block that the button in the header names
  let endedTap = 0;
  function drawDone(todays, today, now) {
    ending = mode === 'day' && isRead(today) ? toEnd(todays.list, now) : null;
    el.done.hidden = !ending;
    if (ending) el.done.firstChild.textContent = `${shortTitle(ending.title)} done`;
  }
  /** He is done with this block of today's: now. */
  function end(e, list) {
    noteChange(e);
    const wrong = changes.end(forGoogle(e), { at: nowParts().now, began: beganOf(list, e) });
    if (wrong) setStatus(wrong, 'error');
  }
  el.done.addEventListener('click', () => {
    if (!ending || Date.now() - endedTap < TWICE_MS) return;
    endedTap = Date.now();
    const { today, now } = nowParts();
    end(ending, readDay(today, today, now).list);
  });

  let sessionEnded = 0;
  /** Finish workout and Save session: they end the block too, when it is the one he is in and Google can be told. */
  function endSession(d, item) {
    const { today, now } = nowParts();
    if (d !== today) return;
    const { list } = readDay(today, today, now);
    const e = list.find((x) => x.item?.id === item.id && !x.copy);
    if (!e || e.mark !== 'open' || !changes.canEnd(e) || !(isRunning(e, now) || toEnd(list, now)?.id === e.id)) return;
    sessionEnded = Date.now();
    end(e, list);
  }
  const NOT_ON_KEY = 'ingesture.not-going-on'; // workouts he took an extension of back from
  const wentOn = new Set();
  /** A workout whose time is up while he still ticks sets gets half an hour more (lib/done.mjs). */
  function goOnIfStillGoing() {
    if (!store.signedIn || !store.can('rest') || drag.holding || document.visibilityState !== 'visible') return;
    const { today, now } = nowParts();
    if (!isRead(today)) return;
    for (const e of readDay(today, today, now).list) {
      if (e.mark !== 'open' || e.item?.routine !== 'gym' || !e.item.split || !e.event || e.copy || e.draft || e.pieces !== 1) continue;
      const key = `${today}/${e.item.id}`;
      const refused = readJson(NOT_ON_KEY) ?? [];
      const draft = workoutDraft(today, e.item.split);
      const end = stillGoing({ entry: e, draft: draft && { ...draft, undone: refused.includes(key) }, now: Date.now(), today });
      if (!end || wentOn.has(`${key} ${end}`)) continue; // the day is drawn again while it is on its way
      wentOn.add(`${key} ${end}`);
      changes.goOn(forGoogle(e), end, () => writeJson(NOT_ON_KEY, [...refused, key].slice(-20)));
    }
  }
  const isRunning = (e, now) => e.day === nowParts().today && !!e.start && e.start < now && e.end > now;

  function drawHeader(todays, today, now) {
    const inWeek = mode === 'week';
    drawDone(todays, today, now);
    const [y, m, d] = today.split('-').map(Number);
    el.bar.hidden = mode !== 'day';
    el.arrows.hidden = el.weekFocus.hidden = !inWeek;
    el.monthArrows.hidden = mode !== 'month';
    el.yearArrows.hidden = mode !== 'year';
    el.openGoals.hidden = !inWeek;
    const goals = (todays.parsed?.items ?? []).filter((i) => i.section === 'goals').map((i) => ({ ...i, state: files.ticks(today)[i.id]?.state ?? i.state }));
    const steps = matters(goals, inWeek ? [] : [...todays.list, ...todays.unplaced ?? []], inWeek ? [] : todays.parsed?.matters);
    if (mode === 'goals') {
      const n = goalNotes?.filter((g) => g.status !== 'done').length;
      el.huge.textContent = '';
      el.headline.textContent = 'Goals';
      el.subline.textContent = n ? `${n} to work on` : '';
      el.agenda.hidden = true;
    } else if (inWeek) {
      const off = Math.round((Date.parse(weekDays(week)[0]) - Date.parse(weekDays(isoWeek(today))[0])) / 6048e5);
      el.huge.textContent = String(Number(week.slice(6)));
      el.headline.textContent = { 0: 'This week', 1: 'Next week', '-1': 'Last week' }[off] ?? `Week ${Number(week.slice(6))}`;
      fillWith(el.subline, toMonth, weekRange(week), 'open the month');
      el.agenda.hidden = off !== 0;
    } else if (mode === 'month') {
      el.huge.textContent = MONTHS[Number(month.slice(5)) - 1].slice(0, 3);
      fillWith(el.headline, toYear, month.slice(0, 4), 'open the year');
      el.subline.textContent = countText(deadlinesIn(month));
      el.agenda.hidden = true;
    } else if (mode === 'year') {
      const off = year - y;
      el.huge.textContent = String(year);
      el.headline.textContent = { 0: 'This year', 1: 'Next year', '-1': 'Last year' }[off] ?? (off > 0 ? `In ${off} years` : `${-off} years ago`);
      el.subline.textContent = countText(deadlinesOf(year));
      el.agenda.hidden = true;
    } else {
      const head = !isRead(today) ? { lead: '', big: '', title: 'Today', sub: '' } : todays.list.length ? headline(todays.list, now) : { lead: '', big: '', title: files.has(today) && !store.unread(today, today) ? 'Nothing planned' : 'Today', sub: '' };
      el.lead.textContent = head.lead;
      el.today.textContent = `${FULL_DAYS[new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay()]}, ${d} ${MONTHS[m - 1]}`;
      el.huge.textContent = head.big;
      el.headline.textContent = head.title;
      el.subline.textContent = head.sub;
      el.agenda.hidden = !steps.length || showsEvening(todays, now);
    }
    el.huge.hidden = !el.huge.textContent;
    el.subline.hidden = !el.subline.textContent;
    el.agendaToggle.querySelector('span').textContent = inWeek ? (steps.length ? 'Due this week' : 'Goals') : 'What matters today';
    el.agendaList.replaceChildren(...steps.map((s) => { const li = h('li'); li.append(h('span', '', s.text), h('span', 'when', s.when)); return li; }));
  }

  // The dates in the header are the way to the view around this one. One button each, put back after
  // every draw, so that it keeps the focus.
  function wayTo(open) {
    const b = h('button', 'text-btn');
    b.type = 'button';
    b.addEventListener('click', () => { open(); el.out.focus({ preventScroll: true }); }); // this button leaves with its view
    return b;
  }
  const toMonth = wayTo(() => { month = monthOfWeek(); setMode('month'); });
  const toYear = wayTo(() => { year = Number(month.slice(0, 4)); setMode('year'); });
  function fillWith(home, button, text, does) {
    button.textContent = text;
    button.setAttribute('aria-label', `${text}, ${does}`);
    if (home.firstChild !== button || home.childNodes.length > 1) home.replaceChildren(button);
  }

  function openAgenda(open) {
    el.agendaBody.hidden = !open;
    el.agendaToggle.setAttribute('aria-expanded', String(open));
  }
  el.agendaToggle.addEventListener('click', () => openAgenda(el.agendaBody.hidden));

  // Left: one step out. Right: the current or next block, or room for the box in the middle.
  function drawNav(todays, now) {
    const next = isRead(todayTallinn(new Date())) ? headline(todays.list, now) : {};
    el.out.firstChild.textContent = focus || making ? `Back to the ${mode}` : { day: 'Week', week: 'Today' }[mode] ?? `Back to the ${OUTER[mode]}`;
    el.now.hidden = !next.id;
    if (!next.id) return;
    el.now.dataset.next = next.id;
    el.now.setAttribute('aria-label', next.title);
    el.now.firstChild.textContent = next.title.split(': ')[0]; // a quarter of the row: this names it well enough
  }

  function drawDay(today, now) {
    const { list, parsed, draft } = view;
    el.draft.hidden = !draft;
    el.empty.hidden = !(files.text(day) === null && !draft && !list.length && day >= today && !store.unread(day, day)); // not loaded yet shows nothing
    sayMissing(el.missing, store.missing(day, day), unreadText(store.unread(day, day), 'Your calendar could not be read.'));
    el.newEvent.hidden = !store.signedIn || making;
    el.replan.hidden = mode !== 'day' || !parsed;
    const isToday = day === today;
    const isKnown = isToday && isRead(day);
    const air = isKnown ? gaps(list, now) : [];
    const nextId = isKnown ? headline(list, now).id : null;
    const line = () => { const li = h('li', 'now'); li.append(h('span', '', now), h('i')); return li; };
    const rows = [];
    let told = !isToday || !list.length;
    for (const e of list) {
      const timed = !e.allDay && e.start;
      const runs = !told && timed && e.start < now && e.end > now && e.state === 'open';
      if (!told && timed && e.end > now) { told = true; if (!runs) rows.push(line()); }
      const free = air.find((g) => g.end === e.start);
      if (free) {
        air.splice(air.indexOf(free), 1);
        const li = h('li', 'air');
        li.style.minHeight = `${Math.round(Math.min(64, 14 + free.min * 0.28))}px`;
        li.append(h('span', '', `${duration(free.min)} free`));
        rows.push(li);
      }
      rows.push(row(e, { next: e.id === nextId, runs: runs && now }));
    }
    if (!told) rows.push(line());
    fill(el.items, rows);
    drawMore(today);
  }

  /** `missing`: the titles of the calendars; `nothing`: what to say when none of it could be read. */
  function sayMissing(line, missing, nothing = '') {
    line.textContent = nothing || (missing.length ? `${missing.join(' and ')} could not be read. ${missing.length > 1 ? 'Their' : 'Its'} events are missing here.` : '');
    line.hidden = !line.textContent;
  }

  // Under the day: one closed line for what moved, what was not placed, the last change and the notes.
  function drawMore(today) {
    const { parsed, away, unplaced, within } = view;
    const { rest } = splitNotes(parsed?.notes ?? '', { past: day < today });
    fill(el.moved, [...within.map((e) => settled(e, `${e.start}, was ${e.item.was}`)), ...away.map((e) => row(e))]);
    fill(el.unplaced, unplaced.map((e) => row(e)));
    el.movedHeading.hidden = !el.moved.children.length;
    el.unplacedHeading.hidden = !unplaced.length;
    const receipt = drawReceipt(parsed?.receipt);
    el.notes.replaceChildren(...rest.split('\n').filter((l) => l.trim()).map((l) => h('p', '', l)));
    el.notes.hidden = el.notesHeading.hidden = !rest;
    const summary = summaryText({ moved: within.length + away.length, unplaced: unplaced.length, notes: !!rest, receipt });
    el.more.querySelector('summary').textContent = summary;
    el.more.hidden = !summary;
  }
  // Moved within the day: the block itself stands in the list above, so this is only said.
  function settled(entry, text) {
    const li = h('li', 'within');
    li.append(h('b', '', shortTitle(entry.title)), h('small', '', text));
    return li;
  }

  // What else the last run changed; what it moved or left out is listed above it already.
  function drawReceipt(receipt) {
    const NAMES = { skipped: 'Skipped', new: 'New', changed: 'Changed', gone: 'Removed' };
    const lines = (receipt?.lines ?? []).filter((l) => NAMES[l.kind]).map((l) => `${NAMES[l.kind]}: ${l.text}`);
    if (!lines.length) { el.changes.replaceChildren(); return false; }
    if (receipt.stayed) lines.push(`${receipt.stayed} stayed`);
    const heading = h('h2');
    const [date, time] = (receipt.at ?? '').split('T');
    heading.textContent = ['Last change', date && date !== day ? shortDay(date) : '', time ?? ''].filter(Boolean).join(' ');
    const list = h('ul');
    list.append(...lines.map((text) => h('li', '', text)));
    el.changes.replaceChildren(heading, list);
    return true;
  }

  // A question in today's notes waits for his answer: it is asked in the chat.
  function drawQuestions(parsed) {
    const { questions } = splitNotes(parsed?.notes ?? '', { past: false });
    el.questions.replaceChildren(h('h2', '', 'Needs your answer'), ...questions.map((t) => h('p', '', t)));
    el.questions.hidden = !questions.length;
  }

  // What lost its place to another change, today or on a day he looks at: it waits for his answer in the chat.
  function drawNoRoom(todays, today, now) {
    const tomorrow = addDays(today, 1);
    if (store.can('rest') && !files.has(tomorrow)) beside.add(tomorrow); // when he gets up says how late today may end
    withoutRoom = [...new Set([today, tomorrow, day])].filter((d) => d >= today && files.has(d)).flatMap((d) => (
      (d === today ? todays : d === day ? view : readDay(d, today, now)).unplaced
        .filter(({ item }) => item.why === NO_ROOM && !item.left && !item.fill && !requests.pendingMove(d, item))
        .map((e) => ({ ...e, when: d === today || d === tomorrow ? dayInText(d, today) : `on ${dayInText(d, today)}` }))));
    noRoom.show(withoutRoom);
  }

  /** Another day is a request to the planner, which finds the time; left out is no skip. */
  function answerNoRoom(e, choice) {
    const { item, shown, day: d } = e;
    if (choice === 'day') {
      const wrong = requests.moveBlock(item, shown, addDays(d, 1), '', true, d);
      if (wrong) setStatus(wrong, 'error');
      return;
    }
    const undo = requests.keepFor(item, d);
    const held = `${Date.now()} ${item.id}`;
    undo.gone = () => files.release(held);
    setTick(item, choice === 'skip' ? 'skipped' : 'left', undefined, { held, d, shown });
    setStatus(`${shortTitle(e.title)} ${choice === 'skip' ? 'skipped' : `left out ${e.when}`}`, 'ok', { undo });
  }

  // ---------- a block ----------

  const capital = (t) => t.charAt(0).toUpperCase() + t.slice(1);

  // The small line under a row's title: what became of it, or nothing.
  function noteOf(e) {
    if (e.kind === 'event') return e.event && e.allDay ? 'all day' : ''; // its bone has no length to show
    if (e.state === 'moved' || e.state === 'unplaced') return whereOf(e);
    if (e.state === 'skipped') return 'skipped by you';
    if (e.state === 'done') return 'done';
    if (!e.item) return '';
    // Moved in Google, the file may not say yet that it was planned for another time.
    const from = requests.pendingMove(e.day, e.item) ? e.item.start : e.item.was ?? e.item.start;
    return from && from !== e.start ? `moved from ${from}` : '';
  }
  const whereOf = (e) => { const t = whereText(e, nowParts().today); return e.state === 'moved' ? `moved ${t}` : t; };

  // What he has changed is on screen at once; when Google does not have it soon, the block says so.
  const STATES = { saving: 'saving…', waiting: 'waits for a connection', unanswered: 'waits for the calendar', signedOut: 'waits for you to sign in' };
  const savingOf = (e) => (e.event ? STATES[store.stateOf(e.event)] ?? '' : '');
  const linesOf = (e) => [...factsOf(e), e.event?.place, savingOf(e)];

  // The block in focus says when it is, what became of it, and what its name says in brackets.
  function factsOf(e) {
    const time = e.allDay ? 'All day' : e.start ? `${e.start}–${endOf(e)}` : '';
    const copy = e.copy ? 'This is a copy. Change it in Google Calendar.' : '';
    if (copy && !e.item) return [time, copy, titleDetail(e.title)];
    if (e.kind === 'event') return [time, 'From your calendar', titleDetail(e.title)];
    if (e.state === 'moved') return [capital(whereOf(e)), e.start ? `Was ${e.start}` : ''];
    if (e.state === 'unplaced') return [[e.start && `Was ${e.start}`, 'no place yet'].filter(Boolean).join(', '), capital(e.item.why ?? '')];
    const note = noteOf(e);
    const reason = files.ticks(e.day)[e.id]?.reason ?? e.item?.reason;
    const put = e.state === 'open' && e.item ? [e.item.asked && `You put it at ${e.item.asked}`, capital(e.item.why ?? '')] : [];
    const more = e.draft && e.item ? 'Draft from the week plan' : e.state === 'done' ? (e.mark === 'done' ? 'Done' : 'Counted as done')
      : e.state === 'skipped' ? `You skipped it${reason ? `: ${reason}` : ''}` : capital(note);
    return [time, more, ...put, copy, titleDetail(e.title)];
  }

  const across = (e, now, high) => {
    const line = h('span', 'now');
    const part = (minutes(now) - minutes(e.start)) / (minutes(e.end) - minutes(e.start));
    line.style.top = `calc(50% + ${((part - 0.5) * high).toFixed(1)}px)`;
    line.append(h('span', '', now), h('i'));
    return line;
  };

  let focusRow = null; // kept while the same block is in focus, so what he types in it stays

  // One block in a list: its time, its bone and its name. The one in focus is the same row, larger,
  // with what he can do under it. `runs`: the time now, for the block he is in.
  function row(e, { next = false, runs = '' } = {}) {
    const on = focus?.id === e.id && !focus.page;
    const again = on && focusRow?.dataset.id === e.id && focusRow.dataset.day === e.day;
    const li = again ? focusRow : h('li');
    li.className = `item${on ? ' on' : ''}${runs ? ' runs' : ''}`;
    Object.assign(li.dataset, { id: e.id, day: e.day, state: e.state, kind: e.kind, unsaved: String(!!files.ticks(e.day)[e.id]) });
    const btn = again ? li.querySelector('.row') : h('button', 'row');
    btn.type = 'button';
    btn.classList.toggle('next', next);
    btn.setAttribute('aria-expanded', String(on));
    const high = Math.max(on ? 20 : 0, boneHeight(e));
    const what = h('span', 'what');
    what.append(h('b', 'title', shortTitle(e.title)));
    const small = on ? linesOf(e) : [runs ? `${e.start}–${endOf(e)}` : savingOf(e) ? '' : noteOf(e), savingOf(e)];
    what.append(...small.filter(Boolean).map((t) => h('small', '', t)));
    btn.replaceChildren(h('span', 'time', runs ? '' : e.start ?? ''), shape(e, high), what);
    if (!again) {
      btn.addEventListener('click', () => focusOn(focus?.id === e.id && !focus.page ? null : e.id));
      const top = h('div', 'top-row');
      top.append(btn);
      li.append(top);
    }
    li.querySelector('.now')?.remove();
    if (runs) li.querySelector('.top-row').append(across(e, runs, high * (on ? LENS : 1)));
    if (on) { focusRow = li; drag.dress(li, e); showPanel(e, li); }
    return li;
  }

  function showPanel(e, home) {
    const text = plainText(e.event?.description ?? '').trim();
    const can = actionsOf(e);
    if (!e.item && !text && !Object.keys(can).length) { sheet.hide(); return; } // nothing to do with it, and nothing to say
    // First into its place: a body that is drawn at once is measured there.
    put(home, sheet.panel);
    put(focus.page ? el.footHome : sheet.panel, sheet.foot);
    sheet.show(e.shown ?? { id: e.id, text: e.title }, { key: [e.day, e.id, !e.item && e.event?.calendar].filter(Boolean).join(' '), day: e.day, readOnly: isReadOnly(e), parsed: view.parsed, text, can });
  }

  // What has no line in the file, a draft, a day that has not come yet, and what is on another day.
  const isReadOnly = (e) => !e.item || e.draft || e.day > nowParts().today || (e.state === 'moved' && !requests.pendingMove(e.day, e.item));

  // Google has the block itself, not only a copy of it. The lines of a draft are not in Google yet.
  const inGoogle = (e) => !!e.event && !e.copy && !(e.draft && e.item);
  const forGoogle = (e) => ({ ...e, block: e.item }); // as calendar-changes.mjs names it

  function actionsOf(e) {
    const { item, shown, state } = e;
    const { today, now } = nowParts();
    const google = inGoogle(e);
    if (e.copy) return {};
    if (state === 'skipped' && item && !e.draft && e.day > today && eventsNear(e.day)) return skippedActions(e, 'open');
    if (!google && isReadOnly(e)) return {};
    const back = isAside(item?.state) ? item.state : 'open'; // what an undone tap goes back to
    if (state === 'skipped') return skippedActions(e, back);
    const ended = effectiveState({ ...(shown ?? { start: e.start, end: e.end }), state: 'open' }, e.day, today, now) === 'done';
    // Ticked before it ended: all there is to say is that it was a mistake.
    if (item && state === 'done' && !ended) return { onBack: () => setTick(item, back, undefined, { shown }), backLabel: 'Not done yet' };
    const tap = (to, word) => () => {
      noteChange(e);
      const undo = requests.keepFor(item, day);
      const held = isAside(item.state) ? `${Date.now()} ${item.id}` : undefined;
      if (held) undo.gone = () => files.release(held);
      setTick(item, to, undefined, { held, shown });
      setStatus(`${shortTitle(e.title)} ${word}`, 'ok', { undo });
      keepInView(item.id);
    };
    if (google) {
      return {
        ...(e.can.remove ? { onSkip: (mail) => handOver(e, () => changes.remove(forGoogle(e), { mail })), skipLabel: item || e.event.block ? 'Skip' : 'Remove' } : {}),
        ...(item && state !== 'done' && e.day <= today ? { onDid: e.mark === 'open' && isRunning(e, now) && changes.canEnd(e) ? () => end(e, view.list) : tap('done', 'done') } : {}),
        ...(e.can.move || e.can.days ? moveInGoogle(e, ended) : {}),
        ...(e.can.remove && e.event.guests ? { guests: e.event.guests } : {}),
        ...(e.can.text ? { edit: wordsOf(e) } : {}),
      };
    }
    const can = {
      onSkip: tap('skipped', 'skipped'),
      // An ended block counts as done by itself, so there is nothing to say; done early is news.
      ...(state !== 'done' ? { onDid: tap('done', 'done') } : {}),
    };
    if (!shown.start) return can;
    const late = ended || isAside(state);
    // Its own time counts as free: it leaves it.
    const here = readDay(today, today, now).list.filter((x) => !(x.id === e.id && x.day === e.day));
    const times = freeTimes(here, { id: e.id, start: shown.start, end: shown.end, out: isAside(state) }, now);
    return {
      ...can, move: moveChoice(item, shown, late),
      times: times.map((t) => ({ value: t, label: t })), moveLabel: e.day === today ? 'Move' : 'Move to today',
      start: times.find((t) => t > shown.start),
    };
  }

  // A skip that this phone made in Google is taken back there. Any other is only a mark in the file, and
  // for a block still to come the routine is asked for its event.
  function skippedActions(e, back) {
    const { item, shown } = e;
    const known = !!eventsNear(e.day);
    return {
      onBack() {
        if (known && changes.undoSkip(forGoogle(e))) return;
        if (e.day > nowParts().today) setStatus('That skip was not made on this phone. Write below to have it back.', 'error');
        else setTick(item, back, undefined, { shown });
      },
      reason: files.ticks(e.day)[item.id]?.reason ?? item.reason ?? '',
      onReason(text) {
        if (known && changes.markOf(forGoogle(e)) === 'skipped') changes.reason(forGoogle(e), text);
        else setTick(item, 'skipped', text, { redraw: false, shown });
      },
    };
  }

  const draftOf = (id, calendar) => `edit ${calendar} ${id}`; // the name of what he has typed of it (event-form.mjs)
  /** What Edit shows of an event, and sends of it. */
  function wordsOf(e) {
    return {
      draft: draftOf(e.event.id, e.event.calendar), title: e.event.title, place: e.event.place ?? '', text: plainText(e.event.description ?? ''),
      async onEdit({ title, place, description }, mail) {
        unanswered = false;
        const wrong = await handOver(e, () => changes.edit(forGoogle(e), { title, place, description, mail }));
        return wrong ?? (unanswered ? '' : undefined);
      },
    };
  }

  /** What he can choose for a block or event that Google has: any day ahead, and it keeps its time there. */
  function moveInGoogle(e, ended) {
    const { today, now } = nowParts();
    const quick = e.day < today ? today : e.day; // the day the times in the row are for
    const from = quick === today ? now : '06:59'; // another day begins at 7:00, as in the list
    const cut = e.before || e.after; // only a part of it is in this day
    const others = readDay(quick, today, now).list.filter((x) => !(x.id === e.id && x.day === e.day));
    const times = e.allDay || cut ? [] : freeTimes(others, { id: e.id, start: e.start, end: e.end, out: quick !== e.day || isAside(e.state) }, from);
    // One that has ended is offered the next free time; when there is none, its own tomorrow.
    const next = e.allDay || cut || !ended ? e.start : freeStart(now, e.start, e.end, others.filter((x) => x.start && x.state !== 'skipped'));
    const tomorrow = addDays(today, 1);
    return {
      move: {
        today, quick, tomorrow: e.day > today ? null : tomorrow, keeps: true, whole: e.allDay,
        min: isPlan(e) ? today : '', // his own events go to any day, as when he drags them
        long: e.can.resize ? minutes(e.end) - minutes(e.start) : 0,
        day: next === null && !e.allDay ? tomorrow : quick, start: next ?? e.start ?? '',
        onMove(day, start, end, mail) {
          leaveQuestion();
          return sessionStays(e.day, e.item, day) ?? handOver(e, () => changes.place(forGoogle(e), { day, start, end, mail }));
        },
      },
      times: times.map((t) => ({ value: t, label: t })), moveLabel: quick === e.day ? 'Move' : 'Move to today',
      start: times.find((t) => t > e.start),
    };
  }

  // What he wrote in a logger is kept by day: on another day the block would stand without it.
  const sessionStays = (d, item, to) => (item && to !== d && sheet.isBegun(d, item) ? SAY.session : undefined);

  /** Makes a change of the block in focus: gives what is wrong, or shows it where it is now. */
  async function handOver(e, change) {
    noteChange(e);
    const wrong = await change();
    if (wrong || !focus || (focus.id !== e.id && (!focus.event || focus.event !== e.event?.id || focus.calendar !== e.event.calendar))) return wrong;
    const is = entryOf(focus.id);
    if (!is || (is.state === 'moved' && e.state !== 'moved')) { focus = null; draw(); } // it is in another day now
    else keepInView(is.id);
    return undefined;
  }

  // ---------- holding a block (drag.mjs) ----------

  const isPlan = (e) => !!e.item || !!e.event?.block;

  // What a hold changes: the time in the day, the day in the week and the month, or nothing. What is over or skipped
  // stays as it was; an event of his own is no plan, and can always be put right.
  function dragOf(e) {
    if (!store.signedIn || !inGoogle(e) || !view.list.includes(e)) return null;
    if (e.state !== 'open' && isPlan(e)) return null;
    if (mode !== 'day') return e.can.days ? 'day' : null;
    return e.can.move ? 'time' : null;
  }

  // The header says where it is held. The ordinary one comes with the draw() after every hold.
  function dragHeader(text) {
    if (!text) return;
    el.lead.textContent = text.lead;
    el.today.textContent = text.right;
    el.huge.textContent = text.big;
    el.headline.textContent = text.title;
    el.subline.textContent = text.sub;
    el.huge.hidden = el.subline.hidden = false;
  }

  // The same change as with the buttons. It is drawn before this returns, for drag.mjs then brings the
  // row to where he let go of it.
  function dropped(e, to) {
    const mail = focus?.id === e.id ? sheet.mail : false;
    const { today, now } = nowParts();
    const here = to.day === e.day;
    const on = to.start ? lying(here ? view.list : readDay(to.day, today, now).list, here ? e.id : null, { start: to.start, end: to.end ?? '24:00' }) : [];
    handOver(e, () => changes.place(forGoogle(e), { ...to, mail, onTop: on.map((x) => shortTitle(x.title)) })).then((wrong) => { if (wrong) setStatus(wrong, 'error'); });
    draw();
  }

  // ---------- a question, and what was refused ----------

  let question = null; // which of a repeating event he means, while he has not said
  let unanswered = false; // he left the last one without saying
  function leaveQuestion() { if (question) setStatus(''); }

  /** Asks in the line above the footer. Leaving the block, another question or another message is no answer. */
  function ask(e, kind) {
    const [verb, done] = { move: ['Move', 'moved'], edit: ['Change', 'changed'], delete: ['Remove', 'removed'] }[kind];
    leaveQuestion();
    return new Promise((resolve) => {
      const mine = {};
      const answer = (scope) => {
        if (question !== mine) return;
        question = null;
        unanswered = !scope;
        resolve(scope);
      };
      const choose = (scope) => () => { answer(scope); rowOf(e.id)?.querySelector('.row').focus({ preventScroll: true }); };
      question = mine;
      setStatus(`${verb} ${shortTitle(e.title)}: only this one, or all?`, '', {
        stays: true, choices: [['Only this one', choose('one')], ['All', choose('all')], ['Cancel', choose(null), 'quiet']],
        gone(next) {
          if (question !== mine) return;
          answer(null);
          if (!next) setStatus(`${shortTitle(e.title)} was not ${done}.`, 'ok'); // unless what came instead says something itself
        },
      });
    });
  }

  // What was refused after it had waited. It can come days later, so each line stays until he taps it.
  let looking = false;
  let lookAgain = false;
  async function showRefusals() {
    lookAgain = true;
    if (looking) return;
    looking = true;
    while (lookAgain) {
      lookAgain = false;
      drawRefusals(await changes.refusals().catch(() => []));
    }
    looking = false;
  }
  function drawRefusals(all) {
    const list = all.filter((r) => r.id !== eventForm.of); // its words are in the form
    const ids = list.map((r) => r.id).join();
    if (ids === (el.refusals.dataset.ids ?? '')) return; // drawn again, it would be read out again
    el.refusals.dataset.ids = ids;
    if (list.length && waits) setStatus('', '', { only: [waits.text] });
    const held = el.refusals.contains(document.activeElement);
    el.refusals.replaceChildren(...list.map((r) => {
      const line = h('button');
      line.type = 'button';
      line.append(h('span', '', r.text), h('b', '', r.words ? 'Open' : 'OK'));
      line.addEventListener('click', () => (r.words ? openWords(r) : r.dismiss()));
      return line;
    }));
    if (held) { if (list.length) el.refusals.firstElementChild.focus({ preventScroll: true }); else land(focus ? [focus.id] : []); }
    draw(); // the block is as it was before that change
  }

  // An edit or a new event that was refused has his words: they stand in the form again, on the event as
  // it is now. Only when that is deleted they are for a new one: otherwise there would be two. When the event
  // cannot be opened, he can let them go; until he taps that, they stay.
  const wordsIn = (r) => ({ draft: r.words.event && draftOf(r.words.event, r.words.calendar), of: r.id, given: r.words }); // for event-form.mjs
  let finding = false;
  async function openWords(r) {
    if (eventForm.isOpen) { setStatus('Save or cancel what is open first.', 'error'); return; }
    if (finding) return;
    const { kind, event, calendar, name } = r.words;
    const cannot = (why) => setStatus(why, 'error', { stays: true, choices: [['Throw away', () => { eventForm.throwAway(wordsIn(r)); r.dismiss(); }, 'final']] });
    if (!store.signedIn) { cannot(SAY.signIn); return; }
    const isEdit = kind === 'edit';
    if (isEdit && !r.gone && !eventNow(event, calendar)) {
      const on = r.now?.start?.slice(0, 10) ?? r.words.day; // where it was last, as far as anybody has said
      if (on && !store.events(on, on)) {
        const here = () => [mode, day, focus?.id, eventForm.isOpen, !!question].join();
        const was = here();
        finding = true;
        setStatus(FINDING);
        await store.load(on, on);
        finding = false;
        setStatus('', '', { only: [FINDING] });
        if (here() !== was) return; // he has gone on to something else: the line stays
        if (!store.events(on, on)) { cannot(NOT_HERE); return; }
      }
      if (!eventNow(event, calendar)) { cannot(`${name} was not found on this phone. Go to its day and tap Open again.`); return; }
    }
    const to = isEdit && eventNow(event, calendar)?.start.slice(0, 10);
    if (!to && !eventsNear(day)) { cannot(NOT_HERE); return; }
    if (to) {
      goTo(to);
      const e = view.list.find((x) => x.event?.id === event && x.event.calendar === calendar);
      if (e?.can.text) { focusOn(e.id); writeAgain(r); } else cannot(`${name} cannot be changed here any more.`);
      return;
    }
    openNew(r);
  }
  let refusedText = null; // what the line above the footer says of the words in the form
  const writeAgain = (r) => { sheet.openEdit({ given: r.words, of: r.id, done: r.dismiss }); showRefusals(); };

  // Refused while he looks on: at once, unless he has gone on to something else.
  function reopen(r) {
    refusedText = r.text;
    draw();
    const { kind, event, calendar, start } = r.words;
    const writing = eventForm.isOpen || question || document.activeElement?.matches('input, textarea');
    const e = focus && entryOf(focus.id);
    if (!writing && kind === 'edit' && focus?.event === event && focus.calendar === calendar && e.can.text) writeAgain(r);
    else if (!writing && kind === 'create' && !focus && isDayShown() && day === start.slice(0, 10)) openNew(r);
    else { showRefusals(); return false; }
    return true;
  }

  // More to show than the list has room for: the whole screen, with its neighbours small at the edges.
  function drawPage(today) {
    const e = entryOf(focus.id);
    el.pageBone.replaceChildren(shape(e, boneHeight(e)));
    el.pageTitle.textContent = shortTitle(e.title);
    const [at, ...rest] = linesOf(e);
    const more = rest.filter(Boolean).join(' · ');
    el.pageWhen.textContent = e.day === today ? at : `${shortDay(e.day)}, ${at}`;
    el.pageState.textContent = more;
    el.pageState.hidden = !more;
    showPanel(e, el.pageHome);
    const near = view.list.filter((x) => x.id !== e.id && x.start);
    const edge = (box, x) => {
      box.hidden = !x;
      if (!x) return;
      const li = h('li');
      li.dataset.id = x.id;
      li.dataset.state = x.state;
      const btn = h('button', 'row');
      btn.type = 'button';
      btn.append(h('span', 'time', x.start), shape(x, 14), h('span', 'what', shortTitle(x.title)));
      btn.addEventListener('click', () => focusOn(x.id));
      li.append(btn);
      box.replaceChildren(li);
    };
    edge(el.before, near.filter((x) => x.start < e.start).at(-1));
    edge(el.after, near.find((x) => x.start >= e.start));
  }

  // ---------- the focus ----------

  const rollOf = () => ({ week: el.weekView, month: el.monthView })[mode] ?? el.dayView;
  /** Where the list is seen from: the week's strips and the month's grid stay at its top, and the rows go under them. */
  const topOf = (box) => ({ week: el.strip, month: el.monthGrid })[mode]?.getBoundingClientRect().bottom ?? box.top;

  /** Puts a block in focus, or none. Every block glides from where it was: it is the same list. */
  function focusOn(id) {
    leave();
    const rows = () => new Map([...rollOf().querySelectorAll('li[data-id]')].map((li) => [li.dataset.id, li]));
    const was = new Map([...rows()].map(([k, li]) => [k, li.getBoundingClientRect().top]));
    const gone = focus?.page ? null : focus?.id;
    const paged = focus?.page && focus.id;
    focus = null;
    const e = id && entryOf(id);
    // He may be about to move it: a block is looked for on the day it goes to.
    if (e?.event) readUnknown(nowParts().today, addDays(nowParts().today, MOVE_DAYS));
    if (e) focus = { id, event: e.event?.id, calendar: e.event?.calendar, title: shortTitle(e.title), page: !!e.item && hasLogger(e.item) };
    else if (dayPassed()) { newDay(); return; } // he had yesterday's block open over midnight
    draw();
    if (focus?.page) { el.pageRoll.scrollTop = 0; el.pageTitle.focus({ preventScroll: true }); return; }
    const is = rows();
    if (e) {
      if (!fit()) return;
      const box = rollOf().getBoundingClientRect();
      const top = topOf(box);
      const r = is.get(id).getBoundingClientRect();
      if (r.top < top || r.bottom > box.bottom) rollOf().scrollTop += r.top - top - Math.max(4, (box.bottom - top - r.height) / 3);
    } else if (gone && is.has(gone) && was.has(gone)) {
      // Closed: what he looked at stays where it was on the screen.
      rollOf().scrollTop += is.get(gone).getBoundingClientRect().top - was.get(gone);
    } else if (paged) {
      is.get(paged)?.scrollIntoView({ block: 'center' });
      is.get(paged)?.querySelector('.row').focus({ preventScroll: true });
    }
    if (isCalm()) return;
    for (const [k, li] of is) {
      const by = was.has(k) ? was.get(k) - li.getBoundingClientRect().top : 0;
      if (by && !paged) li.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], EASE);
      if (k === id) li.querySelector('.bone').animate([{ transform: `scale(${1 / LENS})` }, { transform: 'none' }], EASE);
    }
  }

  // False when the block has grown taller than the list: then it has the screen from now on.
  function fit() {
    const li = rowOf(focus.id);
    if (!li || li.offsetHeight <= rollOf().clientHeight) return true;
    focus = { ...focus, page: true };
    draw();
    return false;
  }

  // ---------- a new event ----------

  let making = false; // its form is open, at the end of the day
  function closeNew() {
    if (!making) return;
    making = false;
    eventForm.close();
  }
  function leaveNew() {
    closeNew();
    draw();
    el.newEvent.focus({ preventScroll: true });
  }
  // `r`: a refusal with his words, for the new event.
  function openNew(r) {
    drag.cancel();
    const { start, end, name, ...given } = r?.words ?? {};
    given.title ??= r?.now?.title ?? name;
    if (start) goTo(start.slice(0, 10)); else if (!isDayShown()) setMode('day');
    if (focus) focusOn(null);
    const on = day;
    const { today, now } = nowParts();
    making = true;
    draw();
    eventForm.open(el.newHome, {
      start: start?.slice(11) ?? nextFree(view.list.filter((e) => !e.allDay), on === today ? now : '06:59'),
      long: start ? (Date.parse(`${end}Z`) - Date.parse(`${start}Z`)) / 60000 : 60, name: 'New event', button: on === today ? 'Add' : `Add on ${shortDay(on).split('.')[0]}`,
      ...(r ? wordsIn(r) : { draft: `new ${on}` }), given,
      send({ title, place, description, ...times }) {
        changed = [];
        return changes.create({ title, place, description, ...eventTimes(on, times) });
      },
      leave() { r?.dismiss(); leaveNew(); },
    });
    if (r) showRefusals();
  }
  el.newEvent.addEventListener('click', () => openNew());
  /** What stands open on this day goes when he does something else. */
  function leave() { drag.cancel(); leaveQuestion(); closeNew(); }

  function back() {
    drag.cancel();
    if (making) leaveNew();
    else if (focus) focusOn(null);
    else if (OUTER[mode]) setMode(OUTER[mode]);
  }
  const depth = () => DEPTH[mode] + (focus || making ? 1 : 0);

  el.out.addEventListener('click', () => { if (focus || making || mode !== 'day') back(); else setMode('week'); });
  el.now.addEventListener('click', () => {
    if (mode !== 'day' || dayPassed()) setMode('day');
    focusOn(el.now.dataset.next);
  });

  /** The day (always today), the week, the month, the year, or the goals. */
  function setMode(name) {
    leave();
    const { today } = nowParts();
    openAgenda(false);
    const from = mode;
    mode = name;
    focus = null;
    day = today;
    openDay = null;
    if (name === 'week' && from === 'day') week = isoWeek(today);
    loadMode().then(savePending);
    if (name === 'day') showNow();
    if (name === 'month') el.monthView.scrollTop = 0;
    if (name === 'year') showThisMonth();
  }
  /** Reads what the view on screen shows. */
  const loadMode = () => ({
    day: () => load(nowParts().today), week: () => loadWeek(week), goals: loadGoalsView,
    month: () => Promise.all([loadMonth(month), loadGoalNotes()]), year: () => Promise.all([loadYear(year), loadGoalNotes()]),
  })[mode]();
  const isDayShown = () => mode === 'day' || (['week', 'month'].includes(mode) && !!openDay);
  /** Another day: today on its own, any other in its week. */
  function goTo(d) {
    if (d === day && isDayShown()) return;
    if (d === nowParts().today) { setMode('day'); return; }
    leave();
    openAgenda(false);
    focus = null;
    openDay = null;
    mode = 'week';
    loadWeek(isoWeek(d)).then(savePending);
    openInWeek(d);
  }

  // The day opens at the current time; what has passed is above it.
  function showNow() {
    const now = el.items.querySelector('.now')?.closest('li');
    if (now) el.dayView.scrollTop += now.getBoundingClientRect().top - el.dayView.getBoundingClientRect().top - 4;
    else el.dayView.scrollTop = 0;
  }

  // ---------- what stays at the top ----------

  // The strips and the grid stay there while they leave room for the list. With large text, or with the
  // keyboard open, they go with it. What he opens is never brought under them.
  function letStay(roll, head) {
    const stays = head.offsetHeight <= roll.clientHeight * MOST_AT_TOP;
    roll.classList.toggle('loose', !stays);
    roll.style.scrollPaddingTop = stays ? `${head.offsetHeight}px` : '';
  }
  const rolls = [[el.weekView, el.strip], [el.monthView, el.monthGrid]];
  const sizes = new ResizeObserver(() => { for (const [roll, head] of rolls) if (!roll.hidden) letStay(roll, head); });
  for (const node of rolls.flat()) sizes.observe(node);

  // ---------- the week ----------

  const weekView = createWeekView({
    el, h, onOpen: openInWeek, onStep: step,
    days: ({ week: w, today, now }) => weekDays(w).map((d) => ({ d, list: (d === day ? view : readDay(d, today, now)).list.filter((e) => e.state !== 'skipped'), known: files.has(d) && !store.unread(d, d) })),
  });

  function drawWeek(today, now) {
    el.weekFocus.textContent = files.plan(week)?.focus ?? '';
    weekView.draw({ week, openDay, today, now });
    const [first, last] = [weekDays(week)[0], weekDays(week)[6]];
    sayMissing(el.weekMissing, store.missing(first, last), unreadText(store.unread(first, last), 'This week could not be read.'));
    put(openDay ? weekView.homeOf(openDay) : el.dayHome, el.day);
  }

  function openInWeek(d) {
    leave();
    focus = null;
    openDay = openDay === d ? null : d;
    day = openDay ?? nowParts().today;
    el.more.open = false;
    draw();
    savePending(); // another day on screen cancels the pending save timer
    if (openDay) weekView.homeOf(d).scrollIntoView({ block: 'nearest' });
  }
  function step(by) {
    leave();
    focus = null;
    openDay = null;
    day = nowParts().today;
    loadWeek(isoWeek(addDays(weekDays(week)[0], by))).then(savePending);
    el.stepped.textContent = `${el.headline.textContent}, ${weekRange(week)}`; // for a screen reader: the focus stays on the arrow
  }
  el.openGoals.addEventListener('click', () => setMode('goals'));

  // ---------- the month ----------

  const monthView = createMonthView({ el, onOpen: openInMonth, onStep: stepInMonth });
  const deadlinesIn = (m) => notEveryWeek({ month: m, events: null, goals: goalNotes ?? [] });
  const countText = ({ length: n }) => (n ? `${n} ${n === 1 ? 'deadline' : 'deadlines'}` : '');
  /** The month that the week on screen belongs to; this week's is today's. */
  function monthOfWeek() {
    const { today } = nowParts();
    const days = weekDays(week);
    return (openDay ?? (days.includes(today) ? today : days[3])).slice(0, 7);
  }

  function drawMonth(today, now) {
    const grid = monthDays(month);
    const days = new Map();
    for (const d of grid) {
      if (!eventsNear(d) && !files.has(d)) continue; // not known yet
      const { list } = d === day ? view : readDay(d, today, now);
      days.set(d, list.filter((e) => e.state !== 'skipped').map((e) => ({ ...e, main: isMain(e) })));
    }
    const schedule = store.calendars.find((c) => c.schedule)?.id;
    monthView.draw({ month, openDay, today, days, notes: notEveryWeek({ month, events: eventsNear(`${month}-01`), goals: goalNotes ?? [], scheduleId: schedule }) });
    el.monthSignIn.hidden = store.signedIn;
    sayMissing(el.monthMissing, store.missing(grid[0], grid.at(-1)), unreadText(store.unread(`${month}-01`, `${month}-01`), 'This month could not be read.'));
    put(openDay ? el.monthDay : el.dayHome, el.day);
    letStay(el.monthView, el.monthGrid);
  }

  function openInMonth(d) {
    leave();
    focus = null;
    openDay = openDay === d ? null : d;
    load(openDay ?? nowParts().today).then(savePending);
    el.monthView.scrollTop = 0; // the day begins right under the grid
    if (openDay && el.monthView.classList.contains('loose')) el.monthDay.scrollIntoView({ block: 'start' });
  }
  function stepInMonth(by) {
    leave();
    focus = null;
    openDay = null;
    day = nowParts().today;
    loadMonth(stepMonth(month, by)).then(savePending);
    el.stepped.textContent = `${MONTHS[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;
    el.monthView.scrollTop = 0;
  }

  // Google does not say which of the planner's blocks are only meals; the day files do.
  const plansAsked = new Set(); // asked once each time he comes to a month: a failed read is not tried at every draw
  async function lookAtPlans() {
    const events = mode === 'month' && eventsNear(`${month}-01`);
    if (!events) return;
    const grid = new Set(monthDays(month));
    const days = [...new Set(events.filter((e) => e.block).map((e) => e.start.slice(0, 10)))].filter((d) => grid.has(d) && !files.has(d) && !plansAsked.has(d));
    if (!days.length) return;
    for (const d of days) plansAsked.add(d);
    if (await files.look(days)) draw();
  }

  // ---------- the year ----------

  const yearView = createYearView({
    el, onStep: stepInYear,
    onOpen(m) { month = m; setMode('month'); el.out.focus({ preventScroll: true }); },
  });
  const hoursOf = new Map(); // year → the hours of its weeks, as last read
  const deadlinesOf = (y) => Array.from({ length: 12 }, (_, i) => deadlinesIn(`${y}-${String(i + 1).padStart(2, '0')}`)).flat();

  function drawYear(today) {
    yearView.draw({ year, today, hours: (store.signedIn && hoursOf.get(year)) || null, deadlines: deadlinesOf(year) });
    el.yearSignIn.hidden = store.signedIn;
    sayMissing(el.yearMissing, store.yearMissing(year), unreadText(!store.signedIn || hoursOf.has(year) ? '' : unread === year ? 'failed' : 'reading', 'This year could not be read.'));
  }
  /** Not all twelve months fit on every phone: this one is brought on the screen. */
  function showThisMonth() {
    el.yearView.scrollTop = 0;
    el.yearMonths.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }
  function stepInYear(by) {
    leave();
    loadYear(year + by);
    el.stepped.textContent = String(year);
    showThisMonth();
  }

  // ---------- how the day was ----------

  const showsEvening = (todays, now) => mode === 'day' && !!todays.parsed && isRead(todayTallinn(new Date())) && isOver(todays.list, now);
  let eveningDay = null; // the day the question on screen is about

  // Today's in the header once the day is over; yesterday's with that day, opened in the week.
  function drawEvening(todays, today, now) {
    const yesterday = openDay === addDays(today, -1) && !!view.parsed;
    const typing = document.activeElement === el.eveningNote;
    eveningDay = showsEvening(todays, now) ? today : yesterday ? openDay : null;
    el.evening.hidden = !eveningDay;
    if (!eveningDay) { put(el.park, el.evening); return; }
    if (!yesterday) put(el.eveningHome, el.evening);
    else if (el.day.firstElementChild !== el.evening) el.day.prepend(el.evening);
    el.eveningHeading.textContent = yesterday ? 'How was yesterday?' : 'How was today?';
    const ev = currentEvening();
    for (const b of el.energy) b.setAttribute('aria-pressed', String(Number(b.dataset.energy) === ev.energy));
    if (!typing) el.eveningNote.value = ev.note;
    el.eveningNote.hidden = !ev.energy && !ev.note && !typing;
  }

  // Like setTick: saved a moment after the last change.
  function changeEvening(ev, { redraw = true } = {}) {
    files.storeEvening(eveningDay, ev);
    if (redraw) draw();
    files.scheduleSave(eveningDay);
  }

  const currentEvening = () => files.evening(eveningDay);
  for (const b of el.energy) {
    b.addEventListener('click', () => {
      const ev = currentEvening();
      const n = Number(b.dataset.energy);
      changeEvening({ energy: ev.energy === n ? null : n, note: ev.note });
    });
  }
  el.eveningNote.addEventListener('input', () => {
    changeEvening({ energy: currentEvening().energy, note: el.eveningNote.value }, { redraw: false });
  });

  // ---------- moving and ticking ----------

  // What the block's form offers: today first, with the first time that still fits for a block that
  // has ended or was not placed (none left: tomorrow), and the block's own time for one still to come.
  function moveChoice(item, shown, unsettled) {
    const date = new Date();
    const today = todayTallinn(date);
    // Clear of what is fixed today and what he placed himself; the routine moves the rest around it.
    const busy = readDay(today, today, nowTallinn(date)).list
      .filter((e) => e.start && (!e.item || ((e.item.fixed || e.item.asked) && e.item.state === 'open')) && !(day === today && e.id === item.id));
    const start = unsettled && shown.start ? freeStart(nowTallinn(date), shown.start, shown.end, busy) : shown.start;
    return {
      today,
      tomorrow: addDays(today, 1),
      days: Array.from({ length: MOVE_DAYS }, (_, i) => addDays(today, i)).map((d) => ({ value: d, label: dayName(d, today) })),
      day: start ? today : addDays(today, 1),
      start: start ?? '',
      onMove(to, at) {
        noteChange(item);
        return sessionStays(day, item, to) ?? requests.moveBlock(item, shown, to, at, unsettled, day);
      },
    };
  }

  // A logger saved a session: the block counts as done, whatever he had said about it before. The
  // logger may tell it days later, so the block is looked up in its day as it is now.
  function markDone(d, item) {
    if (store.marks().get(`${d}/${item.id}`)?.state === 'done') return; // it has ended in the calendar, which tells the file
    setTick(files.parsed(d)?.items.find((i) => i.id === item.id) ?? item, 'done', undefined, { d });
  }

  // After a tap in it: the block may stand elsewhere now, be taller, or have the line with Undo below it.
  const keepInView = (id) => { if (focus && !focus.page) rowOf(id)?.scrollIntoView({ block: 'nearest' }); };
  const rowOf = (id) => app.querySelector(`.place .roll li[data-id="${CSS.escape(id)}"]`);

  // `held`: names the Undo this waits for. A save would write over the planner's mark and its reason,
  // and the app may not write those back, so it saves only once Undo has gone.
  function setTick(item, state, reason, { redraw = true, held, d = day, shown } = {}) {
    if (store.marks().get(`${d}/${item.id}`)?.state === 'done') store.filed(`${d}/${item.id}`); // this is newer
    requests.dropLater(d, item);
    const before = files.ticks(d)[item.id];
    const clean = state === 'skipped' ? (reason ?? before?.reason ?? item.reason ?? '').replace(/\s+/g, ' ').trim() : '';
    files.storeTick(d, item, state, clean, held ?? (state === before?.state ? before.held : undefined));
    requests.noteSkip(d, item, state, clean, shown);
    if (redraw) draw();
    files.scheduleSave(d);
  }

  // ---------- loading ----------

  // A day seen before stays on screen while it reloads; a new one shows blank, not "empty".
  async function load(d) {
    if (d !== day) el.more.open = false;
    const first = !files.has(d);
    day = d;
    readAt = Date.now();
    draw();
    if (lastToday !== null) readUnknown(d, d); // when the app opens, app.js reads the days to come
    if (!await files.load(d)) return;
    showRefusals(); // a day that is here now can be corrected
    draw();
    lookBeside();
    if (!first || mode !== 'day' || focus || drag.holding || touched) return;
    showNow();
    nowAt = el.dayView.scrollTop;
  }

  // Days that were never read are read when he comes to them. What was read is kept up to date by
  // app.js, when the app opens and when he comes back to it.
  function readUnknown(from, to) { if (store.signedIn && !store.events(from, to)) store.load(from, to); }

  // The planner writes in Google as well as in the file: after it, both are read again.
  function readShown() {
    if (day === null || !store.signedIn) return;
    const days = mode === 'week' ? weekDays(week) : mode === 'month' ? monthDays(month) : [day, day];
    store.load(days[0], days.at(-1));
  }
  // The year is asked for by calendarChanged(). A week shows its files as well, and they may not be here either.
  function readAgain() {
    if (mode === 'week' || mode === 'month') readShown();
    if (mode === 'week') files.loadWeek(week).then((is) => { if (is) draw(); });
  }

  // His calendar may come after the file and put more above the current time: that stays where it was,
  // unless he has scrolled.
  let nowAt = null;
  function calendarChanged() {
    if (day === null) return;
    draw();
    showRefusals();
    lookForLost();
    lookAtPlans();
    if (mode === 'year' && !hoursOf.has(year)) readHours(year); // he has signed in, or has a connection again
    lookBeside();
    goOnIfStillGoing(); // at opening, the calendar is here only now
    if (nowAt === null || mode !== 'day' || focus || drag.holding || touched || el.dayView.scrollTop !== nowAt) return;
    showNow();
    nowAt = el.dayView.scrollTop;
  }

  async function loadWeek(w) {
    week = w;
    readAt = Date.now();
    draw();
    const days = weekDays(w);
    // Another week is read again each time, as its files are; the store draws what it finds.
    if (w === isoWeek(nowParts().today)) readUnknown(days[0], days[6]); else store.load(days[0], days[6]);
    if (!await files.loadWeek(w)) return;
    showRefusals();
    draw();
    lookBeside();
  }

  let unread = null; // the year on screen whose last read failed
  /** What is in the month comes from his calendar; a day's file is read when he opens the day. */
  async function loadMonth(m) {
    month = m;
    readAt = Date.now();
    plansAsked.clear();
    draw();
    // As with the weeks: another month is read again each time.
    const days = monthDays(m);
    if (m === nowParts().today.slice(0, 7)) readUnknown(days[0], days.at(-1)); else store.load(days[0], days.at(-1));
    await lookAtPlans();
  }

  async function loadYear(y) {
    year = y;
    readAt = Date.now();
    unread = null;
    draw();
    await readHours(y);
  }
  async function readHours(y) {
    const hours = await store.year(y);
    if (hours) hoursOf.set(y, hours);
    if (mode !== 'year' || year !== y) return;
    unread = hours ? null : y;
    draw();
  }

  // Google has answered a change of his. The service corrects the day file after that, so it is read
  // once more a little later.
  let fileTimer = null;
  const touchedDays = new Set(); // by his changes, since the files were last read
  async function readFiles() {
    clearTimeout(fileTimer);
    // The other day of a move too: the month shows what its file says of it.
    const shown = mode === 'week' ? weekDays(week) : [day];
    const others = [...touchedDays].filter((d) => !shown.includes(d));
    touchedDays.clear();
    const came = await Promise.all([mode === 'week' ? files.loadWeek(week) : files.load(day), files.look(others, { again: true })]);
    if (came.includes(true)) draw();
  }
  function readFilesLater() {
    clearTimeout(fileTimer);
    fileTimer = setTimeout(readFiles, FILE_LATER_MS);
  }

  // The goal notes, read together. A note that fails to load keeps what was shown before.
  async function loadGoalNotes() {
    const s = getSettings();
    if (!s.token) return;
    const token = ++goalsToken;
    const dir = await listDir(fetchFn, { ...s, path: 'goals' });
    if (token !== goalsToken) return;
    if (!dir.ok) {
      if (dir.kind === 'network') setStatus(COPY.offline);
      else if (dir.kind === 'auth') setStatus(COPY.auth, 'error');
      return;
    }
    const notes = dir.entries.filter((e) => e.type === 'file' && e.name.endsWith('.md'));
    const read = await Promise.all(notes.map((f) => getFile(fetchFn, { ...s, path: f.path }).then((r) => [f.name.slice(0, -3), r])));
    if (token !== goalsToken) return;
    const before = new Map((goalNotes ?? []).map((g) => [g.name, g]));
    goalNotes = read.map(([name, r]) => (r.ok ? parseGoal(name, r.text) : before.get(name))).filter(Boolean);
    if (['goals', 'month', 'year'].includes(mode)) draw();
  }

  // The Goals page: today's file for the steps due (ticked there as always), and the goal notes.
  async function loadGoalsView() {
    await Promise.all([load(todayTallinn(new Date())), loadGoalNotes()]);
  }

  // What is only on this phone: the days, and the sessions of the loggers.
  async function savePending() {
    await files.savePending();
    await sheet.savePending();
  }

  // The routine has rewritten the files: read what is on screen again.
  function reloadView() {
    learned.load();
    if (mode === 'day') load(day);
    else loadMode();
    if (mode === 'month' && openDay) load(openDay);
  }

  // The planner may have changed the day while the app was away; a quick look elsewhere needs no new read.
  function refresh() {
    if (document.visibilityState !== 'visible') return;
    requests.loadRequests();
    if (day === null || Date.now() - readAt < READ_AGAIN_MS) learned.load();
    else if (dayPassed()) learned.load(); // tick() reads the new day
    else reloadView();
  }

  /** A request from the chat, or from a button here. */
  async function request(text) {
    const item = await enqueueRequest(text);
    requests.loadRequests();
    return item;
  }

  // The app stays open for days: coming back to it reads the vault again.
  document.addEventListener('visibilitychange', refresh);
  // Putting the app away may stop its timers, so what is waiting goes out now.
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'hidden') return;
    if (files.daysKept().some((d) => Object.values(files.ticks(d)).some((t) => t.held))) dropUndo();
    await requests.sendChanges();
    for (const d of files.daysKept()) await files.save(d);
  });
  requests.scheduleChanges();

  // A new goal is a request like any other: the schedule routine writes the goal note.
  let addingGoal = false;
  el.goalForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = el.goalName.value.trim();
    if (!name) { el.goalName.focus(); return; }
    if (addingGoal) return;
    addingGoal = true;
    try {
      await request(goalRequest({ name, deadline: el.goalDeadline.value, priority: el.goalPriority.value }));
      el.goalForm.reset();
      el.addGoal.open = false;
    } catch (err) {
      setStatus(`Could not save the request: ${err.message}`, 'error');
    } finally {
      addingGoal = false;
    }
  });

  // After changing the calendar (a cancelled lesson, a moved block), one tap asks for a new plan.
  el.replan.addEventListener('click', async () => {
    if (el.replan.disabled) return;
    el.replan.disabled = true;
    try {
      await request('re-plan from my calendar');
    } catch (err) {
      setStatus(`Could not save the request: ${err.message}`, 'error');
    } finally {
      el.replan.disabled = false;
    }
  });

  const dayPassed = () => mode === 'day' && day !== null && day !== todayTallinn(new Date());
  function newDay() {
    leave();
    focus = null;
    loadMode().then(savePending);
    readShown();
  }
  // A block from before midnight stays while he holds it or writes in it, or has a session in it not finished yet.
  const isBusy = () => drag.holding || eventForm.isOpen || !!focus && (document.activeElement?.matches('.place input, .place textarea') || sheet.hasDraft(day, entryOf(focus.id)?.item));

  // The time moves on by itself. A new day starts with its own plan.
  let clock = null;
  function tick() {
    clearTimeout(clock);
    if (document.visibilityState !== 'visible') return;
    const { today } = nowParts();
    const turned = lastToday !== null && lastToday !== today;
    if (dayPassed() && !isBusy()) newDay();
    else if (turned && mode !== 'day' && !openDay) { day = today; newDay(); }
    else if (day !== null) draw();
    goOnIfStillGoing();
    lastToday = today;
    clock = setTimeout(tick, 60000 - (Date.now() % 60000));
  }
  document.addEventListener('visibilitychange', tick);

  return {
    depth, back, savePending, request,
    /** Puts today in order at once; `said` gets the line about it. Else gives why not, or that it fits. */
    reorganize: (said) => changes.repair(nowParts().today, said),
    /** His calendar is not as it was on screen. */
    calendarChanged,
    /** Google has done the change with this id; for an undo, `of` is the change it took back. */
    calendarAnswered(id, of) {
      if (waits?.way === (of ? undoOf(of) : id)) {
        setStatus(waits.said, 'ok', { undo: waits.undo, only: [waits.text] });
        waits = null;
      }
      if (day !== null) readFilesLater();
    },
    /** The connection is back: app.js reads today and the days after it, this the week or the month on screen. */
    readAgain,
    /** He has signed in: nothing of the login before counts any more. */
    signedIn() { hoursOf.clear(); readAgain(); },
    /** He has signed out of his calendar: what was written down about his changes goes. */
    signedOut() { leave(); changes.clear(); eventForm.forget(); hoursOf.clear(); draw(); },
    /** How many questions wait for his answer: in today's notes, and from the planner. */
    get waiting() { return el.questions.querySelectorAll('p').length + withoutRoom.length + learned.waiting; },
    /** For useRepair() of the calendar store: what else changes with a change, and the day files that takes. */
    rest: repair.work,
    readyFor(days, { again }) {
      const all = [...new Set(days.flatMap((d) => [d, addDays(d, 1)]))];
      return files.look(again ? all : all.filter((d) => !files.has(d)), { again });
    },
    /** After Undo, or an answer to a question: what he pressed has gone from the line. */
    land() { if (!app.dataset.sheet) land(changed); },
    set sync(fn) { sync = fn; },
    /** Loads today; whatever was open before is closed. */
    async show() {
      requests.loadRequests();
      learned.load();
      leave();
      mode = 'day';
      focus = null;
      openDay = null;
      files.release(); // no Undo from before the app was closed
      await load(todayTallinn(new Date()));
      tick();
      await savePending();
    },
  };
}
