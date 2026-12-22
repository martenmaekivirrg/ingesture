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
  const make = () => createWaiting({ store, calendar: { change: ask('change'), undo: ask('undo'), task: ask('task') }, now: () => 1000 });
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
