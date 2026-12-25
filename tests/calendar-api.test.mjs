import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCalendar, newId } from '../lib/calendar-api.mjs';

const login = (first = { ok: true, token: 't1' }) => ({ asked: [], async token(o) { this.asked.push(o); return o?.not ? { ok: true, token: 't2' } : first; } });
const json = (status, body) => new Response(JSON.stringify(body), { status });

test('a change goes to the service with his login, and its answer comes back', async () => {
  const calls = [];
  const calendar = createCalendar({ login: login(), fetchFn: async (url, init) => { calls.push({ url, ...init }); return json(200, { ok: true, event: { id: 'a' } }); } });
  assert.deepEqual(await calendar.change({ id: 'x', kind: 'move' }), { ok: true, event: { id: 'a' } });
  await calendar.undo({ id: 'y', of: 'x' });
  assert.match(calls[0].url, /\/functions\/v1\/ingesture-calendar\/change$/);
  assert.match(calls[1].url, /\/ingesture-calendar\/undo$/);
  await calendar.read({ from: '2026-12-24', to: '2026-12-25' });
  await calendar.tasks();
  await calendar.task({ id: 't', done: true });
  assert.deepEqual(calls.slice(2).map((c) => c.url.split('/').at(-1)), ['read', 'tasks', 'task']);
  assert.equal(calls[3].body, '{}');
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].headers.Authorization, 'Bearer t1');
  assert.deepEqual(JSON.parse(calls[1].body), { id: 'y', of: 'x' });
});

test('what the service refuses is told as it is', async () => {
  const calendar = createCalendar({ login: login(), fetchFn: async () => json(409, { ok: false, kind: 'changed', event: { id: 'a' } }) });
  assert.deepEqual(await calendar.change({}), { ok: false, kind: 'changed', event: { id: 'a' } });
});

test('signed out: nothing is sent', async () => {
  let sent = 0;
  const calendar = createCalendar({ login: login({ ok: false, kind: 'signedOut' }), fetchFn: async () => { sent += 1; } });
  assert.deepEqual(await calendar.change({}), { ok: false, kind: 'signedOut', unsent: true });
  assert.equal(sent, 0);
});

test('a login that is not taken is renewed once', async () => {
  const seen = [];
  const calendar = createCalendar({ login: login(), fetchFn: async (_, { headers }) => { seen.push(headers.Authorization); return json(seen.length < 2 ? 401 : 200, { ok: seen.length > 1 }); } });
  assert.equal((await calendar.change({})).ok, true);
  assert.deepEqual(seen, ['Bearer t1', 'Bearer t2']);
  const never = createCalendar({ login: login(), fetchFn: async () => json(401, { code: 401, message: 'Invalid JWT' }) });
  assert.deepEqual(await never.change({}), { ok: false, kind: 'signedOut', unsent: true });
});

test('no connection, or an answer that is not the service\'s, is no answer', async () => {
  const offline = createCalendar({ login: login(), fetchFn: async () => { throw new TypeError('network'); } });
  assert.deepEqual(await offline.change({}), { ok: false, kind: 'network' });
  for (const res of [new Response('<html>', { status: 502 }), json(500, { code: 'BOOT_ERROR' }), json(200, null)]) {
    const odd = createCalendar({ login: login(), fetchFn: async () => res });
    assert.deepEqual(await odd.change({}), { ok: false, kind: 'service' });
  }
});

test('only a phone that knows it is offline says that nothing went out', async (t) => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  t.after(() => Object.defineProperty(globalThis, 'navigator', had));
  const phone = { onLine: false };
  Object.defineProperty(globalThis, 'navigator', { value: phone, configurable: true });
  const calendar = createCalendar({ login: login(), fetchFn: async () => { phone.after?.(); throw new TypeError('network'); } });
  assert.deepEqual(await calendar.change({}), { ok: false, kind: 'network', unsent: true });
  phone.after = () => { phone.onLine = true; }; // it came back meanwhile: the request may have gone out
  assert.deepEqual(await calendar.change({}), { ok: false, kind: 'network' });
  assert.deepEqual(await calendar.change({}), { ok: false, kind: 'network' });
});

test('each action has its own number', () => {
  assert.match(newId(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(newId(), newId());
});
