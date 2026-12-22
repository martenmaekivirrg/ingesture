import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGoogle } from '../calendar/google.mjs';
import { world, envWith, NOW, SCHEDULE } from './calendar-world.mjs';

const EVENT = { id: 'a', summary: 'Test', start: { dateTime: '2026-12-24T10:00:00+02:00' }, end: { dateTime: '2026-12-24T11:00:00+02:00' } };
const setup = (options = {}) => {
  const w = world({ events: { [`${SCHEDULE}/a`]: EVENT }, ...options });
  const keep = {};
  let time = NOW;
  const google = () => createGoogle({ fetchFn: w.fetchFn, env: envWith({ keys: [] }), keep, now: () => time });
  return { ...w, keep, google, later: (ms) => { time += ms; } };
};
const logins = (w) => w.calls.filter((c) => c.to === 'oauth2').length;

test('the Google login is kept between requests and renewed shortly before it ends', async () => {
  const w = setup();
  await w.google().get(SCHEDULE, 'a');
  await w.google().get(SCHEDULE, 'a');
  assert.equal(logins(w), 1);
  w.later(56 * 60000); // 4 minutes left
  await w.google().get(SCHEDULE, 'a');
  assert.equal(logins(w), 2);
});

test('a login that Google no longer takes is renewed once, and the call repeated', async () => {
  let refused = 0;
  const w = setup({ fail: (c) => (c.to === 'www' && refused++ === 0 ? 401 : null) });
  assert.equal((await w.google().get(SCHEDULE, 'a')).summary, 'Test');
  assert.equal(logins(w), 2);
});

test('it does not go on for ever when Google keeps refusing', async () => {
  const w = setup({ fail: (c) => (c.to === 'www' ? 401 : null) });
  await assert.rejects(w.google().get(SCHEDULE, 'a'), { status: 401 });
  assert.equal(logins(w), 2);
});

test('every change names the version it is for and sends no emails', async () => {
  const w = setup();
  const g = w.google();
  const e = await g.patch(SCHEDULE, 'a', { summary: 'New' }, '"1"');
  await g.remove(SCHEDULE, 'a', e.etag);
  await g.insert(SCHEDULE, { id: 'bbbbb', summary: 'B' });
  const [patch, remove, insert] = w.writes();
  assert.equal(patch.headers['if-match'], '"1"');
  assert.equal(remove.headers['if-match'], e.etag);
  for (const c of [patch, remove, insert]) assert.equal(c.url.searchParams.get('sendUpdates'), 'none');
});

test('a change to another version is refused by Google and says so', async () => {
  const w = setup();
  await assert.rejects(w.google().patch(SCHEDULE, 'a', { summary: 'New' }, '"0"'), { status: 412 });
  assert.equal(w.event('a').summary, 'Test');
});

test('a change without a version is never sent', async () => {
  const w = setup();
  await assert.rejects(w.google().patch(SCHEDULE, 'a', { summary: 'New' }));
  await assert.rejects(w.google().remove(SCHEDULE, 'a', ''));
  assert.equal(w.writes().length, 0);
});

test('an expired Google login is told apart, and no error carries what Google said', async () => {
  const w = setup({ fail: (c) => (c.to === 'oauth2' ? 400 : null) });
  await assert.rejects(w.google().get(SCHEDULE, 'a'), (e) => e.login === true && !/fake-client-secret|upstream/.test(e.message));
  const x = setup({ fail: (c) => (c.to === 'www' ? 500 : null) });
  await assert.rejects(x.google().get(SCHEDULE, 'a'), (e) => e.status === 500 && !e.login && !/upstream/.test(e.message));
});

test('Google being down for a moment is not an expired login', async () => {
  const w = setup({ fail: (c) => (c.to === 'oauth2' ? 503 : null) });
  await assert.rejects(w.google().get(SCHEDULE, 'a'), (e) => e.status === 503 && !e.login);
});

test('too many requests is not "not allowed", though Google gives both the same number', async () => {
  const refuse = (reason) => async (url) => (url.includes('oauth2')
    ? new Response(JSON.stringify({ access_token: 'x', expires_in: 3599 }))
    : new Response(JSON.stringify({ error: { errors: [{ reason }], message: 'upstream' } }), { status: 403 }));
  const get = (reason) => createGoogle({ fetchFn: refuse(reason), env: envWith({ keys: [] }), keep: {}, now: () => NOW }).get(SCHEDULE, 'a');
  for (const r of ['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded']) await assert.rejects(get(r), { status: 429 });
  await assert.rejects(get('forbiddenForNonOrganizer'), { status: 403 });
});
