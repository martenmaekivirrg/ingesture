// The tab bar and the Schedule tab: the day's schedule file from the vault repo,
// a free-text request box, and done-by-default ticks (a block that has ended counts as done).
// Changes stay in localStorage (ingesture.ticks.<day>) until GitHub confirms the save.

import { getFile, putFile, listDir } from './lib/github.mjs';
import { utf8ToBase64 } from './lib/capture.mjs';
import { parseDay, applyTicks, todayTallinn, addDays, dayPath, effectiveState, setEvening, cleanNote, timeline } from './lib/schedule.mjs';
import { STEM_RE, parseLog, requestBody, recentRequests, requestSummary, requestCheckMs } from './lib/requests.mjs';
import { shiftBlock, changeRequest, stillWanted, freeStart } from './lib/changes.mjs';
import { splitNotes, summaryText } from './lib/daysummary.mjs';
import { isoWeek, weekDays, weekPlanPath, parseWeekPlan, daySource } from './lib/week.mjs';
import { createLearned } from './learned.mjs';
import { createBlockSheet } from './block-sheet.mjs';
import { parseGoal, planUri, sortGoals, goalRequest } from './lib/goals.mjs';

const TAB_KEY = 'ingesture.tab';
const TABS = ['ingest', 'schedule', 'ask'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const COPY = {
  empty: 'Nothing planned. The routine plans at 06:30, or type below and it plans now.',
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

export function rememberedTab() {
  try {
    const t = localStorage.getItem(TAB_KEY);
    return TABS.includes(t) ? t : 'ingest';
  } catch { return 'ingest'; }
}

/** `2026-11-27` → `Fri 27.11`. */
export function shortDay(day) {
  const [y, m, d] = day.split('-').map(Number);
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay()]} ${d}.${m}`;
}

/** `Today · Sat 28.11`, `Tomorrow · Sun 29.11`, otherwise `Fri 27.11`. */
export function dayLabel(day, today) {
  const date = shortDay(day);
  if (day === today) return `Today · ${date}`;
  if (day === addDays(today, 1)) return `Tomorrow · ${date}`;
  return date;
}

/** `2026-W50` → `Week 50 · 7–13 Dec`; across months `Week 49 · 30 Nov–6 Dec`. */
export function weekLabel(week) {
  const days = weekDays(week);
  const [, m1, d1] = days[0].split('-').map(Number);
  const [, m2, d2] = days[6].split('-').map(Number);
  const from = m1 === m2 ? `${d1}` : `${d1} ${MONTH_NAMES[m1 - 1]}`;
  return `Week ${Number(week.slice(6))} · ${from}–${d2} ${MONTH_NAMES[m2 - 1]}`;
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

// ---------- tab bar ----------

/** Wires the [role=tab] buttons. onChange(name) runs on every switch (and once for `initial`). */
/**
 * Which tab a finished touch swipe opens, or null. dx/dy: how far the finger moved (px).
 * It has to be a long, mostly sideways move towards the other tab, so scrolling never switches.
 */
export function swipeTarget({ dx, dy, current }) {
  if (Math.abs(dx) < 60 || Math.abs(dx) <= 2 * Math.abs(dy)) return null;
  const i = TABS.indexOf(current);
  if (i < 0) return null;
  return TABS[i + (dx < 0 ? 1 : -1)] ?? null; // a swipe left brings in the tab to the right
}

export function createTabs({ root = document, initial, onChange }) {
  const buttons = [...root.querySelectorAll('[role="tab"][data-tab]')];
  const tablist = buttons[0]?.closest('[role="tablist"]');
  let current = null;

  function select(name, { remember = true } = {}) {
    if (!TABS.includes(name)) name = 'ingest';
    if (tablist) tablist.dataset.active = name; // moves the slider's thumb (app.css)
    for (const b of buttons) {
      const on = b.dataset.tab === name;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      document.getElementById(b.getAttribute('aria-controls')).hidden = !on;
    }
    if (remember) { try { localStorage.setItem(TAB_KEY, name); } catch { /* private mode */ } }
    const changed = name !== current;
    current = name;
    return onChange?.(name, changed);
  }

  for (const b of buttons) {
    b.addEventListener('click', () => select(b.dataset.tab));
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const i = buttons.indexOf(b) + (e.key === 'ArrowRight' ? 1 : -1);
      const next = buttons[(i + buttons.length) % buttons.length];
      next.focus();
      select(next.dataset.tab);
    });
  }

  // Swipe sideways to switch: touch only, and never from a text field (that moves the caret).
  const surface = root.querySelector?.('.app') ?? root.body ?? root;
  let start = null;
  surface.addEventListener('pointerdown', (e) => {
    start = e.pointerType === 'touch' && e.isPrimary && !e.target.closest?.('textarea, input, select, [contenteditable]')
      ? { x: e.clientX, y: e.clientY, id: e.pointerId } : null;
  });
  surface.addEventListener('pointercancel', () => { start = null; });
  surface.addEventListener('pointerup', (e) => {
    if (!start || e.pointerId !== start.id) return;
    const target = swipeTarget({ dx: e.clientX - start.x, dy: e.clientY - start.y, current });
    start = null;
    if (target) select(target);
  });

  return {
    select,
    get current() { return current; },
    ready: select(initial, { remember: false }),
  };
}

// ---------- Schedule tab ----------

const SAVE_DELAY_MS = 1200; // a quick second tap or a typed reason is saved with the first
const REQUESTS_SHOWN = 5;
const SEEN_KEY = 'ingesture.requestsSeen'; // answered requests already shown on this phone
// Today's Skip and Move taps not told to the routine yet: { day, at, items }.
const CHANGES_KEY = 'ingesture.changes';
const SENDING_KEY = 'ingesture.changes.sending'; // taken to be sent, until the request is queued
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

/**
 * Done by default: blocks that have ended show as done; one tap on the ring marks one skipped
 * (and asks why), and every change saves itself a moment later.
 * @returns {{ show(day?: string): Promise<void>, hide(): void, savePending(): Promise<void> }}
 */
export function createScheduleTab({ root, getSettings, fetchFn, enqueueRequest, setStatus }) {
  // enqueueRequest(text, onQueued?): onQueued is called once the request is stored on the phone.
  const q = (sel) => root.querySelector(sel);
  const el = {
    prev: q('#day-prev'), next: q('#day-next'), label: q('#day-label'),
    empty: q('#day-empty'), items: q('#schedule-items'), goals: q('#goal-items'),
    goalsHeading: q('#goals-heading'), notes: q('#day-notes'), notesHeading: q('#day-notes-heading'),
    questions: q('#day-questions'), more: q('#day-more'), changes: q('#day-changes'),
    moved: q('#aside-moved'), movedHeading: q('#aside-moved-heading'),
    unplaced: q('#aside-unplaced'), unplacedHeading: q('#aside-unplaced-heading'),
    text: q('#schedule-text'), send: q('#schedule-send'),
    reqBox: q('#request-status'), reqList: q('#request-list'), reqToggle: q('#requests-toggle'), replan: q('#replan'),
    evening: q('#evening'), eveningHeading: q('#evening-heading'), eveningNote: q('#evening-note'),
    energy: [...root.querySelectorAll('.energy[data-energy]')],
    weekFocus: q('#week-focus'), weekDays: q('#week-days'), draft: q('#day-draft'),
    views: [...root.querySelectorAll('.view-switch [data-view]')], nav: q('.day-nav'),
    goalsView: q('#goals-view'), allHeading: q('#all-goals-heading'), allGoals: q('#all-goals'),
    goalsNone: q('#goals-none'), doneGoals: q('#done-goals'), doneList: q('#done-goal-list'),
    request: q('.request'), foot: q('#request-foot'),
    addGoal: q('#add-goal'), goalForm: q('#goal-form'), goalName: q('#goal-name'),
    goalDeadline: q('#goal-deadline'), goalPriority: q('#goal-priority'),
  };

  let day = null;        // the day on screen
  let loadToken = 0;     // only the newest load may draw
  let saving = false;
  let saveAgain = false; // a change made during a save is saved right after it
  let saveTimer = null;
  // day → file text last seen (kept on screen when offline); null = no file; absent = not known yet.
  const loaded = new Map();
  // week → week plan text; null = no plan file; absent = not known yet.
  const plans = new Map();
  let mode = 'day';      // 'day', 'week' or 'goals'
  let week = null;       // the week on screen in week mode
  let lastDay = null;    // the day on screen before the Goals page, which works on today's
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
  const learned = createLearned({
    root, getSettings, fetchFn, setStatus,
    send: async (text) => { await enqueueRequest(text); loadRequests(); },
  });

  // Tapping a block's title opens its details; the gym and cardio loggers tick the block when they save.
  const sheet = createBlockSheet({
    dialog: document.getElementById('block-sheet'), getSettings, fetchFn, setStatus,
    setDone: (d, item) => markDone(d, item),
  });

  const ticksKey = (d) => `ingesture.ticks.${d}`;
  const loadTicks = (d) => readJson(ticksKey(d)) ?? {};
  const storeTicks = (d, t) => writeJson(ticksKey(d), Object.keys(t).length ? t : null);
  // Ended blocks unticked and not answered yet (later, or skipped?): { id: its end }. Kept on the
  // phone, so closing the app does not turn them back into done; a block planned anew is not asked about.
  const askingKey = (d) => `ingesture.asking.${d}`;
  const loadAsking = (d) => readJson(askingKey(d)) ?? {};
  function setAsking(id, end) {
    const asking = loadAsking(day);
    if (end === undefined) delete asking[id]; else asking[id] = end;
    writeJson(askingKey(day), Object.keys(asking).length ? asking : null);
  }
  // The evening line not saved yet: { energy, note } (note as typed; cleaned when written).
  const eveningKey = (d) => `ingesture.evening.${d}`;
  const loadEvening = (d) => readJson(eveningKey(d));
  const storeEvening = (d, e) => writeJson(eveningKey(d), e);
  const NO_EVENING = { energy: null, note: '' };
  const parsedOf = (d) => { const t = loaded.get(d); return t != null ? parseDay(t) : null; };
  const sameEvening = (pending, file) => pending.energy === (file ?? NO_EVENING).energy && cleanNote(pending.note) === (file ?? NO_EVENING).note;

  // ---------- drawing ----------

  function draw() {
    const date = new Date();
    const today = todayTallinn(date);
    const now = nowTallinn(date);
    const inWeek = mode === 'week';
    const inGoals = mode === 'goals';
    learned.draw({ mode, isToday: day === today });
    for (const b of el.views) b.setAttribute('aria-pressed', String(b.dataset.view === mode));
    el.nav.classList.toggle('no-arrows', inGoals);
    el.goalsView.hidden = !inGoals;
    // Goals are added with their own form; the request box and its answers belong to the plan.
    el.request.hidden = inGoals;
    el.foot.hidden = inGoals;
    el.reqBox.hidden = inGoals || !(reqOpen && requests.length);
    el.prev.setAttribute('aria-label', inWeek ? 'Previous week' : 'Previous day');
    el.next.setAttribute('aria-label', inWeek ? 'Next week' : 'Next day');
    el.weekDays.hidden = !inWeek;
    el.items.replaceChildren();
    el.goals.replaceChildren();
    el.moved.replaceChildren();
    el.unplaced.replaceChildren();
    if (inGoals) {
      el.label.textContent = 'Goals';
      for (const e of [el.weekFocus, el.empty, el.questions, el.more, el.evening, el.draft]) e.hidden = true;
      const t = loaded.get(day);
      drawGoals((t != null ? parseDay(t).items : []).filter((i) => i.section === 'goals'), loadTicks(day), today, now);
      el.goalsHeading.hidden = !el.goals.children.length;
      drawGoalList(today);
      return;
    }
    if (inWeek) {
      el.label.textContent = weekLabel(week);
      for (const e of [el.empty, el.questions, el.more, el.evening, el.draft]) e.hidden = true;
      drawWeek(today, now);
      return;
    }
    el.weekFocus.hidden = true;
    el.label.textContent = dayLabel(day, today);
    const draft = draftItems(day);
    el.draft.hidden = !draft;
    if (draft) {
      // A draft from the week plan: read only, nothing here can be ticked or saved.
      for (const item of draft) el.items.append(row(item, undefined, today, now, { draft: true }));
      for (const e of [el.empty, el.questions, el.more, el.evening]) e.hidden = true;
      return;
    }
    const text = loaded.get(day);
    const parsed = text != null ? parseDay(text) : null;
    const ticks = loadTicks(day);
    const blocks = (parsed?.items ?? []).filter((i) => i.section !== 'goals');
    for (const { item, event } of timeline(placed(day, blocks, ticks), parsed?.events ?? [])) {
      el.items.append(event ? eventRow(event) : row(item.block, ticks[item.block.id], today, now));
    }
    el.empty.hidden = text !== null; // undefined (not loaded yet) shows nothing
    drawMore(parsed, blocks, ticks, today, now);
    drawEvening(parsed, today, now);
  }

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

  // Under the day: a question that waits for his answer, then one closed line for what moved, what
  // was not placed, the last change and the notes.
  function drawMore(parsed, blocks, ticks, today, now) {
    const { questions, rest } = splitNotes(parsed?.notes ?? '', { past: day < today });
    const paragraphs = (lines) => lines.map((text) => { const p = document.createElement('p'); p.textContent = text; return p; });
    const waiting = document.createElement('h3');
    waiting.className = 'goals-heading';
    waiting.textContent = 'Needs your answer';
    el.questions.replaceChildren(waiting, ...paragraphs(questions));
    el.questions.hidden = !questions.length;

    const aside = (state) => blocks.filter((i) => markNow(day, i, ticks[i.id]) === state);
    const away = aside('moved');
    const unplaced = aside('unplaced');
    // Still in the day, at another time than it was planned for.
    const within = blocks.filter((i) => i.was && i.was !== i.start && !pendingMove(day, i) && ['open', 'done'].includes(markNow(day, i, ticks[i.id])));
    // Settled by the routine: nothing to tick or open here.
    const plainRow = (item, time, why) => {
      const li = document.createElement('li');
      li.className = 'item within';
      const what = part('what', '');
      if (time) what.append(part('time', time), ' ');
      what.append(part('title', splitItem(item).title));
      li.append(what, whyLine(why));
      return li;
    };
    const asideRow = (item) => {
      const why = [item.start && `Was ${item.start}`, whereText(item, today)].filter(Boolean).join(' · ');
      if (item.state === 'moved' && markNow(day, item, ticks[item.id]) === 'moved' && !pendingMove(day, item)) {
        const li = plainRow(item, '', why);
        li.dataset.id = item.id;
        return li;
      }
      const li = row(item, ticks[item.id], today, now);
      if (why) li.append(whyLine(why));
      return li;
    };
    el.moved.append(...within.map((item) => plainRow(item, splitItem(item).time, `From ${item.was}`)), ...away.map(asideRow));
    el.unplaced.append(...unplaced.map(asideRow));
    el.movedHeading.hidden = !el.moved.children.length;
    el.unplacedHeading.hidden = !unplaced.length;

    const receipt = drawReceipt(parsed?.receipt);
    el.notes.replaceChildren(...paragraphs(rest.split('\n').filter((l) => l.trim())));
    el.notes.hidden = !rest;
    el.notesHeading.hidden = !rest;
    const summary = summaryText({ moved: within.length + away.length, unplaced: unplaced.length, notes: !!rest, receipt });
    el.more.querySelector('summary').textContent = summary;
    el.more.hidden = !summary;
  }

  function whyLine(text) {
    const p = document.createElement('p');
    p.className = 'aside-why';
    p.textContent = text;
    return p;
  }

  // What else the last run changed; what it moved or left out is listed above it already.
  function drawReceipt(receipt) {
    const NAMES = { skipped: 'Skipped', new: 'New', changed: 'Changed', gone: 'Removed' };
    const lines = (receipt?.lines ?? []).filter((l) => NAMES[l.kind]).map((l) => `${NAMES[l.kind]}: ${l.text}`);
    if (!lines.length) { el.changes.replaceChildren(); return false; }
    if (receipt.stayed) lines.push(`${receipt.stayed} stayed`);
    const heading = document.createElement('h3');
    heading.className = 'goals-heading';
    const [date, time] = (receipt.at ?? '').split('T');
    heading.textContent = ['Last change', date && date !== day ? shortDay(date) : '', time ?? ''].filter(Boolean).join(' ');
    const list = document.createElement('ul');
    list.append(...lines.map((text) => { const li = document.createElement('li'); li.textContent = text; return li; }));
    el.changes.replaceChildren(heading, list);
    return true;
  }

  function part(className, text) {
    const s = document.createElement('span');
    s.className = className;
    s.textContent = text;
    return s;
  }

  // An event from his calendar: shown so the day is whole, with nothing to tick or open.
  function eventRow(event) {
    const li = document.createElement('li');
    li.className = 'item event';
    const what = part('what', '');
    what.append(part('time', event.allDay ? 'all day' : `${event.start}–${event.end}`), ' ', part('title', event.title));
    li.append(part('mark', ''), what, part('visually-hidden', 'calendar'));
    return li;
  }

  // 7 rows, Monday to Sunday: each day's file, or the plan's draft where there is none yet.
  function drawWeek(today, now) {
    const plan = planOf(week);
    el.weekFocus.textContent = plan?.focus ?? '';
    el.weekFocus.hidden = !plan?.focus;
    el.weekDays.replaceChildren(...weekDays(week).map((d) => {
      const text = loaded.get(d);
      const draft = draftItems(d);
      const source = draft ? 'plan' : text != null ? 'file' : 'none';
      const ticks = loadTicks(d);
      const parsed = !draft && text != null ? parseDay(text) : null;
      const items = draft?.map((block) => ({ block, start: block.start, end: block.end }))
        ?? placed(d, parsed?.items.filter((i) => i.section !== 'goals') ?? [], ticks);
      const entries = timeline(items, parsed?.events ?? []).map(({ item, event }) => ({
        item: item && { ...item.block, start: item.start, end: item.end, state: draft ? 'open' : markNow(d, item.block, ticks[item.block.id]) }, event,
      }));
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'week-day';
      btn.dataset.day = d;
      btn.dataset.source = source;
      btn.dataset.today = String(d === today);
      const [wd, date] = shortDay(d).split(' ');
      const head = document.createElement('span');
      head.className = 'week-date';
      const b = document.createElement('b');
      b.textContent = wd;
      const sp = document.createElement('span');
      sp.textContent = date;
      head.append(b, sp);
      if (source === 'plan') { const em = document.createElement('em'); em.textContent = 'draft'; head.append(em); }
      const list = document.createElement('ul');
      list.className = 'week-items';
      if (!entries.length) {
        const none = document.createElement('li');
        none.className = 'week-none';
        none.textContent = text === undefined && !draft && !plans.has(week) ? '' : 'Not planned';
        list.append(none);
      }
      for (const { item, event } of entries) {
        const state = event ? 'event' : source === 'plan' ? 'open' : effectiveState(item, d, today, now);
        const { title } = event ?? splitItem(item);
        const it = document.createElement('li');
        it.className = event ? 'week-item event' : 'week-item';
        it.dataset.state = state;
        const t = document.createElement('span');
        t.className = 'time';
        t.textContent = (event ?? item).start ?? '';
        const n = document.createElement('span');
        n.className = 'title';
        n.textContent = title;
        it.append(t, n);
        list.append(it);
      }
      btn.append(head, list);
      btn.setAttribute('aria-label', `${dayLabel(d, today)}${source === 'plan' ? ', draft' : ''}: ${entries.length ? entries.map(({ item, event }) => event?.title ?? splitItem(item).title).join(', ') : 'not planned'}`);
      btn.addEventListener('click', () => { mode = 'day'; load(d).then(savePending); });
      li.append(btn);
      return li;
    }));
  }

  // Today from 18:00, and yesterday (an entry made after midnight still counts for that day).
  function drawEvening(parsed, today, now) {
    const show = parsed != null && ((day === today && now >= '18:00') || day === addDays(today, -1));
    el.evening.hidden = !show;
    if (!show) return;
    el.eveningHeading.textContent = day === today ? 'How was today?' : 'How was yesterday?';
    const ev = loadEvening(day) ?? parsed.evening ?? NO_EVENING;
    for (const b of el.energy) b.setAttribute('aria-pressed', String(Number(b.dataset.energy) === ev.energy));
    if (document.activeElement !== el.eveningNote) el.eveningNote.value = ev.note;
  }

  // Like setTick: kept only while it differs from the file, and saved a moment after the last change.
  function changeEvening(ev, { redraw = true } = {}) {
    storeEvening(day, sameEvening(ev, parsedOf(day)?.evening) ? null : ev);
    if (redraw) draw();
    scheduleSave();
  }

  const currentEvening = () => loadEvening(day) ?? parsedOf(day)?.evening ?? NO_EVENING;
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
  function drawGoals(goals, ticks, today, now) {
    const groups = new Map();
    for (const item of goals) {
      const key = item.goal ?? `\u0000${item.id}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    for (const [name, list] of groups) {
      const headed = list.some((i) => splitItem(i).title.replace(/ · due .*$/, '') !== name);
      if (headed && !name.startsWith('\u0000')) {
        const h = document.createElement('li');
        h.className = 'goal-group';
        h.textContent = name;
        el.goals.append(h);
      }
      for (const item of list) {
        const li = row(item, ticks[item.id], today, now);
        li.classList.toggle('in-group', headed);
        el.goals.append(li);
      }
    }
  }

  function row(item, tick, today, now, { draft = false } = {}) {
    const reason = tick ? (tick.reason ?? '') : (item.reason ?? '');
    const isGoal = item.section === 'goals';
    const split = splitItem(item);
    const { title } = split;
    // Moved here and not rewritten by the routine yet: the new time is what the screen shows.
    const move = isGoal || draft ? undefined : pendingMove(day, item);
    const shown = move?.start ? { ...item, start: move.start, end: move.end } : item;
    const time = move?.start ? `${move.start}–${move.end}` : split.time;
    const state = effectiveState({ ...shown, state: draft ? item.state : markNow(day, item, tick) }, day, today, now);
    // A draft, a day that has not come yet, and what is planned on another day cannot be ticked here.
    const readOnly = draft || day > today || (state === 'moved' && !move);

    const li = document.createElement('li');
    li.className = 'item';
    li.dataset.id = item.id;
    li.dataset.unsaved = String(!!tick);
    if (move?.start) li.dataset.moved = 'true';

    const label = document.createElement('label');
    label.className = 'tick';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = state === 'done';
    box.setAttribute('aria-label', time ? `${time} ${title}` : title);
    // Unticking a block that has ended means it did not happen: later, or skipped? Nothing is saved
    // until he says. Before it ends, or on a goal (only a task), an untick just undoes the tick.
    const ended = !isGoal && effectiveState({ ...shown, state: 'open' }, day, today, now) === 'done';
    const isAsked = !readOnly && ended && state === 'done' && loadAsking(day)[item.id] === (shown.end ?? '');
    if (isAsked) box.checked = false;
    li.dataset.state = isAsked ? 'open' : state;
    const undone = isAside(item.state) ? item.state : 'open'; // what an undone tap goes back to
    box.addEventListener('change', () => {
      if (isAsked) { setAsking(item.id); draw(); }
      else if (box.checked) { setTick(item, 'done'); if (isAside(state)) refocus(); }
      else if (!ended || isAside(item.state)) setTick(item, undone);
      else { setAsking(item.id, shown.end ?? ''); draw(); rowOf(item.id)?.querySelector('.choice button')?.focus(); }
    });
    if (!readOnly) label.append(box);
    // A goal line is a task: the whole line ticks it. A block's time and title open its sheet.
    const text = isGoal ? label : document.createElement('button');
    if (time && !isAside(state)) { // not in the day: its old time is said with the reason
      const t = document.createElement('span');
      t.className = 'time';
      t.textContent = time;
      text.append(t, ' ');
    }
    const name = document.createElement('span');
    name.className = 'title';
    name.textContent = title;
    text.append(name);
    if (isGoal) { li.append(label); return li; }
    text.type = 'button';
    text.className = 'open';
    text.setAttribute('aria-label', `Open ${title}`);
    // Out of the not placed list he may skip several: he stays there instead of being asked why.
    const skipIt = () => { setTick(item, 'skipped'); if (isAside(state)) refocus(); else focusReason(item.id); };
    // What has ended, or is not in the day, asks what became of it; a skipped block was his choice.
    const unsettled = (ended && state === 'done') || isAside(state);
    const openSheet = ({ later = false } = {}) => sheet.open(shown, {
      day, today, now, draft, readOnly, parsed: parsedOf(day), state, reason, later,
      where: whereText(item, today),
      move: readOnly || state === 'skipped' || !shown.start ? undefined : moveChoice(item, shown, unsettled),
      choice: readOnly || !unsettled ? undefined : { onDid: () => { setTick(item, 'done'); refocus(isAside(state) ? undefined : item.id); }, onSkip: skipIt },
    });
    text.addEventListener('click', () => openSheet());
    li.append(label, text);
    if (readOnly) return li;

    const skip = document.createElement('button');
    skip.type = 'button';
    skip.className = 'skip';
    skip.textContent = 'Skip';
    skip.setAttribute('aria-pressed', String(state === 'skipped'));
    skip.setAttribute('aria-label', `Skip ${title}`);
    skip.addEventListener('click', () => {
      if (state === 'skipped') setTick(item, undone);
      else skipIt();
    });
    if (isAsked) {
      // In place of the row's own Skip, so there is one of each.
      const ask = document.createElement('div');
      ask.className = 'choice';
      ask.setAttribute('role', 'group');
      ask.setAttribute('aria-label', `${title} did not happen`);
      const button = (label, onClick) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'quiet-pill';
        b.textContent = label;
        b.addEventListener('click', onClick);
        return b;
      };
      if (shown.start) ask.append(button('Do it later', () => openSheet({ later: true })));
      ask.append(button('Skip', skipIt));
      li.append(ask);
      return li;
    }
    li.append(skip);

    if (state === 'skipped') {
      const why = document.createElement('input');
      why.className = 'reason';
      why.type = 'text';
      why.maxLength = 120;
      why.placeholder = 'Why? (optional)';
      why.setAttribute('aria-label', `Why ${title} was skipped (optional)`);
      why.value = reason;
      why.addEventListener('input', () => {
        setTick(item, 'skipped', why.value, { redraw: false });
        li.dataset.unsaved = String(!!loadTicks(day)[item.id]);
      });
      li.append(why);
    }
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
  function noteSkip(item, state, reason) {
    const date = new Date();
    const today = todayTallinn(date);
    if (day !== today || item.section === 'goals' || !item.start) return;
    const ahead = (pendingMove(day, item)?.end ?? item.end) > nowTallinn(date);
    const pending = loadChanges(today);
    const skipKey = `skip ${item.id}`;
    const backKey = `back ${item.id}`;
    const { title } = splitItem(item);
    if (state === 'skipped') {
      if (pending.items[backKey]) delete pending.items[backKey];
      else if (pending.items[skipKey] || (ahead && item.state !== 'skipped' && !(isAside(item.state) && !pendingMove(day, item)))) {
        pending.items[skipKey] = { type: 'skip', title, start: item.start, reason };
      } else return;
    } else if (pending.items[skipKey]) delete pending.items[skipKey];
    else if (state === 'open' && ahead && item.state === 'skipped') pending.items[backKey] = { type: 'back', title, start: item.start };
    else return;
    storeChanges(pending);
  }

  // What the sheet's form offers: today first, with the first time that still fits for a block that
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
      days: Array.from({ length: MOVE_DAYS }, (_, i) => addDays(today, i)).map((d) => ({ value: d, label: dayName(d, today) })),
      day: start ? today : addDays(today, 1),
      start: start ?? '',
      onMove: (to, at) => moveBlock(item, shown, to, at, unsettled),
      onMoved: () => refocus(item.id),
    };
  }

  function storeMove(id, move) {
    const moves = loadMoves(day);
    if (move) moves[id] = { ...move, rev: parsedOf(day)?.revision ?? 0 };
    else delete moves[id];
    writeJson(movesKey(day), Object.keys(moves).length ? moves : null);
  }

  // Every day numbers its blocks from e1, and the taps of two days can wait in one list.
  const moveKey = (id) => `move ${day} ${id}`;

  // The sheet's Move and Do it later: returns what is wrong, or nothing when the block has moved.
  function moveBlock(item, shown, to, at, unsettled) {
    const date = new Date();
    const today = todayTallinn(date);
    if (to < today) return 'That day has passed.';
    if (to === today && !at) return 'Choose a start time for today.';
    if (to === today && unsettled && at <= nowTallinn(date)) return 'That time has passed. Choose a later one.';
    const next = at ? shiftBlock(shown.start, shown.end, at) : null;
    if (at && !next) return 'That does not fit before midnight.';
    const pending = loadChanges(today);
    const key = moveKey(item.id);
    delete pending.items[`stay ${day} ${item.id}`];
    const title = splitItem(item).title;
    const change = pending.items[key];
    setAsking(item.id);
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
    const ticks = loadTicks(day);
    if (item.state === 'done') ticks[item.id] = { state: 'open' };
    else delete ticks[item.id];
    storeTicks(day, ticks);
    storeChanges(pending);
    draw();
    scheduleSave();
    const when = [to !== day && dayInText(to, today), at].filter(Boolean).join(' ');
    setStatus(`✓ ${title} moved to ${when}`, 'ok');
    return undefined;
  }

  // Ticked or skipped after all: the move to another day is off. Already sent, it is taken back.
  function dropLater(item) {
    const { to } = pendingMove(day, item) ?? {};
    if (!to) return;
    storeMove(item.id, null);
    const pending = loadChanges(todayTallinn(new Date()));
    if (pending.items[moveKey(item.id)]) delete pending.items[moveKey(item.id)];
    else pending.items[`stay ${day} ${item.id}`] = { type: 'stay', title: splitItem(item).title, day, start: item.start, to };
    storeChanges(pending);
  }

  // A logger saved a session: the block counts as done (shown at once when its day is on screen).
  function markDone(d, item) {
    if (d === day) { setTick(item, 'done'); return; }
    const ticks = loadTicks(d);
    ticks[item.id] = { state: 'done' };
    storeTicks(d, ticks);
    save(d);
  }

  function refreshDots() {
    const ticks = loadTicks(day);
    for (const li of root.querySelectorAll('li.item[data-id]')) li.dataset.unsaved = String(!!ticks[li.dataset.id]);
  }

  const rowOf = (id) => root.querySelector(`li[data-id="${CSS.escape(id)}"]`);

  function focusReason(id) {
    rowOf(id)?.querySelector('.reason')?.focus();
  }

  // Drawing again replaces the rows, so the focus is put back: on this block, or on the closed line
  // when the block is behind it (or he was working in that list).
  function refocus(id) {
    const li = id === undefined ? null : rowOf(id);
    const open = li && !li.closest('details:not([open])') ? li.querySelector('.open') : null;
    (open ?? el.more.querySelector('summary')).focus({ preventScroll: true });
  }

  // A change is kept only while it differs from the file, and saved a moment after the last tap.
  function setTick(item, state, reason, { redraw = true } = {}) {
    setAsking(item.id);
    dropLater(item);
    const ticks = loadTicks(day);
    const clean = state === 'skipped' ? (reason ?? ticks[item.id]?.reason ?? item.reason ?? '').replace(/\s+/g, ' ').trim() : '';
    const same = state === item.state && (state !== 'skipped' || clean === (item.reason ?? ''));
    if (same) delete ticks[item.id];
    else ticks[item.id] = state === 'skipped' && clean ? { state, reason: clean } : { state };
    storeTicks(day, ticks);
    noteSkip(item, state, clean);
    if (redraw) draw();
    scheduleSave();
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    const d = day;
    saveTimer = setTimeout(() => save(d), SAVE_DELAY_MS);
  }

  // ---------- loading ----------

  async function load(d) {
    if (d !== day) el.more.open = false;
    day = d;
    const token = ++loadToken;
    draw(); // a day seen before stays on screen while it reloads; a new one shows blank, not "empty"
    const s = getSettings();
    if (!s.token) { setStatus(COPY.noToken, 'error'); return; }
    const r = await getFile(fetchFn, { ...s, path: dayPath(d) });
    if (token !== loadToken) return;
    if (r.ok) {
      loaded.set(d, r.text);
      dropStaleTicks(d, r.text);
      if (statusIs(COPY.offline) || statusIs(COPY.noToken)) setStatus('');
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
    mode = 'week';
    week = w;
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
      if (r.ok) { loaded.set(d, r.text); dropStaleTicks(d, r.text); }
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
    if (mode !== 'goals') lastDay = day;
    mode = 'goals';
    await Promise.all([load(todayTallinn(new Date())), loadGoalNotes()]);
  }

  // Switching view cancels nothing; when it moves to another day, what waits is saved right away.
  function setView(name) {
    if (name === mode) return;
    const before = day;
    const from = (mode === 'goals' ? lastDay : day) ?? todayTallinn(new Date());
    let loading;
    learned.load();
    if (name === 'goals') loading = loadGoalsView();
    else if (name === 'week') loading = loadWeek(isoWeek(from));
    else { mode = 'day'; loading = load(from); }
    const moved = name === 'week' || day !== before;
    loading.then(() => (moved ? savePending() : null));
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

  function statusIs(text) {
    return root.querySelector('#schedule-status')?.textContent === text;
  }

  // ---------- saving ----------

  async function save(d = day) {
    if (saving) { saveAgain = true; return; }
    const ticks = loadTicks(d);
    const evening = loadEvening(d);
    if (!Object.keys(ticks).length && !evening) return;
    const s = getSettings();
    if (!s.token) { setStatus(COPY.noToken, 'error'); return; }
    // Titles for "no longer in it" come from the version the change was made against.
    const titles = new Map(parseDay(loaded.get(d) ?? '').items.map((i) => [i.id, i.text]));
    saving = true;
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
          if (d === day) {
            // While he is typing a reason, keep the row (and the cursor); only refresh the dots.
            if (document.activeElement?.closest?.('.reason') && root.contains(document.activeElement)) refreshDots();
            else draw();
          }
          return;
        }
        if (put.kind !== 'conflict') { reportSaveError(put); return; }
      }
      setStatus(COPY.raced, 'error');
    } finally {
      saving = false;
      if (saveAgain) { saveAgain = false; scheduleSave(); }
    }
  }

  function reportSaveError(r) {
    if (r.kind === 'network') setStatus(COPY.offline);
    else if (r.kind === 'auth') setStatus(COPY.auth, 'error');
    else if (r.kind === 'missing') setStatus('This day has no schedule file to save into.', 'error');
    else setStatus(`Could not save (HTTP ${r.status}). Your changes are kept on this phone.`, 'error');
  }

  // Every day with changes still on this phone (offline, or the app closed before they saved).
  async function savePending() {
    const days = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const m = localStorage.key(i)?.match(/^ingesture\.(?:ticks|evening)\.(\d{4}-\d{2}-\d{2})$/);
        if (m && !days.includes(m[1])) days.push(m[1]);
      }
    } catch { return; }
    for (const d of days.sort()) await save(d);
    await sheet.savePending();
  }

  // ---------- request status ----------

  let reqLoading = false;
  let reqAgain = false;   // asked to load while a load was running (e.g. right after a send)
  let reqWaiting = false; // the list on screen has a waiting request: keep checking
  let reqTimer = null;
  let requests = [];      // the list as last loaded
  const waitingSince = new Map(); // stem → when it was first seen waiting
  let reqOpen = false;    // the list starts closed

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
      drawRequests(list);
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
    // While he is typing a skip reason the rows stay, and with them the keyboard.
    if (document.activeElement?.closest?.('.reason') && root.contains(document.activeElement)) return;
    if (mode === 'week') loadWeek(week);
    else if (mode === 'goals') loadGoalsView();
    else if (day) load(day);
  }

  // The quick checks read only the requests; the rest is read again once one is handled.
  function pollRequests() {
    if (document.visibilityState === 'visible' && !root.hidden) loadRequests();
  }

  function refreshRequests() {
    if (document.visibilityState === 'visible' && !root.hidden) { loadRequests(); learned.load(); }
  }

  function drawRequests(list) {
    el.reqList.replaceChildren(...list.map((r) => {
      const li = document.createElement('li');
      li.dataset.state = r.state;
      const text = document.createElement('span');
      text.className = 'req-text';
      text.textContent = r.text;
      const when = document.createElement('span');
      when.className = 'req-when';
      when.textContent = r.state === 'waiting' ? 'waiting' : r.day ? `${shortDay(r.day)} · rev ${r.rev}` : 'handled';
      li.append(text, when);
      if (r.state === 'handled' && r.changed) {
        const changed = document.createElement('span');
        changed.className = 'req-changed';
        changed.textContent = r.changed;
        li.append(changed);
      }
      return li;
    }));
    requests = list;
    drawRequestsButton();
  }

  // Opening the list is what marks its answers as seen.
  function drawRequestsButton() {
    const open = reqOpen && requests.length > 0;
    let seen = readJson(SEEN_KEY);
    if (!Array.isArray(seen) || open) {
      seen = requests.filter((r) => r.state === 'handled').map((r) => r.stem);
      writeJson(SEEN_KEY, seen);
    }
    el.reqToggle.textContent = requestSummary(requests, seen).label;
    el.reqToggle.hidden = !requests.length;
    el.reqToggle.setAttribute('aria-expanded', String(open));
    el.reqBox.hidden = !open || mode === 'goals';
  }

  el.reqToggle.addEventListener('click', () => { reqOpen = !reqOpen; drawRequestsButton(); });

  // The app stays open for days: coming back to it refreshes the list.
  document.addEventListener('visibilitychange', refreshRequests);
  // Putting the app away may stop its timers, so what is waiting goes out now.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') sendChanges(); });
  scheduleChanges();

  // ---------- request box ----------

  const updateSend = () => { el.send.disabled = !el.text.value.trim(); };

  async function send() {
    const text = el.text.value.trim();
    if (!text) return;
    el.text.value = '';
    updateSend();
    try {
      await enqueueRequest(text);
      loadRequests();
    } catch (err) {
      el.text.value = text;
      updateSend();
      setStatus(`Could not save the request: ${err.message}`, 'error');
    }
  }

  // A new goal is a request like any other: the schedule routine writes the goal note.
  let addingGoal = false;
  el.goalForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = el.goalName.value.trim();
    if (!name) { el.goalName.focus(); return; }
    if (addingGoal) return;
    addingGoal = true;
    try {
      await enqueueRequest(goalRequest({ name, deadline: el.goalDeadline.value, priority: el.goalPriority.value }));
      el.goalForm.reset();
      el.addGoal.open = false;
      loadRequests();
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
      await enqueueRequest('re-plan from my calendar');
      loadRequests();
    } catch (err) {
      setStatus(`Could not save the request: ${err.message}`, 'error');
    } finally {
      el.replan.disabled = false;
    }
  });

  el.text.addEventListener('input', updateSend);
  el.send.addEventListener('click', send);
  // Changing day cancels the pending save timer, so whatever is still waiting is saved now.
  // In the week view the arrows move by a week.
  el.prev.addEventListener('click', () => (mode === 'week' ? loadWeek(isoWeek(addDays(weekDays(week)[0], -7))) : load(addDays(day, -1))).then(savePending));
  el.next.addEventListener('click', () => (mode === 'week' ? loadWeek(isoWeek(addDays(weekDays(week)[0], 7))) : load(addDays(day, 1))).then(savePending));
  for (const b of el.views) b.addEventListener('click', () => setView(b.dataset.view));

  return {
    async show(d) {
      loadRequests();
      learned.load();
      if (mode === 'week' && !d) await loadWeek(week);
      else if (mode === 'goals' && !d) await loadGoalsView();
      else { mode = 'day'; await load(d ?? day ?? todayTallinn(new Date())); }
      await savePending();
    },
    hide() {},
    savePending,
  };
}
