// What goes out to the schedule routine. Skip and Move change the screen first and are told to it a
// minute later as one request; until it rewrites the day, a move is kept on this phone
// (ingesture.moves.<day>). Also which requests still wait in the vault.

import { getFile, listDir } from './lib/github.mjs';
import { todayTallinn } from './lib/schedule.mjs';
import { STEM_RE, parseLog, requestBody, recentRequests, requestCheckMs } from './lib/requests.mjs';
import { shiftBlock, changeRequest, stillWanted } from './lib/changes.mjs';
import { shortTitle } from './lib/day.mjs';
import { readJson, writeJson, splitItem, isAside, nowTallinn, dayInText } from './day-files.mjs';

const REQUESTS_SHOWN = 10; // as many as the phone keeps of his questions
// Today's Skip and Move taps not told to the routine yet: { day, at, items }.
const CHANGES_KEY = 'ingesture.changes';
const SENDING_KEY = 'ingesture.changes.sending'; // taken to be sent, until the request is queued
const SEND_CHANGES_MS = 60000; // after the last tap, so several corrections make one request
// Blocks moved here, until the routine rewrites the day: { start, end, rev } within the day,
// { to, at, rev } to another day.
const movesKey = (d) => `ingesture.moves.${d}`;
const INBOX_REQUEST = new RegExp(`^(${STEM_RE.source})\\.md$`);

/**
 * @param {{ files: object, getSettings(): object, fetchFn: Function, setStatus: Function, dropUndo(): void,
 *   enqueueRequest(text: string, onQueued?: Function): Promise<object>, onRequests(list: object[]): void,
 *   onHandled(): void, onChange(what?: { left: boolean }): void, keepInView(id: string): void }} deps
 *   files: see day-files.mjs. onHandled: the routine has answered a request, so the vault is newer than
 *   the screen. onChange: draw again; left: the block has gone to another day.
 */
export function createRequestsOut({ files, getSettings, fetchFn, setStatus, dropUndo, enqueueRequest, onRequests, onHandled, onChange, keepInView }) {
  // ---------- Skip and Move: the screen first, one request a minute later ----------

  let changeTimer = null;
  let sendingChanges = false;

  const loadMoves = (d) => readJson(movesKey(d)) ?? {};

  function pendingMove(d, item) {
    const move = loadMoves(d)[item.id];
    if (!move || (move.start === item.start && !isAside(item.state))) return undefined;
    return (files.parsed(d)?.revision ?? 0) > move.rev ? undefined : move;
  }

  function loadChanges(today) {
    const pending = readJson(CHANGES_KEY);
    return pending?.day === today ? pending : { day: today, at: 0, items: stillWanted(pending?.items, today) };
  }

  function storeChanges(pending) {
    writeJson(CHANGES_KEY, Object.keys(pending.items).length ? { ...pending, at: Date.now() } : null);
    scheduleChanges();
  }

  // Also run on start: a change left from before the app was closed still goes out.
  function scheduleChanges() {
    clearTimeout(changeTimer);
    if (sendingChanges) return; // looked at again when the send is over
    const pending = readJson(CHANGES_KEY);
    let wait;
    // The app closed in the middle of a send: that one goes first, now.
    if (readJson(SENDING_KEY)) wait = 0;
    // Never longer than the full wait, whatever the phone's clock did meanwhile.
    else if (pending) wait = Math.min(SEND_CHANGES_MS, pending.at + SEND_CHANGES_MS - Date.now());
    else return;
    changeTimer = setTimeout(sendChanges, Math.max(0, wait));
  }

  async function sendChanges() {
    clearTimeout(changeTimer);
    if (sendingChanges) return;
    let batch = readJson(SENDING_KEY);
    if (!batch) {
      batch = readJson(CHANGES_KEY);
      if (!batch) return;
      // Closing the app kills the page mid-send, so what is being sent stays stored until queued.
      writeJson(SENDING_KEY, batch);
      writeJson(CHANGES_KEY, null);
    }
    // Yesterday's taps have nothing left to rebuild, except a move to a day still to come.
    const today = todayTallinn(new Date());
    const wanted = batch.day === today ? batch.items ?? {} : stillWanted(batch.items, today);
    const items = Object.values(wanted);
    if (!items.length) {
      writeJson(SENDING_KEY, null);
      scheduleChanges();
      return;
    }
    sendingChanges = true;
    dropUndo(); // it leaves the phone now; from here on a change of mind is a new change
    let failed = false;
    try {
      // The day files show the taps before the routine reads them.
      for (const d of new Set([batch.day, ...items.map((c) => c.day).filter(Boolean)])) await files.save(d);
      await enqueueRequest(changeRequest(items), () => writeJson(SENDING_KEY, null));
      loadRequests();
    } catch (err) {
      failed = true;
      // Back with whatever was tapped since; the next tap or start tries again.
      if (readJson(SENDING_KEY)) {
        const since = loadChanges(today);
        writeJson(CHANGES_KEY, { ...since, at: Date.now(), items: { ...wanted, ...since.items } });
        writeJson(SENDING_KEY, null);
      }
      setStatus(`Could not save the request: ${err.message}`, 'error');
    } finally {
      sendingChanges = false;
      if (!failed) scheduleChanges();
    }
  }

  // A skip of a block still ahead frees its time; taking back an older skip needs its event again.
  // `shown`: the block at the time it has on screen, which can be Google's and not the file's.
  function noteSkip(d, item, state, reason, shown = item) {
    const date = new Date();
    const today = todayTallinn(date);
    if (d !== today || item.section === 'goals' || !item.start) return;
    const ahead = (pendingMove(d, item)?.end ?? shown.end) > nowTallinn(date);
    const pending = loadChanges(today);
    const skipKey = `skip ${item.id}`;
    const backKey = `back ${item.id}`;
    const { title } = splitItem(item);
    if (state === 'skipped') {
      if (pending.items[backKey]) delete pending.items[backKey];
      else if (pending.items[skipKey] || (ahead && item.state !== 'skipped' && !(isAside(item.state) && !pendingMove(d, item)))) {
        pending.items[skipKey] = { type: 'skip', title, start: item.start, reason };
      } else return;
    } else if (pending.items[skipKey]) delete pending.items[skipKey];
    else if (state === 'open' && ahead && item.state === 'skipped') pending.items[backKey] = { type: 'back', title, start: item.start };
    else return;
    storeChanges(pending);
  }

  function storeMove(id, move, d) {
    const moves = loadMoves(d);
    if (move) moves[id] = { ...move, rev: files.parsed(d)?.revision ?? 0 };
    else delete moves[id];
    writeJson(movesKey(d), Object.keys(moves).length ? moves : null);
  }

  // Every day numbers its blocks from e1, and the taps of two days can wait in one list.
  const moveKey = (id, d) => `move ${d} ${id}`;

  // Everything the phone keeps about one block, to put back exactly if he takes his tap back.
  // Offered only until the request leaves the phone, so nobody has heard of the change yet.
  function keepFor(item, d) {
    const keys = [`skip ${item.id}`, `back ${item.id}`, `move ${d} ${item.id}`, `stay ${d} ${item.id}`];
    const pick = () => { const { items } = loadChanges(todayTallinn(new Date())); return Object.fromEntries(keys.filter((k) => items[k]).map((k) => [k, items[k]])); };
    const before = { move: loadMoves(d)[item.id], changes: pick(), mark: files.ticks(d)[item.id] ?? { state: item.state, reason: item.reason } };
    return () => {
      const moves = loadMoves(d);
      if (before.move) moves[item.id] = before.move; else delete moves[item.id];
      writeJson(movesKey(d), Object.keys(moves).length ? moves : null);
      const pending = loadChanges(todayTallinn(new Date()));
      for (const k of keys) delete pending.items[k];
      Object.assign(pending.items, before.changes);
      storeChanges(pending);
      // The file may have been saved with the tap already: then the old mark is a change again.
      const inFile = files.parsed(d)?.items.find((i) => i.id === item.id) ?? item;
      const { state, reason } = before.mark;
      files.storeTick(d, inFile, state, reason);
      onChange();
      files.scheduleSave(d);
    };
  }

  // Move, Tomorrow and the form: returns what is wrong, or nothing when the block has moved.
  function moveBlock(item, shown, to, at, unsettled, d) {
    const date = new Date();
    const today = todayTallinn(date);
    if (to < today) return 'That day has passed.';
    if (to === today && !at) return 'Choose a start time for today.';
    if (to === today && unsettled && at <= nowTallinn(date)) return 'That time has passed. Choose a later one.';
    const next = at ? shiftBlock(shown.start, shown.end, at) : null;
    if (at && !next) return 'That does not fit before midnight.';
    const undo = keepFor(item, d);
    const pending = loadChanges(today);
    const key = moveKey(item.id, d);
    delete pending.items[`stay ${d} ${item.id}`];
    const title = splitItem(item).title;
    const change = pending.items[key];
    if (to !== d) {
      storeMove(item.id, { to, at }, d);
      pending.items[key] = { type: 'later', title, day: d, start: item.start, to, at };
    } else {
      const away = !!pendingMove(d, item)?.to; // on its way to another day; asked for already if not in `pending`
      if (next.start === shown.start && !isAside(item.state) && !away) return undefined;
      const gone = isAside(item.state) || (away && change?.type !== 'later');
      const from = change?.type === 'move' ? change.start : shown.start; // where it really was before these taps
      storeMove(item.id, next.start === item.start && !isAside(item.state) ? null : next, d);
      if (gone && next.start === item.start) pending.items[key] = { type: 'back', title, start: item.start };
      else if (next.start === from) delete pending.items[key];
      else pending.items[key] = { type: 'move', title, start: from, to: next.start };
    }
    // It has not happened yet, so a tick for it no longer holds.
    files.storeTick(d, item, item.state === 'done' ? 'open' : item.state, item.reason);
    storeChanges(pending);
    onChange({ left: to !== d }); // on another day it is not in this one any more
    files.scheduleSave(d);
    const when = [to !== d && dayInText(to, today), at].filter(Boolean).join(' ');
    setStatus(`${shortTitle(title)} moved to ${when}`, 'ok', { undo });
    keepInView(item.id);
    return undefined;
  }

  // Ticked or skipped after all: the move to another day is off. Already sent, it is taken back.
  function dropLater(d, item) {
    const { to } = pendingMove(d, item) ?? {};
    if (!to) return;
    storeMove(item.id, null, d);
    const pending = loadChanges(todayTallinn(new Date()));
    const key = moveKey(item.id, d);
    if (pending.items[key]) delete pending.items[key];
    else pending.items[`stay ${d} ${item.id}`] = { type: 'stay', title: splitItem(item).title, day: d, start: item.start, to };
    storeChanges(pending);
  }

  /** He changes the block in Google itself: what waits here about it would contradict that. */
  function dropWaiting(d, item) {
    const today = todayTallinn(new Date());
    const pending = loadChanges(today);
    // The skips in the list are today's, and do not say so.
    const keys = [moveKey(item.id, d), `stay ${d} ${item.id}`, ...(d === today ? [`skip ${item.id}`, `back ${item.id}`] : [])].filter((k) => pending.items[k]);
    for (const k of keys) delete pending.items[k];
    if (keys.length) storeChanges(pending);
    if (loadMoves(d)[item.id]) storeMove(item.id, null, d);
  }

  // ---------- request status ----------

  let reqLoading = false;
  let reqAgain = false;   // asked to load while a load was running (e.g. right after a send)
  let reqWaiting = false; // the list on screen has a waiting request: keep checking
  let reqTimer = null;
  const waitingSince = new Map(); // stem → when it was first seen waiting

  // The newest requests: still in schedule/inbox/ (waiting) or named in schedule/log.md (handled).
  // A failed load keeps the last list; the day view already reports offline and token problems.
  async function loadRequests() {
    const s = getSettings();
    if (!s.token) return;
    if (reqLoading) { reqAgain = true; return; }
    reqLoading = true;
    clearTimeout(reqTimer);
    try {
      const [dir, log] = await Promise.all([
        listDir(fetchFn, { ...s, path: 'schedule/inbox' }),
        getFile(fetchFn, { ...s, path: 'schedule/log.md' }),
      ]);
      if (!dir.ok || !(log.ok || log.kind === 'missing')) return;
      const found = dir.entries
        .filter((e) => e.type === 'file' && INBOX_REQUEST.test(e.name))
        .sort((a, b) => (a.name < b.name ? 1 : -1))
        .slice(0, REQUESTS_SHOWN);
      const waiting = [];
      for (const f of found) {
        const r = await getFile(fetchFn, { ...s, path: f.path });
        // Gone while we looked (just handled): the log names it on the next load.
        if (r.ok) waiting.push({ stem: f.name.match(INBOX_REQUEST)[1], text: requestBody(r.text) });
      }
      const list = recentRequests({ log: log.ok ? parseLog(log.text) : [], waiting, limit: REQUESTS_SHOWN });
      onRequests(list);
      const stems = list.filter((r) => r.state === 'waiting').map((r) => r.stem);
      const handled = [...waitingSince.keys()].filter((stem) => !stems.includes(stem));
      for (const stem of handled) waitingSince.delete(stem);
      for (const stem of stems) if (!waitingSince.has(stem)) waitingSince.set(stem, Date.now());
      reqWaiting = stems.length > 0;
      if (handled.length) onHandled();
    } finally {
      reqLoading = false;
      // A failed check keeps the last list, so it keeps checking while that list has a waiting request.
      if (reqAgain) { reqAgain = false; loadRequests(); }
      else if (reqWaiting) reqTimer = setTimeout(pollRequests, requestCheckMs(Math.max(...waitingSince.values()), Date.now()));
    }
  }

  // The quick checks read only the requests; the rest is read again once one is handled.
  function pollRequests() {
    if (document.visibilityState === 'visible') loadRequests();
  }

  return { pendingMove, storeMove, noteSkip, moveBlock, dropLater, dropWaiting, keepFor, loadRequests, sendChanges, scheduleChanges };
}
