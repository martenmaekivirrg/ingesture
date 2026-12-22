// Changes to the calendar made without a connection. Each waits on this phone with its own number and
// goes out in its order; the service does a number once, so sending it again is safe. One that is
// refused stays in the list until he has seen it: nothing he did disappears without a word.

import { idbStore } from './queue.mjs';

// Answers that may be different later. Anything else is a refusal.
const LATER = ['network', 'signedOut', 'google', 'service', 'login', 'busy'];
const FILE_TRIES = 3;

/** `calendar`: lib/calendar-api.mjs. An item: { id, path, action, refused, fileTries, createdAt }. */
export function createWaiting({ calendar, store = idbStore('ingesture-calendar'), now = () => Date.now() }) {
  let flushing = null;

  const all = () => store.all();
  // Not started yet, or no answer. `fileTries`: done, but its day file is still to be corrected.
  const isWaiting = (i) => !i.refused && !i.fileTries;

  // The later changes of an event were made when he saw the version from before this one, or none at
  // all. An undo goes through only when nobody else touched the event, so after it they all count.
  async function passOn({ path, action: sent }, answer) {
    for (const item of await all()) {
      const { calendar: cal, event, etag } = item.action;
      const next = isWaiting(item) && answer.events?.find((e) => e.id === event && !e.gone && (cal === e.calendar || (cal === 'schedule' && e.schedule)));
      if (!next || (etag && path !== 'undo' && etag !== sent.etag && etag !== next.was)) continue;
      await store.update({ ...item, action: { ...item.action, etag: next.etag } });
    }
  }

  async function sendAll() {
    const done = [];
    const tried = new Set();
    let stopped = false;
    for (;;) {
      // Read again each time: one may have been added, or got its new version.
      const item = (await all()).find((i) => !tried.has(i.id) && !i.refused && !(stopped && isWaiting(i)));
      if (!item) return done;
      const { id } = item;
      tried.add(id);
      const answer = await calendar[item.path](item.action);
      if (item.fileTries) {
        if (answer.ok && answer.dayFile !== 'failed') await store.remove(id);
        else if (!LATER.includes(answer.kind)) await (item.fileTries < FILE_TRIES ? store.update({ ...item, fileTries: item.fileTries + 1 }) : store.remove(id));
        continue;
      }
      if (LATER.includes(answer.kind)) { stopped = true; done.answer = answer; continue; }
      done.push({ id, answer });
      if (!answer.ok) { await store.update({ ...item, refused: answer }); continue; }
      await passOn(item, answer);
      await (answer.dayFile === 'failed' ? store.update({ ...item, fileTries: 1 }) : store.remove(id));
    }
  }

  /** Sends what waits: `[{ id, answer }]` for what is settled now. */
  function flush() {
    flushing ??= sendAll().finally(() => { flushing = null; });
    return flushing;
  }

  async function add(path, action, id = action.id) {
    if (flushing) await flushing;
    // Kept first, sent then: closing the app in between loses nothing.
    try {
      const last = (await all()).at(-1)?.createdAt ?? 0;
      await store.add({ id, path, action, refused: null, fileTries: 0, createdAt: Math.max(now(), last + 1) });
    } catch { return calendar[path](action); } // this phone keeps nothing: now or never
    let done = await flush();
    const own = () => done.find((d) => d.id === id);
    if (!own() && !done.answer) done = await flush(); // that round had just ended
    const mine = own();
    if (!mine) return { ok: false, kind: done.answer?.kind ?? 'network', waiting: true };
    if (!mine.answer.ok) await store.remove(id); // he is told right here
    return mine.answer;
  }

  return {
    /** The service's answer; with `waiting: true` when it could not be asked yet. */
    change: (action) => add('change', action),
    undo: (action) => add('undo', action),
    /** Ticks a goal, `{ id, done }`. Each tick has its own place in the line, so the last one counts. */
    task: (task) => add('task', task, crypto.randomUUID()),
    flush,
    /** What still waits, and what was refused and not yet forgotten. */
    list: async () => (await all()).filter((i) => !i.fileTries),
    /** He has seen it, or no longer wants it. */
    forget: (id) => store.remove(id),
  };
}
