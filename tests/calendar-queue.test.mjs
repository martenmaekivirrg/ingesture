import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWaiting } from '../lib/calendar-queue.mjs';
import { memoryStore } from '../lib/queue.mjs';

const OFF = { ok: false, kind: 'network' };
const MOVE = { id: 'n1', kind: 'move', calendar: 'c', event: 'gym', etag: '"1"', start: 'a', end: 'b' };

// A service that answers what `answer(path, action)` says, and remembers what it was asked.
function setup(answer) {
  const asked = [];
  const ask = (path) => async (action) => { asked.push({ path, ...action }); return state.answer(path, action); };
  const state = { answer };
  const store = memoryStore();
  // Each has its own lock unless a test shares one: a killed app lets go of its lock, and here it cannot.
  const make = (alone = (work) => work()) => createWaiting({ store, calendar: { change: ask('change'), undo: ask('undo'), task: ask('task') }, now: () => 1000, alone });
  return { asked, store, state, make, waiting: make() };
}
const ok = (path, a) => ({ ok: true, event: { calendar: a.calendar, id: a.event, etag: `"${a.id}"` }, events: [{ calendar: a.calendar, id: a.event, etag: `"${a.id}"` }], dayFile: 'writing' });

test('online, a change goes straight through and nothing is kept', async () => {
  const w = setup(ok);
  assert.equal((await w.waiting.change(MOVE)).ok, true);
  assert.deepEqual(await w.waiting.list(), []);
});

test('offline it waits, survives a restart, and goes later with the same number', async () => {
  const w = setup(() => OFF);
  const r = await w.waiting.change(MOVE);
  assert.deepEqual(r, { ok: false, kind: 'network', waiting: true });
  const after = w.make(); // the app was closed and opened again
  assert.deepEqual((await after.list()).map((i) => [i.id, i.path, i.refused]), [['n1', 'change', null]]);
  w.state.answer = ok;
  const done = await after.flush();
  assert.deepEqual(done.map((d) => [d.id, d.answer.ok]), [['n1', true]]);
  assert.deepEqual(w.asked[0], w.asked[1]);
  assert.deepEqual(await after.list(), []);
});

test('what is asked while others wait goes behind them', async () => {
  const w = setup(() => OFF);
  await w.waiting.change(MOVE);
  await w.waiting.change({ ...MOVE, id: 'n2', event: 'read' });
  w.state.answer = ok;
  const r = await w.waiting.undo({ id: 'n3', of: 'n1' });
  assert.equal(r.ok, true);
  assert.deepEqual(w.asked.map((a) => a.id), ['n1', 'n1', 'n1', 'n2', 'n3']); // n2 went behind n1, which was tried first
});

test('the line stops at the first that gets no answer, so the order stays', async () => {
  const w = setup(() => OFF);
  for (const id of ['n1', 'n2', 'n3']) await w.waiting.change({ ...MOVE, id, event: id });
  w.state.answer = (p, a) => (a.id === 'n2' ? OFF : ok(p, a));
  assert.deepEqual((await w.waiting.flush()).map((d) => d.id), ['n1']);
  assert.deepEqual((await w.waiting.list()).map((i) => i.id), ['n2', 'n3']);
});

test('two offline changes of one event: the second is for the version the first makes', async () => {
  const w = setup(() => OFF);
  await w.waiting.change(MOVE);
  await w.waiting.change({ ...MOVE, id: 'n2', start: 'c' });
  await w.waiting.change({ ...MOVE, id: 'n3', event: 'read' });
  w.asked.length = 0;
  w.state.answer = ok;
  await w.waiting.flush();
  assert.deepEqual(w.asked.map((a) => a.etag), ['"1"', '"n1"', '"1"']);
});

test('an event made offline can be changed offline', async () => {
  const w = setup(() => OFF);
  const id = '00000000-0000-4000-8000-000000000001';
  await w.waiting.change({ id, kind: 'create', calendar: 'c', title: 'x', start: 'a', end: 'b' });
  await w.waiting.change({ ...MOVE, id: 'n2', event: id.replaceAll('-', ''), etag: null });
  w.asked.length = 0;
  w.state.answer = (p, a) => ok(p, { event: a.id.replaceAll('-', ''), ...a });
  await w.waiting.flush();
  assert.equal(w.asked[1].etag, `"${id}"`);
});

test('a refused one is kept to be told, does not hold up the others, and is not sent again', async () => {
  const w = setup(() => OFF);
  await w.waiting.change(MOVE);
  await w.waiting.change({ ...MOVE, id: 'n2', event: 'read' });
  const no = { ok: false, kind: 'changed', event: { id: 'gym' } };
  w.state.answer = (p, a) => (a.id === 'n1' ? no : ok(p, a));
  assert.deepEqual((await w.waiting.flush()).map((d) => [d.id, d.answer.kind ?? 'ok']), [['n1', 'changed'], ['n2', 'ok']]);
  assert.deepEqual((await w.waiting.list()).map((i) => [i.id, i.refused]), [['n1', no]]);
  w.asked.length = 0;
  await w.waiting.flush();
  assert.equal(w.asked.length, 0);
  assert.equal((await w.waiting.change({ ...MOVE, id: 'n4' })).ok, true); // and new ones go straight through
  await w.waiting.forget('n1');
  assert.deepEqual(await w.waiting.list(), []);
});

test('refused at once, it is his to know at once: nothing is kept', async () => {
  const w = setup(() => ({ ok: false, kind: 'changed' }));
  assert.deepEqual(await w.waiting.change(MOVE), { ok: false, kind: 'changed' });
  assert.deepEqual(await w.waiting.list(), []);
});

test('what he wrote stays when it is refused at once, until he has seen it', async () => {
  const w = setup(() => ({ ok: false, kind: 'changed' }));
  const edit = { ...MOVE, kind: 'edit', place: 'Long Street 14' };
  assert.deepEqual(await w.waiting.change(edit), { ok: false, kind: 'changed' });
  assert.deepEqual((await w.waiting.list()).map((i) => [i.action.place, i.refused.kind]), [['Long Street 14', 'changed']]);
  await w.waiting.forget(edit.id);
  assert.deepEqual(await w.waiting.list(), []);
});

test('signed out, or Google in trouble, is a reason to wait, not to refuse', async () => {
  for (const kind of ['signedOut', 'google', 'service', 'login', 'busy']) {
    const w = setup(() => ({ ok: false, kind }));
    assert.deepEqual(await w.waiting.change(MOVE), { ok: false, kind, waiting: true });
    assert.equal((await w.waiting.list()).length, 1);
  }
});

test('a change whose day file failed is sent again for the file, three times at most, and holds up nobody', async () => {
  const w = setup((p, a) => ({ ...ok(p, a), dayFile: 'failed' }));
  assert.equal((await w.waiting.change(MOVE)).ok, true);
  assert.deepEqual(await w.waiting.list(), []); // it is done for him
  for (let n = 0; n < 5; n++) await w.waiting.flush();
  assert.equal(w.asked.length, 4);
  const x = setup((p, a) => ({ ...ok(p, a), dayFile: a.id === 'n1' ? 'failed' : 'none' }));
  await x.waiting.change(MOVE);
  x.state.answer = () => OFF;
  await x.waiting.flush();
  x.state.answer = ok;
  assert.equal((await x.waiting.change({ ...MOVE, id: 'n2' })).ok, true);
});

test('two flushes at the same time send everything once', async () => {
  const w = setup(() => OFF);
  await w.waiting.change(MOVE);
  w.asked.length = 0;
  w.state.answer = ok;
  await Promise.all([w.waiting.flush(), w.waiting.flush()]);
  assert.equal(w.asked.length, 1);
});

test('two changes at the same moment each get their own answer', async () => {
  const w = setup(ok);
  const both = await Promise.all([w.waiting.change(MOVE), w.waiting.change({ ...MOVE, id: 'n2', event: 'read' })]);
  assert.deepEqual(both.map((r) => r.event?.id), ['gym', 'read']);
  w.state.answer = () => OFF;
  const off = await Promise.all([w.waiting.change({ ...MOVE, id: 'n3' }), w.waiting.change({ ...MOVE, id: 'n4' })]);
  assert.ok(off.every((r) => r.waiting));
  assert.equal((await w.waiting.list()).length, 2);
});

test('moved, undone and moved again without a connection: all three go through', async () => {
  const w = setup(() => OFF);
  const mine = { ...MOVE, calendar: 'schedule' };
  await w.waiting.change(mine);
  await w.waiting.undo({ id: 'n2', of: 'n1' });
  await w.waiting.change({ ...mine, id: 'n3' });
  await w.waiting.change({ ...mine, id: 'n4', calendar: 'other' }); // the same id in another calendar is another event
  w.asked.length = 0;
  w.state.answer = (path, a) => ({ ok: true, dayFile: 'none', events: [{ calendar: 'c', schedule: true, id: 'gym', etag: `"${a.id}"`, was: 'x' }] });
  await w.waiting.flush();
  assert.deepEqual(w.asked.map((a) => a.etag), ['"1"', undefined, '"n2"', '"1"']);
});

test('two pieces of one block changed offline: the second gets the version of its own piece', async () => {
  const w = setup(() => OFF);
  await w.waiting.change(MOVE);
  await w.waiting.change({ ...MOVE, id: 'n2', event: 'break', etag: '"b"' });
  await w.waiting.change({ ...MOVE, id: 'n3', event: 'end', etag: '"seen"' });
  w.asked.length = 0;
  w.state.answer = () => ({ ok: true, dayFile: 'none', events: [['gym', '"1"'], ['break', '"b"'], ['end', '"newer"']].map(([id, was]) => ({ calendar: 'c', id, was, etag: `"${id}2"` })) });
  await w.waiting.flush();
  assert.deepEqual(w.asked.map((a) => a.etag), ['"1"', '"break2"', '"seen"']); // changed elsewhere before: that stays refused
});

test('goals ticked offline go out in their order, so the last one counts', async () => {
  const w = setup(() => OFF);
  assert.equal((await w.waiting.task({ id: 't', done: true })).waiting, true);
  await w.waiting.task({ id: 't', done: false });
  w.asked.length = 0;
  w.state.answer = () => ({ ok: true, task: {} });
  await w.waiting.flush();
  assert.deepEqual(w.asked, [{ path: 'task', id: 't', done: true }, { path: 'task', id: 't', done: false }]);
  assert.deepEqual(await w.waiting.list(), []);
});

test('a phone that cannot keep anything still sends what it can', async () => {
  const w = setup(ok);
  w.store.add = async () => { throw new Error('full'); };
  assert.equal((await w.waiting.change(MOVE)).ok, true);
  w.state.answer = () => OFF;
  assert.deepEqual(await w.waiting.change({ ...MOVE, id: 'n2' }), OFF); // and does not say that it waits
});

// ---------- a second change while the first is being answered ----------

const settle = async () => { for (let n = 0; n < 30; n++) await new Promise((done) => { setImmediate(done); }); };
const SECOND = { ...MOVE, id: 'n2', start: 'c' };
// Every change makes a version named after it, and says which one it was for. `held`: answers not given yet.
function slow() {
  const w = setup(async (path, a) => {
    await new Promise((go) => { w.held.push(go); });
    return { ok: true, dayFile: 'none', events: [{ calendar: 'c', id: a.event, was: a.etag, etag: `"${a.id}"` }] };
  });
  w.held = [];
  w.next = async () => { w.held.shift()(); await settle(); };
  return w;
}
const sent = (w) => w.asked.map((a) => [a.id, a.etag]);

test('it is on the phone at once, and goes out for the version that the first one made', async () => {
  const w = slow();
  const first = w.waiting.change(MOVE);
  await settle();
  const second = w.waiting.change(SECOND);
  await settle();
  assert.deepEqual((await w.waiting.list()).map((i) => i.id), ['n1', 'n2']);
  assert.deepEqual(sent(w), [['n1', '"1"']]);
  await w.next();
  assert.equal((await first).ok, true); // told now, not when the second is done too
  assert.deepEqual(sent(w), [['n1', '"1"'], ['n2', '"n1"']]);
  await w.next();
  assert.equal((await second).ok, true);
  assert.deepEqual(await w.waiting.list(), []);
});

test('the app is killed before the first is answered: both go out once more, in their order', async () => {
  const w = slow();
  w.waiting.change(MOVE);
  await settle();
  w.waiting.change(SECOND);
  await settle();
  const after = w.make();
  assert.deepEqual((await after.list()).map((i) => i.id), ['n1', 'n2']);
  w.asked.length = 0;
  w.state.answer = (path, a) => ({ ok: true, dayFile: 'none', events: [{ calendar: 'c', id: 'gym', was: a.etag, etag: `"${a.id}"` }] });
  await after.flush();
  assert.deepEqual(sent(w), [['n1', '"1"'], ['n2', '"n1"']]);
  assert.deepEqual(await after.list(), []);
});

test('the app is killed after the first is answered: the second is kept with the version it is for', async () => {
  const w = slow();
  w.waiting.change(MOVE);
  await settle();
  w.waiting.change(SECOND);
  await settle();
  await w.next(); // the second has left the phone, and nobody hears the answer
  const after = w.make();
  assert.deepEqual((await after.list()).map((i) => [i.id, i.action.etag]), [['n2', '"n1"']]);
});

test('the app is killed just as a change is answered: it is sent again with the same words', async () => {
  const w = setup(ok);
  const { remove } = w.store;
  const closing = new Promise((closed) => { w.store.remove = () => { closed(); return new Promise(() => {}); }; }); // it never gets that far
  w.waiting.change(MOVE);
  await closing;
  w.store.remove = remove;
  await w.make().flush();
  assert.deepEqual(w.asked[1], w.asked[0]);
  assert.deepEqual(await w.waiting.list(), []);
});

test('the first is refused: the second goes out for what he saw, and its refusal stays too', async () => {
  const w = slow();
  w.waiting.change(MOVE);
  await settle();
  w.waiting.change(SECOND);
  await settle();
  const after = w.make();
  w.asked.length = 0;
  w.state.answer = () => ({ ok: false, kind: 'changed', events: [{ calendar: 'c', id: 'gym', etag: '"elsewhere"' }] });
  await after.flush();
  assert.deepEqual(sent(w), [['n1', '"1"'], ['n2', '"1"']]);
  assert.deepEqual((await after.list()).map((i) => [i.id, i.refused.kind]), [['n1', 'changed'], ['n2', 'changed']]);
});

test('one made for a version he has replaced himself goes out for the newest, and is sent again as it was', async () => {
  const w = setup((path, a) => ({ ok: true, dayFile: 'none', events: [{ calendar: 'c', schedule: true, id: 'gym', was: a.etag, etag: `"${a.id}"` }] }));
  await w.waiting.change(MOVE);
  await w.waiting.change({ ...SECOND, calendar: 'schedule' });
  w.state.answer = () => OFF;
  await w.waiting.change({ ...MOVE, id: 'n3' });
  await w.waiting.change({ ...MOVE, id: 'n4', event: 'read' }); // the same version of another event is not his
  assert.deepEqual(sent(w).slice(0, 3), [['n1', '"1"'], ['n2', '"n1"'], ['n3', '"n2"']]);
  assert.deepEqual((await w.waiting.list()).map((i) => i.action.etag), ['"n2"', '"1"']);
});

test('versions that an answer did not name are learned before the next goes out', async () => {
  const w = setup(ok);
  const heard = [];
  w.waiting.listen(async (item, answer) => {
    heard.push([item.id, answer.ok]);
    await settle();
    if (item.id === 'n1') await w.waiting.learn([{ calendar: 'c', id: 'read', was: '"1"', etag: '"later"' }]);
  });
  await Promise.all([w.waiting.change(MOVE), w.waiting.change({ ...MOVE, id: 'n2', event: 'read' })]);
  assert.deepEqual(sent(w), [['n1', '"1"'], ['n2', '"later"']]);
  assert.deepEqual(heard, [['n1', true], ['n2', true]]);
});

test('two windows send each change once', async () => {
  const w = setup(() => OFF);
  await w.waiting.change(MOVE);
  await w.waiting.change(SECOND);
  w.asked.length = 0;
  w.state.answer = async (path, a) => { await settle(); return ok(path, a); };
  let line = Promise.resolve();
  const alone = (work) => { const mine = line.then(work); line = mine.catch(() => {}); return mine; };
  await Promise.all([w.make(alone).flush(), w.make(alone).flush()]);
  assert.deepEqual(w.asked.map((a) => a.id), ['n1', 'n2']);
});

test('when sending itself breaks, what is kept is said to wait', async () => {
  const w = setup(ok);
  const waiting = w.make(async () => { throw new Error('no lock'); });
  assert.deepEqual(await waiting.change(MOVE), { ok: false, kind: 'network', waiting: true });
  assert.deepEqual((await waiting.list()).map((i) => i.id), ['n1']);
});

test('a phone that cannot keep anything sends two quick changes one after the other', async () => {
  const w = slow();
  w.store.add = async () => { throw new Error('full'); };
  const both = [w.waiting.change(MOVE), w.waiting.change(SECOND)];
  await settle();
  assert.equal(w.asked.length, 1);
  await w.next();
  await w.next();
  assert.deepEqual((await Promise.all(both)).map((a) => a.ok), [true, true]);
  assert.deepEqual(sent(w), [['n1', '"1"'], ['n2', '"n1"']]);
});

test('a full phone: what waits goes first, and one that cannot be kept never overtakes it', async () => {
  const w = setup(() => OFF);
  await w.waiting.change(MOVE);
  w.store.add = async () => { throw new Error('full'); };
  const versions = (path, a) => ({ ok: true, dayFile: 'none', events: [{ calendar: 'c', id: a.event, was: a.etag, etag: `"${a.id}"` }] });
  w.asked.length = 0;
  w.state.answer = (path, a) => (a.id === 'n1' ? { ok: false, kind: 'busy' } : versions(path, a));
  assert.deepEqual(await w.waiting.change(SECOND), { ok: false, kind: 'busy' }); // not kept, so he is told
  assert.deepEqual(await w.waiting.undo({ id: 'n3', of: 'n0' }), { ok: false, kind: 'busy' });
  assert.deepEqual([...new Set(w.asked.map((a) => a.id))], ['n1']);
  w.asked.length = 0;
  w.state.answer = versions;
  assert.equal((await w.waiting.change({ ...SECOND, id: 'n4' })).ok, true);
  assert.deepEqual(sent(w), [['n1', '"1"'], ['n4', '"n1"']]);
});

test('a full phone: an older tick of a goal does not win over a newer one, and holds up no change', async () => {
  const w = setup(() => OFF);
  await w.waiting.task({ id: 't', done: true });
  w.store.add = async () => { throw new Error('full'); };
  w.asked.length = 0;
  w.state.answer = (path, a) => (path === 'task' ? OFF : ok(path, a));
  assert.deepEqual(await w.waiting.task({ id: 't', done: false }), OFF);
  assert.ok(w.asked.every((a) => a.done !== false));
  assert.equal((await w.waiting.change(MOVE)).ok, true);
});

test('another window that never lets go of the lock: after half a minute the change says that it waits', async (t) => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  t.after(() => Object.defineProperty(globalThis, 'navigator', had));
  const locks = { request: (name, { signal }) => new Promise((_, no) => { signal.addEventListener('abort', () => no(signal.reason)); }) };
  Object.defineProperty(globalThis, 'navigator', { value: { locks }, configurable: true });
  const limit = new AbortController();
  const timeout = t.mock.method(AbortSignal, 'timeout', () => limit.signal);
  const w = setup(ok);
  const change = createWaiting({ store: w.store, calendar: {}, now: () => 1000 }).change(MOVE);
  await settle();
  assert.deepEqual(timeout.mock.calls.map((c) => c.arguments[0]), [30000]);
  limit.abort();
  assert.deepEqual(await change, { ok: false, kind: 'network', waiting: true });
  assert.equal(timeout.mock.callCount(), 1); // and does not wait as long again
});

test('sent by another window: he hears what became of it, not that it waits', async () => {
  for (const [second, told, left] of [
    [{ ok: true, dayFile: 'none', events: [] }, { ok: true }, []],
    [{ ok: true, dayFile: 'failed', events: [] }, { ok: true }, []],
    [{ ok: false, kind: 'changed' }, { ok: false, kind: 'changed' }, []],
  ]) {
    const w = slow();
    let line = Promise.resolve();
    const alone = (work) => { const mine = line.then(work); line = mine.catch(() => {}); return mine; };
    const [one, two] = [w.make(alone), w.make(alone)];
    one.change(MOVE);
    await settle();
    const change = two.change(SECOND);
    await settle();
    w.state.answer = () => second;
    await w.next();
    assert.deepEqual(await change, told);
    assert.deepEqual(await two.list(), left);
    // Only a day file that failed is asked for again.
    if (second.dayFile !== 'failed') assert.deepEqual(w.asked.map((a) => a.id), ['n1', 'n2']);
  }
});

test('what has to be known before a change goes out is waited for, once it is on the phone', async () => {
  const w = setup(ok);
  let go;
  w.waiting.listen(() => {}, async (item) => {
    await new Promise((done) => { go = done; });
    await w.waiting.learn([{ calendar: 'c', schedule: true, id: item.action.event, was: '"1"', etag: '"later"' }]);
  });
  const change = w.waiting.change({ ...MOVE, calendar: 'schedule' });
  await settle();
  assert.deepEqual([(await w.waiting.list()).length, w.asked.length], [1, 0]);
  go();
  assert.equal((await change).ok, true);
  assert.deepEqual(sent(w), [['n1', '"later"']]);
});

test('online again while a send is still failing: what waits is sent once more after it', async () => {
  const w = setup(ok);
  const held = [];
  // The answer is what the connection was when it was asked.
  w.state.answer = async () => { await new Promise((go) => { held.push(go); }); return OFF; };
  const first = w.waiting.change(MOVE);
  await settle();
  w.state.answer = ok;
  const both = [w.waiting.flush(), w.waiting.flush()]; // the app came back, and so did the connection
  await settle();
  assert.equal(w.asked.length, 1);
  held.shift()();
  assert.equal((await first).waiting, true); // he is told now, not after the next try
  for (const done of await Promise.all(both)) assert.deepEqual(done.map((d) => [d.id, d.answer.ok]), [['n1', true]]);
  assert.deepEqual(w.asked.map((a) => a.id), ['n1', 'n1']);
  assert.deepEqual(await w.waiting.list(), []);
});

test('a send that broke is tried once more too, and one that went well is not', async () => {
  const w = slow();
  let locks = 0;
  let broken = true;
  const waiting = w.make(async (work) => { locks += 1; await settle(); if (broken) throw new Error('the lock'); return work(); });
  const first = waiting.change(MOVE);
  await new Promise((done) => { setImmediate(done); });
  const flushed = waiting.flush();
  assert.equal((await first).waiting, true);
  broken = false;
  await settle();
  const good = waiting.flush(); // while the second try is on its way
  await w.next();
  await Promise.all([flushed, good]);
  assert.deepEqual([locks, w.asked.length], [2, 1]);
});

// ---------- the final words ----------

const REST = { blocks: [{ event: 'essay', etag: '"e1"', block: '2026-12-24/e2', start: 'x', end: 'y' }], out: [], back: [], fill: [] };
const UNSENT = { ...OFF, unsent: true };
/** From now on `first` gives each change a rest with the number of times it was asked. */
function withRest(waiting) {
  const firsts = [];
  waiting.listen(() => {}, ({ id, action }) => { firsts.push(id); return { ...action, rest: { ...REST, n: firsts.length } }; });
  return firsts;
}

test('what `first` gives goes out instead, and is on the phone as sent before that', async () => {
  let phone;
  const w = setup(async (p, a) => { [phone] = await w.store.all(); return ok(p, a); });
  withRest(w.waiting);
  assert.equal((await w.waiting.change(MOVE)).ok, true);
  assert.deepEqual(w.asked, [{ path: 'change', ...MOVE, rest: { ...REST, n: 1 } }]);
  assert.equal(phone.sent, true);
  assert.deepEqual(phone.action, { ...MOVE, rest: { ...REST, n: 1 } });
});

test('without an answer the same words go again, with the same number, also after the app was closed', async () => {
  for (const kind of ['network', 'busy', 'google', 'service', 'login']) {
    const w = setup(() => ({ ok: false, kind }));
    const firsts = withRest(w.waiting);
    assert.deepEqual(await w.waiting.change(MOVE), { ok: false, kind, waiting: true });
    await w.waiting.learn([{ calendar: 'c', id: 'gym', was: '"1"', etag: '"newer"' }]);
    await w.waiting.flush();
    const after = w.make();
    const later = withRest(after);
    w.state.answer = ok;
    await after.flush();
    assert.equal(w.asked.length, 3);
    for (const a of w.asked) assert.deepEqual(a, w.asked[0], kind);
    assert.deepEqual([firsts, later], [['n1'], []]);
  }
});

test('what never left the phone is worked out anew when it goes, each in its turn', async () => {
  const w = setup(() => UNSENT);
  withRest(w.waiting);
  await w.waiting.change(MOVE);
  await w.waiting.change(SECOND);
  assert.deepEqual((await w.waiting.list()).map((i) => [i.id, i.sent, i.action.rest]), [['n1', false, undefined], ['n2', false, undefined]]);
  const after = w.make();
  const firsts = withRest(after);
  w.asked.length = 0;
  w.state.answer = (path, a) => ({ ok: true, dayFile: 'none', events: [{ calendar: 'c', id: 'gym', was: a.etag, etag: `"${a.id}"` }] });
  await after.flush();
  assert.deepEqual(firsts, ['n1', 'n2']);
  assert.deepEqual(w.asked.map((a) => [a.id, a.etag, a.rest.n]), [['n1', '"1"', 1], ['n2', '"n1"', 2]]);
});

test('one that an older version of the app left here may have been sent: it goes as it is', async () => {
  const w = setup(ok);
  await w.store.add({ id: 'n1', path: 'change', action: MOVE, refused: null, fileTries: 0, createdAt: 1 });
  const firsts = withRest(w.waiting);
  await w.waiting.flush();
  assert.deepEqual([firsts, w.asked], [[], [{ path: 'change', ...MOVE }]]);
});

test('`first` can answer itself: then nothing goes out, and a reason to wait is one here too', async () => {
  const w = setup(ok);
  let given = OFF;
  const heard = [];
  w.waiting.listen((item, answer) => { heard.push([item.id, answer]); }, () => given);
  assert.equal((await w.waiting.change(MOVE)).waiting, true);
  given = { ok: true, events: [], rest: 'none', dayFile: 'none' };
  await w.waiting.flush();
  assert.deepEqual([heard, w.asked, await w.waiting.list()], [[['n1', given]], [], []]);
});

test('what the app asked for by itself is not told when it is refused', async () => {
  const w = setup(() => OFF);
  await w.waiting.change({ id: 'n2', kind: 'repair', calendar: 'c', after: 'n1' });
  w.state.answer = () => ({ ok: false, kind: 'bad' });
  await w.waiting.flush();
  assert.deepEqual(await w.store.all(), []);
});

// ---------- when it is over ----------

test('a change is over when its day file is written; one that failed goes again with the same words first', async () => {
  const w = setup((p, a) => ({ ...ok(p, a), rest: 'left', dayFile: 'failed' }));
  const over = [];
  const listen = (waiting) => waiting.listen(() => {}, ({ action }) => ({ ...action, rest: REST }), (item, answer) => { over.push([item.id, item.action.rest, answer.rest, answer.dayFile]); });
  listen(w.waiting);
  await w.waiting.change(MOVE);
  assert.deepEqual(over, []);
  w.state.answer = () => ({ ok: false, kind: 'busy' });
  await w.waiting.flush();
  assert.deepEqual(over, []);
  const after = w.make();
  listen(after);
  w.state.answer = (p, a) => ({ ...ok(p, a), rest: 'left', dayFile: 'none' });
  await after.flush();
  assert.deepEqual(over, [['n1', REST, 'left', 'none']]);
  for (const a of w.asked) assert.deepEqual(a, w.asked[0]);
  assert.deepEqual(await w.store.all(), []);
});

test('it is over too when its file is given up, and at once when there is nothing to wait for', async () => {
  const w = setup((p, a) => ({ ...ok(p, a), dayFile: 'failed' }));
  const over = [];
  w.waiting.listen(() => {}, undefined, (item) => { over.push(item.id); });
  await w.waiting.change(MOVE);
  await settle(); // that round has ended
  for (let n = 0; n < 2; n++) await w.waiting.flush();
  assert.deepEqual(over, []);
  await w.waiting.flush();
  assert.deepEqual(over, ['n1']);
  w.state.answer = ok;
  await w.waiting.change({ ...MOVE, id: 'n2' });
  w.state.answer = () => ({ ok: false, kind: 'changed' });
  await w.waiting.change({ ...MOVE, id: 'n3' });
  assert.deepEqual(over, ['n1', 'n2']);
});
