// The day, the week and the goals: draws the vault's schedule files and keeps his ticks, skips and
// moves on the phone (ingesture.ticks.<day> and friends) until GitHub confirms the save.
// Done by default: a block that has ended counts as done. One block at a time can be in focus; it
// grows in the list, or gets the screen when it has more to show than the list has room for.

import { getFile, putFile, listDir } from './lib/github.mjs';
import { utf8ToBase64 } from './lib/capture.mjs';
import { parseDay, applyTicks, todayTallinn, addDays, dayPath, effectiveState, setEvening, cleanNote, timeline } from './lib/schedule.mjs';
import { STEM_RE, parseLog, requestBody, recentRequests, requestCheckMs } from './lib/requests.mjs';
import { shiftBlock, changeRequest, stillWanted, freeStart } from './lib/changes.mjs';
import { splitNotes, summaryText } from './lib/daysummary.mjs';
import { isoWeek, weekDays, weekPlanPath, parseWeekPlan, daySource, weekRange, MONTHS } from './lib/week.mjs';
import { bone, boneHeight } from './lib/bone.mjs';
import { minutes, duration, shortTitle, titleDetail, endOf, headline, gaps, freeTimes, isOver, matters } from './lib/day.mjs';
import { createLearned } from './learned.mjs';
import { createBlockSheet, hasLogger } from './block-sheet.mjs';
import { parseGoal, planUri, sortGoals, goalRequest } from './lib/goals.mjs';
import { EASE, isCalm } from './shell.mjs';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const FULL_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const COPY = {
  sent: '✓ sent — the schedule updates in a few minutes',
  saved: '✓ saved',
  offline: 'Offline — your changes are kept on this phone and saved when you are back online.',
  changed: 'Saved. The schedule changed meanwhile; these were no longer in it: ',
  auth: 'Token rejected – open Settings',
  noToken: 'Add your GitHub token in Settings to see the schedule.',
  raced: 'The schedule changed while saving. Your changes are kept on this phone and saved next time.',
};

// ---------- small helpers ----------

function readJson(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}

function writeJson(key, value) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* private mode: this session only */ }
}

/** `2026-11-27` → `Fri 27.11`. */
export function shortDay(day) {
  const [y, m, d] = day.split('-').map(Number);
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay()]} ${d}.${m}`;
}

/** `2026-12-13` → `13.12`; a date in another year than `today` keeps its year. */
function dueDate(day, today) {
  const [y, m, d] = day.split('-').map(Number);
  return y === Number(today.slice(0, 4)) ? `${d}.${m}` : `${d}.${m}.${y}`;
}

// "17:00–18:00 Essay writing" → time + title; "due 2026-12-05" reads as "due 5.12".
function splitItem(item) {
  let title = item.text;
  let time = '';
  if (item.start) {
    time = `${item.start}–${item.end}`;
    title = title.replace(/^\d{2}:\d{2}\s*[–-]\s*\d{2}:\d{2}\s*/, '');
  }
  title = title.replace(/\bdue (\d{4})-(\d{2})-(\d{2})\b/, (_, _y, mo, d) => `due ${+d}.${+mo}`);
  return { time, title };
}

const SAVE_DELAY_MS = 1200; // a quick second tap or a typed reason is saved with the first
const REQUESTS_SHOWN = 10; // as many as the phone keeps of his questions
// Today's Skip and Move taps not told to the routine yet: { day, at, items }.
const CHANGES_KEY = 'ingesture.changes';
const SENDING_KEY = 'ingesture.changes.sending'; // taken to be sent, until the request is queued
const READ_AGAIN_MS = 60000; // coming back sooner than this shows the day as it was
const SEND_CHANGES_MS = 60000; // after the last tap, so several corrections make one request
// Blocks moved here, until the routine rewrites the day: { start, end, rev } within the day,
// { to, at, rev } to another day.
const movesKey = (d) => `ingesture.moves.${d}`;
const MOVE_DAYS = 14; // how far ahead "Do it later" offers a day
// What is not in the day any more, and what he did not skip either (lib/schedule.mjs).
const isAside = (state) => state === 'moved' || state === 'unplaced';
const INBOX_REQUEST = new RegExp(`^(${STEM_RE.source})\\.md$`);

/** HH:MM now in Europe/Tallinn. */
function nowTallinn(date) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Tallinn', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
}

const LENS = 1.5; // how much larger the bone of the block in focus is (app.css: --bw)
const MAIN_ROUTINES = ['gym', 'running-cardio']; // what a day is about, beside goals and events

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
const DOWN = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
function arrow() {
  const box = document.createElement('template');
  box.innerHTML = DOWN;
  return box.content.firstChild;
}
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * @param {{ getSettings(): object, fetchFn: Function, setStatus: Function, dropUndo(): void,
 *   enqueueRequest(text: string, onQueued?: Function): Promise<object>, onRequests(list: object[]): void,
 *   onDraw(): void }} deps  onQueued runs once the request is stored on the phone.
 */
export function createScheduleTab({ getSettings, fetchFn, enqueueRequest, setStatus, dropUndo, onRequests, onDraw }) {
  const app = document.getElementById('app');
  const q = (sel) => app.querySelector(sel);
  const el = {
    bar: q('.bar'), lead: q('#lead'), today: q('#today'), huge: q('#huge'), headline: q('#headline'), subline: q('#subline'),
    arrows: q('#week-arrows'), prev: q('#week-prev'), next: q('#week-next'),
    agenda: q('#agenda'), agendaToggle: q('#agenda-toggle'), agendaBody: q('#agenda-body'), agendaList: q('#agenda-list'), openGoals: q('#open-goals'),
    dayView: q('#day-view'), dayHome: q('#day-home'), day: q('#day'), items: q('#schedule-items'), empty: q('#day-empty'), draft: q('#day-draft'),
    more: q('#day-more'), moved: q('#aside-moved'), movedHeading: q('#aside-moved-heading'),
    unplaced: q('#aside-unplaced'), unplacedHeading: q('#aside-unplaced-heading'), changes: q('#day-changes'),
    notes: q('#day-notes'), notesHeading: q('#day-notes-heading'), questions: q('#day-questions'), replan: q('#replan'),
    weekView: q('#week-view'), strip: q('#week-strip'), weekFocus: q('#week-focus'), weekDays: q('#week-days'),
    goalsView: q('#goals-view'), goals: q('#goal-items'), goalsHeading: q('#goals-heading'), allHeading: q('#all-goals-heading'), allGoals: q('#all-goals'),
    goalsNone: q('#goals-none'), doneGoals: q('#done-goals'), doneList: q('#done-goal-list'),
    addGoal: q('#add-goal'), goalForm: q('#goal-form'), goalName: q('#goal-name'), goalDeadline: q('#goal-deadline'), goalPriority: q('#goal-priority'),
    page: q('#block-page'), pageRoll: q('#block-page .roll'), pageBone: q('#block-bone'), pageTitle: q('#block-title'), pageWhen: q('#block-when'), pageState: q('#block-state'),
    pageHome: q('#block-home'), footHome: q('#foot-home'), before: q('#block-before'), after: q('#block-after'),
    evening: q('#evening'), eveningHome: q('#evening-home'), eveningHeading: q('#evening-heading'), eveningNote: q('#evening-note'), energy: [...app.querySelectorAll('.energy')],
    out: q('#nav-out'), now: q('#nav-now'), park: q('#block-park'),
  };

  let mode = 'day';      // 'day', 'week' or 'goals' (reached from the week)
  let day = null;        // the day whose blocks are drawn: today, or the one open in the week
  let week = null;       // the week on screen
  let openDay = null;    // the day open in the week
  let focus = null;      // { id, page }: the block in focus, and whether it has the screen
  let sync = () => {};   // the shell's: tells the phone's Back what is open
  let loadToken = 0;     // only the newest load may draw
  let saving = null;     // the day being saved, and which of its marks: { d, ids }
  let saves = 0;         // how many saves have ended: a day read before one of them is out of date
  const due = new Set(); // the days with a change to save, a moment after the last tap
  let saveTimer = null;
  let readAt = 0;        // when what is on screen was last read from the vault
  let lastToday = null;  // the day it was at the last look at the clock
  // day → file text last seen (kept on screen when offline); null = no file; absent = not known yet.
  const loaded = new Map();
  // week → week plan text; null = no plan file; absent = not known yet.
  const plans = new Map();
  let goalNotes = null;  // parsed goals/*.md as last loaded; null = not loaded yet
  let goalsToken = 0;
  const openGoals = new Set(); // goals unfolded on screen, kept across redraws
  const planOf = (w) => { const t = plans.get(w); return t != null ? parseWeekPlan(t) : null; };
  // The blocks of a draft day (from the week plan), or null when the day comes from its file.
  function draftItems(d) {
    const plan = planOf(isoWeek(d));
    const src = daySource({ hasFile: loaded.get(d) != null, hasPlan: !!plan?.days[d] });
    return src === 'plan' ? plan.days[d].map((it, i) => ({ ...it, id: `p${i + 1}`, state: 'open', section: 'schedule' })) : null;
  }


  // "Why did you move this?" and the learned rules; an answer is a request like any other.
  const learned = createLearned({ root: app, getSettings, fetchFn, setStatus, send: (text) => request(text), onChange: () => onDraw() });

  const sheet = createBlockSheet({
    getSettings, fetchFn, setStatus, setDone: (d, item) => markDone(d, item),
    close: () => { focusOn(null); },
    grew: () => { if (!focus?.page) fit(); },
  });

  const ticksKey = (d) => `ingesture.ticks.${d}`;
  const loadTicks = (d) => readJson(ticksKey(d)) ?? {};
  const storeTicks = (d, t) => writeJson(ticksKey(d), Object.keys(t).length ? t : null);
  // The evening line not saved yet: { energy, note } (note as typed; cleaned when written).
  const eveningKey = (d) => `ingesture.evening.${d}`;
  const loadEvening = (d) => readJson(eveningKey(d));
  const storeEvening = (d, e) => writeJson(eveningKey(d), e);
  const NO_EVENING = { energy: null, note: '' };
  const parsedOf = (d) => { const t = loaded.get(d); return t != null ? parseDay(t) : null; };
  const sameEvening = (pending, file) => pending.energy === (file ?? NO_EVENING).energy && cleanNote(pending.note) === (file ?? NO_EVENING).note;

  const nowParts = () => { const date = new Date(); return { today: todayTallinn(date), now: nowTallinn(date) }; };

  // The mark that counts now: a move to another day not planned yet, a tap not saved yet, the file.
  function markNow(d, item, tick) {
    const move = pendingMove(d, item);
    if (move?.to) return 'moved';
    if (tick) return tick.state;
    return move && isAside(item.state) ? 'open' : item.state;
  }

  // What the day itself shows, as { block, start, end }; a block moved here stands at its new time.
  function placed(d, blocks, ticks) {
    const list = blocks.filter((i) => !isAside(markNow(d, i, ticks[i.id])))
      .map((block) => { const m = pendingMove(d, block); return { block, start: m?.start ?? block.start, end: m?.end ?? block.end, moved: !!m }; });
    return list.some((i) => i.moved) ? list.sort((a, b) => (a.start ?? '').localeCompare(b.start ?? '')) : list;
  }

  /** `2026-12-23` → `Wed 23.12`, or `Today` / `Tomorrow`. */
  function dayName(d, today) {
    if (d === today) return 'Today';
    return d === addDays(today, 1) ? 'Tomorrow' : shortDay(d);
  }

  const dayInText = (d, today) => dayName(d, today).replace(/^To(?=day|morrow)/, 'to');

  // Where a moved activity went, or why it is not in the day.
  function whereText(item, today) {
    const move = pendingMove(day, item);
    if (move?.to) return `to ${dayInText(move.to, today)}${move.at ? ` ${move.at}` : ''}`;
    return [item.to && `to ${dayInText(item.to, today)}`, item.why].filter(Boolean).join(' · ');
  }

  // ---------- one day as entries ----------

  // What a day holds, in order: { list, away, unplaced, within, parsed, draft }. An entry is what the
  // screen shows of a block or an event: { id, item, shown, title, start, end, state, kind, goal }.
  function readDay(d, today, now) {
    const draft = draftItems(d);
    const parsed = draft ? null : parsedOf(d);
    const ticks = loadTicks(d);
    const blocks = draft ?? (parsed?.items ?? []).filter((i) => i.section !== 'goals');
    const entry = (item, at = item) => {
      const shown = { ...item, start: at.start, end: at.end };
      const mark = draft ? 'open' : markNow(d, item, ticks[item.id]);
      return { id: item.id, item, shown, day: d, title: splitItem(item).title, start: at.start, end: at.end, goal: item.goal, kind: '', mark, state: effectiveState({ ...shown, state: mark }, d, today, now), draft: !!draft };
    };
    const inDay = draft ? blocks.map((block) => ({ block, start: block.start, end: block.end })) : placed(d, blocks, ticks);
    let n = 0;
    const list = timeline(inDay, parsed?.events ?? []).map(({ item, event }) => {
      if (item) return entry(item.block, item);
      n += 1;
      return { id: `cal-${n}`, day: d, title: event.title, start: event.start, end: event.end, allDay: event.allDay, kind: 'event', mark: 'open', state: effectiveState({ ...event, state: 'open' }, d, today, now) };
    });
    const aside = (state) => blocks.filter((i) => !draft && markNow(d, i, ticks[i.id]) === state).map((i) => entry(i));
    return {
      list, parsed, draft: !!draft, away: aside('moved'), unplaced: aside('unplaced'),
      // Still in the day, at another time than it was planned for.
      within: list.filter((e) => e.item?.was && e.item.was !== e.item.start && !pendingMove(d, e.item) && ['open', 'done'].includes(e.mark)),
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

  function draw() {
    const { today, now } = nowParts();
    if (day === null) day = today;
    const at = document.activeElement?.closest?.('.place [data-id]')?.dataset.id;
    view = readDay(day, today, now);
    if (focus && !entryOf(focus.id)) focus = null; // it is not in the day any more
    if (!focus) sheet.hide();
    app.dataset.view = focus?.page ? 'block' : mode;
    app.dataset.focus = String(!!focus && !focus.page);
    const todays = day === today ? view : readDay(today, today, now);
    drawHeader(todays, today, now);
    drawEvening(todays, today, now);
    drawQuestions(todays.parsed);
    drawNav(todays, now);
    learned.draw();
    el.page.hidden = !focus?.page;
    el.dayView.hidden = !!focus?.page || mode !== 'day';
    el.weekView.hidden = !!focus?.page || mode !== 'week';
    el.goalsView.hidden = mode !== 'goals';
    if (mode === 'goals') drawGoalsPage(today);
    else {
      if (mode === 'week') drawWeek(today, now); else put(el.dayHome, el.day);
      drawDay(today, now);
    }
    if (focus?.page) drawPage(today); else for (const e of [el.before, el.after]) e.hidden = true;
    if (at && document.activeElement === document.body) rowOf(at)?.querySelector('button, input')?.focus({ preventScroll: true });
    sync();
    onDraw();
  }

  const entryOf = (id) => [...view.list, ...view.away, ...view.unplaced].find((e) => e.id === id);

  function drawHeader(todays, today, now) {
    const inWeek = mode === 'week';
    const [y, m, d] = today.split('-').map(Number);
    el.bar.hidden = mode !== 'day';
    el.arrows.hidden = el.weekFocus.hidden = !inWeek;
    el.openGoals.hidden = !inWeek;
    const goals = (todays.parsed?.items ?? []).filter((i) => i.section === 'goals').map((i) => ({ ...i, state: loadTicks(today)[i.id]?.state ?? i.state }));
    const steps = matters(goals, inWeek ? [] : todays.list);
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
      el.subline.textContent = weekRange(week);
      el.agenda.hidden = off !== 0;
    } else {
      const head = todays.list.length ? headline(todays.list, now) : { lead: '', big: '', title: loaded.has(today) ? 'Nothing planned' : 'Today', sub: '' };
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
  function openAgenda(open) {
    el.agendaBody.hidden = !open;
    el.agendaToggle.setAttribute('aria-expanded', String(open));
  }
  el.agendaToggle.addEventListener('click', () => openAgenda(el.agendaBody.hidden));

  // Left: one step out. Right: the current or next block, or room for the box in the middle.
  function drawNav(todays, now) {
    const next = headline(todays.list, now);
    el.out.firstChild.textContent = focus ? `Back to the ${mode === 'week' ? 'week' : 'day'}` : { day: 'Week', week: 'Today', goals: 'Back to the week' }[mode];
    el.now.hidden = !next.id;
    if (!next.id) return;
    el.now.dataset.next = next.id;
    el.now.setAttribute('aria-label', next.title);
    el.now.firstChild.textContent = next.title.split(': ')[0]; // a quarter of the row: this names it well enough
  }

  function drawDay(today, now) {
    const { list, parsed, draft } = view;
    el.draft.hidden = !draft;
    el.empty.hidden = !(loaded.get(day) === null && !draft && day >= today); // not loaded yet shows nothing
    el.replan.hidden = mode !== 'day' || !parsed;
    const isToday = day === today;
    const air = isToday ? gaps(list, now) : [];
    const nextId = isToday ? headline(list, now).id : null;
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

  // ---------- a block ----------

  const capital = (t) => t.charAt(0).toUpperCase() + t.slice(1);

  // The small line under a row's title: what became of it, or nothing.
  function noteOf(e) {
    if (e.kind === 'event') return '';
    if (e.state === 'moved' || e.state === 'unplaced') return whereOf(e);
    if (e.state === 'skipped') return 'skipped by you';
    if (e.state === 'done') return 'done';
    const from = pendingMove(e.day, e.item) ? e.item.start : e.item.was;
    return from && from !== e.start ? `moved from ${from}` : '';
  }
  const whereOf = (e) => { const t = whereText(e.item, nowParts().today); return e.state === 'moved' ? `moved ${t}` : t; };

  // The block in focus says when it is, what became of it, and what its name says in brackets.
  function linesOf(e) {
    const time = e.allDay ? 'All day' : e.start ? `${e.start}–${endOf(e)}` : '';
    if (e.kind === 'event') return [time, 'From your calendar', titleDetail(e.title)];
    if (e.state === 'moved') return [capital(whereOf(e)), e.start ? `Was ${e.start}` : ''];
    if (e.state === 'unplaced') return [[e.start && `Was ${e.start}`, 'no place yet'].filter(Boolean).join(', '), capital(e.item.why ?? '')];
    const note = noteOf(e);
    const reason = loadTicks(e.day)[e.id]?.reason ?? e.item.reason;
    const more = e.draft ? 'Draft from the week plan' : e.state === 'done' ? (e.mark === 'done' ? 'Done' : 'Counted as done')
      : e.state === 'skipped' ? `You skipped it${reason ? `: ${reason}` : ''}` : capital(note);
    return [time, more, titleDetail(e.title)];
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
    Object.assign(li.dataset, { id: e.id, day: e.day, state: e.state, kind: e.kind, unsaved: String(!!loadTicks(e.day)[e.id]) });
    const btn = again ? li.querySelector('.row') : h('button', 'row');
    btn.type = 'button';
    btn.classList.toggle('next', next);
    btn.setAttribute('aria-expanded', String(on));
    const high = Math.max(on ? 20 : 0, boneHeight(e));
    const what = h('span', 'what');
    what.append(h('b', 'title', shortTitle(e.title)));
    const small = on ? linesOf(e) : [runs ? `${e.start}–${endOf(e)}` : noteOf(e)];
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
    if (on) { focusRow = li; showPanel(e, li); }
    return li;
  }

  function showPanel(e, home) {
    if (e.kind === 'event') { sheet.hide(); return; }
    // First into its place: a body that is drawn at once is measured there.
    put(home, sheet.panel);
    put(focus.page ? el.footHome : sheet.panel, sheet.foot);
    sheet.show(e.shown, { key: `${e.day} ${e.id}`, day: e.day, readOnly: isReadOnly(e), parsed: view.parsed, can: actionsOf(e) });
  }

  // A draft, a day that has not come yet, and what the routine has planned on another day.
  const isReadOnly = (e) => e.draft || e.day > nowParts().today || (e.state === 'moved' && !pendingMove(e.day, e.item));

  function actionsOf(e) {
    if (isReadOnly(e)) return {};
    const { item, shown, state } = e;
    const { today, now } = nowParts();
    const back = isAside(item.state) ? item.state : 'open'; // what an undone tap goes back to
    if (state === 'skipped') {
      return {
        onBack: () => setTick(item, back), reason: loadTicks(e.day)[item.id]?.reason ?? item.reason ?? '',
        onReason: (text) => setTick(item, 'skipped', text, { redraw: false }),
      };
    }
    const ended = effectiveState({ ...shown, state: 'open' }, e.day, today, now) === 'done';
    // Ticked before it ended: all there is to say is that it was a mistake.
    if (state === 'done' && !ended) return { onBack: () => setTick(item, back), backLabel: 'Not done yet' };
    const tap = (to, word) => () => {
      const undo = keepFor(item);
      const held = isAside(item.state) ? `${Date.now()} ${item.id}` : undefined;
      if (held) undo.gone = () => release(held);
      setTick(item, to, undefined, { held });
      setStatus(`${shortTitle(e.title)} ${word}`, 'ok', { undo });
      keepInView(item.id);
    };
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

  const rollOf = () => (mode === 'week' ? el.weekView : el.dayView);

  /** Puts a block in focus, or none. Every block glides from where it was: it is the same list. */
  function focusOn(id) {
    const rows = () => new Map([...rollOf().querySelectorAll('li[data-id]')].map((li) => [li.dataset.id, li]));
    const was = new Map([...rows()].map(([k, li]) => [k, li.getBoundingClientRect().top]));
    const gone = focus?.page ? null : focus?.id;
    const paged = focus?.page && focus.id;
    focus = null;
    const e = id && entryOf(id);
    if (e) focus = { id, page: !!e.item && hasLogger(e.item) };
    else if (dayPassed()) { newDay(); return; } // he had yesterday's block open over midnight
    draw();
    if (focus?.page) { el.pageRoll.scrollTop = 0; el.pageTitle.focus({ preventScroll: true }); return; }
    const is = rows();
    if (e) {
      if (!fit()) return;
      const box = rollOf().getBoundingClientRect();
      const r = is.get(id).getBoundingClientRect();
      if (r.top < box.top || r.bottom > box.bottom) rollOf().scrollTop += r.top - box.top - Math.max(4, (box.height - r.height) / 3);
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

  function back() {
    if (focus) focusOn(null);
    else if (mode === 'goals') setMode('week');
    else if (mode === 'week') setMode('day');
  }
  const depth = () => (mode === 'goals' ? 2 : mode === 'week' ? 1 : 0) + (focus ? 1 : 0);

  el.out.addEventListener('click', () => { if (focus || mode !== 'day') back(); else setMode('week'); });
  el.now.addEventListener('click', () => {
    if (mode !== 'day' || dayPassed()) setMode('day');
    focusOn(el.now.dataset.next);
  });

  /** The day (always today), the week, or the goals. */
  function setMode(name) {
    const { today } = nowParts();
    openAgenda(false);
    const from = mode;
    mode = name;
    focus = null;
    day = today;
    openDay = null;
    if (name === 'week' && from === 'day') week = isoWeek(today);
    const loading = name === 'goals' ? loadGoalsView() : name === 'week' ? loadWeek(week) : load(today);
    loading.then(savePending);
    if (name === 'day') showNow();
  }
  // The day opens at the current time; what has passed is above it.
  function showNow() {
    const now = el.items.querySelector('.now')?.closest('li');
    if (now) el.dayView.scrollTop += now.getBoundingClientRect().top - el.dayView.getBoundingClientRect().top - 4;
    else el.dayView.scrollTop = 0;
  }

  // ---------- the week ----------

  const DAY0 = 7 * 60;
  const SPAN = 17 * 60;
  const down = (t) => Math.max(0, ((minutes(t) - DAY0) / SPAN) * 100);
  const isMain = (e) => e.kind === 'event' || e.goal || MAIN_ROUTINES.includes(e.item?.routine) || !e.item?.routine;

  function drawWeek(today, now) {
    const plan = planOf(week);
    el.weekFocus.textContent = plan?.focus ?? '';
    const days = weekDays(week).map((d) => ({ d, list: (d === day ? view : readDay(d, today, now)).list.filter((e) => e.state !== 'skipped'), known: loaded.has(d) }));
    const had = el.strip.contains(document.activeElement) && document.activeElement.dataset.day;
    el.strip.replaceChildren(...days.map(({ d, list }) => {
      const b = h('button', 'ray');
      b.type = 'button';
      b.dataset.day = d;
      b.dataset.today = String(d === today);
      b.setAttribute('aria-pressed', String(d === openDay));
      b.setAttribute('aria-label', `${shortDay(d)}, ${list.length ? plural(list.length, 'activity', 'activities') : 'nothing planned'}`);
      const name = h('span', '', shortDay(d).slice(0, 3));
      name.append(h('small', '', String(Number(d.slice(8)))));
      const film = h('i');
      for (const e of list) {
        if (!e.start) continue;
        const u = h('u', `${e.kind} ${e.state}`.trim());
        u.style.top = `${down(e.start)}%`;
        u.style.height = `max(4px, calc(${((minutes(e.end) - minutes(e.start)) / SPAN) * 100}% - 2px))`;
        film.append(u);
      }
      if (d === today) { const u = h('u', 'at'); u.style.top = `${down(now)}%`; film.append(u); }
      b.append(name, film);
      b.addEventListener('click', () => openInWeek(d));
      return b;
    }));
    if (had) el.strip.querySelector(`[data-day="${had}"]`)?.focus({ preventScroll: true });
    // Built once per week, so the open day keeps its place while its rows are drawn again.
    if (el.weekDays.dataset.week !== week) {
      put(el.dayHome, el.day);
      el.weekDays.dataset.week = week;
      el.weekDays.replaceChildren(...days.map(({ d }) => {
        const section = h('section', 'week-day');
        section.dataset.day = d;
        const line = h('button', 'line');
        line.type = 'button';
        line.append(h('b', '', `${shortDay(d).slice(0, 3)} ${Number(d.slice(8))}`), h('span', 'names'), arrow());
        line.addEventListener('click', () => openInWeek(d));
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
    put(openDay ? el.weekDays.querySelector(`[data-day="${openDay}"]`) : el.dayHome, el.day);
  }

  function openInWeek(d) {
    focus = null;
    openDay = openDay === d ? null : d;
    day = openDay ?? nowParts().today;
    el.more.open = false;
    draw();
    savePending(); // another day on screen cancels the pending save timer
    if (openDay) el.weekDays.querySelector(`[data-day="${d}"]`).scrollIntoView({ block: 'nearest' });
  }
  function step(by) {
    focus = null;
    openDay = null;
    day = nowParts().today;
    loadWeek(isoWeek(addDays(weekDays(week)[0], by))).then(savePending);
  }
  el.prev.addEventListener('click', () => step(-7));
  el.next.addEventListener('click', () => step(7));
  el.openGoals.addEventListener('click', () => setMode('goals'));

  // ---------- how the day was ----------

  const showsEvening = (todays, now) => mode === 'day' && !!todays.parsed && isOver(todays.list, now);
  let eveningDay = null; // the day the question on screen is about

  // Today's in the header once the day is over; yesterday's with that day, opened in the week.
  function drawEvening(todays, today, now) {
    const yesterday = mode === 'week' && openDay === addDays(today, -1) && !!view.parsed;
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

  // Like setTick: kept only while it differs from the file, and saved a moment after the last change.
  function changeEvening(ev, { redraw = true } = {}) {
    storeEvening(eveningDay, sameEvening(ev, parsedOf(eveningDay)?.evening) ? null : ev);
    if (redraw) draw();
    scheduleSave(eveningDay);
  }

  const currentEvening = () => loadEvening(eveningDay) ?? parsedOf(eveningDay)?.evening ?? NO_EVENING;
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

  // ---------- goals ----------

  // This week's steps from today's file, ticked here, then every goal from the vault.
  function drawGoalsPage(today) {
    el.goals.replaceChildren();
    drawGoals((view.parsed?.items ?? []).filter((i) => i.section === 'goals'), loadTicks(today));
    el.goalsHeading.hidden = !el.goals.children.length;
    drawGoalList(today);
  }

  // Every goal from the vault: read only here, the schedule routine is the one that changes them.
  function drawGoalList(today) {
    const { active, done } = sortGoals(goalNotes ?? []);
    el.allHeading.hidden = !active.length;
    el.allGoals.replaceChildren(...active.map((g) => goalCard(g, today)));
    el.goalsNone.hidden = goalNotes === null || goalNotes.length > 0;
    el.doneGoals.hidden = !done.length;
    el.doneGoals.querySelector('summary').textContent = `Finished (${done.length})`;
    el.doneList.replaceChildren(...done.map((g) => goalCard(g, today)));
  }

  function goalCard(goal, today) {
    const span = (className, text) => {
      const s = document.createElement('span');
      s.className = className;
      s.textContent = text;
      return s;
    };
    const details = document.createElement('details');
    details.className = 'goal';
    details.dataset.goal = goal.name;
    details.open = openGoals.has(goal.name);
    details.addEventListener('toggle', () => { if (details.open) openGoals.add(goal.name); else openGoals.delete(goal.name); });

    const summary = document.createElement('summary');
    const count = goal.milestones.length ? `${goal.milestones.filter((m) => m.done).length}/${goal.milestones.length}` : '';
    const meta = [goal.priority && `priority ${goal.priority}`, goal.deadline && `due ${dueDate(goal.deadline, today)}`].filter(Boolean).join(' · ');
    summary.append(span('goal-name', goal.name), span('goal-count', count), span('goal-meta', meta));

    const list = document.createElement('ul');
    list.className = 'milestones';
    for (const m of goal.milestones) {
      const li = document.createElement('li');
      li.dataset.done = String(m.done);
      li.textContent = m.text.replace(/\bdue (\d{4}-\d{2}-\d{2})\b/, (_, d) => `due ${dueDate(d, today)}`);
      list.append(li);
    }
    details.append(summary, list);
    if (goal.plan) {
      // A plain link: the plan note lives in Obsidian and the app never reads it, so a renamed note only breaks the link.
      const open = document.createElement('a');
      open.className = 'text-btn';
      open.href = planUri(goal.plan);
      open.textContent = 'Open plan →';
      details.append(open);
    }
    const item = document.createElement('li');
    item.append(details);
    return item;
  }

  // A goal with milestones due reads as one thing: its name, then the milestones under it.
  // A goal's own line (its title is the goal's name) needs no heading above it.
  function drawGoals(goals, ticks) {
    const groups = new Map();
    for (const item of goals) {
      const key = item.goal ?? `\u0000${item.id}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    for (const [name, list] of groups) {
      const headed = list.some((i) => splitItem(i).title.replace(/ · due .*$/, '') !== name);
      if (headed && !name.startsWith('\u0000')) {
        el.goals.append(h('li', 'goal-group', name));
      }
      for (const item of list) el.goals.append(goalRow(item, ticks[item.id]));
    }
  }

  // A goal's step is a task: a tap on its line ticks it.
  function goalRow(item, tick) {
    const state = tick?.state ?? item.state;
    const li = h('li', 'step');
    Object.assign(li.dataset, { id: item.id, state, unsaved: String(!!tick) });
    const label = h('label', 'tick');
    const box = h('input');
    box.type = 'checkbox';
    box.checked = state === 'done';
    box.addEventListener('change', () => setTick(item, box.checked ? 'done' : 'open'));
    label.append(box, h('span', 'title', splitItem(item).title));
    li.append(label);
    return li;
  }

  // ---------- Skip and Move: the screen first, one request a minute later ----------

  let changeTimer = null;
  let sendingChanges = false;

  const loadMoves = (d) => readJson(movesKey(d)) ?? {};

  function pendingMove(d, item) {
    const move = loadMoves(d)[item.id];
    if (!move || (move.start === item.start && !isAside(item.state))) return undefined;
    return (parsedOf(d)?.revision ?? 0) > move.rev ? undefined : move;
  }

  function loadChanges(today) {
    const pending = readJson(CHANGES_KEY);
    return pending?.day === today ? pending : { day: today, at: 0, items: stillWanted(pending?.items, today) };
  }

  function storeChanges(pending) {
    writeJson(CHANGES_KEY, Object.keys(pending.items).length ? { ...pending, at: Date.now() } : null);
    scheduleChanges();
  }

  // Also run on start: a change left from before the app was closed still goes out.
  function scheduleChanges() {
    clearTimeout(changeTimer);
    if (sendingChanges) return; // looked at again when the send is over
    const pending = readJson(CHANGES_KEY);
    let wait;
    // The app closed in the middle of a send: that one goes first, now.
    if (readJson(SENDING_KEY)) wait = 0;
    // Never longer than the full wait, whatever the phone's clock did meanwhile.
    else if (pending) wait = Math.min(SEND_CHANGES_MS, pending.at + SEND_CHANGES_MS - Date.now());
    else return;
    changeTimer = setTimeout(sendChanges, Math.max(0, wait));
  }

  async function sendChanges() {
    clearTimeout(changeTimer);
    if (sendingChanges) return;
    let batch = readJson(SENDING_KEY);
    if (!batch) {
      batch = readJson(CHANGES_KEY);
      if (!batch) return;
      // Closing the app kills the page mid-send, so what is being sent stays stored until queued.
      writeJson(SENDING_KEY, batch);
      writeJson(CHANGES_KEY, null);
    }
    // Yesterday's taps have nothing left to rebuild, except a move to a day still to come.
    const today = todayTallinn(new Date());
    const wanted = batch.day === today ? batch.items ?? {} : stillWanted(batch.items, today);
    const items = Object.values(wanted);
    if (!items.length) {
      writeJson(SENDING_KEY, null);
      scheduleChanges();
      return;
    }
    sendingChanges = true;
    dropUndo(); // it leaves the phone now; from here on a change of mind is a new change
    let failed = false;
    try {
      // The day files show the taps before the routine reads them.
      for (const d of new Set([batch.day, ...items.map((c) => c.day).filter(Boolean)])) await save(d);
      await enqueueRequest(changeRequest(items), () => writeJson(SENDING_KEY, null));
      loadRequests();
    } catch (err) {
      failed = true;
      // Back with whatever was tapped since; the next tap or start tries again.
      if (readJson(SENDING_KEY)) {
        const since = loadChanges(today);
        writeJson(CHANGES_KEY, { ...since, at: Date.now(), items: { ...wanted, ...since.items } });
        writeJson(SENDING_KEY, null);
      }
      setStatus(`Could not save the request: ${err.message}`, 'error');
    } finally {
      sendingChanges = false;
      if (!failed) scheduleChanges();
    }
  }

  // A skip of a block still ahead frees its time; taking back an older skip needs its event again.
  function noteSkip(d, item, state, reason) {
    const date = new Date();
    const today = todayTallinn(date);
    if (d !== today || item.section === 'goals' || !item.start) return;
    const ahead = (pendingMove(d, item)?.end ?? item.end) > nowTallinn(date);
    const pending = loadChanges(today);
    const skipKey = `skip ${item.id}`;
    const backKey = `back ${item.id}`;
    const { title } = splitItem(item);
    if (state === 'skipped') {
      if (pending.items[backKey]) delete pending.items[backKey];
      else if (pending.items[skipKey] || (ahead && item.state !== 'skipped' && !(isAside(item.state) && !pendingMove(d, item)))) {
        pending.items[skipKey] = { type: 'skip', title, start: item.start, reason };
      } else return;
    } else if (pending.items[skipKey]) delete pending.items[skipKey];
    else if (state === 'open' && ahead && item.state === 'skipped') pending.items[backKey] = { type: 'back', title, start: item.start };
    else return;
    storeChanges(pending);
  }

  // What the block's form offers: today first, with the first time that still fits for a block that
  // has ended or was not placed (none left: tomorrow), and the block's own time for one still to come.
  function moveChoice(item, shown, unsettled) {
    const date = new Date();
    const today = todayTallinn(date);
    // Clear of what is fixed today; the routine moves the rest around it.
    const plan = parsedOf(today);
    const busy = (plan?.items ?? []).filter((i) => i.fixed && i.start && i.state === 'open' && !(day === today && i.id === item.id))
      .map((i) => { const m = pendingMove(today, i); return m?.to ? null : m ?? i; }).filter(Boolean)
      .concat((plan?.events ?? []).filter((e) => e.start));
    const start = unsettled && shown.start ? freeStart(nowTallinn(date), shown.start, shown.end, busy) : shown.start;
    return {
      today,
      tomorrow: addDays(today, 1),
      days: Array.from({ length: MOVE_DAYS }, (_, i) => addDays(today, i)).map((d) => ({ value: d, label: dayName(d, today) })),
      day: start ? today : addDays(today, 1),
      start: start ?? '',
      onMove: (to, at) => moveBlock(item, shown, to, at, unsettled),
    };
  }

  function storeMove(id, move, d = day) {
    const moves = loadMoves(d);
    if (move) moves[id] = { ...move, rev: parsedOf(d)?.revision ?? 0 };
    else delete moves[id];
    writeJson(movesKey(d), Object.keys(moves).length ? moves : null);
  }

  // Every day numbers its blocks from e1, and the taps of two days can wait in one list.
  const moveKey = (id, d = day) => `move ${d} ${id}`;

  // Everything the phone keeps about one block, to put back exactly if he takes his tap back.
  // Offered only until the request leaves the phone, so nobody has heard of the change yet.
  function keepFor(item) {
    const d = day;
    const keys = [`skip ${item.id}`, `back ${item.id}`, `move ${d} ${item.id}`, `stay ${d} ${item.id}`];
    const pick = () => { const { items } = loadChanges(todayTallinn(new Date())); return Object.fromEntries(keys.filter((k) => items[k]).map((k) => [k, items[k]])); };
    const before = { move: loadMoves(d)[item.id], changes: pick(), mark: loadTicks(d)[item.id] ?? { state: item.state, reason: item.reason } };
    return () => {
      const moves = loadMoves(d);
      if (before.move) moves[item.id] = before.move; else delete moves[item.id];
      writeJson(movesKey(d), Object.keys(moves).length ? moves : null);
      const pending = loadChanges(todayTallinn(new Date()));
      for (const k of keys) delete pending.items[k];
      Object.assign(pending.items, before.changes);
      storeChanges(pending);
      // The file may have been saved with the tap already: then the old mark is a change again.
      const inFile = parsedOf(d)?.items.find((i) => i.id === item.id) ?? item;
      const { state, reason } = before.mark;
      storeTick(d, inFile, state, reason);
      draw();
      scheduleSave(d);
    };
  }

  // Move, Tomorrow and the form: returns what is wrong, or nothing when the block has moved.
  function moveBlock(item, shown, to, at, unsettled) {
    const date = new Date();
    const today = todayTallinn(date);
    if (to < today) return 'That day has passed.';
    if (to === today && !at) return 'Choose a start time for today.';
    if (to === today && unsettled && at <= nowTallinn(date)) return 'That time has passed. Choose a later one.';
    const next = at ? shiftBlock(shown.start, shown.end, at) : null;
    if (at && !next) return 'That does not fit before midnight.';
    const undo = keepFor(item);
    const pending = loadChanges(today);
    const key = moveKey(item.id);
    delete pending.items[`stay ${day} ${item.id}`];
    const title = splitItem(item).title;
    const change = pending.items[key];
    if (to !== day) {
      storeMove(item.id, { to, at });
      pending.items[key] = { type: 'later', title, day, start: item.start, to, at };
    } else {
      const away = !!pendingMove(day, item)?.to; // on its way to another day; asked for already if not in `pending`
      if (next.start === shown.start && !isAside(item.state) && !away) return undefined;
      const gone = isAside(item.state) || (away && change?.type !== 'later');
      const from = change?.type === 'move' ? change.start : shown.start; // where it really was before these taps
      storeMove(item.id, next.start === item.start && !isAside(item.state) ? null : next);
      if (gone && next.start === item.start) pending.items[key] = { type: 'back', title, start: item.start };
      else if (next.start === from) delete pending.items[key];
      else pending.items[key] = { type: 'move', title, start: from, to: next.start };
    }
    // It has not happened yet, so a tick for it no longer holds.
    storeTick(day, item, item.state === 'done' ? 'open' : item.state, item.reason);
    storeChanges(pending);
    if (to !== day) focus = null; // it is not in this day any more
    draw();
    scheduleSave();
    const when = [to !== day && dayInText(to, today), at].filter(Boolean).join(' ');
    setStatus(`${shortTitle(title)} moved to ${when}`, 'ok', { undo });
    keepInView(item.id);
    return undefined;
  }

  // Ticked or skipped after all: the move to another day is off. Already sent, it is taken back.
  function dropLater(d, item) {
    const { to } = pendingMove(d, item) ?? {};
    if (!to) return;
    storeMove(item.id, null, d);
    const pending = loadChanges(todayTallinn(new Date()));
    const key = moveKey(item.id, d);
    if (pending.items[key]) delete pending.items[key];
    else pending.items[`stay ${d} ${item.id}`] = { type: 'stay', title: splitItem(item).title, day: d, start: item.start, to };
    storeChanges(pending);
  }

  // A logger saved a session: the block counts as done, whatever he had said about it before. The
  // logger may tell it days later, so the block is looked up in its day as it is now.
  function markDone(d, item) {
    setTick(parsedOf(d)?.items.find((i) => i.id === item.id) ?? item, 'done', undefined, { d });
  }

  // After a tap in it: the block may stand elsewhere now, be taller, or have the line with Undo below it.
  const keepInView = (id) => { if (focus && !focus.page) rowOf(id)?.scrollIntoView({ block: 'nearest' }); };
  const rowOf = (id) => app.querySelector(`.place .roll li[data-id="${CSS.escape(id)}"]`);

  // A mark is kept only while it differs from the file. While one for the same block is being saved
  // nobody knows yet what the file will say, so then it is always kept: the next save writes it, or
  // finds it there.
  function storeTick(d, item, state, reason, held) {
    const ticks = loadTicks(d);
    const same = state === item.state && (state !== 'skipped' || (reason ?? '') === (item.reason ?? ''));
    if (same && !(saving?.d === d && saving.ids.includes(item.id))) delete ticks[item.id];
    else {
      const mark = { state: isAside(state) ? 'open' : state }; // the planner's own mark is not the app's to write
      if (state === 'skipped' && reason) mark.reason = reason;
      if (held) mark.held = held;
      ticks[item.id] = mark;
    }
    storeTicks(d, ticks);
  }

  // `held`: names the Undo this waits for. A save would write over the planner's mark and its reason,
  // and the app may not write those back, so it saves only once Undo has gone.
  function setTick(item, state, reason, { redraw = true, held, d = day } = {}) {
    dropLater(d, item);
    const before = loadTicks(d)[item.id];
    const clean = state === 'skipped' ? (reason ?? before?.reason ?? item.reason ?? '').replace(/\s+/g, ' ').trim() : '';
    storeTick(d, item, state, clean, held ?? (state === before?.state ? before.held : undefined));
    noteSkip(d, item, state, clean);
    if (redraw) draw();
    scheduleSave(d);
  }

  function scheduleSave(d = day) {
    due.add(d);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      const days = [...due];
      due.clear();
      for (const one of days) await save(one);
    }, SAVE_DELAY_MS);
  }

  // That Undo (or every one) has gone from the screen: what waited for it is an ordinary change now.
  function release(name) {
    for (const d of daysKept()) {
      const ticks = loadTicks(d);
      const held = Object.values(ticks).filter((t) => t.held && (!name || t.held === name));
      if (!held.length) continue;
      for (const t of held) delete t.held;
      storeTicks(d, ticks);
      scheduleSave(d);
    }
  }

  // ---------- loading ----------

  async function load(d) {
    if (d !== day) el.more.open = false;
    const first = !loaded.has(d);
    day = d;
    readAt = Date.now();
    const token = ++loadToken;
    const at = saves;
    draw(); // a day seen before stays on screen while it reloads; a new one shows blank, not "empty"
    const s = getSettings();
    if (!s.token) { setStatus(COPY.noToken, 'error'); return; }
    const r = await getFile(fetchFn, { ...s, path: dayPath(d) });
    if (token !== loadToken) return;
    if (r.ok) {
      takeDay(d, r.text, at);
      setStatus('', '', { only: [COPY.offline, COPY.noToken] });
    } else if (r.kind === 'missing') {
      loaded.set(d, null);
    } else if (r.kind === 'auth') {
      setStatus(COPY.auth, 'error');
    } else if (r.kind === 'network') {
      setStatus(COPY.offline);
    } else {
      setStatus(`Could not load the schedule (HTTP ${r.status}).`, 'error');
    }
    if (token !== loadToken) return;
    if (loaded.get(d) === null) await loadPlan(isoWeek(d));
    if (token !== loadToken) return;
    draw();
    if (first && mode === 'day' && !focus) showNow();
  }

  // A day read before a save of it ended may lack what was saved: the save knows better.
  function takeDay(d, text, at) {
    if (loaded.has(d) && (saving?.d === d || at !== saves)) return;
    loaded.set(d, text);
    dropStaleTicks(d, text);
  }

  // A missing plan is normal (none written yet): it is remembered as null. Errors keep what we had.
  async function loadPlan(w) {
    const s = getSettings();
    if (!s.token) return;
    const r = await getFile(fetchFn, { ...s, path: weekPlanPath(w) });
    if (r.ok) plans.set(w, r.text);
    else if (r.kind === 'missing') plans.set(w, null);
  }

  // The plan and the week's day files, in parallel. Days seen before stay while it reloads.
  async function loadWeek(w) {
    week = w;
    readAt = Date.now();
    const at = saves;
    const token = ++loadToken;
    draw();
    const s = getSettings();
    if (!s.token) { setStatus(COPY.noToken, 'error'); return; }
    const [, ...results] = await Promise.all([
      loadPlan(w),
      ...weekDays(w).map((d) => getFile(fetchFn, { ...s, path: dayPath(d) }).then((r) => [d, r])),
    ]);
    if (token !== loadToken) return;
    for (const [d, r] of results) {
      if (r.ok) takeDay(d, r.text, at);
      else if (r.kind === 'missing') loaded.set(d, null);
      else if (r.kind === 'auth') setStatus(COPY.auth, 'error');
      else if (r.kind === 'network') setStatus(COPY.offline);
    }
    draw();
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
    const files = dir.entries.filter((e) => e.type === 'file' && e.name.endsWith('.md'));
    const read = await Promise.all(files.map((f) => getFile(fetchFn, { ...s, path: f.path }).then((r) => [f.name.slice(0, -3), r])));
    if (token !== goalsToken) return;
    const before = new Map((goalNotes ?? []).map((g) => [g.name, g]));
    goalNotes = read.map(([name, r]) => (r.ok ? parseGoal(name, r.text) : before.get(name))).filter(Boolean);
    if (mode === 'goals') draw();
  }

  // The Goals page: today's file for the steps due (ticked there as always), and the goal notes.
  async function loadGoalsView() {
    await Promise.all([load(todayTallinn(new Date())), loadGoalNotes()]);
  }

  // Changes that now match the file (e.g. saved from another phone) are not "unsaved" any more.
  function dropStaleTicks(d, text) {
    const ticks = loadTicks(d);
    const byId = new Map(parseDay(text).items.map((i) => [i.id, i]));
    for (const [id, t] of Object.entries(ticks)) {
      const item = byId.get(id);
      if (item && item.state === t.state && (t.state !== 'skipped' || (t.reason ?? '') === (item.reason ?? ''))) delete ticks[id];
    }
    storeTicks(d, ticks);
    const ev = loadEvening(d);
    if (ev && sameEvening(ev, parseDay(text).evening)) storeEvening(d, null);
  }

  // ---------- saving ----------

  const again = new Set(); // days asked for during a save: saved right after it
  async function save(d) {
    if (saving) { again.add(d); return; }
    const ticks = Object.fromEntries(Object.entries(loadTicks(d)).filter(([, t]) => !t.held));
    const evening = loadEvening(d);
    if (!Object.keys(ticks).length && !evening) return;
    const s = getSettings();
    if (!s.token) { setStatus(COPY.noToken, 'error'); return; }
    // Titles for "no longer in it" come from the version the change was made against.
    const titles = new Map(parseDay(loaded.get(d) ?? '').items.map((i) => [i.id, i.text]));
    saving = { d, ids: Object.keys(ticks) };
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const got = await getFile(fetchFn, { ...s, path: dayPath(d) });
        if (!got.ok) { reportSaveError(got); return; }
        const ticked = applyTicks(got.text, ticks);
        const { missing } = ticked;
        const text = evening ? setEvening(ticked.text, evening) : ticked.text;
        let put = { ok: true };
        if (text !== got.text) {
          put = await putFile(fetchFn, {
            ...s, path: dayPath(d), contentB64: utf8ToBase64(text), message: `ingesture: checklist ${d}`, sha: got.sha,
          });
        }
        if (put.ok) {
          // Clear only what was saved: a tap made during the save stays unsaved.
          const now = loadTicks(d);
          for (const [id, t] of Object.entries(ticks)) {
            if (JSON.stringify(now[id]) === JSON.stringify(t)) delete now[id];
          }
          storeTicks(d, now);
          if (JSON.stringify(loadEvening(d)) === JSON.stringify(evening)) storeEvening(d, null);
          loaded.set(d, text);
          if (missing.length) setStatus(COPY.changed + missing.map((id) => titles.get(id) ?? id).join(', '));
          else setStatus(COPY.saved, 'ok');
          draw();
          return;
        }
        if (put.kind !== 'conflict') { reportSaveError(put); return; }
      }
      setStatus(COPY.raced, 'error');
    } finally {
      saving = null;
      saves += 1;
      for (const one of again) scheduleSave(one);
      again.clear();
    }
  }

  function reportSaveError(r) {
    if (r.kind === 'network') setStatus(COPY.offline);
    else if (r.kind === 'auth') setStatus(COPY.auth, 'error');
    else if (r.kind === 'missing') setStatus('This day has no schedule file to save into.', 'error');
    else setStatus(`Could not save (HTTP ${r.status}). Your changes are kept on this phone.`, 'error');
  }

  // The days with a change that is only on this phone.
  function daysKept() {
    const days = new Set();
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const m = localStorage.key(i)?.match(/^ingesture\.(?:ticks|evening)\.(\d{4}-\d{2}-\d{2})$/);
        if (m) days.add(m[1]);
      }
    } catch { /* private mode: nothing is kept */ }
    return [...days].sort();
  }

  // Every one of them (offline, or the app closed before they saved).
  async function savePending() {
    for (const d of daysKept()) await save(d);
    await sheet.savePending();
  }

  // ---------- request status ----------

  let reqLoading = false;
  let reqAgain = false;   // asked to load while a load was running (e.g. right after a send)
  let reqWaiting = false; // the list on screen has a waiting request: keep checking
  let reqTimer = null;
  const waitingSince = new Map(); // stem → when it was first seen waiting

  // The newest requests: still in schedule/inbox/ (waiting) or named in schedule/log.md (handled).
  // A failed load keeps the last list; the day view already reports offline and token problems.
  async function loadRequests() {
    const s = getSettings();
    if (!s.token) return;
    if (reqLoading) { reqAgain = true; return; }
    reqLoading = true;
    clearTimeout(reqTimer);
    try {
      const [dir, log] = await Promise.all([
        listDir(fetchFn, { ...s, path: 'schedule/inbox' }),
        getFile(fetchFn, { ...s, path: 'schedule/log.md' }),
      ]);
      if (!dir.ok || !(log.ok || log.kind === 'missing')) return;
      const files = dir.entries
        .filter((e) => e.type === 'file' && INBOX_REQUEST.test(e.name))
        .sort((a, b) => (a.name < b.name ? 1 : -1))
        .slice(0, REQUESTS_SHOWN);
      const waiting = [];
      for (const f of files) {
        const r = await getFile(fetchFn, { ...s, path: f.path });
        // Gone while we looked (just handled): the log names it on the next load.
        if (r.ok) waiting.push({ stem: f.name.match(INBOX_REQUEST)[1], text: requestBody(r.text) });
      }
      const list = recentRequests({ log: log.ok ? parseLog(log.text) : [], waiting, limit: REQUESTS_SHOWN });
      onRequests(list);
      const stems = list.filter((r) => r.state === 'waiting').map((r) => r.stem);
      const handled = [...waitingSince.keys()].filter((stem) => !stems.includes(stem));
      for (const stem of handled) waitingSince.delete(stem);
      for (const stem of stems) if (!waitingSince.has(stem)) waitingSince.set(stem, Date.now());
      reqWaiting = stems.length > 0;
      if (handled.length) reloadView();
    } finally {
      reqLoading = false;
      // A failed check keeps the last list, so it keeps checking while that list has a waiting request.
      if (reqAgain) { reqAgain = false; loadRequests(); }
      else if (reqWaiting) reqTimer = setTimeout(pollRequests, requestCheckMs(Math.max(...waitingSince.values()), Date.now()));
    }
  }

  // The routine has rewritten the files: read what is on screen again.
  function reloadView() {
    learned.load();
    if (mode === 'week') loadWeek(week);
    else if (mode === 'goals') loadGoalsView();
    else load(day);
  }

  // The quick checks read only the requests; the rest is read again once one is handled.
  function pollRequests() {
    if (document.visibilityState === 'visible') loadRequests();
  }

  // The planner may have changed the day while the app was away; a quick look elsewhere needs no new read.
  function refresh() {
    if (document.visibilityState !== 'visible') return;
    loadRequests();
    if (day === null || Date.now() - readAt < READ_AGAIN_MS) learned.load();
    else if (dayPassed()) learned.load(); // tick() reads the new day
    else reloadView();
  }

  /** A request from the chat, or from a button here. */
  async function request(text) {
    const item = await enqueueRequest(text);
    loadRequests();
    return item;
  }

  // The app stays open for days: coming back to it reads the vault again.
  document.addEventListener('visibilitychange', refresh);
  // Putting the app away may stop its timers, so what is waiting goes out now.
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'hidden') return;
    if (daysKept().some((d) => Object.values(loadTicks(d)).some((t) => t.held))) dropUndo();
    await sendChanges();
    for (const d of daysKept()) await save(d);
  });
  scheduleChanges();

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
    focus = null;
    (mode === 'week' ? loadWeek(week) : mode === 'goals' ? loadGoalsView() : load(todayTallinn(new Date()))).then(savePending);
  }
  // A block from before midnight stays while he writes in it, or has a session in it not finished yet.
  const isBusy = () => !!focus && (document.activeElement?.matches('.place input, .place textarea') || sheet.hasDraft(day, entryOf(focus.id)?.item));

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
    lastToday = today;
    clock = setTimeout(tick, 60000 - (Date.now() % 60000));
  }
  document.addEventListener('visibilitychange', tick);

  return {
    depth, back, savePending, request,
    /** How many questions wait for his answer: in today's notes, and from the planner. */
    get waiting() { return el.questions.querySelectorAll('p').length + learned.waiting; },
    set sync(fn) { sync = fn; },
    /** Loads today; whatever was open before is closed. */
    async show() {
      loadRequests();
      learned.load();
      mode = 'day';
      focus = null;
      release(); // no Undo from before the app was closed
      await load(todayTallinn(new Date()));
      tick();
      await savePending();
    },
  };
}
