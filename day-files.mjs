// The vault's day files and week plans as last read, and what he changed in them on this phone: the
// ticks (ingesture.ticks.<day>) and the evening line (ingesture.evening.<day>), kept until GitHub
// confirms the save. Also the small helpers for all who read a day: its names, its items, the clock.

import { getFile, putFile } from './lib/github.mjs';
import { utf8ToBase64 } from './lib/capture.mjs';
import { parseDay, applyTicks, addDays, dayPath, setEvening, cleanNote, todayTallinn } from './lib/schedule.mjs';
import { isoWeek, weekDays, weekPlanPath, parseWeekPlan } from './lib/week.mjs';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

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

export function readJson(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}

export function writeJson(key, value) {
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

/** `2026-12-23` → `Wed 23.12`, and `Wed 23.12.2026` in another year. */
export const dateIn = (d, today) => `${shortDay(d)}${d.slice(0, 4) === today.slice(0, 4) ? '' : `.${d.slice(0, 4)}`}`;

/** The same, or `Today` / `Tomorrow`. */
export function dayName(d, today) {
  if (d === today) return 'Today';
  return d === addDays(today, 1) ? 'Tomorrow' : dateIn(d, today);
}

export const dayInText = (d, today) => dayName(d, today).replace(/^To(?=day|morrow)/, 'to');

// "17:00–18:00 Essay writing" → time + title; "due 2026-12-05" reads as "due 5.12".
export function splitItem(item) {
  let title = item.text;
  let time = '';
  if (item.start) {
    time = `${item.start}–${item.end}`;
    title = title.replace(/^\d{2}:\d{2}\s*[–-]\s*\d{2}:\d{2}\s*/, '');
  }
  title = title.replace(/\bdue (\d{4})-(\d{2})-(\d{2})\b/, (_, _y, mo, d) => `due ${+d}.${+mo}`);
  return { time, title };
}

// What is not in the day any more, and what he did not skip either (lib/schedule.mjs).
export const isAside = (state) => state === 'moved' || state === 'unplaced';

/** HH:MM now in Europe/Tallinn. */
export function nowTallinn(date) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Tallinn', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
}

const SAVE_DELAY_MS = 1200; // a quick second tap or a typed reason is saved with the first

/**
 * @param {{ getSettings(): object, fetchFn: Function, setStatus: Function, onChange(): void }} deps
 *   onChange runs when a save has put a new version of a day in place.
 *   load() and loadWeek() resolve true when the newest call has finished, also when the read failed: true
 *   does not mean that the file is fresh. A call overtaken by another one, or without a token, resolves false.
 */
export function createDayFiles({ getSettings, fetchFn, setStatus, onChange }) {
  let loadToken = 0;     // only the newest load may draw
  let saving = null;     // the day being saved, and which of its marks: { d, ids }
  let saves = 0;         // how many saves have ended: a day read before one of them is out of date
  const due = new Set(); // the days with a change to save, a moment after the last tap
  let saveTimer = null;
  // day → file text last seen (kept on screen when offline); null = no file; absent = not known yet.
  const loaded = new Map();
  // week → week plan text; null = no plan file; absent = not known yet.
  const plans = new Map();

  const ticksKey = (d) => `ingesture.ticks.${d}`;
  const loadTicks = (d) => readJson(ticksKey(d)) ?? {};
  const storeTicks = (d, t) => writeJson(ticksKey(d), Object.keys(t).length ? t : null);
  // The evening line not saved yet: { energy, note } (note as typed; cleaned when written).
  const eveningKey = (d) => `ingesture.evening.${d}`;
  const pendingEvening = (d) => readJson(eveningKey(d));
  const writeEvening = (d, e) => writeJson(eveningKey(d), e);
  const NO_EVENING = { energy: null, note: '' };
  const parsedOf = (d) => { const t = loaded.get(d); return t != null ? parseDay(t) : null; };
  const sameEvening = (pending, file) => pending.energy === (file ?? NO_EVENING).energy && cleanNote(pending.note) === (file ?? NO_EVENING).note;
  const planOf = (w) => { const t = plans.get(w); return t != null ? parseWeekPlan(t) : null; };

  // ---------- his marks ----------

  // A mark is kept only while it differs from the file. While one for the same block is being saved
  // nobody knows yet what the file will say, so then it is always kept: the next save writes it, or
  // finds it there. 'left': he leaves out a block that has no place.
  function storeTick(d, item, state, reason, held) {
    const ticks = loadTicks(d);
    const same = (state === item.state && (state !== 'skipped' || (reason ?? '') === (item.reason ?? '')))
      || (isAside(state) && item.state === 'open'); // the file is about to say so itself
    if (same && !(saving?.d === d && saving.ids.includes(item.id))) delete ticks[item.id];
    else {
      const mark = { state: isAside(state) ? 'open' : state }; // the planner's own mark is not the app's to write
      if (state === 'skipped' && reason) mark.reason = reason;
      if (held) mark.held = held;
      ticks[item.id] = mark;
    }
    storeTicks(d, ticks);
  }

  /** The evening line that counts now: the one not saved yet, or the file's. */
  const evening = (d) => pendingEvening(d) ?? parsedOf(d)?.evening ?? NO_EVENING;

  // Like storeTick: kept only while it differs from the file.
  const storeEvening = (d, e) => writeEvening(d, sameEvening(e, parsedOf(d)?.evening) ? null : e);

  function scheduleSave(d) {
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

  /** Reads one day, and its week's plan when it has no file. */
  async function load(d) {
    const token = ++loadToken;
    const at = saves;
    const s = getSettings();
    if (!s.token) { setStatus(COPY.noToken, 'error'); return false; }
    const r = await getFile(fetchFn, { ...s, path: dayPath(d) });
    if (token !== loadToken) return false;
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
    if (token !== loadToken) return false;
    if (loaded.get(d) === null) await loadPlan(isoWeek(d));
    if (token !== loadToken) return false;
    return true;
  }

  // The plan and the week's day files, in parallel. Days seen before stay while it reloads.
  async function loadWeek(w) {
    const at = saves;
    const token = ++loadToken;
    const s = getSettings();
    if (!s.token) { setStatus(COPY.noToken, 'error'); return false; }
    const [, ...results] = await Promise.all([
      loadPlan(w),
      ...weekDays(w).map((d) => getFile(fetchFn, { ...s, path: dayPath(d) }).then((r) => [d, r])),
    ]);
    if (token !== loadToken) return false;
    for (const [d, r] of results) {
      if (r.ok) takeDay(d, r.text, at);
      else if (r.kind === 'missing') loaded.set(d, null);
      else if (r.kind === 'auth') setStatus(COPY.auth, 'error');
      else if (r.kind === 'network') setStatus(COPY.offline);
    }
    return true;
  }

  /**
   * Reads days that are only seen from far away, without a word when that fails, and without touching what
   * load() is reading. A day that is known already stays as it is, unless `again`. Gives whether something came.
   */
  async function look(days, { again = false } = {}) {
    const s = getSettings();
    if (!s.token) return false;
    const found = await Promise.all(days.map(async (d) => {
      const at = saves;
      const r = await getFile(fetchFn, { ...s, path: dayPath(d) });
      if ((loaded.has(d) && !again) || (!r.ok && r.kind !== 'missing')) return false;
      if (r.ok) takeDay(d, r.text, at); else loaded.set(d, null);
      return true;
    }));
    return found.includes(true);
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

  // Changes that now match the file (e.g. saved from another phone) are not "unsaved" any more.
  function dropStaleTicks(d, text) {
    const ticks = loadTicks(d);
    const byId = new Map(parseDay(text).items.map((i) => [i.id, i]));
    for (const [id, t] of Object.entries(ticks)) {
      const item = byId.get(id);
      if (item && t.state === 'left') {
        if (item.left) delete ticks[id];
        else if (item.state === 'unplaced' && !t.held) scheduleSave(d); // now the file says that it has no place
      } else if (item && item.state === t.state && (t.state !== 'skipped' || (t.reason ?? '') === (item.reason ?? ''))) delete ticks[id];
    }
    storeTicks(d, ticks);
    const ev = pendingEvening(d);
    if (ev && sameEvening(ev, parseDay(text).evening)) writeEvening(d, null);
  }

  // ---------- saving ----------

  let line = Promise.resolve(); // one save after the other
  const queued = new Map(); // day → its save that has not begun: that one will hold what he changes until then
  /** Ends when a save that holds what is on this phone now has ended, whether it went well or not. */
  function save(d) {
    if (!queued.has(d)) {
      const mine = line.then(() => { queued.delete(d); return saveNow(d); });
      queued.set(d, mine);
      line = mine.catch(() => {});
    }
    return queued.get(d);
  }

  async function saveNow(d) {
    const ticks = Object.fromEntries(Object.entries(loadTicks(d)).filter(([, t]) => !t.held));
    const ev = pendingEvening(d);
    if (!Object.keys(ticks).length && !ev) return;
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
        const early = d < todayTallinn(new Date()) ? [] : ticked.early; // these wait for the file, as long as the day lasts
        const text = ev ? setEvening(ticked.text, ev) : ticked.text;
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
            if (!early.includes(id) && JSON.stringify(now[id]) === JSON.stringify(t)) delete now[id];
          }
          storeTicks(d, now);
          if (JSON.stringify(pendingEvening(d)) === JSON.stringify(ev)) writeEvening(d, null);
          loaded.set(d, text);
          if (missing.length) setStatus(COPY.changed + missing.map((id) => titles.get(id) ?? id).join(', '));
          else if (text !== got.text || !early.length) setStatus(COPY.saved, 'ok');
          onChange();
          return;
        }
        if (put.kind !== 'conflict') { reportSaveError(put); return; }
      }
      setStatus(COPY.raced, 'error');
    } finally {
      saving = null;
      saves += 1;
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

  /** Every one of them (offline, or the app closed before they saved). */
  async function savePending() {
    for (const d of daysKept()) await save(d);
  }

  return {
    /** Whether the day was looked for; its text is null when it has no file. */
    has: (d) => loaded.has(d),
    text: (d) => loaded.get(d),
    parsed: parsedOf, plan: planOf, load, loadWeek, look,
    ticks: loadTicks, storeTick, evening, storeEvening,
    scheduleSave, save, savePending, daysKept, release,
  };
}
