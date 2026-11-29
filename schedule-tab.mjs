// The tab bar and the Schedule tab: the day's schedule file from the vault repo,
// a free-text/dictated request box, and the evening checklist.
// Ticks stay in localStorage (ingesture.ticks.<day>) until GitHub confirms the save.

import { getFile, putFile } from './lib/github.mjs';
import { utf8ToBase64 } from './lib/capture.mjs';
import { parseDay, applyTicks, todayTallinn, addDays, dayPath } from './lib/schedule.mjs';

const TAB_KEY = 'ingesture.tab';
const TABS = ['ingest', 'schedule'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const COPY = {
  empty: 'No schedule yet — it is made at 06:30.',
  sent: '✓ sent — the schedule updates in a few minutes',
  saved: '✓ saved',
  offline: 'Offline — your ticks are kept on this phone. Try again later.',
  changed: 'Saved. The schedule changed meanwhile; these were no longer in it: ',
  auth: 'Token rejected – open Settings',
  noToken: 'Add your GitHub token in Settings to see the schedule.',
  nothing: 'Tick what got done first.',
  raced: 'The schedule changed while saving. Your ticks are kept on this phone — try again.',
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

/** `Today · Sat 28.11`, `Tomorrow · Sun 29.11`, otherwise `Fri 27.11`. */
export function dayLabel(day, today) {
  const [y, m, d] = day.split('-').map(Number);
  const date = `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay()]} ${d}.${m}`;
  if (day === today) return `Today · ${date}`;
  if (day === addDays(today, 1)) return `Tomorrow · ${date}`;
  return date;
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
  if (dx < 0 && current === 'ingest') return 'schedule';
  if (dx > 0 && current === 'schedule') return 'ingest';
  return null;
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

/**
 * @returns {{ show(day?: string): Promise<void>, startMic(): void, hide(): void, focusSave(): void }}
 * attachDictation({ button, field, onInput }) → { start(), stop(), detach() } comes from app.js.
 */
export function createScheduleTab({ root, getSettings, fetchFn, enqueueRequest, setStatus, attachDictation }) {
  const q = (sel) => root.querySelector(sel);
  const el = {
    prev: q('#day-prev'), next: q('#day-next'), label: q('#day-label'),
    empty: q('#day-empty'), items: q('#schedule-items'), goals: q('#goal-items'),
    goalsHeading: q('#goals-heading'), notes: q('#day-notes'),
    text: q('#schedule-text'), mic: q('#schedule-mic'), send: q('#schedule-send'),
    save: q('#save-ticks'), unsaved: q('#unsaved'),
  };

  let day = null;        // the day on screen
  let loadToken = 0;     // only the newest load may draw
  let saving = false;
  let usedMic = false;
  // day → file text last seen (kept on screen when offline); null = no file; absent = not known yet.
  const loaded = new Map();

  const ticksKey = (d) => `ingesture.ticks.${d}`;
  const loadTicks = (d) => readJson(ticksKey(d)) ?? {};
  const storeTicks = (d, t) => writeJson(ticksKey(d), Object.keys(t).length ? t : null);

  // ---------- drawing ----------

  function draw() {
    const today = todayTallinn(new Date());
    el.label.textContent = dayLabel(day, today);
    const text = loaded.get(day);
    const parsed = text != null ? parseDay(text) : null;
    const ticks = loadTicks(day);
    el.items.replaceChildren();
    el.goals.replaceChildren();
    for (const item of parsed?.items ?? []) {
      (item.section === 'goals' ? el.goals : el.items).append(row(item, ticks[item.id]));
    }
    el.empty.hidden = text !== null; // undefined (not loaded yet) shows nothing
    el.goalsHeading.hidden = !el.goals.children.length;
    el.notes.textContent = parsed?.notes ?? '';
    el.notes.hidden = !parsed?.notes;
    showUnsaved();
  }

  function row(item, tick) {
    const state = tick?.state ?? item.state;
    const reason = tick ? (tick.reason ?? '') : (item.reason ?? '');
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
    box.addEventListener('change', () => setTick(item, box.checked ? 'done' : 'open'));
    label.append(box);
    if (time) {
      const t = document.createElement('span');
      t.className = 'time';
      t.textContent = time;
      label.append(t, ' ');
    }
    const name = document.createElement('span');
    name.className = 'title';
    name.textContent = title;
    label.append(name);

    const skip = document.createElement('button');
    skip.type = 'button';
    skip.className = 'skip';
    skip.textContent = 'Skip';
    skip.setAttribute('aria-pressed', String(state === 'skipped'));
    skip.setAttribute('aria-label', `Skip ${title}`);
    skip.addEventListener('click', () => {
      setTick(item, state === 'skipped' ? 'open' : 'skipped');
      if (state !== 'skipped') root.querySelector(`li[data-id="${CSS.escape(item.id)}"] .reason`)?.focus();
    });

    li.append(label, skip);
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

  function showUnsaved() {
    const n = Object.keys(loadTicks(day)).length;
    el.unsaved.hidden = n === 0;
    el.unsaved.textContent = n ? `${n} unsaved` : '';
    el.save.classList.toggle('pending', n > 0);
  }

  // A tick is kept only while it differs from the file.
  function setTick(item, state, reason, { redraw = true } = {}) {
    const ticks = loadTicks(day);
    const clean = state === 'skipped' ? (reason ?? ticks[item.id]?.reason ?? item.reason ?? '').replace(/\s+/g, ' ').trim() : '';
    const same = state === item.state && (state !== 'skipped' || clean === (item.reason ?? ''));
    if (same) delete ticks[item.id];
    else ticks[item.id] = state === 'skipped' && clean ? { state, reason: clean } : { state };
    storeTicks(day, ticks);
    if (redraw) draw(); else showUnsaved();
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
    draw();
  }

  // Ticks that now match the file (e.g. saved from another phone) are not "unsaved" any more.
  function dropStaleTicks(d, text) {
    const ticks = loadTicks(d);
    const byId = new Map(parseDay(text).items.map((i) => [i.id, i]));
    for (const [id, t] of Object.entries(ticks)) {
      const item = byId.get(id);
      if (item && item.state === t.state && (t.state !== 'skipped' || (t.reason ?? '') === (item.reason ?? ''))) delete ticks[id];
    }
    storeTicks(d, ticks);
  }

  function statusIs(text) {
    return root.querySelector('#schedule-status')?.textContent === text;
  }

  // ---------- saving ----------

  async function save() {
    if (saving) return;
    const d = day;
    const ticks = loadTicks(d);
    if (!Object.keys(ticks).length) { setStatus(COPY.nothing); return; }
    const s = getSettings();
    if (!s.token) { setStatus(COPY.noToken, 'error'); return; }
    // Titles for "no longer in it" come from the version the user ticked against.
    const titles = new Map(parseDay(loaded.get(d) ?? '').items.map((i) => [i.id, i.text]));
    saving = true;
    el.save.disabled = true;
    setStatus('Saving…');
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const got = await getFile(fetchFn, { ...s, path: dayPath(d) });
        if (!got.ok) { reportSaveError(got); return; }
        const { text, missing } = applyTicks(got.text, ticks);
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
          loaded.set(d, text);
          if (missing.length) setStatus(COPY.changed + missing.map((id) => titles.get(id) ?? id).join(', '));
          else setStatus(COPY.saved, 'ok');
          if (d === day) draw();
          return;
        }
        if (put.kind !== 'conflict') { reportSaveError(put); return; }
      }
      setStatus(COPY.raced, 'error');
    } finally {
      saving = false;
      el.save.disabled = false;
    }
  }

  function reportSaveError(r) {
    if (r.kind === 'network') setStatus(COPY.offline);
    else if (r.kind === 'auth') setStatus(COPY.auth, 'error');
    else if (r.kind === 'missing') setStatus('This day has no schedule file to save into.', 'error');
    else setStatus(`Could not save (HTTP ${r.status}). Your ticks are kept on this phone.`, 'error');
  }

  // ---------- request box ----------

  const updateSend = () => { el.send.disabled = !el.text.value.trim(); };
  const dictation = attachDictation({
    button: el.mic,
    field: el.text,
    onInput: () => { usedMic = true; updateSend(); },
  });

  async function send() {
    const text = el.text.value.trim();
    if (!text) return;
    dictation.detach(); // late words must not refill the cleared box
    const mic = usedMic;
    el.text.value = '';
    usedMic = false;
    updateSend();
    try {
      await enqueueRequest(text, mic);
    } catch (err) {
      el.text.value = text;
      updateSend();
      setStatus(`Could not save the request: ${err.message}`, 'error');
    }
  }

  el.text.addEventListener('input', updateSend);
  el.send.addEventListener('click', send);
  el.save.addEventListener('click', save);
  el.prev.addEventListener('click', () => load(addDays(day, -1)));
  el.next.addEventListener('click', () => load(addDays(day, 1)));

  return {
    show: (d) => load(d ?? day ?? todayTallinn(new Date())),
    hide: () => dictation.stop(),
    startMic: () => dictation.start(),
    focusSave() {
      el.save.scrollIntoView({ block: 'nearest' });
      el.save.focus();
    },
  };
}
