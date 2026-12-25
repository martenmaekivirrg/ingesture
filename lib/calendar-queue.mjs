// His changes to the calendar on their way out. Each is kept on this phone before anything else
// happens, with its own number, and goes out in its order, for the version of the event that is the
// newest then. The service does a number once, so sending it again is safe. One that is refused stays
// in the list until he has seen it: nothing he did disappears without a word.
//
// Just before a change goes out for the first time it gets its final words (`first` in listen()), and is kept
// with them and `sent: true`. From then on it goes out just like that until there is an answer, whatever
// happens meanwhile: a request that died half way in the service is finished only by the same number and words.

import { idbStore } from './queue.mjs';

// Answers that may be different later. Anything else is a refusal.
const LATER = ['network', 'signedOut', 'google', 'service', 'login', 'busy'];
const WORDS = ['edit', 'create']; // the changes that hold his own words
const FILE_TRIES = 3;
const LOCK_MS = 30000; // longer than one answer may take

// Two windows of the app have one list: only one of them sends. The browser lets go of the lock when
// a window closes. Docs (checked 2026-12-23): https://developer.mozilla.org/docs/Web/API/LockManager/request
// The limit is for getting the lock: one that is held is not taken away.
const oneWindow = (work) => (globalThis.navigator?.locks
  ? navigator.locks.request('ingesture-calendar', { signal: AbortSignal.timeout(LOCK_MS) }, work)
  : work());

/**
 * `calendar`: lib/calendar-api.mjs. An item: { id, path, action, sent, refused, fileTries, createdAt }. One without
 * `sent` is of an older version of the app: nobody knows whether it went out. An action with `after` is one
 * the app made by itself: he is not told of its refusal.
 */
export function createWaiting({ calendar, store = idbStore('ingesture-calendar'), now = () => Date.now(), alone = oneWindow }) {
  let flushing = null; // the round that is on its way
  let again = null;    // the round after it, when one was asked for meanwhile
  let adding = Promise.resolve(); // one is written after the other, so that their order is kept
  let direct = Promise.resolve(); // what goes out without being kept
  let hear = () => {};
  let ready = () => {};
  let ended = () => {};
  const told = new Map();  // number → who waits for its answer
  const newer = new Map(); // an event's version → the one his change made of it

  const all = () => store.all();
  // Not started yet, or no answer. `fileTries`: done, but its day file is still to be corrected.
  const isWaiting = (i) => !i.refused && !i.fileTries;

  const versionOf = (cal, id, etag) => `${cal} ${id} ${etag ?? null}`;

  /** The action for the newest version that his own changes made of the one he saw. */
  function forNewest(action) {
    if (!action.event) return action;
    let { etag } = action;
    for (let next = etag; next !== undefined; next = newer.get(versionOf(action.calendar, action.event, next))) etag = next;
    return etag === action.etag ? action : { ...action, etag };
  }

  /** Its final words, `{ action }`, or an answer when there is no need to ask, `{ answer }`. */
  async function prepare(item) {
    const given = await ready(item);
    return typeof given?.ok === 'boolean' ? { answer: given } : { action: forNewest(given ?? item.action) };
  }

  // The later changes of an event were made when he saw the version from before this one, or none at
  // all. An undo goes through only when nobody else touched the event, so after it they all count.
  async function passOn({ id: answered, path, action: sent }, events = []) {
    for (const { calendar: cal, id, schedule, was, etag } of events) {
      if (was === undefined || !etag || was === etag) continue;
      for (const name of schedule ? [cal, 'schedule'] : [cal]) newer.set(versionOf(name, id, was), etag);
    }
    // Written down too: the app may be closed before they go out.
    for (const item of await all()) {
      // Not one that has gone out: it is sent again with the same words. The one just answered too, when the
      // app is closed before it leaves the list.
      if (item.id === answered || item.sent) continue;
      const { calendar: cal, event, etag } = item.action;
      const next = isWaiting(item) && events.find((e) => e.id === event && !e.gone && (cal === e.calendar || (cal === 'schedule' && e.schedule)));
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
      let item = (await all()).find((i) => !tried.has(i.id) && !i.refused && !(stopped && isWaiting(i)));
      if (!item) return done;
      const { id } = item;
      tried.add(id);
      if (item.fileTries) {
        const answer = await calendar[item.path](item.action);
        if (LATER.includes(answer.kind)) continue;
        if ((!answer.ok || answer.dayFile === 'failed') && item.fileTries < FILE_TRIES) await store.update({ ...item, fileTries: item.fileTries + 1 });
        else {
          ended(item, answer);
          await store.remove(id);
        }
        continue;
      }
      let answer;
      const unsent = item;
      if (item.sent === false) {
        const { action, answer: given } = await prepare(item);
        answer = given;
        if (action) { item = { ...item, action, sent: true }; await store.update(item); }
      }
      answer ??= await calendar[item.path](item.action);
      if (LATER.includes(answer.kind)) {
        // It never left the phone, so it gets its words anew when it goes. The version it is for is known by now.
        if (answer.unsent && item !== unsent) await store.update({ ...unsent, action: forNewest(unsent.action) });
        stopped = true;
        done.answer = answer;
        continue;
      }
      done.push({ id, answer });
      const more = hear(item, answer);
      if (answer.ok) {
        await passOn(item, answer.events);
        if (answer.dayFile === 'failed') await store.update({ ...item, fileTries: 1 });
        else {
          ended(item, answer);
          await store.remove(id);
        }
      } else await (item.action.after ? store.remove(id) : store.update({ ...item, refused: answer }));
      told.get(id)?.(answer);
      await more;
    }
  }

  // A change of his joins the round that is on its way and is told what became of it, without a second try.
  function round() {
    flushing ??= Promise.resolve(alone(sendAll)).finally(() => { flushing = null; });
    return flushing;
  }

  /**
   * Sends what waits: `[{ id, answer }]` for what is settled now. Asked for while a round is on its way,
   * it joins that one, and when that one fails it tries once more: the round may have begun before the
   * phone was online, and nothing else would send what waits until he does something.
   */
  function flush() {
    if (!flushing) return round();
    again ??= flushing.then((done) => !done.answer && done, () => null).then((done) => { again = null; return done || round(); });
    return again;
  }

  // It could not be kept: now or never, but still one after the other. What waits goes first. If that
  // cannot go, this one is not sent: the older one would go out after it and win.
  function sendNow(path, action, id) {
    const mine = direct.then(async () => {
      const done = await round().catch(() => []);
      const list = await all().catch(() => []);
      if (list.some((i) => isWaiting(i) && (i.path === 'task') === (path === 'task'))) return { answer: { ok: false, kind: done.answer?.kind ?? 'network' } };
      const { action: words = action, answer: given } = await prepare({ id, path, action });
      const item = { id, path, action: words };
      const answer = given ?? await calendar[path](words);
      if (LATER.includes(answer.kind)) return { answer };
      const more = hear(item, answer);
      if (answer.ok) {
        await passOn(item, answer.events).catch(() => {});
        ended(item, answer); // it is not kept, so a day file that failed is not asked for again
      }
      return { answer, more };
    });
    direct = mine.then(({ more }) => more).catch(() => {});
    return mine.then(({ answer }) => answer);
  }

  function keep(item) {
    const kept = adding.then(async () => {
      const last = (await all()).at(-1)?.createdAt ?? 0;
      await store.add({ ...item, createdAt: Math.max(now(), last + 1) });
    });
    adding = kept.catch(() => {});
    return kept;
  }

  /** What became of a change that another window has sent; null while it waits. */
  async function fate(id) {
    const item = (await all()).find((i) => i.id === id);
    if (item?.refused) return item.refused;
    return item && isWaiting(item) ? null : { ok: true };
  }

  async function add(path, action, id = action.id) {
    let answer = null;
    const answered = new Promise((tell) => { told.set(id, (a) => { answer = a; tell(a); }); });
    try {
      try { await keep({ id, path, action, sent: false, refused: null, fileTries: 0 }); } catch { return await sendNow(path, action, id); }
      const sent = async () => {
        let done = [];
        try {
          done = await round();
          if (!answer && !done.answer) done = await round(); // that round had just ended
        } catch { /* it is kept, so it goes with a later one */ }
        const waits = { ok: false, kind: done.answer?.kind ?? 'network', waiting: true };
        return answer ?? await fate(id).catch(() => null) ?? waits;
      };
      // Told as soon as it is answered: others behind it may still be on their way.
      const mine = await Promise.race([answered, sent()]);
      // He is told right here. What he wrote stays until he has done something with it.
      if (!mine.ok && !mine.waiting && !WORDS.includes(action.kind)) await store.remove(id);
      return mine;
    } finally { told.delete(id); }
  }

  return {
    /** The service's answer; with `waiting: true` when it could not be asked yet. */
    change: (action) => add('change', action),
    undo: (action) => add('undo', action),
    /** Ticks a goal, `{ id, done }`. Each tick has its own place in the line, so the last one counts. */
    task: (task) => add('task', task, crypto.randomUUID()),
    flush,
    /**
     * `after(item, answer)` hears each answer that settles something, in their order. When it gives a
     * promise, the next change goes out after that.
     * `first(item)` is asked just before a change goes out, as long as it never did. It gives (a promise of) the
     * action to send instead, nothing to leave it as it is, or an answer: then it does not go out at all.
     * `over(item, answer)` hears of a change that was made once nothing of it is sent any more: its day file is
     * written too, or given up. The answer is the last one.
     */
    listen(after, first = () => {}, over = () => {}) { hear = after; ready = first; ended = over; },
    /** New versions that no answer named, as his own changes made them: `{ calendar, id, was, etag }[]`. */
    learn: (versions) => passOn({ path: 'change', action: {} }, versions),
    /** What still waits, and what was refused and not yet forgotten. */
    list: async () => (await all()).filter((i) => !i.fileTries),
    /** He has seen it, or no longer wants it. */
    forget: (id) => store.remove(id),
  };
}
