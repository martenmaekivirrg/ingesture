import { idbStore, enqueue, flush } from './lib/queue.mjs';
import { putUnique } from './lib/github.mjs';
import { createTabs, createScheduleTab, rememberedTab, COPY } from './schedule-tab.mjs';
import { createAskTab, ASK_COPY } from './ask-tab.mjs';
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
  send: $('send'), status: $('status'), queued: $('queued'),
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

function openSettings() {
  el.owner.value = settings.owner;
  el.repo.value = settings.repo;
  el.branch.value = settings.branch;
  el.token.value = settings.token;
  if (!el.settings.open) el.settings.showModal();
}

el.openSettings.addEventListener('click', openSettings);
el.closeSettings.addEventListener('click', () => el.settings.close());
el.settingsForm.addEventListener('submit', () => {
  settings = {
    owner: el.owner.value.trim(), repo: el.repo.value.trim(),
    branch: el.branch.value.trim(), token: el.token.value.trim(),
  };
  saveSettings(settings);
  setStatus('Settings saved.');
  if (activeTab === 'schedule') scheduleTab.show(); // the day could not load without a token
  sendQueued();
});

// ---------- status ----------

// Each tab has its own status line; shared messages go to the one on screen.
let activeTab = 'ingest';
const statusLines = { ingest: el.status, schedule: $('schedule-status'), ask: $('ask-status') };

function setStatus(text, kind = '', tab = activeTab) {
  const line = statusLines[tab];
  line.textContent = text;
  line.className = `status ${kind}`.trim();
}

// The captures still on the phone after the last send round (offline, no token, or left from an
// earlier visit): when one of them goes, the status line says nothing is left waiting.
let waiting = new Set();

async function showQueued() {
  const items = await store.all();
  waiting = new Set(items.map((i) => i.id));
  const n = items.length;
  el.queued.hidden = n === 0;
  el.queued.textContent = n ? `queued (${n})` : '';
}

function updateSendButton() {
  el.send.disabled = !el.text.value.trim() && !state.photo && !state.files.length;
}

// ---------- sending ----------

async function flushOnce() {
  const before = await store.all();
  if (!before.length) { await showQueued(); return; }
  if (!settings.token) {
    setStatus('Saved on this phone. Add your GitHub token in Settings to send it.', 'error');
    await showQueued();
    openSettings();
    return;
  }
  try {
    const upload = (args) => putUnique((u, i) => fetch(u, i), args);
    const r = await flush(store, upload, { ...settings, folder: 'inbox' });
    const left = new Set((await store.all()).map((i) => i.id));
    const sentKinds = new Set(before.filter((i) => !left.has(i.id)).map((i) => i.kind ?? 'capture'));
    askTab.uploaded(r.uploaded);
    if (r.authError) {
      setStatus('Token rejected – open Settings', 'error');
      openSettings();
    } else if (r.left > 0) {
      setStatus('Saved on this phone. It will send when you are online.');
    } else if (r.sent > 0 && activeTab === 'ask' && sentKinds.has('ask')) {
      setStatus(ASK_COPY.sent, 'ok');
    } else if (r.sent > 0) {
      const schedule = sentKinds.has('schedule') && (activeTab === 'schedule' || !sentKinds.has('capture'));
      // A capture that had waited on the phone went too: the queued count goes, so say none is left.
      const cleared = before.some((i) => waiting.has(i.id));
      setStatus(schedule ? COPY.sent : cleared ? 'Everything is in the vault.' : '✓ in inbox', 'ok');
    }
  } finally {
    await showQueued();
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
async function send() {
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
      await enqueue(store, {
        date: new Date(date.getTime() + i * 1000),
        source: first ? sourceOf() : file ? 'file' : 'share',
        text: first ? el.text.value.trim() : '',
        url: first ? state.url || undefined : undefined,
        hint: first ? el.hint.value.trim() || undefined : undefined,
        fileName: file?.name,
        photoUse: photo ? photoUse : undefined,
      }, jpg, undefined, attachment);
    }
    resetForm();
    setStatus('Sending…');
    await sendQueued();
  } catch (err) {
    setStatus(`Could not save the capture: ${err.message}`, 'error');
    updateSendButton();
  }
}

function resetForm() {
  el.text.value = '';
  el.hint.value = '';
  clearPhoto();
  clearFiles();
  state.fromShare = false;
  state.url = '';
  updateSendButton();
}

el.send.addEventListener('click', send);
el.text.addEventListener('input', updateSendButton);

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
  el.photoPanel.hidden = false;
  updateSendButton();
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
  updateSendButton();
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
  el.filePanel.hidden = state.files.length === 0;
  updateSendButton();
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

// ---------- today's date, above the Ingest prompt ----------

const dateParts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Tallinn', weekday: 'long', day: 'numeric', month: 'long' });
function showToday() {
  const p = Object.fromEntries(dateParts.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  $('today').textContent = `${p.weekday}, ${p.day} ${p.month}`; // "Saturday, 28 November"
}
showToday();
// The app stays open for days on a phone: refresh the date when it comes back to the screen.
document.addEventListener('visibilitychange', () => { if (!document.hidden) showToday(); });

// ---------- tabs ----------

const scheduleTab = createScheduleTab({
  root: $('tab-schedule'),
  getSettings: () => settings,
  fetchFn: (u, i) => fetch(u, i),
  setStatus: (text, kind) => setStatus(text, kind, 'schedule'),
  enqueueRequest: (text, onQueued) => enqueueRequest(text, 'schedule', onQueued),
});

// A Schedule request, from the Schedule tab or from the Review list's decisions (Ask tab).
async function enqueueRequest(text, tab, onQueued) {
  await enqueue(store, { date: new Date(), source: 'schedule', text }, undefined, { folder: 'schedule/inbox', kind: 'schedule' });
  onQueued?.(); // stored on the phone now: sent later even if the app closes
  setStatus('Sending…', '', tab);
  await sendQueued();
}

const askTab = createAskTab({
  root: $('tab-ask'),
  sheet: $('answer-sheet'),
  getSettings: () => settings,
  fetchFn: (u, i) => fetch(u, i),
  setStatus: (text, kind) => setStatus(text, kind, 'ask'),
  async enqueueQuestion(text) {
    const item = await enqueue(store, { date: new Date(), source: 'ask', text }, undefined, { folder: 'inbox', kind: 'ask' });
    setStatus('Sending…', '', 'ask');
    return item;
  },
  sendQueued: () => sendQueued(),
  enqueueRequest: (text) => enqueueRequest(text, 'ask'),
});

const tabs = createTabs({
  initial: ['ingest', 'schedule', 'ask'].includes(params.get('tab')) ? params.get('tab') : rememberedTab(),
  onChange(name) {
    activeTab = name;
    if (name === 'schedule') return scheduleTab.show();
    if (name === 'ask') return askTab.show();
    return undefined;
  },
});

// ---------- shared from another app (filled in by sw.js) ----------

async function takeShared() {
  // params, not location.search: the start-up code may already have cleared the address (#text=).
  if (params.get('shared') !== '1') return;
  history.replaceState(null, '', location.pathname);
  const shared = await readSharedOnce();
  if (!shared) return;
  const parts = [shared.title, shared.text].filter((s) => s && s.trim() && s.trim() !== shared.url);
  el.text.value = parts.join('\n');
  state.url = shared.url || '';
  if (!state.url) {
    const found = (shared.text || '').match(/https?:\/\/\S+/);
    if (found) state.url = found[0];
  }
  state.fromShare = true;
  const images = shared.images ?? (shared.image ? [shared.image] : []); // old worker stored one `image`
  if (images.length) setPhoto(images[0], images.slice(1));
  updateSendButton();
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

const boxes = { ingest: el.text, schedule: $('schedule-text'), ask: $('ask-text') };

// Puts the text below any draft in the open tab's box; never sends it. The input event lets
// each tab enable its own Send button, as if the text had been typed.
function fillFromLink(text) {
  const box = boxes[tabs.current] ?? el.text;
  box.value = appendText(box.value, text);
  box.dispatchEvent(new Event('input', { bubbles: true }));
}

// Says the text was cut, unless the line already shows an error, which matters more.
function reportCut() {
  if (!statusLines[tabs.current].classList.contains('error')) setStatus('Text cut to 2,000 characters.', '', tabs.current);
}

// An app that is already open is not reloaded when a link changes only the fragment (#text=).
window.addEventListener('hashchange', () => {
  const found = linkText('', location.hash);
  history.replaceState(null, '', location.pathname + location.search);
  if (!found) return;
  fillFromLink(found.text);
  if (found.cut) reportCut();
});

// ---------- start ----------

window.addEventListener('online', () => {
  sendQueued();
  scheduleTab.savePending(); // skips marked while offline
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* app still works online */ });
}

(async () => {
  if (params.has('tab') || params.has('focus') || params.has('view') || params.has('text') || location.hash) {
    // Also drops the #text= fragment: a reload must not jump again or add the text again.
    history.replaceState(null, '', location.pathname);
  }
  if (fromLink) fillFromLink(fromLink.text);
  // ?focus=1 (home-screen shortcut): the cursor is in the box, ready for Wispr Flow.
  if (params.get('focus') === '1') (boxes[tabs.current] ?? el.text).focus();
  await tabs.ready;
  await takeShared();
  updateSendButton();
  // Whatever is in the queue now was left from an earlier visit: it has been waiting.
  await showQueued();
  if (!settings.token && !el.settings.open) openSettings();
  else await sendQueued();
  // Last, so the tab's loading and sending messages do not replace this one.
  if (fromLink?.cut) reportCut();
})();
