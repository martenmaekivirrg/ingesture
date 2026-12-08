// The block sheet: a schedule block's details, opened by tapping its title. Every block shows its
// time, title, what it belongs to and its state; a block type can add its own body (KINDS below:
// the gym logger and cardio now, meal prep in stage 5).
//
// The loggers write vault notes directly (Märten's decision, 2026-12-07): a gym session goes into
// routines/gym/<Name>.md (a `## Log` line and the `Last …` cells), the way the schedule routine
// writes it (SKILL.md step 3b). What he enters is kept on this phone (a draft in localStorage)
// until GitHub confirms the save, so a session logged without signal is saved later.

import { getFile, putFile } from './lib/github.mjs';
import { utf8ToBase64 } from './lib/capture.mjs';
import { parseSplit, prefillSets, parseLogLine, logWorkout, parseWeight } from './lib/gym.mjs';
import { KINDS as CARDIO_KINDS, kindOf, parseCardioNote, parseDuration, formatDuration, pace, logCardio, recentCardio } from './lib/cardio.mjs';

const TIME_PREFIX = /^\d{2}:\d{2}\s*[–-]\s*\d{2}:\d{2}\s*/;

export const SHEET_COPY = {
  offline: 'Offline — the workout is kept on this phone and saved when you are back online.',
  raced: 'The split file kept changing while saving. The workout is kept on this phone and saved next time.',
  auth: 'Token rejected – open Settings',
  invalid: 'Some ticked sets need a weight in kg (or empty for bodyweight) and a number of reps.',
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

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}

// The last copy of a vault note seen on this phone, so a logger opens at the gym without signal.
const fileKey = (path) => `ingesture.file.${path}`;

/** `{ text }` (fresh or the last copy), `{ text: null, missing: true }`, or `{ error }`. */
async function readNote({ getSettings, fetchFn }, path) {
  const s = getSettings();
  const r = s.token ? await getFile(fetchFn, { ...s, path }) : { ok: false, kind: 'auth' };
  if (r.ok) { writeJson(fileKey(path), r.text); return { text: r.text }; }
  if (r.kind === 'missing') return { text: null, missing: true };
  const copy = readJson(fileKey(path));
  return typeof copy === 'string' ? { text: copy, copy: true } : { text: null, error: r };
}

/**
 * Read-modify-write one note: the change is made on the newest version, and made again once if
 * someone (the schedule routine) committed in between. A missing note is not created.
 */
async function writeNote({ getSettings, fetchFn }, path, message, transform) {
  const s = getSettings();
  if (!s.token) return { ok: false, kind: 'auth' };
  for (let attempt = 0; attempt < 2; attempt++) {
    const cur = await getFile(fetchFn, { ...s, path });
    if (!cur.ok) return cur;
    const text = transform(cur.text);
    const put = text === cur.text ? { ok: true }
      : await putFile(fetchFn, { ...s, path, message, contentB64: utf8ToBase64(text), sha: cur.sha });
    if (put.ok) { writeJson(fileKey(path), text); return { ok: true }; }
    if (put.kind !== 'conflict') return put;
  }
  return { ok: false, kind: 'raced' };
}

function failureText(r, what) {
  if (r.kind === 'network') return SHEET_COPY.offline.replace('the workout', what);
  if (r.kind === 'auth') return SHEET_COPY.auth;
  if (r.kind === 'raced') return SHEET_COPY.raced.replace('The split file', 'The note').replace('The workout', what[0].toUpperCase() + what.slice(1));
  if (r.kind === 'missing') return `The note is missing in the vault, so ${what} was not saved. It is kept on this phone.`;
  return `Could not save ${what} (HTTP ${r.status}). It is kept on this phone.`;
}

// ---------- gym logger ----------

const workoutKey = (day, split) => `ingesture.workout.${day}.${split}`;
const splitPath = (split) => `routines/gym/${split}.md`;
const weightText = (w) => (w === null || w === undefined ? '' : String(w));

/** What he lifted last time before `day`: the newest Log line before it, else the `Last …` cells. */
function previousSets(split, ex, day) {
  for (let i = split.log.length - 1; i >= 0; i--) {
    if (split.log[i].date >= day) continue;
    const e = parseLogLine(split.log[i].line)?.entries.find((x) => x.name === ex.name);
    if (e) return e.sets;
  }
  return ex.lastDone && ex.lastDone < day ? prefillSets(ex).filter((s) => s.reps !== null) : [];
}

const prevText = (s) => (s ? `${s.weight === null ? 'BW' : s.weight} × ${s.reps}` : '');

/** The sets to show: the draft on this phone, else the day's Log line, else last time's. */
function startingDraft(split, day) {
  const today = split.log.find((l) => l.date === day);
  const logged = today ? parseLogLine(today.line).entries : [];
  const sets = {};
  for (const ex of split.exercises) {
    const fromLog = logged.find((e) => e.name === ex.name);
    sets[ex.name] = (fromLog ? fromLog.sets : prefillSets(ex))
      .map((s) => ({ w: weightText(s.weight), r: s.reps === null ? '' : String(s.reps), done: !!fromLog }));
  }
  return { sets, finished: false };
}

/** The ticked sets as log entries, or null when one of them can't be read. */
function entriesOf(draft) {
  const entries = [];
  for (const [name, sets] of Object.entries(draft.sets)) {
    const done = [];
    for (const s of sets.filter((x) => x.done)) {
      const weight = parseWeight(s.w);
      const reps = /^\d+$/.test(String(s.r).trim()) ? Number(s.r) : NaN;
      if (weight === undefined || !(reps > 0)) return null;
      done.push({ weight, reps });
    }
    if (done.length) entries.push({ name, sets: done });
  }
  return entries;
}

async function saveWorkout(deps, day, split) {
  const key = workoutKey(day, split);
  const draft = readJson(key);
  if (!draft?.finished) return;
  const entries = entriesOf(draft);
  if (!entries?.length) return;
  const r = await writeNote(deps, splitPath(split), `ingesture: gym ${split} ${day}`, (text) => logWorkout(text, { date: day, entries }));
  if (r.ok) {
    // Only what was saved: a change made during the save stays (it is no longer `finished`).
    if (JSON.stringify(readJson(key)) === JSON.stringify(draft)) writeJson(key, null);
    if (draft.item) deps.setDone(day, draft.item);
    deps.setStatus(`✓ logged in ${split}`, 'ok');
  } else {
    deps.setStatus(failureText(r, 'the workout'), r.kind === 'network' ? '' : 'error');
  }
}

function renderSplitMissing(body, path, note) {
  body.append(h('p', {
    class: 'sheet-note',
    text: note.missing ? `${path} is not in the vault yet. Ask Schedule to set up this split.`
      : 'Offline, and this workout has not been opened on this phone before.',
  }));
}

const gymKind = {
  name: 'gym',
  match: (item) => item.routine === 'gym' && !!item.split,
  async render(ctx) {
    const { body, foot, item, day } = ctx;
    const path = splitPath(item.split);
    body.append(h('p', { class: 'sheet-note', text: 'Loading the workout…' }));
    const note = await readNote(ctx, path);
    if (!ctx.isCurrent()) return;
    body.replaceChildren();
    if (note.text == null) { renderSplitMissing(body, path, note); return; }
    const split = parseSplit(note.text);
    const key = workoutKey(day, item.split);
    const draft = (!ctx.readOnly && readJson(key)) || startingDraft(split, day);
    const loggedToday = split.log.some((l) => l.date === day);

    const finish = h('button', { type: 'button', id: 'finish-workout', class: 'send finish' }, 'Finish workout');
    const store = () => {
      draft.finished = false;
      writeJson(key, draft);
      finish.disabled = !Object.values(draft.sets).some((sets) => sets.some((s) => s.done));
    };

    function setRow(ex, sets, i, prev) {
      const s = sets[i];
      const n = i + 1;
      const li = h('li', { class: 'set' },
        h('span', { class: 'set-n', text: String(n) }),
        h('span', { class: 'prev', text: prevText(prev[i]) }));
      if (ctx.readOnly) return li;
      const done = h('button', { type: 'button', class: 'set-done', 'aria-pressed': String(s.done), 'aria-label': `Set ${n} done` });
      const mark = (on) => { s.done = on; done.setAttribute('aria-pressed', String(on)); };
      done.addEventListener('click', () => { mark(!s.done); store(); });
      const input = (field, label, mode, placeholder) => h('input', {
        class: field === 'w' ? 'weight' : 'reps', type: 'text', inputmode: mode, autocomplete: 'off',
        'aria-label': label, placeholder, value: s[field],
        // A changed number means the set was done that way: it ticks itself.
        oninput: (e) => { s[field] = e.target.value; e.target.removeAttribute('aria-invalid'); mark(true); store(); },
      });
      li.append(
        h('span', { class: 'lift' },
          input('w', `Set ${n} weight, kg`, 'decimal', 'BW'),
          h('span', { class: 'unit', 'aria-hidden': 'true', text: 'kg ×' }),
          input('r', `Set ${n} reps`, 'numeric', '–')),
        done,
      );
      return li;
    }

    for (const ex of split.exercises) {
      const sets = draft.sets[ex.name] ?? (draft.sets[ex.name] = prefillSets(ex).map((s) => ({ w: weightText(s.weight), r: s.reps === null ? '' : String(s.reps), done: false })));
      const prev = previousSets(split, ex, day);
      const list = h('ol', { class: 'sets' }, ...sets.map((_, i) => setRow(ex, sets, i, prev)));
      const section = h('section', { class: 'exercise', 'data-name': ex.name, 'aria-label': ex.name },
        h('header', { class: 'exercise-head' }, h('h3', { text: ex.name }), h('p', { class: 'scheme', text: ex.scheme })),
        list);
      if (!ctx.readOnly) {
        section.append(h('button', {
          type: 'button', class: 'text-btn add-set', text: 'Add set',
          onclick: () => {
            const last = sets.at(-1) ?? { w: '', r: '' };
            sets.push({ w: last.w, r: last.r, done: false });
            list.append(setRow(ex, sets, sets.length - 1, prev));
            store();
          },
        }));
      }
      body.append(section);
    }
    if (ctx.readOnly) return;

    finish.disabled = !Object.values(draft.sets).some((sets) => sets.some((s) => s.done));
    finish.addEventListener('click', async () => {
      const entries = entriesOf(draft);
      if (!entries) {
        for (const sec of body.querySelectorAll('.exercise')) {
          const sets = draft.sets[sec.dataset.name];
          sec.querySelectorAll('li.set').forEach((li, i) => {
            const s = sets[i];
            if (!s?.done) return;
            if (parseWeight(s.w) === undefined) li.querySelector('.weight').setAttribute('aria-invalid', 'true');
            if (!/^\d+$/.test(String(s.r).trim()) || Number(s.r) < 1) li.querySelector('.reps').setAttribute('aria-invalid', 'true');
          });
        }
        ctx.setStatus(SHEET_COPY.invalid, 'error');
        return;
      }
      writeJson(key, { ...draft, finished: true, item: { id: item.id, state: item.state, reason: item.reason } });
      ctx.close();
      await saveWorkout(ctx, day, item.split);
    });
    foot.append(...(loggedToday ? [h('p', { class: 'logged', text: 'Logged' })] : []), finish);
    foot.hidden = false;
  },
};

// ---------- cardio ----------
// The target from the cardio note's week table, the last sessions (Strava's, written into the day
// file by the routine from Wellness Project, else the ones logged here), and a logger for the session.

const CARDIO_PATH = 'routines/running-cardio/running-cardio.md';
const cardioKey = (day, id) => `ingesture.cardio.${day}.${id}`;

/** Typed km: '' → null, `5,2` → 5.2, anything else → undefined. */
function parseKm(s) {
  const t = String(s ?? '').trim().replace(',', '.');
  if (t === '') return null;
  return /^\d+(\.\d+)?$/.test(t) && Number(t) > 0 ? Number(t) : undefined;
}

const shortDate = (d) => `${Number(d.slice(8))}.${Number(d.slice(5, 7))}`;

async function saveCardio(deps, day, id) {
  const key = cardioKey(day, id);
  const draft = readJson(key);
  if (!draft?.finished) return;
  const sec = parseDuration(draft.time);
  const km = parseKm(draft.km);
  if (!sec || km === undefined) return;
  const entry = { date: day, kind: draft.kind, km, sec, effort: draft.effort ?? null };
  const r = await writeNote(deps, CARDIO_PATH, `ingesture: cardio ${day}`, (text) => logCardio(text, entry));
  if (r.ok) {
    if (JSON.stringify(readJson(key)) === JSON.stringify(draft)) writeJson(key, null);
    if (draft.item) deps.setDone(day, draft.item);
    deps.setStatus('✓ logged in running-cardio', 'ok');
  } else {
    deps.setStatus(failureText(r, 'the session'), r.kind === 'network' ? '' : 'error');
  }
}

const cardioKind = {
  name: 'cardio',
  match: (item) => item.routine === 'running-cardio',
  async render(ctx) {
    const { body, foot, item, day } = ctx;
    body.append(h('p', { class: 'sheet-note', text: 'Loading…' }));
    const note = await readNote(ctx, CARDIO_PATH);
    if (!ctx.isCurrent()) return;
    body.replaceChildren();
    const { targets, log } = note.text != null ? parseCardioNote(note.text) : parseCardioNote('');
    const key = cardioKey(day, item.id);
    const blockKind = kindOf(item.text.replace(/^\S+\s*[–-]\s*\S+\s*/, ''));
    const saved = log.find((e) => e.date === day && e.kind === blockKind);
    const draft = (!ctx.readOnly && readJson(key)) || {
      kind: blockKind,
      km: saved?.km != null ? String(saved.km) : '',
      time: saved?.sec ? formatDuration(saved.sec) : '',
      effort: saved?.effort ?? null,
      finished: false,
    };

    const paceBig = h('p', { class: 'target-pace' });
    const targetText = h('p', { class: 'target-text' });
    const showTarget = () => {
      const t = targets[draft.kind];
      paceBig.textContent = t.pace ? t.pace.replace('/km', ' /km') : '';
      paceBig.hidden = !t.pace;
      targetText.textContent = t.text || 'No target in the cardio note for this kind yet.';
    };

    const kindPicker = ctx.readOnly
      ? h('p', { class: 'cardio-kind-text', text: CARDIO_KINDS[draft.kind] })
      : h('div', { class: 'kind-group', role: 'radiogroup', 'aria-label': 'Kind of session' },
        ...Object.entries(CARDIO_KINDS).map(([k, label]) => h('label', { class: 'kind-chip' },
          h('input', {
            type: 'radio', name: 'cardio-kind', value: k, checked: k === draft.kind,
            onchange: () => { draft.kind = k; store(); showTarget(); showPace(); },
          }),
          h('span', { text: label }))));
    body.append(h('section', { class: 'cardio-target', 'aria-label': 'Target' }, kindPicker, paceBig, targetText));
    showTarget();

    const save = h('button', { type: 'button', id: 'finish-cardio', class: 'send finish' }, 'Save session');
    const paceOut = h('output', { id: 'cardio-pace', class: 'cardio-pace' });
    const paceLabel = h('span');
    function showPace() {
      const km = parseKm(draft.km);
      const sec = parseDuration(draft.time);
      paceOut.textContent = pace(draft.kind, km, sec) || '–';
      paceLabel.textContent = draft.kind === 'bike' ? 'Speed' : 'Pace';
      save.disabled = !sec || km === undefined;
    }
    function store() { draft.finished = false; writeJson(key, draft); }

    if (!ctx.readOnly) {
      const field = (id, label, prop, attrs) => h('label', { class: 'cardio-field' },
        h('span', { text: label }),
        h('input', {
          id, type: 'text', autocomplete: 'off', value: draft[prop], ...attrs,
          oninput: (e) => { draft[prop] = e.target.value; store(); showPace(); },
        }));
      const efforts = h('div', { class: 'effort-row', role: 'group', 'aria-label': 'Effort, 1 easy to 10 all out' });
      for (let n = 1; n <= 10; n++) {
        efforts.append(h('button', {
          type: 'button', class: 'effort', 'data-effort': n, 'aria-pressed': String(draft.effort === n), 'aria-label': `Effort ${n} of 10`, text: String(n),
          onclick: (e) => {
            draft.effort = draft.effort === n ? null : n;
            for (const b of efforts.children) b.setAttribute('aria-pressed', String(Number(b.dataset.effort) === draft.effort));
            store();
          },
        }));
      }
      body.append(h('section', { class: 'cardio-log', 'aria-label': 'This session' },
        h('div', { class: 'cardio-fields' },
          field('cardio-km', 'Distance, km', 'km', { inputmode: 'decimal', placeholder: '–' }),
          field('cardio-time', 'Time', 'time', { inputmode: 'numeric', placeholder: 'mm:ss' }),
          h('p', { class: 'cardio-field' }, paceLabel, paceOut)),
        h('p', { class: 'effort-label', text: 'Effort' }),
        efforts));
      showPace();
      save.addEventListener('click', async () => {
        writeJson(key, { ...draft, finished: true, item: { id: item.id, state: item.state, reason: item.reason } });
        ctx.close();
        await saveCardio(ctx, day, item.id);
      });
      foot.append(...(saved ? [h('p', { class: 'logged', text: 'Logged' })] : []), save);
      foot.hidden = false;
    }

    const recent = recentCardio({ strava: ctx.parsed?.recentCardio ?? [], logged: log });
    body.append(h('section', { class: 'recent-cardio', 'aria-labelledby': 'recent-cardio-heading' },
      h('h3', { id: 'recent-cardio-heading', text: 'Recent sessions' }),
      recent.length
        ? h('ul', { class: 'recent' }, ...recent.map((e) => h('li', { 'data-source': e.source },
          h('span', { class: 'recent-date', text: shortDate(e.date) }),
          h('span', { class: 'recent-text', text: String(e.line).replace(/^- /, '').replace(/^\d{4}-\d{2}-\d{2}:\s*/, '') }),
          h('span', { class: 'recent-src', text: e.source === 'strava' ? 'Strava' : 'Logged' }))))
        : h('p', { class: 'sheet-note', text: 'None yet: Strava sessions show here the morning after, and sessions you save here right away.' })));
  },
};

/**
 * Block types with their own content. `match(item)` picks the first that fits; `render(ctx)`
 * fills `ctx.body` (and may use `ctx.foot`). Stage 5 adds meal prep here.
 */
export const KINDS = [gymKind, cardioKind];

// Finished sessions still on this phone: key pattern → how to save one.
const PENDING = [
  { re: /^ingesture\.workout\.(\d{4}-\d{2}-\d{2})\.(.+)$/, save: (deps, m) => saveWorkout(deps, m[1], m[2]) },
  { re: /^ingesture\.cardio\.(\d{4}-\d{2}-\d{2})\.(.+)$/, save: (deps, m) => saveCardio(deps, m[1], m[2]) },
];

// ---------- the sheet ----------

function kindLine(item) {
  if (item.goal) return `Goal: ${item.goal}`;
  if (item.routine) return `Routine: ${item.routine}${item.split ? ` · ${item.split}` : ''}`;
  return '';
}

function stateLine({ draft, state, reason }) {
  if (draft) return 'Draft from the week plan';
  if (state === 'done') return 'Done';
  if (state === 'skipped') return reason ? `Skipped: ${reason}` : 'Skipped';
  return 'To do';
}

/**
 * @param {{ dialog: HTMLDialogElement, getSettings(): object, fetchFn: Function,
 *   setStatus(text: string, kind?: string): void, setDone(day: string, item: object): void }} deps
 */
export function createBlockSheet(deps) {
  const { dialog } = deps;
  const q = (sel) => dialog.querySelector(sel);
  const el = {
    time: q('.sheet-time'), title: q('#block-sheet-title'), kind: q('.sheet-kind'), state: q('.sheet-state'),
    body: q('.sheet-body'), foot: q('.sheet-foot'), close: q('.sheet-close'),
    move: q('#move-form'), moveStart: q('#move-start'), moveError: q('#move-error'),
  };
  let opened = 0; // only the newest open may draw its body
  let onMove = null; // given for a block that can still be moved

  el.move.addEventListener('submit', (e) => {
    e.preventDefault();
    const error = onMove?.(el.moveStart.value);
    if (error) el.moveError.textContent = error;
    else dialog.close();
  });

  // Back on the phone closes the sheet instead of leaving the app: opening adds a history entry.
  // Closing it another way steps back over that entry; that step's popstate must not close a sheet
  // opened again right after.
  let steppingBack = false;
  window.addEventListener('popstate', () => {
    if (steppingBack) { steppingBack = false; return; }
    if (dialog.open) dialog.close();
  });
  dialog.addEventListener('close', () => {
    if (history.state?.sheet) { steppingBack = true; history.back(); }
  });
  el.close.addEventListener('click', () => dialog.close());
  // A tap on the backdrop: the dialog itself is the target (its content fills it).
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });

  async function open(item, ctx) {
    const token = ++opened;
    el.time.textContent = item.start ? `${item.start}–${item.end}` : '';
    el.time.hidden = !item.start;
    el.title.textContent = item.text.replace(TIME_PREFIX, '');
    el.kind.textContent = kindLine(item);
    el.kind.hidden = !el.kind.textContent;
    el.state.textContent = stateLine(ctx);
    el.state.dataset.state = ctx.draft ? 'draft' : ctx.state;
    onMove = ctx.onMove ?? null;
    el.move.hidden = !onMove;
    el.moveStart.value = item.start ?? '';
    el.moveError.textContent = '';
    el.body.replaceChildren();
    el.foot.replaceChildren();
    el.foot.hidden = true;
    if (!dialog.open) {
      dialog.showModal();
      history.pushState({ sheet: true }, '');
    }
    const kind = KINDS.find((k) => k.match(item));
    if (kind) {
      await kind.render({
        ...deps, ...ctx, item, body: el.body, foot: el.foot,
        isCurrent: () => token === opened && dialog.open,
        close: () => dialog.close(),
      });
    }
  }

  let flushing = false;
  return {
    open,
    close: () => dialog.close(),
    /** Saves the sessions finished on this phone but not saved yet (offline, or the app closed). */
    async savePending() {
      if (flushing) return;
      flushing = true;
      try {
        const keys = [];
        for (let i = 0; i < localStorage.length; i++) keys.push(localStorage.key(i));
        for (const key of keys.sort()) {
          for (const p of PENDING) {
            const m = key?.match(p.re);
            if (m && readJson(key)?.finished) await p.save(deps, m);
          }
        }
      } catch { /* private mode: nothing kept */ } finally {
        flushing = false;
      }
    },
  };
}
