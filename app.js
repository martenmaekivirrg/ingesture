import { idbStore, enqueue, flush } from './lib/queue.mjs';
import { putUnique } from './lib/github.mjs';
import { createScheduleTab, COPY } from './schedule-tab.mjs';
import { createAskTab, answerNode, ASK_COPY } from './ask-tab.mjs';
import { createTalk } from './talk.mjs';
import { createShell } from './shell.mjs';
import { createLook } from './look.mjs';
import { createCalendarSettings } from './calendar-settings.mjs';
import { createCalendarStore } from './calendar-store.mjs';
import { createLogin } from './lib/calendar-login.mjs';
import { createCalendar } from './lib/calendar-api.mjs';
import { createWaiting } from './lib/calendar-queue.mjs';
import { addDays, todayTallinn } from './lib/schedule.mjs';
import { tallinnIso } from './lib/capture.mjs';
import { FITS, SAY } from './calendar-changes.mjs';
import { isReorganize, routeOf, boxLabel } from './lib/talk.mjs';
import { resizeToJpegB64 } from './lib/image.mjs';
import { coalesce } from './lib/sender.mjs';
import { originalExt, tooLarge, isImage } from './lib/fileupload.mjs';
import { linkText, appendText } from './lib/linktext.mjs';

const SETTINGS_KEY = 'ingesture.settings';
const DEFAULTS = { owner: 'martenmaekivirrg', repo: 'm6nsa-vault', branch: 'main', token: '' };

const $ = (id) => document.getElementById(id);
const el = {
  text: $('text'), hint: $('hint'), photo: $('photo'),
  photoPanel: $('photo-panel'), photoPreview: $('photo-preview'), photoMore: $('photo-more'), removePhoto: $('remove-photo'),
  file: $('file'), filePanel: $('file-panel'), fileList: $('file-list'), removeFiles: $('remove-files'),
  send: $('send'), status: $('status'), strip: $('strip'), undo: $('undo'), choices: $('choices'),
  box: $('nav-chat'), ingest: $('ingest'), ingestRow: $('ingest-row'),
  settings: $('settings'), settingsForm: $('settings-form'), openSettings: $('open-settings'), closeSettings: $('close-settings'),
  owner: $('owner'), repo: $('repo'), branch: $('branch'), token: $('token'),
};

// Read before takeShared() clears the address: tab, focus=1, view=checklist (app shortcuts).
const params = new URLSearchParams(location.search);
// #text= (or ?text=) from a link, e.g. the "My Day" widget. A share (?shared=1) wins over it.
const fromLink = params.get('shared') === '1' ? null : linkText(location.search, location.hash);

const store = idbStore();
// photo: the one shown; extraPhotos: the rest of a share of several images (each becomes its own capture).
// files: other chosen files (PDF, slides ...), each sent as its original plus its own capture.
const state = { photo: null, extraPhotos: [], files: [], fromShare: false, url: '' };

// ---------- his Google Calendar ----------

const READ_AGAIN_MS = 60000; // coming back sooner than this shows the calendar as it was
const login = createLogin({ storage: localStorage });
const calendar = createCalendar({ login });
const calendarWaiting = createWaiting({ calendar });
const calendarStore = createCalendarStore({
  login, calendar, waiting: calendarWaiting, months: idbStore('ingesture-events'),
  onChange: () => scheduleTab.calendarChanged(), onAnswer: (id, of) => scheduleTab.calendarAnswered(id, of),
});
let calendarReadAt = 0;

// The week that begins today: what the app opens on. A view asks the store for the other days it shows.
async function readCalendar() {
  const at = Date.now();
  const today = todayTallinn(new Date());
  if (await calendarStore.load(today, addDays(today, 6))) calendarReadAt = at;
}

// ---------- settings ----------

function loadSettings() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

function saveSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* private mode: keep in memory only */ }
}

let settings = loadSettings();
const calendarSettings = createCalendarSettings({
  login,
  // What a login that ended by itself has left is not shown to the next one.
  onSignIn: () => { calendarStore.clear(); calendarStore.flush(); readCalendar(); scheduleTab.signedIn(); },
  onSignOut: () => { calendarStore.clear(); scheduleTab.signedOut(); },
});

function openSettings() {
  el.owner.value = settings.owner;
  el.repo.value = settings.repo;
  el.branch.value = settings.branch;
  el.token.value = settings.token;
  calendarSettings.show();
  if (!el.settings.open) el.settings.showModal();
}

el.openSettings.addEventListener('click', openSettings);
/** Settings, at its part about the calendar. The keyboard stays closed until he taps a field. */
function openSignIn() {
  openSettings();
  const title = $('calendar-title');
  title.scrollIntoView({ block: 'start' });
  title.focus({ preventScroll: true });
}
for (const b of document.querySelectorAll('.to-sign-in')) b.addEventListener('click', openSignIn);
el.closeSettings.addEventListener('click', () => el.settings.close());
el.settingsForm.addEventListener('submit', () => {
  settings = {
    owner: el.owner.value.trim(), repo: el.repo.value.trim(),
    branch: el.branch.value.trim(), token: el.token.value.trim(),
  };
  saveSettings(settings);
  setStatus('Settings saved.', 'ok');
  scheduleTab.show(); // the day could not load without a token
  askTab.load();
  sendQueued();
});

// ---------- status ----------

// One line above the footer, or above what he writes while the chat is open. What went well leaves
// by itself; an error, and anything that waits for him, stays until the next message.
const OK_MS = 5000;
const FINAL_MS = 600;
const UNDO_MS = 60000; // about as long as a change stays on this phone
const KEPT = '. Offline: kept on this phone.';
let statusTimer = null;
let undo = null; // takes back the change the line tells about
let line = { text: '', stays: false, gone: null }; // what it says, without what a missing connection added

/**
 * `undo`: a function that takes the change back (its `gone` runs when it is no longer offered); `only`: do
 * it only if one of these is what the line says. `stays`: the save of a day file does not take its place.
 * `choices`: `[label, act, how?][]`, a question he answers in the line; `gone` runs when it is there no more,
 * after `act` if he has chosen. `how`: 'quiet', or 'final' for what cannot be taken back: a second tap or
 * Enter, meant for what brought the line, must not do that.
 */
// The words about signing in lead there.
const SIGN_IN = /Sign in to the calendar(?: in Settings)?\.$/;
function fillStatus(text) {
  const [words] = SIGN_IN.exec(text) ?? [];
  el.status.textContent = words ? text.slice(0, -words.length) : text;
  if (!words) return;
  const button = Object.assign(document.createElement('button'), { className: 'text-btn', type: 'button', textContent: words });
  button.addEventListener('click', openSignIn);
  el.status.append(button);
}

function setStatus(text, kind = '', { undo: back = null, only, stays = false, choices = [], gone = null } = {}) {
  if (only && !only.includes(line.text)) return;
  if (line.stays && [COPY.saved, COPY.offline].includes(text)) return;
  if (undo && text === COPY.saved) { // the line still offers to take the change back
    if (el.status.textContent.endsWith(KEPT)) el.status.textContent = el.status.textContent.slice(0, -KEPT.length);
    return;
  }
  if (undo && text === COPY.offline) { // and so it does without a connection
    if (!el.status.textContent.endsWith(KEPT)) el.status.textContent += KEPT;
    return;
  }
  clearTimeout(statusTimer);
  const old = undo;
  const { gone: left } = line;
  undo = back;
  line = { text, stays, gone };
  el.undo.hidden = !back;
  fillStatus(text);
  el.strip.dataset.kind = kind;
  if (kind === 'ok') statusTimer = setTimeout(() => setStatus(''), back ? UNDO_MS : OK_MS);
  const came = Date.now();
  el.choices.hidden = !choices.length;
  el.choices.replaceChildren(...choices.map(([label, act, how]) => {
    const button = Object.assign(document.createElement('button'), { className: how === 'quiet' ? 'text-btn' : 'plain', type: 'button', textContent: label });
    button.dataset.how = how ?? '';
    button.addEventListener('click', () => { if (how === 'final' && Date.now() - came < FINAL_MS) return; act(); setStatus(''); scheduleTab.land(); });
    return button;
  }));
  el.choices.querySelector(':scope > :not([data-how="final"])')?.focus({ preventScroll: true });
  old?.gone?.();
  left?.(text);
}
function dropUndo() { if (undo) setStatus(''); }
el.undo.addEventListener('click', () => { const back = undo; setStatus(''); back?.(); scheduleTab.land(); });

// What is still on the phone: when one of them goes, the line says nothing is left waiting.
let waiting = new Set();
async function noteWaiting() { waiting = new Set((await store.all()).map((i) => i.id)); }

// ---------- the last things sent from this phone, for the chat ----------

const KEEP = 10;
function readList(key) { try { const l = JSON.parse(localStorage.getItem(key)); return Array.isArray(l) ? l : []; } catch { return []; } }
function writeList(key, list) { try { localStorage.setItem(key, JSON.stringify(list.slice(-KEEP))); } catch { /* private mode: this session only */ } }
const CAPTURES = 'ingesture.captures';
const OUTBOX = 'ingesture.outbox'; // requests GitHub has not listed yet
const REORGANIZED = 'ingesture.reorganized'; // done on the phone at once, so no file holds them
const remember = (key, item, text) => writeList(key, [...readList(key), { id: item.id, stem: item.stem, text, sent: false }]);
function markSent(uploaded) {
  for (const key of [CAPTURES, OUTBOX]) {
    writeList(key, readList(key).map((m) => { const u = uploaded.find((x) => x.id === m.id); return u ? { ...m, sent: true, stem: u.stem } : m; }));
  }
  const typed = uploaded.find((u) => u.id === mine?.id);
  if (typed) mine = typed;
}

let requests = [];
let mine = null; // { id, stem } of the message he typed last
const talk = createTalk({ roll: $('talk-roll'), list: $('talk'), empty: $('talk-empty'), answerNode, onOther: (m, to) => deliver(m.text, to).catch((err) => setStatus(`Could not save the message: ${err.message}`, 'error')) });
const read = { requests: false, answers: false }; // whether each has been read from the vault once

function onRequests(list) {
  requests = list;
  read.requests = true;
  // Listed, or so old that the list has moved past it: the phone need not keep it any more.
  const oldest = list.at(-1)?.stem ?? '';
  writeList(OUTBOX, readList(OUTBOX).filter((o) => !o.sent || (!list.some((r) => r.stem === o.stem) && o.stem > oldest)));
  drawTalk();
}

function drawTalk() {
  talk.draw({ requests, questions: askTab.list(), captures: readList(CAPTURES), outbox: readList(OUTBOX), reorganized: readList(REORGANIZED) }, { mine: mine?.stem, open: shell.open === 'chat' && !document.hidden, whole: read.requests && read.answers });
  drawBox();
}
function drawBox() {
  const questions = scheduleTab.waiting;
  const answers = talk.fresh;
  const files = ingest ? chosen() : 0;
  el.box.firstElementChild.textContent = boxLabel({ draft: el.text.value, questions, answers, files });
  el.box.dataset.calls = String(!el.text.value.trim() && !files && !!(questions || answers));
}

// ---------- the box he writes in ----------

let ingest = false; // on: into the vault as it is; off: to the planner, or a question for his notes
let intent = null;  // where the next message goes when a link said so
const DRAFT = 'ingesture.draft';
const PARKED = 'ingesture.parked'; // drafts put aside for a link or a share that goes elsewhere
const chosen = () => (state.photo ? 1 + state.extraPhotos.length : 0) + state.files.length;

function setIngest(on) {
  ingest = on;
  el.ingest.setAttribute('aria-checked', String(on));
  el.ingestRow.hidden = !on;
  el.photoPanel.hidden = !on || !state.photo;
  el.filePanel.hidden = !on || !state.files.length;
  el.text.placeholder = on ? 'Notes for your vault…' : 'Write anything…';
  el.send.textContent = on ? 'Ingest' : 'Send';
  changed();
}
el.ingest.addEventListener('click', () => { intent = null; setIngest(!ingest); });

// Kept on the phone: opening the app again from its icon must not lose what he was writing.
function changed() {
  const text = el.text.value;
  const has = text.trim() || el.hint.value.trim() || (ingest && (chosen() || state.url));
  try {
    if (has) localStorage.setItem(DRAFT, JSON.stringify({ text, hint: el.hint.value, ingest, intent }));
    else localStorage.removeItem(DRAFT);
  } catch { /* private mode: until the app is closed */ }
  updateSendButton();
  drawBox();
}
function restoreDraft() {
  let kept = null;
  try { kept = JSON.parse(localStorage.getItem(DRAFT)); } catch { /* nothing kept */ }
  if (kept) fillBox(kept);
}
function fillBox(kept) {
  el.text.value = String(kept.text ?? '');
  el.hint.value = String(kept.hint ?? '');
  intent = ['ask', 'schedule'].includes(kept.intent) ? kept.intent : null;
  setIngest(!!kept.ingest);
}

const goesTo = () => (ingest ? 'ingest' : intent ?? '');
// One draft per place: words for his notes must not go to the planner with a link's text under them.
// The one put aside comes back when the box is empty again. Photos and files are the vault's anyway.
function park(to) {
  if (goesTo() === to || !(el.text.value.trim() || el.hint.value.trim())) return;
  writeList(PARKED, [...readList(PARKED), { text: el.text.value, hint: el.hint.value, ingest, intent }]);
  el.text.value = '';
  el.hint.value = '';
}
function unpark() {
  const list = readList(PARKED);
  const kept = list.pop();
  if (!kept || el.text.value.trim() || el.hint.value.trim()) return;
  writeList(PARKED, list);
  fillBox(kept);
}

// What he chose for the vault, in the phone's database: it holds files, localStorage only words.
// One write after the other, each with what is chosen by then.
let keeping = Promise.resolve();
function keepChosen() {
  keeping = keeping.then(() => {
    const { photo, extraPhotos, files, url, fromShare } = state;
    return chosen() || url ? store.keepDraft({ photo, extraPhotos, files, url, fromShare }) : store.keepDraft(null);
  }).catch(() => { /* no database: kept until the app is closed */ });
}
async function restoreChosen() {
  const kept = await store.draft().catch(() => null);
  if (!kept) return;
  if (kept.photo && !state.photo) setPhoto(kept.photo, kept.extraPhotos);
  state.files = [...kept.files, ...state.files];
  state.url ||= kept.url;
  state.fromShare ||= kept.fromShare;
  showFiles();
}

function updateSendButton() {
  el.send.disabled = !el.text.value.trim() && !(ingest && (state.photo || state.files.length));
}

// ---------- sending ----------

async function flushOnce() {
  const before = await store.all();
  if (!before.length) { await noteWaiting(); return; }
  if (!settings.token) {
    setStatus('Saved on this phone. Add your GitHub token in Settings to send it.', 'error');
    await noteWaiting();
    openSettings();
    return;
  }
  try {
    const upload = (args) => putUnique((u, i) => fetch(u, i), args);
    const r = await flush(store, upload, { ...settings, folder: 'inbox' });
    const left = new Set((await store.all()).map((i) => i.id));
    const sentKinds = new Set(before.filter((i) => !left.has(i.id)).map((i) => i.kind ?? 'capture'));
    markSent(r.uploaded);
    askTab.uploaded(r.uploaded);
    drawTalk();
    if (r.authError) {
      setStatus('Token rejected – open Settings', 'error');
      openSettings();
    } else if (r.left > 0) {
      setStatus('Saved on this phone. It will send when you are online.');
    } else if (r.sent > 0) {
      // Something that had waited on the phone went too: say that none is left.
      const cleared = before.some((i) => waiting.has(i.id));
      setStatus(sentKinds.has('schedule') ? COPY.sent : sentKinds.has('ask') ? ASK_COPY.sent : cleared ? 'Everything is in the vault.' : '✓ in inbox', 'ok');
    }
  } finally {
    await noteWaiting();
  }
}

// A Send pressed during an upload is picked up by one extra round right after it.
const sendQueued = coalesce(flushOnce);

function sourceOf() {
  if (state.photo) return 'photo';
  if (state.files.length) return 'file';
  if (state.fromShare) return 'share';
  return 'text';
}

// A data URL holds the bytes as base64 after its last comma (base64 has none of its own).
// FileReader builds it natively, so a 25 MB file does not go through a JavaScript string loop.
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve(url.slice(url.lastIndexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

// Several photos and files become several captures: photos first, then files. The first
// carries the text, url and hint; the others are a second apart so each gets its own file name.
async function capture() {
  el.send.disabled = true;
  try {
    const photoUse = document.querySelector('input[name="photo-use"]:checked')?.value;
    const date = new Date();
    const items = [
      ...(state.photo ? [state.photo, ...state.extraPhotos].map((photo) => ({ photo })) : []),
      ...state.files.map((file) => ({ file })),
    ];
    if (!items.length) items.push({});
    // Everything is read before anything is queued, so a file that cannot be read queues nothing.
    for (const it of items) {
      if (it.photo) it.jpg = await resizeToJpegB64(it.photo);
      if (it.file) it.attachment = { b64: await fileToBase64(it.file), ext: originalExt(it.file.name) };
    }
    for (let i = 0; i < items.length; i++) {
      const first = i === 0;
      const { photo, file, jpg, attachment } = items[i];
      const text = first ? el.text.value.trim() : '';
      const item = await enqueue(store, {
        date: new Date(date.getTime() + i * 1000),
        source: first ? sourceOf() : file ? 'file' : 'share',
        text,
        url: first ? state.url || undefined : undefined,
        hint: first ? el.hint.value.trim() || undefined : undefined,
        fileName: file?.name,
        photoUse: photo ? photoUse : undefined,
      }, jpg, undefined, attachment);
      remember(CAPTURES, item, text || file?.name || (photo ? 'Photo' : state.url));
    }
    resetForm();
    drawTalk();
    talk.toEnd();
    setStatus('Sending…');
    await sendQueued();
  } catch (err) {
    setStatus(`Could not save the capture: ${err.message}`, 'error');
    updateSendButton();
  }
}

/** Words he sent somewhere else, as a capture too. */
async function keepThought(text) {
  const item = await enqueue(store, { date: new Date(), source: 'text', text });
  remember(CAPTURES, item, text);
  mine = item;
  setStatus('Sending…');
  await sendQueued();
}

/** One message to the planner ('schedule'), to his notes ('ask') or into the vault ('ingest'). */
async function deliver(text, kind) {
  if (kind === 'ingest') await keepThought(text);
  else mine = kind === 'ask' ? await askTab.ask(text) : await scheduleTab.request(text);
  drawTalk();
  talk.toEnd();
}

/** "Reorganize my day", and nothing more: done at once, and it stays in the chat with what came of it. */
function reorganize(text) {
  let reply;
  const wrong = scheduleTab.reorganize((said) => { reply = said; });
  if (wrong === SAY.dayUnknown) return false; // the planner reads the day itself
  if (wrong) setStatus(wrong, wrong === FITS ? 'ok' : 'error');
  const stem = tallinnIso(new Date()).slice(0, 19).replace('T', '-').replaceAll(':', '');
  writeList(REORGANIZED, [...readList(REORGANIZED), { id: String(Date.now()), stem, text, reply: wrong ?? reply }]);
  shell.close();
  drawTalk();
  return true;
}

async function send() {
  if (ingest) { await capture(); return; }
  const text = el.text.value.trim();
  if (!text) return;
  const kind = intent ?? routeOf(text);
  // Only the words went: a photo or a file he had chosen for the vault stays.
  el.text.value = '';
  intent = null;
  changed();
  if (isReorganize(text) && calendarStore.can('rest') && reorganize(text)) { unpark(); return; }
  try {
    await deliver(text, kind);
    unpark();
  } catch (err) {
    if (!el.text.value) { el.text.value = text; changed(); }
    setStatus(`Could not save the message: ${err.message}`, 'error');
  }
}

function resetForm() {
  el.text.value = '';
  el.hint.value = '';
  clearPhoto();
  clearFiles();
  state.fromShare = false;
  state.url = '';
  intent = null;
  keepChosen();
  changed();
  unpark();
}

el.send.addEventListener('click', send);
for (const box of [el.text, el.hint]) box.addEventListener('input', changed);

// ---------- photo ----------

const photoUses = () => [...document.querySelectorAll('input[name="photo-use"]')];

function setPhoto(blob, extras = []) {
  state.photo = blob;
  state.extraPhotos = extras;
  if (el.photoPreview.src) URL.revokeObjectURL(el.photoPreview.src);
  el.photoPreview.src = URL.createObjectURL(blob);
  el.photoMore.hidden = extras.length === 0;
  el.photoMore.textContent = `+${extras.length} more photo${extras.length === 1 ? '' : 's'}`;
  el.removePhoto.textContent = extras.length ? 'Remove photos' : 'Remove photo';
  el.photoPanel.hidden = !ingest;
  keepChosen();
  changed();
}

function clearPhoto() {
  if (el.photoPreview.src) URL.revokeObjectURL(el.photoPreview.src);
  el.photoPreview.removeAttribute('src');
  state.photo = null;
  state.extraPhotos = [];
  el.photoMore.hidden = true;
  el.photo.value = '';
  for (const r of photoUses()) r.checked = false;
  el.photoPanel.hidden = true;
  keepChosen();
  changed();
}

el.photo.addEventListener('change', () => {
  if (el.photo.files[0]) setPhoto(el.photo.files[0]);
});
el.removePhoto.addEventListener('click', clearPhoto);

// ---------- files ----------

const MIB = 1024 * 1024;

// Names come from the phone's files and are shown with textContent, never as HTML.
function showFiles() {
  el.fileList.replaceChildren(...state.files.map((f) => {
    const li = document.createElement('li');
    const size = document.createElement('span');
    size.textContent = ` · ${Math.max(0.1, f.size / MIB).toFixed(1)} MB`;
    li.append(f.name, size);
    return li;
  }));
  el.filePanel.hidden = !ingest || state.files.length === 0;
  keepChosen();
  changed();
}

function clearFiles() {
  state.files = [];
  el.file.value = '';
  showFiles();
}

// Images take the photo path, so they are resized and can be summarized like any photo.
// Other files are kept as they are; one too big for an upload is refused here, not at Send.
el.file.addEventListener('change', () => {
  const chosen = [...el.file.files];
  el.file.value = ''; // so choosing the same file again still fires 'change'
  const images = chosen.filter((f) => isImage(f.type));
  if (images.length) setPhoto(images[0], images.slice(1));
  const others = chosen.filter((f) => !isImage(f.type));
  const refused = others.filter((f) => tooLarge(f.size));
  state.files = [...state.files, ...others.filter((f) => !tooLarge(f.size))];
  showFiles();
  if (refused.length) setStatus(refused.map((f) => `"${f.name}" is over 25 MB and was not added.`).join(' '), 'error');
});
el.removeFiles.addEventListener('click', clearFiles);

// ---------- the day, the chat and the colours ----------

const app = $('app');
const scheduleTab = createScheduleTab({
  getSettings: () => settings,
  fetchFn: (u, i) => fetch(u, i),
  setStatus, dropUndo, enqueueRequest, onRequests,
  store: calendarStore, waiting: calendarWaiting,
  onDraw: () => drawBox(),
  onApply: () => shell.close(),
});

// A request for the planner, from the chat, from a button in the day, or from the notes to check.
async function enqueueRequest(text, onQueued) {
  const item = await enqueue(store, { date: new Date(), source: 'schedule', text }, undefined, { folder: 'schedule/inbox', kind: 'schedule' });
  onQueued?.(); // stored on the phone now: sent later even if the app closes
  remember(OUTBOX, item, text);
  drawTalk();
  setStatus('Sending…');
  await sendQueued();
  return readList(OUTBOX).find((o) => o.id === item.id) ?? item; // sending may have changed its name
}

const askTab = createAskTab({
  root: $('chat'),
  getSettings: () => settings,
  fetchFn: (u, i) => fetch(u, i),
  setStatus,
  async enqueueQuestion(text) {
    const item = await enqueue(store, { date: new Date(), source: 'ask', text }, undefined, { folder: 'inbox', kind: 'ask' });
    setStatus('Sending…');
    return item;
  },
  sendQueued: () => sendQueued(),
  enqueueRequest: (text) => scheduleTab.request(text),
  onChange: () => drawTalk(),
});

const shell = createShell({
  app, view: scheduleTab,
  onSheet(name) {
    if (name === 'chat') { drawTalk(); talk.toEnd(); return; }
    // Closed with nothing in it: next time the chat starts plain again.
    if (!el.text.value.trim() && !el.hint.value.trim() && !chosen()) { intent = null; if (ingest) setIngest(false); unpark(); }
    drawBox();
  },
});
scheduleTab.sync = shell.sync;
calendarStore.useRepair(scheduleTab.rest, scheduleTab.readyFor);

el.box.addEventListener('click', () => {
  const asked = el.box.dataset.calls === 'true';
  shell.show('chat');
  // Straight away, inside the tap: only then does a phone bring up its keyboard. When a question
  // or an answer waits, that is what he came to read.
  if (!asked) el.text.focus({ preventScroll: true });
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  drawTalk();
  calendarStore.flush();
  if (Date.now() - calendarReadAt >= READ_AGAIN_MS) readCalendar();
});

createLook($('looks'));

// ---------- shared from another app (filled in by sw.js) ----------

async function takeShared() {
  // params, not location.search: the start-up code may already have cleared the address (#text=).
  if (params.get('shared') !== '1') return;
  history.replaceState(null, '', location.pathname);
  const shared = await readSharedOnce();
  if (!shared) return;
  const parts = [shared.title, shared.text].filter((s) => s && s.trim() && s.trim() !== shared.url);
  const url = shared.url || (shared.text || '').match(/https?:\/\/\S+/)?.[0] || '';
  // A capture names one address; one from an earlier share, not sent yet, stays that one.
  if (state.url && url && url !== state.url && !parts.join().includes(url)) parts.push(url);
  // Below a draft for the vault he had not sent yet, never over it, nor over its photos.
  park('ingest');
  el.text.value = appendText(el.text.value, parts.join('\n'));
  state.url ||= url;
  state.fromShare = true;
  setIngest(true);
  const images = shared.images ?? (shared.image ? [shared.image] : []); // old worker stored one `image`
  const photos = [...(state.photo ? [state.photo, ...state.extraPhotos] : []), ...images];
  if (images.length) setPhoto(photos[0], photos.slice(1));
  else keepChosen();
  shell.show('chat');
  setStatus(images.length ? 'Shared item ready. Pick what the photo is for, then send.' : 'Shared item ready. Add a note if you like, then send.');
}

function readSharedOnce() {
  return new Promise((resolve) => {
    const req = indexedDB.open('ingesture', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('shared')) db.createObjectStore('shared', { keyPath: 'id' });
    };
    req.onerror = () => resolve(null);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('shared', 'readwrite');
      const os = tx.objectStore('shared');
      const get = os.get('latest');
      get.onsuccess = () => { os.delete('latest'); };
      tx.oncomplete = () => { db.close(); resolve(get.result ?? null); };
      tx.onerror = () => { db.close(); resolve(null); };
    };
  });
}

// ---------- text from a link ----------

// Opens the chat with the text below any draft; never sends it. `tab`: where the link wants it to go.
function openFromLink(tab, text) {
  if (tab) park(tab);
  if (text) el.text.value = appendText(el.text.value, text);
  intent = ['ask', 'schedule'].includes(tab) ? tab : null;
  setIngest(tab === 'ingest' || (!tab && ingest));
  shell.show('chat');
}
const reportCut = () => setStatus('Text cut to 2,000 characters.');

// An app that is already open is not reloaded when a link changes only the fragment (#text=).
window.addEventListener('hashchange', () => {
  const found = linkText('', location.hash);
  history.replaceState(null, '', location.pathname + location.search);
  if (!found) return;
  openFromLink(intent ?? (ingest ? 'ingest' : null), found.text);
  if (found.cut) reportCut();
});

// ---------- start ----------

window.addEventListener('online', () => {
  sendQueued();
  scheduleTab.savePending(); // skips marked while offline
  calendarStore.flush();
  readCalendar();
  scheduleTab.readAgain();
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* app still works online */ });
}

// The app always opens on the day, from its icon too: anything else lies on top of it.
(async () => {
  // Also drops the #text= fragment: a reload must not jump again or add the text again.
  history.replaceState(null, '', location.pathname);
  readCalendar();
  calendarStore.flush();
  restoreDraft();
  unpark();
  const restored = restoreChosen().then(() => { if (chosen() && !ingest && !el.text.value.trim()) setIngest(true); });
  drawTalk();
  const tab = params.get('tab');
  const focus = params.get('focus') === '1';
  if (fromLink || tab === 'ingest' || tab === 'ask' || (tab === 'schedule' && focus)) openFromLink(tab, fromLink?.text);
  // ?focus=1 (home-screen shortcut): the cursor is in the box, ready for Wispr Flow.
  if (focus) el.text.focus();
  await Promise.all([scheduleTab.show(), askTab.load().then(() => { read.answers = true; drawTalk(); }), restored.then(takeShared)]);
  updateSendButton();
  // Whatever is in the queue now was left from an earlier visit: it has been waiting. What is not in
  // it any more did go out, even if the app was closed before it could write that down.
  const unsent = [...readList(CAPTURES), ...readList(OUTBOX), ...askTab.list().map((q) => ({ ...q, kind: 'ask' }))].filter((m) => !m.sent);
  await noteWaiting();
  const gone = unsent.filter((m) => !waiting.has(m.id));
  if (gone.length) { markSent(gone); askTab.uploaded(gone); drawTalk(); }
  if (!settings.token && !el.settings.open) openSettings();
  else await sendQueued();
  // Last, so the loading and sending messages do not replace this one.
  if (fromLink?.cut) reportCut();
})();
