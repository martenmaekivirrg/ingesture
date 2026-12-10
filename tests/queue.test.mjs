import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryStore, enqueue, flush } from '../lib/queue.mjs';

const SETTINGS = { owner: 'o', repo: 'r', branch: 'main', token: 't', folder: 'inbox' };
const T1 = new Date('2026-11-24T16:05:09Z'); // stem 2026-11-24-180509-*
const T2 = new Date('2026-11-24T16:06:00Z'); // stem 2026-11-24-180600-*

const decode = (b64) => Buffer.from(b64, 'base64').toString('utf8');
// flush also reports what it uploaded; most tests only look at the counts.
const counts = ({ sent, left, authError }) => ({ sent, left, authError });

// Fake uploader: answers each call from the script, defaulting to success.
function fakeUpload(script = {}) {
  const calls = [];
  const fn = async (args) => {
    calls.push(args);
    const answer = script[args.path]?.shift?.() ?? { ok: true, path: args.path };
    return typeof answer === 'function' ? answer(args) : answer;
  };
  fn.calls = calls;
  return fn;
}

test('a text capture is uploaded as inbox/<stem>.md and removed from the queue', async () => {
  const store = memoryStore();
  await enqueue(store, { date: T1, source: 'text', text: 'Hello' });
  const up = fakeUpload();
  assert.deepEqual(counts(await flush(store, up, SETTINGS)), { sent: 1, left: 0, authError: false });
  assert.equal(up.calls[0].path, 'inbox/2026-11-24-180509-text.md');
  assert.match(decode(up.calls[0].contentB64), /source: text\n---\n\nHello\n$/);
  assert.equal(up.calls[0].message, 'ingesture: capture 2026-11-24-180509-text');
  assert.equal(up.calls[0].token, 't');
});

test('a network failure keeps the item unchanged for the next flush', async () => {
  const store = memoryStore();
  await enqueue(store, { date: T1, source: 'voice', text: 'Idea' });
  const before = structuredClone(await store.all());
  const up = fakeUpload({ 'inbox/2026-11-24-180509-voice.md': [{ ok: false, kind: 'network' }] });
  assert.deepEqual(counts(await flush(store, up, SETTINGS)), { sent: 0, left: 1, authError: false });
  assert.deepEqual(await store.all(), before);
});

test('a photo uploads the jpg first, then the md that names it', async () => {
  const store = memoryStore();
  await enqueue(store, { date: T1, source: 'photo', text: '', photoUse: 'show' }, 'SlBH');
  const up = fakeUpload();
  await flush(store, up, SETTINGS);
  assert.deepEqual(up.calls.map((c) => c.path), ['inbox/2026-11-24-180509-photo.jpg', 'inbox/2026-11-24-180509-photo.md']);
  assert.equal(up.calls[0].contentB64, 'SlBH');
  assert.match(decode(up.calls[1].contentB64), /image: "2026-11-24-180509-photo\.jpg"\nphoto_use: show/);
});

test('when the jpg succeeds but the md fails, the retry uploads only the md', async () => {
  const store = memoryStore();
  await enqueue(store, { date: T1, source: 'photo', text: 'x' }, 'SlBH');
  await flush(store, fakeUpload({ 'inbox/2026-11-24-180509-photo.md': [{ ok: false, kind: 'other', status: 500 }] }), SETTINGS);
  assert.equal((await store.all())[0].jpgDone, true);
  const up2 = fakeUpload();
  assert.deepEqual(counts(await flush(store, up2, SETTINGS)), { sent: 1, left: 0, authError: false });
  assert.deepEqual(up2.calls.map((c) => c.path), ['inbox/2026-11-24-180509-photo.md']);
});

test('if the jpg was renamed to -2, the md follows the new name', async () => {
  const store = memoryStore();
  await enqueue(store, { date: T1, source: 'photo', text: '' }, 'SlBH');
  const up = fakeUpload({
    'inbox/2026-11-24-180509-photo.jpg': [{ ok: true, path: 'inbox/2026-11-24-180509-photo-2.jpg' }],
  });
  await flush(store, up, SETTINGS);
  assert.equal(up.calls[1].path, 'inbox/2026-11-24-180509-photo-2.md');
  assert.match(decode(up.calls[1].contentB64), /image: "2026-11-24-180509-photo-2\.jpg"/);
});

const PDF = { b64: 'UERG', ext: 'pdf' };
const PDF_STEM = '2026-11-24-180509-file';

test('a file uploads the original first, then the md that names it', async () => {
  const store = memoryStore();
  await enqueue(store, { date: T1, source: 'file', text: '', fileName: 'Notes.pdf' }, undefined, {}, PDF);
  const up = fakeUpload();
  await flush(store, up, SETTINGS);
  assert.deepEqual(up.calls.map((c) => c.path), [`inbox/${PDF_STEM}.pdf`, `inbox/${PDF_STEM}.md`]);
  assert.equal(up.calls[0].contentB64, 'UERG');
  assert.match(decode(up.calls[1].contentB64), new RegExp(`file: "${PDF_STEM}\\.pdf"\\nfile_name: "Notes\\.pdf"`));
});

test('a file renamed to -2 on upload is renamed in the md too', async () => {
  const store = memoryStore();
  await enqueue(store, { date: T1, source: 'file', text: '', fileName: 'Notes.pdf' }, undefined, {}, PDF);
  const up = fakeUpload({
    [`inbox/${PDF_STEM}.pdf`]: [{ ok: true, path: `inbox/${PDF_STEM}-2.pdf` }],
  });
  await flush(store, up, SETTINGS);
  assert.equal(up.calls[1].path, `inbox/${PDF_STEM}-2.md`);
  assert.match(decode(up.calls[1].contentB64), new RegExp(`file: "${PDF_STEM}-2\\.pdf"`));
});

test('when the md fails after the original, the next flush sends only the md', async () => {
  const store = memoryStore();
  await enqueue(store, { date: T1, source: 'file', text: '', fileName: 'Notes.pdf' }, undefined, {}, PDF);
  await flush(store, fakeUpload({ [`inbox/${PDF_STEM}.md`]: [{ ok: false, kind: 'other', status: 500 }] }), SETTINGS);
  const stored = (await store.all())[0];
  assert.equal(stored.fileDone, true);
  assert.equal(stored.fileB64, null);
  const up2 = fakeUpload();
  await flush(store, up2, SETTINGS);
  assert.deepEqual(up2.calls.map((c) => c.path), [`inbox/${PDF_STEM}.md`]);
});

test('an auth error stops the flush before the next item', async () => {
  const store = memoryStore();
  await enqueue(store, { date: T1, source: 'text', text: 'a' });
  await enqueue(store, { date: T2, source: 'text', text: 'b' });
  const up = fakeUpload({ 'inbox/2026-11-24-180509-text.md': [{ ok: false, kind: 'auth', status: 401 }] });
  assert.deepEqual(counts(await flush(store, up, SETTINGS)), { sent: 0, left: 2, authError: true });
  assert.equal(up.calls.length, 1);
});

test('items are sent oldest first', async () => {
  const store = memoryStore();
  await enqueue(store, { date: T2, source: 'text', text: 'second' });
  await enqueue(store, { date: T1, source: 'text', text: 'first' });
  const up = fakeUpload();
  await flush(store, up, SETTINGS);
  assert.deepEqual(up.calls.map((c) => c.path), ['inbox/2026-11-24-180509-text.md', 'inbox/2026-11-24-180600-text.md']);
});

test('a schedule request is uploaded to schedule/inbox with the schedule commit kind', async () => {
  const store = memoryStore();
  await enqueue(store, { date: T1, source: 'schedule', text: 'No gym today' }, undefined, { folder: 'schedule/inbox', kind: 'schedule' });
  const up = fakeUpload();
  await flush(store, up, SETTINGS);
  assert.equal(up.calls[0].path, 'schedule/inbox/2026-11-24-180509-schedule.md');
  assert.equal(up.calls[0].message, 'ingesture: schedule 2026-11-24-180509-schedule');
});

test('old queued items without folder still go to inbox', async () => {
  const store = memoryStore();
  await store.add({ id: 'old-1', stem: '2026-11-24-180509-text', md: 'x', jpgB64: null, jpgDone: true, createdAt: T1.getTime() });
  const up = fakeUpload();
  await flush(store, up, SETTINGS);
  assert.equal(up.calls[0].path, 'inbox/2026-11-24-180509-text.md');
  assert.equal(up.calls[0].message, 'ingesture: capture 2026-11-24-180509-text');
});

test('a journal page queued by an older version is kept, never uploaded as a capture', async () => {
  const store = memoryStore();
  await enqueue(store, { date: T1, source: 'text', text: 'Hello' });
  await store.add({ id: 'old-journal', kind: 'journal', createdAt: T2.getTime(), pages: [{ role: 'private', jpgB64: 'QQ==' }] });
  const up = fakeUpload();
  assert.deepEqual(counts(await flush(store, up, SETTINGS)), { sent: 1, left: 1, authError: false });
  assert.deepEqual(up.calls.map((c) => c.path), ['inbox/2026-11-24-180509-text.md']);
});

test('an ask item is committed as a capture, so the filing routine starts', async () => {
  const store = memoryStore();
  await enqueue(store, { date: T1, source: 'ask', text: 'What did Maltz say?' }, undefined, { folder: 'inbox', kind: 'ask' });
  const up = fakeUpload();
  await flush(store, up, SETTINGS);
  assert.equal(up.calls.length, 1);
  assert.equal(up.calls[0].path, 'inbox/2026-11-24-180509-ask.md');
  assert.equal(up.calls[0].message, 'ingesture: capture 2026-11-24-180509-ask');
  assert.match(decode(up.calls[0].contentB64), /source: ask\n---\n\nWhat did Maltz say\?\n$/);
});

test('flush reports what it uploaded, with the final stem', async () => {
  const store = memoryStore();
  const item = await enqueue(store, { date: T1, source: 'ask', text: 'q' }, undefined, { folder: 'inbox', kind: 'ask' });
  const up = fakeUpload({ 'inbox/2026-11-24-180509-ask.md': [{ ok: true, path: 'inbox/2026-11-24-180509-ask-2.md' }] });
  const r = await flush(store, up, SETTINGS);
  assert.deepEqual(r.uploaded, [{ id: item.id, kind: 'ask', stem: '2026-11-24-180509-ask-2' }]);
});

test('failed uploads are not reported as uploaded', async () => {
  const store = memoryStore();
  await enqueue(store, { date: T1, source: 'ask', text: 'q' }, undefined, { folder: 'inbox', kind: 'ask' });
  const up = fakeUpload({ 'inbox/2026-11-24-180509-ask.md': [{ ok: false, kind: 'network' }] });
  const r = await flush(store, up, SETTINGS);
  assert.deepEqual(r.uploaded, []);
  assert.equal(r.left, 1);
});
