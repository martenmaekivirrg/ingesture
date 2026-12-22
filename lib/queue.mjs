// Offline-safe queue: every capture is stored first, then uploaded.
// Nothing leaves the queue until GitHub confirms the file exists.

import { makeStem, buildMarkdown, utf8ToBase64 } from './capture.mjs';
import { commitMessage } from './github.mjs';

// Item: { id, stem, md (text), jpgB64?, jpgDone, fileB64?, fileExt?, fileDone?, createdAt, folder?, kind? }
// Items queued before folder/kind existed lack them; flush falls back to settings.folder and 'capture'.
// Items queued before files existed lack fileDone; a missing fileDone means there is no file to send.

export function memoryStore() {
  const items = new Map();
  return {
    async add(item) { items.set(item.id, structuredClone(item)); },
    async all() { return [...items.values()].map((i) => structuredClone(i)).sort(byAge); },
    async update(item) { items.set(item.id, structuredClone(item)); },
    async remove(id) { items.delete(id); },
  };
}

export function idbStore(dbName = 'ingesture') {
  const open = () => new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('shared')) db.createObjectStore('shared', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const run = async (mode, fn, name = 'queue') => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(name, mode);
      const req = fn(tx.objectStore(name));
      tx.oncomplete = () => { db.close(); resolve(req?.result); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  };
  return {
    add: (item) => run('readwrite', (s) => s.put(item)),
    update: (item) => run('readwrite', (s) => s.put(item)),
    remove: (id) => run('readwrite', (s) => s.delete(id)),
    all: async () => ((await run('readonly', (s) => s.getAll())) ?? []).sort(byAge),
    /** The photos, files and address chosen for the message he is still writing; null forgets them. */
    keepDraft: (chosen) => run('readwrite', (s) => (chosen ? s.put({ id: 'draft', ...chosen }) : s.delete('draft')), 'shared'),
    draft: () => run('readonly', (s) => s.get('draft'), 'shared'),
  };
}

function byAge(a, b) {
  return a.createdAt - b.createdAt;
}

// `attachment` ({ b64, ext }) is any original file (a PDF, a document ...) that travels before the md names it.
export async function enqueue(store, capture, jpgB64, { folder = 'inbox', kind = 'capture' } = {}, attachment) {
  const stem = makeStem(capture.date, capture.source);
  const md = buildMarkdown({
    ...capture,
    image: jpgB64 ? `${stem}.jpg` : capture.image,
    file: attachment ? `${stem}.${attachment.ext}` : capture.file,
  });
  const item = {
    id: `${stem}-${Math.random().toString(36).slice(2, 8)}`,
    stem,
    md,
    jpgB64: jpgB64 ?? null,
    jpgDone: !jpgB64,
    fileB64: attachment?.b64 ?? null,
    fileExt: attachment?.ext ?? null,
    fileDone: !attachment,
    createdAt: capture.date.getTime(),
    folder,
    kind,
  };
  await store.add(item);
  return item;
}

const fileStem = (path, ext) => path.split('/').pop().slice(0, -ext.length);

// Uploads one original (the jpg or the file) before the md that names it. GitHub renames a clashing
// name to `-2`; the stem and the md's front-matter line then follow, so the md never points at a missing file.
// Returns null on success, 'auth' when the token is refused, 'skip' to leave the item for the next flush.
async function uploadOriginal(store, item, { b64Key, doneKey, ext, frontKey }, { uploadFn, repo, folder, word }) {
  const r = await uploadFn({
    ...repo, path: `${folder}/${item.stem}.${ext}`, contentB64: item[b64Key], message: commitMessage(item.stem, word),
  });
  if (!r.ok) return r.kind === 'auth' ? 'auth' : 'skip';
  const finalStem = fileStem(r.path, `.${ext}`);
  if (finalStem !== item.stem) {
    item.md = item.md.replace(`${frontKey}: "${item.stem}.${ext}"`, `${frontKey}: "${finalStem}.${ext}"`);
    item.stem = finalStem;
  }
  item[doneKey] = true;
  item[b64Key] = null;
  await store.update(item);
  return null;
}

export async function flush(store, uploadFn, settings) {
  const { folder: defaultFolder = 'inbox', ...repo } = settings;
  let sent = 0;
  const uploaded = []; // { id, kind, stem } with the final stem, so the Ask tab can find its answer
  for (const item of await store.all()) {
    // Journal mode was removed (2026-12-06). A page queued by an older version is private and
    // must never go to inbox/ as a capture, so it stays on the phone untouched.
    if (item.kind === 'journal') continue;
    const folder = item.folder ?? defaultFolder;
    const kind = item.kind ?? 'capture';
    // A question is a capture to the vault's workflow: only `ingesture: capture …` starts the filing routine.
    const word = kind === 'ask' ? 'capture' : kind;
    const ctx = { uploadFn, repo, folder, word };
    const originals = [
      { pending: !item.jpgDone, b64Key: 'jpgB64', doneKey: 'jpgDone', ext: 'jpg', frontKey: 'image' },
      { pending: item.fileDone === false, b64Key: 'fileB64', doneKey: 'fileDone', ext: item.fileExt, frontKey: 'file' },
    ];
    let stop = null;
    for (const original of originals) {
      if (!original.pending) continue;
      stop = await uploadOriginal(store, item, original, ctx);
      if (stop) break;
    }
    if (stop === 'auth') return { sent, left: (await store.all()).length, authError: true, uploaded };
    if (stop) continue;
    const r = await uploadFn({
      ...repo, path: `${folder}/${item.stem}.md`, contentB64: utf8ToBase64(item.md), message: commitMessage(item.stem, word),
    });
    if (r.ok) {
      await store.remove(item.id);
      uploaded.push({ id: item.id, kind, stem: r.path ? fileStem(r.path, '.md') : item.stem });
      sent++;
    } else if (r.kind === 'auth') {
      return { sent, left: (await store.all()).length, authError: true, uploaded };
    }
  }
  return { sent, left: (await store.all()).length, authError: false, uploaded };
}
