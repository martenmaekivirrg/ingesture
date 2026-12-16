import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../relay/handler.mjs';

const ENV = {
  GITHUB_TOKEN: 'ghp_FAKE_TOKEN_1',
  GOOGLE_CLIENT_ID: 'fake-client-id',
  GOOGLE_CLIENT_SECRET: 'fake-client-secret',
  GOOGLE_REFRESH_TOKEN: 'fake-refresh-token',
  INBOX_CALENDAR_ID: 'fakeinbox@group.calendar.google.com',
  RELAY_CHANNEL_TOKEN: 'fake-channel-token',
  RELAY_ADMIN_SECRET: 'fake-admin-secret',
  RELAY_PING_URL: 'https://relay.example.test/ping',
};
const NOW = Date.parse('2026-12-16T12:00:00Z');
const ev = (id, created, description, summary = 'ingest') => ({ id, summary, description, created, status: 'confirmed', start: { dateTime: created } });
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

// Fake Google + GitHub in one fetch. GitHub keeps files by path: PUT on an existing path is 422,
// a folder GET lists blob shas like the real API.
async function world({ events = [], githubStatus = null, inboxListed = true } = {}) {
  const { gitBlobSha } = await import('../lib/github.mjs');
  const files = new Map();
  const calls = [];
  const fn = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    const body = init.body && typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : init.body;
    calls.push({ url, method, body });
    if (url.startsWith('https://oauth2.googleapis.com/')) return json(200, { access_token: 'fake-access' });
    if (url.includes('/calendarList')) return json(200, { items: inboxListed ? [{ id: ENV.INBOX_CALENDAR_ID }] : [] });
    if (url.includes('/watch')) return json(200, { id: body.id, resourceId: 'res-1', expiration: '1766000000000' });
    if (url.includes('googleapis.com/calendar') && method === 'GET') return json(200, { items: events.slice() });
    if (url.includes('googleapis.com/calendar') && method === 'DELETE') {
      const id = decodeURIComponent(url.split('/').pop());
      const i = events.findIndex((e) => e.id === id);
      if (i >= 0) events.splice(i, 1);
      return json(204, {});
    }
    if (url.startsWith('https://api.github.com/')) {
      if (githubStatus) return json(githubStatus, {});
      const path = decodeURIComponent(url.slice(url.indexOf('/contents/') + 10).split('?')[0]);
      if (method === 'PUT') {
        if (files.has(path)) return json(422, {});
        files.set(path, { content: body.content, message: body.message });
        return json(201, {});
      }
      const dir = path;
      const entries = [];
      for (const [p, f] of files) if (p.slice(0, p.lastIndexOf('/')) === dir) entries.push({ name: p.split('/').pop(), path: p, type: 'file', sha: await gitBlobSha(f.content) });
      return json(200, entries);
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
  };
  fn.calls = calls; fn.files = files; fn.events = events;
  return fn;
}
const send = (fetchFn, path, { method = 'POST', headers = {} } = {}, env = ENV) =>
  handle(new Request(`https://relay.example.test${path}`, { method, headers }), env, { fetchFn, randomId: () => 'chan-new-1', now: () => NOW });
const ping = (f, extra = {}) => send(f, '/ping', { headers: { 'X-Goog-Channel-Token': ENV.RELAY_CHANNEL_TOKEN, 'X-Goog-Resource-State': 'exists', ...extra } });
const admin = { Authorization: `Bearer ${ENV.RELAY_ADMIN_SECRET}` };
const googleCalls = (f) => f.calls.filter((c) => c.url.includes('google'));
const githubPuts = (f) => f.calls.filter((c) => c.method === 'PUT');

test('good ping with 2 events: 2 PUTs with right paths and messages, 2 DELETEs', async () => {
  const f = await world({ events: [
    ev('a', '2026-12-16T10:00:01Z', 'one'),
    ev('b', '2026-12-16T10:00:09Z', 'two', 'schedule'),
  ] });
  const res = await ping(f);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { sent: 2, skipped: 0, failed: null });
  assert.deepEqual([...f.files.keys()], ['inbox/2026-12-16-120001-text.md', 'schedule/inbox/2026-12-16-120009-schedule.md']);
  assert.equal(f.files.get('inbox/2026-12-16-120001-text.md').message, 'ingesture: capture 2026-12-16-120001-text');
  assert.equal(f.files.get('schedule/inbox/2026-12-16-120009-schedule.md').message, 'ingesture: schedule 2026-12-16-120009-schedule');
  assert.equal(f.calls.filter((c) => c.method === 'DELETE').length, 2);
  assert.equal(f.events.length, 0);
});

test('two events in the same second with different text: second gets -2', async () => {
  const f = await world({ events: [ev('a', '2026-12-16T10:00:01Z', 'one'), ev('b', '2026-12-16T10:00:01Z', 'two')] });
  await ping(f);
  assert.deepEqual([...f.files.keys()], ['inbox/2026-12-16-120001-text.md', 'inbox/2026-12-16-120001-text-2.md']);
});

test('the same event drained by two pings before its delete: one file, both ok', async () => {
  const f = await world({ events: [ev('a', '2026-12-16T10:00:01Z', 'one')] });
  // Both pings list before either deletes: the fake keeps the event until its DELETE arrives.
  const [r1, r2] = await Promise.all([ping(f), ping(f)]);
  assert.equal(f.files.size, 1);
  for (const r of [r1, r2]) assert.equal((await r.json()).failed, null);
  assert.equal(f.events.length, 0);
});

test('wrong channel token: 200 ignored, no Google call', async () => {
  const f = await world({ events: [ev('a', '2026-12-16T10:00:01Z', 'one')] });
  const res = await send(f, '/ping', { headers: { 'X-Goog-Channel-Token': 'nope', 'X-Goog-Resource-State': 'exists' } });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'ignored');
  assert.equal(f.calls.length, 0);
  const none = await send(f, '/ping');
  assert.equal(await none.text(), 'ignored');
});

test('empty configured channel token never matches a missing header', async () => {
  const f = await world();
  const res = await send(f, '/ping', {}, { ...ENV, RELAY_CHANNEL_TOKEN: '' });
  assert.equal(await res.text(), 'ignored');
  assert.equal(f.calls.length, 0);
});

test('sync ping: 200 sync, no Google call', async () => {
  const f = await world();
  const res = await ping(f, { 'X-Goog-Resource-State': 'sync' });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'sync');
  assert.equal(f.calls.length, 0);
});

test('GitHub 401: events stay, 200 with failed.kind auth', async () => {
  const f = await world({ events: [ev('a', '2026-12-16T10:00:01Z', 'one')], githubStatus: 401 });
  const res = await ping(f);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).failed.kind, 'auth');
  assert.equal(f.events.length, 1);
  assert.equal(f.calls.filter((c) => c.method === 'DELETE').length, 0);
});

test('/drain and /renew without the bearer: 401, no work', async () => {
  const f = await world({ events: [ev('a', '2026-12-16T10:00:01Z', 'one')] });
  for (const path of ['/drain', '/renew']) {
    assert.equal((await send(f, path)).status, 401);
    assert.equal((await send(f, path, { headers: { Authorization: 'Bearer wrong' } })).status, 401);
  }
  assert.equal(f.calls.length, 0);
});

test('/drain with the bearer drains', async () => {
  const f = await world({ events: [ev('a', '2026-12-16T10:00:01Z', 'one')] });
  const res = await send(f, '/drain', { headers: admin });
  assert.deepEqual(await res.json(), { sent: 1, skipped: 0, failed: null });
});

test('/renew watches with the new id, drains, and passes inboxListed through', async () => {
  const f = await world({ events: [ev('a', '2026-12-16T10:00:01Z', 'one')], inboxListed: false });
  const res = await send(f, '/renew', { headers: admin });
  assert.equal(res.status, 200);
  const out = await res.json();
  const watch = f.calls.find((c) => c.url.includes('/watch'));
  assert.equal(watch.body.id, 'chan-new-1');
  assert.equal(watch.body.address, ENV.RELAY_PING_URL);
  assert.equal(watch.body.token, ENV.RELAY_CHANNEL_TOKEN);
  assert.equal(watch.body.params.ttl, '172800');
  assert.deepEqual(out.channel, { id: 'chan-new-1', expiration: 1766000000000 });
  assert.equal(out.inboxListed, false);
  assert.deepEqual(out.drain, { sent: 1, skipped: 0, failed: null });
  assert.equal(out.stuck, 0);
});

test('/renew honours RELAY_TTL_SECONDS', async () => {
  const f = await world();
  await send(f, '/renew', { headers: admin }, { ...ENV, RELAY_TTL_SECONDS: '86400' });
  assert.equal(f.calls.find((c) => c.url.includes('/watch')).body.params.ttl, '86400');
});

test('/renew falls back to the default TTL when RELAY_TTL_SECONDS is empty or not a number', async () => {
  for (const bad of ['', 'abc', '0']) {
    const f = await world();
    await send(f, '/renew', { headers: admin }, { ...ENV, RELAY_TTL_SECONDS: bad });
    assert.equal(f.calls.find((c) => c.url.includes('/watch')).body.params.ttl, '172800', `value "${bad}"`);
  }
});

test('/renew counts events left over 10 minutes old as stuck and logs it', async (t) => {
  const f = await world({ events: [
    ev('old', '2026-12-16T11:40:00Z', 'x', 'unknown'), // not a widget event: stays
    ev('fresh', '2026-12-16T11:55:00Z', 'x', 'unknown'),
  ] });
  const err = t.mock.method(console, 'error', () => {});
  const res = await send(f, '/renew', { headers: admin });
  assert.equal((await res.json()).stuck, 1);
  assert.equal(err.mock.callCount(), 1);
});

test('a failed drain on /ping, /drain and /renew is logged as kind and status only', async (t) => {
  for (const run of [(f) => ping(f), (f) => send(f, '/drain', { headers: admin }), (f) => send(f, '/renew', { headers: admin })]) {
    const f = await world({ events: [ev('a', '2026-12-16T10:00:01Z', 'secret capture text')], githubStatus: 401 });
    const err = t.mock.method(console, 'error', () => {});
    await run(f);
    const lines = err.mock.calls.map((c) => c.arguments.join(' '));
    err.mock.restore();
    assert.ok(lines.some((l) => /auth/.test(l) && /401/.test(l)), lines.join('|'));
    for (const l of lines) {
      for (const v of Object.values(ENV)) assert.equal(l.includes(v), false);
      assert.equal(l.includes('secret capture text'), false);
    }
  }
});

test('a drain that fails nothing logs nothing', async (t) => {
  const f = await world({ events: [ev('a', '2026-12-16T10:00:01Z', 'one')] });
  const err = t.mock.method(console, 'error', () => {});
  await ping(f);
  assert.equal(err.mock.callCount(), 0);
});

test('unknown path and wrong method: 404', async () => {
  const f = await world();
  assert.equal((await send(f, '/nope')).status, 404);
  assert.equal((await send(f, '/ping', { method: 'GET' })).status, 404);
  assert.equal(f.calls.length, 0);
});

test('Google error: 502 with a short message and no secrets', async (t) => {
  const err = t.mock.method(console, 'error', () => {});
  const f = async () => json(500, { error: { message: 'boom fake-refresh-token' } });
  const res = await handle(new Request('https://x.test/drain', { method: 'POST', headers: admin }), ENV, { fetchFn: f, randomId: () => 'x' });
  assert.equal(res.status, 502);
  const logged = err.mock.calls.map((c) => c.arguments.join(' ')).join('|');
  assert.match(logged, /500/);
  for (const v of Object.values(ENV)) assert.equal(logged.includes(v), false);
  const text = await res.text();
  for (const v of Object.values(ENV)) assert.equal(text.includes(v), false);
});

test('no response body contains an env value', async () => {
  const f = await world({ events: [ev('a', '2026-12-16T10:00:01Z', 'one')] });
  const responses = [await ping(f), await send(f, '/renew', { headers: admin }), await send(f, '/drain'), await send(f, '/nope')];
  for (const r of responses) {
    const text = await r.text();
    for (const v of Object.values(ENV)) assert.equal(text.includes(v), false);
  }
});
