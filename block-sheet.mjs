// What a block in focus shows under its title: the goal it serves, what he can do with it, and for
// some types a body of their own (KINDS below: the gym and cardio loggers). schedule-tab.mjs draws
// the block itself, and puts this panel into its row or, when there is more to show, on a page.
//
// The loggers write vault notes directly (Märten's decision, 2026-12-07): a gym session goes into
// routines/gym/<Name>.md (a `## Log` line and the `Last …` cells), the way the schedule routine
// writes it (SKILL.md step 3b). What he enters is kept on this phone (a draft in localStorage)
// until GitHub confirms the save, so a session logged without signal is saved later.

import { getFile, putFile } from './lib/github.mjs';
import { utf8ToBase64 } from './lib/capture.mjs';
import { later } from './lib/day.mjs';
import { dayName } from './day-files.mjs';
import { parseSplit, prefillSets, logWorkout, parseWeight } from './lib/gym.mjs';
import { startingDraft, sessionOrder, moveName, lastSets, exerciseSuggestions, checkName, weightText } from './lib/session.mjs';
import { KINDS as CARDIO_KINDS, kindOf, parseCardioNote, parseDuration, formatDuration, pace, logCardio, recentCardio } from './lib/cardio.mjs';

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
/** What he has entered of this workout and not finished, or null. Each ticked set has `at`, when. */
export const workoutDraft = (day, split) => readJson(workoutKey(day, split));
const splitPath = (split) => `routines/gym/${split}.md`;
const prevText = (s) => (s ? `${s.weight === null ? 'BW' : s.weight} × ${s.reps}` : '');

/** The ticked sets as log entries, or null when one of them can't be read. */
function entriesOf(draft) {
  const entries = [];
  for (const [name, sets] of Object.entries(draft.sets)) {
    // What the sheet shows as skipped today is never logged, whatever its sets say.
    if (draft.skipped?.includes(name)) continue;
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
  key: (day, item) => workoutKey(day, item.split),
  begun: ({ sets }) => Object.values(sets).some((list) => list.some((s) => s.done)),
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

    const finish = h('button', { type: 'button', id: 'finish-workout', class: 'do finish' }, 'Finish workout');
    const error = h('p', { class: 'sheet-error', role: 'alert' });
    const store = () => {
      draft.finished = false;
      writeJson(key, draft);
      error.textContent = '';
      finish.disabled = !Object.values(draft.sets).some((sets) => sets.some((s) => s.done));
      for (const menu of body.querySelectorAll('.exercise-menu')) menu.refresh?.();
    };

    function setRow(ex, sets, i, prev) {
      const s = sets[i];
      const n = i + 1;
      const li = h('li', { class: 'set' },
        h('span', { class: 'set-n', text: String(n) }),
        h('span', { class: 'prev', text: prevText(prev[i]) }));
      if (ctx.readOnly) return li;
      const done = h('button', { type: 'button', class: 'set-done', 'aria-pressed': String(s.done), 'aria-label': `Set ${n} done` });
      const mark = (on) => { s.done = on; if (on) s.at = Date.now(); done.setAttribute('aria-pressed', String(on)); };
      const hasReps = () => String(s.r).trim() !== '';
      const input = (field, label, mode, placeholder) => h('input', {
        class: field === 'w' ? 'weight' : 'reps', type: 'text', inputmode: mode, autocomplete: 'off',
        'aria-label': label, placeholder, value: s[field],
        // A changed number means the set was done that way: it ticks itself. With no reps it can't
        // have been, so clearing the reps unticks it.
        oninput: (e) => { s[field] = e.target.value; e.target.removeAttribute('aria-invalid'); mark(hasReps()); store(); },
      });
      const reps = input('r', `Set ${n} reps`, 'numeric', '–');
      // A set without reps can't be logged: the tick asks for them instead of ticking.
      done.addEventListener('click', () => {
        if (!s.done && !hasReps()) { reps.focus(); return; }
        mark(!s.done);
        store();
      });
      li.append(
        h('span', { class: 'lift' },
          input('w', `Set ${n} weight, kg`, 'decimal', 'BW'),
          h('span', { class: 'unit', 'aria-hidden': 'true', text: 'kg ×' }),
          reps),
        done,
      );
      return li;
    }

    // Today's session (lib/session.mjs): his order and skips are kept in the draft, never in the plan.
    const byName = new Map(split.exercises.map((ex) => [ex.name, ex]));
    draft.order = sessionOrder(split.exercises.map((ex) => ex.name), draft);
    draft.skipped = (draft.skipped ?? []).filter((n) => draft.order.includes(n));
    draft.added = (draft.added ?? []).filter((n) => draft.order.includes(n));
    const exercises = h('div', { class: 'exercises' });

    // One exercise of today's session: its sets, or one line when it is skipped today.
    function drawExercise(name) {
      const ex = byName.get(name) ?? { name, scheme: '', lastWeight: '', lastReps: '', lastDone: '' };
      if (!ctx.readOnly && draft.skipped.includes(name)) {
        return h('section', { class: 'exercise', 'data-name': name, 'data-skipped': 'true', 'aria-label': name },
          h('button', {
            type: 'button', class: 'text-btn skipped', text: `${name} · skipped today`,
            onclick: (e) => {
              draft.skipped = draft.skipped.filter((n) => n !== name);
              store();
              const back = drawExercise(name);
              e.currentTarget.closest('.exercise').replaceWith(back);
              back.querySelector('.exercise-options')?.focus();
            },
          }));
      }
      const sets = draft.sets[name] ?? (draft.sets[name] = prefillSets(ex).map((s) => ({ w: weightText(s.weight), r: s.reps === null ? '' : String(s.reps), done: false })));
      const prev = lastSets(split, name, day);
      const list = h('ol', { class: 'sets' }, ...sets.map((_, i) => setRow(ex, sets, i, prev)));
      const head = h('header', { class: 'exercise-head' }, h('h3', { text: name }), h('p', { class: 'scheme', text: ex.scheme }));
      const section = h('section', { class: 'exercise', 'data-name': name, 'aria-label': name }, head);
      if (!ctx.readOnly) section.append(exerciseMenu(name, sets, head));
      section.append(list);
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
      return section;
    }

    // The ⋯ button in an exercise's header and the small menu it opens below the header.
    function exerciseMenu(name, sets, head) {
      const menu = h('div', { class: 'exercise-menu', role: 'group', 'aria-label': `${name}: today`, hidden: true });
      const toggle = h('button', {
        type: 'button', class: 'icon-btn exercise-options', 'aria-label': `Options for ${name}`, 'aria-expanded': 'false', text: '⋯',
      });
      const move = (delta) => () => {
        draft.order = moveName(draft.order, name, delta);
        store();
        drawAll();
        exercises.querySelector(`.exercise[data-name="${CSS.escape(name)}"] .exercise-options`)?.focus();
      };
      const up = h('button', { type: 'button', class: 'text-btn', text: 'Move up', onclick: move(-1) });
      const down = h('button', { type: 'button', class: 'text-btn', text: 'Move down', onclick: move(1) });
      // A set already done stays in the workout: only an untouched exercise can be skipped, and
      // one added today (not in the plan, so nothing to skip) is removed instead.
      const added = !byName.has(name);
      const skip = h('button', {
        type: 'button', class: 'text-btn', text: added ? 'Remove' : 'Skip today',
        onclick: () => {
          if (sets.some((s) => s.done)) return;
          if (added) {
            delete draft.sets[name];
            draft.order = draft.order.filter((n) => n !== name);
            draft.added = draft.added.filter((n) => n !== name);
            store();
            drawAll();
            addOpen.focus();
            return;
          }
          draft.skipped = [...draft.skipped, name];
          store();
          const line = drawExercise(name);
          head.closest('.exercise').replaceWith(line);
          line.querySelector('button')?.focus();
        },
      });
      menu.append(up, down, skip);
      // Run on opening and on every change (store), so a set ticked while the menu is open turns Skip off.
      menu.refresh = () => {
        const i = draft.order.indexOf(name);
        up.disabled = i <= 0;
        down.disabled = i >= draft.order.length - 1;
        skip.disabled = sets.some((s) => s.done);
      };
      toggle.addEventListener('click', () => {
        const open = menu.hidden;
        menu.refresh();
        menu.hidden = !open;
        toggle.setAttribute('aria-expanded', String(open));
      });
      head.append(toggle);
      return menu;
    }

    function drawAll() { exercises.replaceChildren(...draft.order.map(drawExercise)); }
    drawAll();
    body.append(exercises);
    if (ctx.readOnly) return;

    // Add an exercise to today's workout only: logged in the Log line, never put in the plan.
    const addOpen = h('button', { type: 'button', class: 'text-btn add-exercise-open', text: 'Add exercise', 'aria-expanded': 'false' });
    const nameBox = h('input', { type: 'text', class: 'add-name', list: 'exercise-names', autocomplete: 'off', 'aria-label': 'Exercise name', placeholder: 'Exercise name' });
    const known = h('datalist', { id: 'exercise-names' });
    const addError = h('p', { class: 'sheet-error', role: 'alert' });
    const addForm = h('form', { class: 'add-exercise', hidden: true },
      nameBox, known, h('button', { type: 'submit', class: 'plain add-go' }, 'Add'), addError);
    const shown = () => draft.order.filter((n) => !draft.skipped.includes(n));
    const closeAdd = () => { addForm.hidden = true; addOpen.setAttribute('aria-expanded', 'false'); nameBox.value = ''; addError.textContent = ''; };
    const sectionOf = (name) => exercises.querySelector(`.exercise[data-name="${CSS.escape(name)}"]`);
    addOpen.addEventListener('click', () => {
      if (!addForm.hidden) { closeAdd(); return; }
      const now = shown();
      known.replaceChildren(...exerciseSuggestions(split).filter((n) => !now.includes(n)).map((n) => h('option', { value: n })));
      addForm.hidden = false;
      addOpen.setAttribute('aria-expanded', 'true');
      addForm.scrollIntoView({ block: 'nearest' });
      nameBox.focus();
    });
    nameBox.addEventListener('input', () => { addError.textContent = ''; });
    addForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const r = checkName(nameBox.value, draft.order, exerciseSuggestions(split));
      // The sheet scrolls, so the reason is brought into view or he would not see why nothing was added.
      if (!r.ok) { addError.textContent = r.reason; addError.scrollIntoView({ block: 'nearest' }); nameBox.focus(); return; }
      if (r.existing) {
        // Already in today's workout: a skipped one comes back, a shown one is simply scrolled to.
        if (draft.skipped.includes(r.existing)) {
          draft.skipped = draft.skipped.filter((n) => n !== r.existing);
          store();
          sectionOf(r.existing).replaceWith(drawExercise(r.existing));
        }
      } else {
        const last = lastSets(split, r.name, day);
        draft.sets[r.name] = last.length
          ? last.map((s) => ({ w: weightText(s.weight), r: s.reps === null ? '' : String(s.reps), done: false }))
          : [{ w: '', r: '', done: false }];
        draft.order = [...draft.order, r.name];
        draft.added = [...draft.added, r.name];
        store();
        exercises.append(drawExercise(r.name));
      }
      closeAdd();
      const target = sectionOf(r.existing ?? r.name);
      target.scrollIntoView({ block: 'nearest' });
      target.querySelector('input')?.focus();
    });
    body.append(h('div', { class: 'add-exercise-block' }, addOpen, addForm));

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
        error.textContent = SHEET_COPY.invalid;
        return;
      }
      writeJson(key, { ...draft, finished: true, item: { id: item.id, text: item.text, start: item.start, end: item.end, state: item.state, reason: item.reason } });
      ctx.end(day, item);
      ctx.close();
      await saveWorkout(ctx, day, item.split);
    });
    foot.append(error, ...(loggedToday ? [h('p', { class: 'logged', text: 'Logged' })] : []), finish);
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
  key: (day, item) => cardioKey(day, item.id),
  begun: ({ km, time, effort }) => !!(km || time || effort),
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

    const save = h('button', { type: 'button', id: 'finish-cardio', class: 'do finish' }, 'Save session');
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
        writeJson(key, { ...draft, finished: true, item: { id: item.id, text: item.text, start: item.start, end: item.end, state: item.state, reason: item.reason } });
        ctx.end(day, item);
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

// ---------- the panel ----------


/** A block with a logger always has more to show than fits in the list. */
export const hasLogger = (item) => KINDS.some((k) => k.match(item));

/**
 * @param {{ getSettings(): object, fetchFn: Function, setStatus(text: string, kind?: string): void,
 *   setDone(day: string, item: object): void, end(day: string, item: object): void, close(): void }} deps
 *   end: he has finished a session, now; setDone: it is saved, maybe days later. close: takes the focus off the block
 */
export function createBlockSheet(deps) {
  const $ = (id) => document.getElementById(id);
  const panel = $('block');
  const park = $('block-park');
  const el = {
    about: $('block-about'), text: $('block-text'), row: $('block-do'), time: $('quick-time'), quick: $('quick-move'), tomorrow: $('quick-tomorrow'),
    back: $('block-back'), skip: $('block-skip'), did: $('block-did'), reason: $('skip-reason'),
    move: $('move-form'), moveDay: $('move-day'), moveDate: $('move-date'), moveDayLabel: $('move-day-label'), moveCancel: $('move-cancel'), moveStart: $('move-start'), moveStartLabel: $('move-start-label'), moveEnd: $('move-end'), moveError: $('move-error'),
    guests: $('move-guests'), mail: $('move-mail'), edit: $('block-edit'), editHome: $('edit-home'),
    body: panel.querySelector('.sheet-body'), foot: panel.querySelector('.sheet-foot'),
  };
  let shown = null;    // the key of the block in the panel
  let can = {};        // what he can do with it now, see show()
  let opened = 0;      // only the newest block may draw its body
  let form = false;    // the full form (any day, any time) instead of the quick row
  let editing = false; // the form with its words is open
  let timeTouched = false;
  let endTouched = false; // until then the end follows the start

  function drawActions() {
    const { move, times = [] } = can;
    const choices = move ? [...times, { value: 'other', label: times.length ? 'Another time…' : 'Another day…' }] : [];
    const was = el.time.value;
    // Left alone while nothing changed: drawn again, the phone would close the list he has open.
    const offered = JSON.stringify([shown, choices]);
    if (offered !== el.time.dataset.offered) {
      const sameBlock = el.time.dataset.of === shown;
      Object.assign(el.time.dataset, { offered, of: shown });
      el.time.replaceChildren(...choices.map(({ value, label }) => h('option', { value, text: label })));
      if (sameBlock && was !== 'other' && choices.some((c) => c.value === was)) el.time.value = was;
      else if (times.length) el.time.value = can.start ?? times[0].value;
    }
    el.time.hidden = !times.length;
    el.quick.hidden = !move;
    el.quick.textContent = can.moveLabel ?? 'Move';
    el.tomorrow.hidden = !move?.tomorrow;
    el.back.hidden = !can.onBack;
    el.back.textContent = can.backLabel ?? 'Put it back';
    el.skip.hidden = !can.onSkip;
    el.skip.textContent = can.skipLabel ?? 'Skip';
    el.guests.hidden = !can.guests;
    el.did.hidden = !can.onDid;
    el.edit.hidden = !can.edit;
    const open = form && !!move && !editing;
    el.move.hidden = !open;
    el.row.hidden = open || editing || [...el.row.children].every((c) => c.hidden);
    el.reason.hidden = !can.onReason;
    if (can.onReason && document.activeElement !== el.reason) el.reason.value = can.reason ?? '';
  }

  // The suggested time is for the suggested day; on another day the routine picks one unless he does.
  const clearError = () => { el.moveError.textContent = ''; for (const f of [el.moveDay, el.moveDate, el.moveStart, el.moveEnd]) f.removeAttribute('aria-invalid'); };
  const labelStart = () => { el.moveStartLabel.textContent = can.move.keeps || el.moveDay.value === can.move.today ? 'Start' : 'Start (optional)'; };
  // The routine plans two weeks ahead, so then he chooses one of `days`; Google takes any day.
  const dayField = () => (can.move.days ? el.moveDay : el.moveDate);
  // A date field has no weekday of its own.
  const labelDay = () => { el.moveDayLabel.textContent = can.move.days || !el.moveDate.value ? 'Day' : `Day: ${dayName(el.moveDate.value, can.move.today)}`; };
  const setEnd = () => { el.moveEnd.value = later(el.moveStart.value, can.move.long); };
  function openForm() {
    const { move } = can;
    form = true;
    timeTouched = endTouched = false;
    el.move.dataset.fields = move.whole ? 'day' : move.long ? 'end' : '';
    clearError();
    el.moveDay.replaceChildren(...(move.days ?? []).map(({ value, label }) => h('option', { value, text: label })));
    el.moveDate.min = move.min ?? '';
    el.moveDay.hidden = !move.days;
    el.moveDate.hidden = !!move.days;
    el.moveDayLabel.htmlFor = dayField().id;
    dayField().value = move.day;
    labelDay();
    el.moveStart.value = move.start;
    if (move.long) setEnd();
    labelStart();
    drawActions();
    deps.grew();
    dayField().focus({ preventScroll: true });
  }
  el.moveStart.addEventListener('input', () => { timeTouched = true; clearError(); if (can.move.long && !endTouched) setEnd(); });
  el.moveEnd.addEventListener('input', () => { endTouched = true; clearError(); });
  el.moveDay.addEventListener('change', () => {
    clearError();
    if (!timeTouched && !can.move.keeps) el.moveStart.value = el.moveDay.value === can.move.day ? can.move.start : '';
    labelStart();
  });
  el.moveDate.addEventListener('input', () => { clearError(); labelDay(); });
  el.moveCancel.addEventListener('click', () => {
    form = false;
    if (!el.time.hidden) el.time.value = can.start ?? can.times[0].value; // it said "Another time…"
    drawActions();
    (el.time.hidden ? el.quick : el.time).focus({ preventScroll: true });
  });
  // Asked when a change goes out, so not before he has said which ones he means. The mail to the guests
  // is for that one change: he says so each time.
  function mail() {
    const on = !!can.guests && el.mail.checked;
    el.mail.checked = false;
    return on;
  }
  // A button that has no place of its own for what is wrong: the line above the footer says it.
  async function press(change) { const error = await change; if (error) deps.setStatus(error, 'error'); }

  el.move.addEventListener('submit', async (e) => {
    e.preventDefault();
    const { move } = can;
    const block = shown;
    form = false; // the move draws the block again, with its quick row
    const end = endTouched && move.long ? el.moveEnd.value.replace('00:00', '24:00') : undefined;
    const error = await move.onMove(dayField().value, move.whole ? '' : el.moveStart.value, end, mail);
    if (shown !== block) { if (error) deps.setStatus(error, 'error'); return; }
    if (!error) { drawActions(); return; }
    form = true;
    drawActions();
    el.moveError.textContent = error;
    const wrong = move.whole || !dayField().value || dayField().value < (move.min || '1900') ? dayField() : end ? el.moveEnd : el.moveStart;
    wrong.setAttribute('aria-invalid', 'true');
    wrong.focus({ preventScroll: true });
    el.move.scrollIntoView({ block: 'nearest' }); // the error has made it longer
  });

  el.time.addEventListener('change', () => { if (el.time.value === 'other') openForm(); });
  el.quick.addEventListener('click', () => {
    if (el.time.hidden) { openForm(); return; }
    press(can.move.onMove(can.move.quick ?? can.move.today, el.time.value, undefined, mail));
  });
  el.tomorrow.addEventListener('click', () => press(can.move.onMove(can.move.tomorrow, '', undefined, mail)));
  el.back.addEventListener('click', () => can.onBack());
  el.skip.addEventListener('click', () => press(can.onSkip(mail)));
  el.did.addEventListener('click', () => can.onDid());
  // The form keeps the event as it was when he opened it: one changed elsewhere since is refused, not overwritten.
  // `given`, `of`: his words from a change that was refused; `done`: he has saved them, or does not want them.
  function openEdit({ given, of, done } = {}) {
    const { onEdit, ...words } = can.edit;
    editing = true;
    drawActions();
    deps.eventForm.open(el.editHome, {
      ...words, given, of, name: 'Edit', button: 'Save', send: (values) => onEdit(values, mail),
      leave() { done?.(); closeEdit(); drawActions(); (el.edit.checkVisibility() ? el.edit : panel.closest('li')?.querySelector('.row'))?.focus({ preventScroll: true }); },
    });
  }
  el.edit.addEventListener('click', () => openEdit());
  function closeEdit() {
    if (!editing) return;
    editing = false;
    deps.eventForm.close();
  }
  el.reason.addEventListener('input', () => can.onReason(el.reason.value));

  /**
   * Fills the panel for the block in focus; called again on every redraw, which keeps a logger's body
   * and what he is typing. `ctx`: { key, day, readOnly, parsed, text, can }, where `text` is what his calendar
   * says about the block, with
   *   can: { move?: { today, tomorrow, days?, day, start, onMove(day, start, end, mail) }, times?, start?,
   *     onSkip?(mail), skipLabel?, onDid?, onBack?, backLabel?, onReason?, reason?, guests?,
   *     edit?: { title, place, text, draft, onEdit(values, mail) } }
   *   `mail` is a function: whether the guests get one, asked when the change goes out.
   *   onMove and onSkip give what is wrong, or a promise of it. Of a move in his calendar: `quick`, the day
   *   that `times` are for; no `days`, he can choose any, from `min` on; `keeps`, on another day it keeps its time; `long`, its length in minutes when
   *   he can change its end; `whole`, it has no times. `guests`: others are in it, who can get a mail.
   */
  function show(item, ctx) {
    can = ctx.can;
    const same = shown === ctx.key;
    if (!same) { form = false; closeEdit(); el.mail.checked = false; }
    el.about.textContent = item.goal ? `Goal: ${item.goal}` : '';
    el.about.hidden = !item.goal;
    el.text.textContent = ctx.text ?? '';
    el.text.hidden = !ctx.text;
    shown = ctx.key;
    drawActions();
    if (same) return;
    const token = ++opened;
    el.body.replaceChildren();
    el.foot.replaceChildren();
    el.foot.hidden = true;
    KINDS.find((k) => k.match(item))?.render({
      ...deps, ...ctx, item, body: el.body, foot: el.foot, isCurrent: () => token === opened && shown === ctx.key,
    });
  }

  let flushing = false;
  return {
    /** Whether this block has a session on this phone that he has not finished. */
    hasDraft(day, item) {
      const kind = item && KINDS.find((k) => k.match(item));
      const draft = kind && readJson(kind.key(day, item));
      return !!draft && !draft.finished;
    },
    /** Whether that session has something in it. One he has emptied again is cleared. */
    isBegun(day, item) {
      const kind = this.hasDraft(day, item) && KINDS.find((k) => k.match(item));
      return !!kind && kind.begun(readJson(kind.key(day, item)));
    },
    panel,
    foot: el.foot,
    show,
    openEdit,
    /** For a change that is made without its buttons, by dragging: the switch for the mail counts for it too. */
    mail,
    hide() {
      if (shown === null) return;
      shown = null;
      form = false;
      closeEdit();
      park.append(panel);
      panel.append(el.foot);
    },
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
