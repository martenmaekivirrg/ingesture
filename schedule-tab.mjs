// The tab bar and the Schedule tab: the day's schedule file from the vault repo,
// a free-text request box, and done-by-default ticks (a block that has ended counts as done).
// Changes stay in localStorage (ingesture.ticks.<day>) until GitHub confirms the save.

import { getFile, putFile, listDir } from './lib/github.mjs';
import { utf8ToBase64 } from './lib/capture.mjs';
import { parseDay, applyTicks, todayTallinn, addDays, dayPath, effectiveState, setEvening, cleanNote } from './lib/schedule.mjs';
import { STEM_RE, parseLog, requestBody, recentRequests } from './lib/requests.mjs';
import { isoWeek, weekDays, weekPlanPath, parseWeekPlan, daySource } from './lib/week.mjs';
import { createBlockSheet } from './block-sheet.mjs';

const TAB_KEY = 'ingesture.tab';
const TABS = ['ingest', 'schedule', 'ask'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const COPY = {
  empty: 'No schedule yet — it is made at 06:30.',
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
    start = e.pointerType === 'touch' && e.isPrimary && !e.target.closest?.('textarea, input, [contenteditable]')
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
const REQUESTS_REFRESH_MS = 60000; // only while a request is waiting: the routine runs within minutes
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
  const q = (sel) => root.querySelector(sel);
  const el = {
    prev: q('#day-prev'), next: q('#day-next'), label: q('#day-label'),
    empty: q('#day-empty'), items: q('#schedule-items'), goals: q('#goal-items'),
    goalsHeading: q('#goals-heading'), notes: q('#day-notes'),
    text: q('#schedule-text'), send: q('#schedule-send'),
    reqBox: q('#request-status'), reqList: q('#request-list'),
    evening: q('#evening'), eveningHeading: q('#evening-heading'), eveningNote: q('#evening-note'),
    energy: [...root.querySelectorAll('.energy[data-energy]')],
    toggle: q('#view-toggle'), weekFocus: q('#week-focus'), weekDays: q('#week-days'), draft: q('#day-draft'),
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
  let mode = 'day';      // 'day' or 'week'
  let week = null;       // the week on screen in week mode
  const planOf = (w) => { const t = plans.get(w); return t != null ? parseWeekPlan(t) : null; };
  // The blocks of a draft day (from the week plan), or null when the day comes from its file.
  function draftItems(d, today) {
    const plan = planOf(isoWeek(d));
    const src = daySource({ day: d, today, hasFile: loaded.get(d) != null, hasPlan: !!plan?.days[d] });
    return src === 'plan' ? plan.days[d].map((it, i) => ({ ...it, id: `p${i + 1}`, state: 'open', section: 'schedule' })) : null;
  }

  // Tapping a block's title opens its details; the gym and cardio loggers tick the block when they save.
  const sheet = createBlockSheet({
    dialog: document.getElementById('block-sheet'), getSettings, fetchFn, setStatus,
    setDone: (d, item) => markDone(d, item),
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

  // ---------- drawing ----------

  function draw() {
    const date = new Date();
    const today = todayTallinn(date);
    const now = nowTallinn(date);
    const inWeek = mode === 'week';
    el.toggle.textContent = inWeek ? 'Day' : 'Week';
    el.toggle.setAttribute('aria-pressed', String(inWeek));
    el.prev.setAttribute('aria-label', inWeek ? 'Previous week' : 'Previous day');
    el.next.setAttribute('aria-label', inWeek ? 'Next week' : 'Next day');
    el.weekDays.hidden = !inWeek;
    el.items.replaceChildren();
    el.goals.replaceChildren();
    if (inWeek) {
      el.label.textContent = weekLabel(week);
      for (const e of [el.empty, el.goalsHeading, el.notes, el.evening, el.draft]) e.hidden = true;
      drawWeek(today, now);
      return;
    }
    el.weekFocus.hidden = true;
    el.label.textContent = dayLabel(day, today);
    const draft = draftItems(day, today);
    el.draft.hidden = !draft;
    if (draft) {
      // A draft from the week plan: read only, nothing here can be ticked or saved.
      for (const item of draft) el.items.append(row(item, undefined, today, now, { draft: true }));
      for (const e of [el.empty, el.goalsHeading, el.notes, el.evening]) e.hidden = true;
      return;
    }
    const text = loaded.get(day);
    const parsed = text != null ? parseDay(text) : null;
    const ticks = loadTicks(day);
    const items = parsed?.items ?? [];
    for (const item of items.filter((i) => i.section !== 'goals')) {
      el.items.append(row(item, ticks[item.id], today, now));
    }
    drawGoals(items.filter((i) => i.section === 'goals'), ticks, today, now);
    el.empty.hidden = text !== null; // undefined (not loaded yet) shows nothing
    el.goalsHeading.hidden = !el.goals.children.length;
    el.notes.textContent = parsed?.notes ?? '';
    el.notes.hidden = !parsed?.notes;
    drawEvening(parsed, today, now);
  }

  // 7 rows, Monday to Sunday: the day file for today and earlier, the plan for later days.
  function drawWeek(today, now) {
    const plan = planOf(week);
    el.weekFocus.textContent = plan?.focus ?? '';
    el.weekFocus.hidden = !plan?.focus;
    el.weekDays.replaceChildren(...weekDays(week).map((d) => {
      const text = loaded.get(d);
      const draft = draftItems(d, today);
      const source = draft ? 'plan' : text != null ? 'file' : 'none';
      const ticks = loadTicks(d);
      const items = draft ?? (text != null ? parseDay(text).items.filter((i) => i.section !== 'goals') : []);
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
      if (!items.length) {
        const none = document.createElement('li');
        none.className = 'week-none';
        none.textContent = text === undefined && !draft && !plans.has(week) ? '' : 'Not planned';
        list.append(none);
      }
      for (const item of items) {
        const state = source === 'plan' ? 'open' : effectiveState({ ...item, state: ticks[item.id]?.state ?? item.state }, d, today, now);
        const { title } = splitItem(item);
        const it = document.createElement('li');
        it.className = 'week-item';
        it.dataset.state = state;
        const t = document.createElement('span');
        t.className = 'time';
        t.textContent = item.start ?? '';
        const n = document.createElement('span');
        n.className = 'title';
        n.textContent = title;
        it.append(t, n);
        list.append(it);
      }
      btn.append(head, list);
      btn.setAttribute('aria-label', `${dayLabel(d, today)}${source === 'plan' ? ', draft' : ''}: ${items.length ? items.map((i) => splitItem(i).title).join(', ') : 'not planned'}`);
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
    const fileState = tick?.state ?? item.state;
    const state = effectiveState({ ...item, state: fileState }, day, today, now);
    const reason = tick ? (tick.reason ?? '') : (item.reason ?? '');
    const isGoal = item.section === 'goals';
    const { time, title } = splitItem(item);

    const li = document.createElement('li');
    li.className = 'item';
    li.dataset.id = item.id;
    li.dataset.state = state;
    li.dataset.unsaved = String(!!tick);

    const label = document.createElement('label');
    label.className = 'tick';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = state === 'done';
    box.setAttribute('aria-label', time ? `${time} ${title}` : title);
    // Unticking a block that has ended means "I skipped it". Before it ends, or on a goal
    // (only a task), an untick just undoes the tick.
    const ended = !isGoal && effectiveState({ ...item, state: 'open' }, day, today, now) === 'done';
    box.addEventListener('change', () => {
      if (box.checked) setTick(item, 'done');
      else if (!ended) setTick(item, 'open');
      else { setTick(item, 'skipped'); focusReason(item.id); }
    });
    if (!draft) label.append(box);
    // A goal line is a task: the whole line ticks it. A block's time and title open its sheet.
    const text = isGoal ? label : document.createElement('button');
    if (time) {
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
    text.addEventListener('click', () => sheet.open(item, {
      day, today, now, draft, readOnly: draft || day > today, parsed: parsedOf(day), state, reason,
    }));
    li.append(label, text);
    if (draft) return li;

    const skip = document.createElement('button');
    skip.type = 'button';
    skip.className = 'skip';
    skip.textContent = 'Skip';
    skip.setAttribute('aria-pressed', String(state === 'skipped'));
    skip.setAttribute('aria-label', `Skip ${title}`);
    skip.addEventListener('click', () => {
      if (state === 'skipped') { setTick(item, 'open'); return; }
      setTick(item, 'skipped');
      focusReason(item.id);
    });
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

  function focusReason(id) {
    root.querySelector(`li[data-id="${CSS.escape(id)}"] .reason`)?.focus();
  }

  // A change is kept only while it differs from the file, and saved a moment after the last tap.
  function setTick(item, state, reason, { redraw = true } = {}) {
    const ticks = loadTicks(day);
    const clean = state === 'skipped' ? (reason ?? ticks[item.id]?.reason ?? item.reason ?? '').replace(/\s+/g, ' ').trim() : '';
    const same = state === item.state && (state !== 'skipped' || clean === (item.reason ?? ''));
    if (same) delete ticks[item.id];
    else ticks[item.id] = state === 'skipped' && clean ? { state, reason: clean } : { state };
    storeTicks(day, ticks);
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
    if (d > todayTallinn(new Date()) || loaded.get(d) === null) await loadPlan(isoWeek(d));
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

  // The plan and the day files the week needs, in parallel. Days seen before stay while it reloads.
  async function loadWeek(w) {
    mode = 'week';
    week = w;
    const token = ++loadToken;
    draw();
    const s = getSettings();
    if (!s.token) { setStatus(COPY.noToken, 'error'); return; }
    const today = todayTallinn(new Date());
    const files = weekDays(w).filter((d) => d <= today || !planOf(w)?.days[d]);
    const [, ...results] = await Promise.all([
      loadPlan(w),
      ...files.map((d) => getFile(fetchFn, { ...s, path: dayPath(d) }).then((r) => [d, r])),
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
      reqWaiting = list.some((r) => r.state === 'waiting');
    } finally {
      reqLoading = false;
      // A failed check keeps the last list, so it keeps checking while that list has a waiting request.
      if (reqAgain) { reqAgain = false; loadRequests(); }
      else if (reqWaiting) reqTimer = setTimeout(refreshRequests, REQUESTS_REFRESH_MS);
    }
  }

  function refreshRequests() {
    if (document.visibilityState === 'visible' && !root.hidden) loadRequests();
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
    el.reqBox.hidden = !list.length;
  }

  // The app stays open for days: coming back to it refreshes the list.
  document.addEventListener('visibilitychange', refreshRequests);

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

  el.text.addEventListener('input', updateSend);
  el.send.addEventListener('click', send);
  // Changing day cancels the pending save timer, so whatever is still waiting is saved now.
  // In the week view the arrows move by a week.
  el.prev.addEventListener('click', () => (mode === 'week' ? loadWeek(isoWeek(addDays(weekDays(week)[0], -7))) : load(addDays(day, -1))).then(savePending));
  el.next.addEventListener('click', () => (mode === 'week' ? loadWeek(isoWeek(addDays(weekDays(week)[0], 7))) : load(addDays(day, 1))).then(savePending));
  el.toggle.addEventListener('click', () => {
    if (mode === 'week') { mode = 'day'; load(day).then(savePending); }
    else loadWeek(isoWeek(day)).then(savePending);
  });

  return {
    async show(d) {
      loadRequests();
      if (mode === 'week' && !d) await loadWeek(week);
      else { mode = 'day'; await load(d ?? day ?? todayTallinn(new Date())); }
      await savePending();
    },
    hide() {},
    savePending,
  };
}
