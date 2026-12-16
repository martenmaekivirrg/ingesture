import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGoogle } from '../relay/google.mjs';

// Fake values only. Nothing here is a real credential.
const CAL = 'fake-inbox@group.calendar.google.com';
const ENV = {
  GOOGLE_CLIENT_ID: 'fake-client-id',
  GOOGLE_CLIENT_SECRET: 'fake-client-secret',
  GOOGLE_REFRESH_TOKEN: 'fake-refresh-token',
  INBOX_CALENDAR_ID: CAL,
};
const events = `/calendar/v3/calendars/${CAL}/events`;

// A fake fetch that routes by "METHOD path" and records every call.
function fakeFetch(routes) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    const path = decodeURIComponent(u.pathname);
    const body = typeof init.body === 'string' && init.headers?.['Content-Type'] === 'application/json'
      ? JSON.parse(init.body) : init.body;
    const req = { method, path, url: u, query: u.searchParams, body, headers: init.headers ?? {} };
    calls.push(req);
    if (u.host === 'oauth2.googleapis.com') {
      return respond((routes.token ?? (() => ({ access_token: 'fake-access' })))(req));
    }
    const handler = routes[`${method} ${path}`];
    if (!handler) return new Response(JSON.stringify({ error: { message: 'no route' } }), { status: 404 });
    return respond(handler(req));
  };
  return { fetchFn, calls, api: () => calls.filter((c) => c.url.host !== 'oauth2.googleapis.com') };
}

function respond(out) {
  if (out && typeof out === 'object' && 'httpStatus' in out) {
    return new Response(out.body === undefined ? null : JSON.stringify(out.body), { status: out.httpStatus });
  }
  return new Response(JSON.stringify(out ?? {}), { status: 200 });
}

test('missing env throws before any request', () => {
  for (const key of Object.keys(ENV)) {
    const { fetchFn, calls } = fakeFetch({});
    assert.throws(() => createGoogle({ fetchFn, env: { ...ENV, [key]: '  ' } }), new RegExp(key));
    assert.equal(calls.length, 0);
  }
});

test('listInbox follows nextPageToken, sorts by created, asks for singleEvents and no deleted', async () => {
  const { fetchFn, api } = fakeFetch({
    [`GET ${events}`]: (req) => (req.query.get('pageToken') === 'p2'
      ? { items: [{ id: 'a', created: '2026-12-16T10:00:00.000Z' }] }
      : { items: [{ id: 'c', created: '2026-12-16T10:02:00.000Z' }, { id: 'x', status: 'cancelled', created: '2026-12-16T09:00:00.000Z' }], nextPageToken: 'p2' }),
  });
  const g = createGoogle({ fetchFn, env: ENV });
  const list = await g.listInbox();
  assert.deepEqual(list.map((e) => e.id), ['a', 'c']);
  assert.equal(api().length, 2);
  assert.equal(api()[0].query.get('singleEvents'), 'true');
  assert.equal(api()[0].query.get('showDeleted'), 'false');
});

test('remove treats 404 and 410 as done and throws on 500', async () => {
  for (const httpStatus of [204, 404, 410]) {
    const { fetchFn, api } = fakeFetch({ [`DELETE ${events}/e1`]: () => ({ httpStatus }) });
    await createGoogle({ fetchFn, env: ENV }).remove('e1');
    assert.equal(api()[0].method, 'DELETE');
  }
  const { fetchFn } = fakeFetch({ [`DELETE ${events}/e1`]: () => ({ httpStatus: 500, body: { error: { message: 'boom' } } }) });
  await assert.rejects(createGoogle({ fetchFn, env: ENV }).remove('e1'), /500/);
});

test('watch sends a web_hook channel with ttl and returns id, resourceId, expiration', async () => {
  const { fetchFn, api } = fakeFetch({
    [`POST ${events}/watch`]: () => ({ kind: 'api#channel', id: 'ch1', resourceId: 'res1', expiration: '1766000000000' }),
  });
  const out = await createGoogle({ fetchFn, env: ENV }).watch({
    address: 'https://example.test/relay', channelId: 'ch1', token: 'tok', ttlSeconds: 86400 * 3,
  });
  assert.deepEqual(api()[0].body, {
    id: 'ch1', type: 'web_hook', address: 'https://example.test/relay', token: 'tok', params: { ttl: '259200' },
  });
  assert.deepEqual(out, { id: 'ch1', resourceId: 'res1', expiration: 1766000000000 });
});

test('inboxListed uses default parameters and reports whether the calendar is present', async () => {
  const path = '/calendar/v3/users/me/calendarList';
  const a = fakeFetch({ [`GET ${path}`]: () => ({ items: [{ id: 'primary' }] }) });
  assert.equal(await createGoogle({ fetchFn: a.fetchFn, env: ENV }).inboxListed(), false);
  assert.equal(a.api()[0].query.has('showHidden'), false);
  const b = fakeFetch({
    [`GET ${path}`]: (req) => (req.query.get('pageToken')
      ? { items: [{ id: CAL }] } : { items: [{ id: 'primary' }], nextPageToken: 't' }),
  });
  assert.equal(await createGoogle({ fetchFn: b.fetchFn, env: ENV }).inboxListed(), true);
});

test('the access token is refreshed once for several calls', async () => {
  const { fetchFn, calls } = fakeFetch({
    [`GET ${events}`]: () => ({ items: [] }),
    [`DELETE ${events}/e1`]: () => ({ httpStatus: 204 }),
  });
  const g = createGoogle({ fetchFn, env: ENV });
  await g.listInbox();
  await g.remove('e1');
  assert.equal(calls.filter((c) => c.url.host === 'oauth2.googleapis.com').length, 1);
});

test('a failed token request throws without leaking secrets', async () => {
  const { fetchFn } = fakeFetch({ token: () => ({ httpStatus: 400, body: { error: 'invalid_grant' } }) });
  await assert.rejects(createGoogle({ fetchFn, env: ENV }).listInbox(), (e) => {
    assert.match(e.message, /400/);
    assert.ok(!e.message.includes('fake-refresh-token') && !e.message.includes('fake-client-secret'));
    return true;
  });
});
