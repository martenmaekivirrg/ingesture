import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLogin } from '../lib/calendar-login.mjs';

const KEY = 'ingesture.calendar';
const json = (status, body) => new Response(JSON.stringify(body), { status });

// A pretend Supabase: every renewal gives a new pair and ends the old one.
function setup({ answer } = {}) {
  const kept = new Map();
  const storage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) };
  const calls = [];
  let n = 0;
  let time = 1_000_000_000_000;
  const world = {
    kept, calls, answer,
    later: (ms) => { time += ms; },
    session: () => JSON.parse(kept.get(KEY) ?? 'null'),
    login: () => createLogin({ fetchFn: world.fetchFn, storage, now: () => time }),
    fetchFn: async (url, init) => {
      const call = { url: new URL(url), headers: init.headers, body: init.body ? JSON.parse(init.body) : null };
      calls.push(call);
      const special = await world.answer?.(call);
      if (special) return special;
      n += 1;
      // expires_at is the server's clock, on purpose far from the phone's
      return json(200, { access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: 3600, expires_at: 1, user: { email: 'me@example.test' } });
    },
  };
  return world;
}
const renewals = (w) => w.calls.filter((c) => c.url.searchParams.get('grant_type') === 'refresh_token');
const HOUR = 3600000;

test('signing in keeps the login on the phone, never the password', async () => {
  const w = setup();
  const login = w.login();
  assert.equal(login.who(), null);
  assert.deepEqual(await login.signIn(' me@example.test ', 'correct horse'), { ok: true });
  assert.deepEqual(w.calls[0].body, { email: 'me@example.test', password: 'correct horse' });
  assert.doesNotMatch([...w.kept.values()].join(), /correct horse/);
  assert.equal(login.who(), 'me@example.test');
  assert.deepEqual(await w.login().token(), { ok: true, token: 'access-1' }); // also after the app was closed
});

test('a wrong password, no connection and other trouble are told apart', async () => {
  const w = setup();
  w.answer = () => json(400, { error_code: 'invalid_credentials' });
  assert.equal((await w.login().signIn('a', 'b')).kind, 'wrong');
  w.answer = () => { throw new TypeError('network'); };
  assert.equal((await w.login().signIn('a', 'b')).kind, 'network');
  w.answer = () => json(429, { error_code: 'over_request_rate_limit' });
  assert.equal((await w.login().signIn('a', 'b')).kind, 'other');
  assert.equal(w.kept.size, 0);
});

test('the login is renewed before it ends, by the time since it came and not by the server\'s clock', async () => {
  const w = setup();
  const login = w.login();
  await login.signIn('a', 'b');
  w.later(HOUR - 120000);
  assert.equal((await login.token()).token, 'access-1');
  w.later(70000); // 50 seconds left
  assert.equal((await login.token()).token, 'access-2');
  assert.equal(renewals(w)[0].body.refresh_token, 'refresh-1');
  assert.equal(login.who(), 'me@example.test');
});

test('a phone clock that was set back does not keep an old login alive', async () => {
  const w = setup();
  const login = w.login();
  await login.signIn('a', 'b');
  w.later(-24 * HOUR);
  assert.equal((await login.token()).token, 'access-2');
});

test('two calls at once renew once', async () => {
  const w = setup();
  const login = w.login();
  await login.signIn('a', 'b');
  w.later(HOUR);
  const both = await Promise.all([login.token(), login.token()]);
  assert.deepEqual(both.map((r) => r.token), ['access-2', 'access-2']);
  assert.equal(renewals(w).length, 1);
});

test('when another tab renewed first, its login is used and he stays signed in', async () => {
  const w = setup();
  const login = w.login();
  await login.signIn('a', 'b');
  w.later(HOUR);
  w.answer = async (c) => {
    if (c.body.refresh_token !== 'refresh-1') return null;
    w.answer = null;
    w.kept.set(KEY, JSON.stringify({ ...w.session(), access: 'other-tab', refresh: 'refresh-9', got: 1_000_000_000_000 + HOUR }));
    return json(400, { error_code: 'refresh_token_already_used' });
  };
  assert.deepEqual(await login.token(), { ok: true, token: 'other-tab' });
});

test('no connection, or Supabase in trouble, keeps the login', async () => {
  const w = setup();
  const login = w.login();
  await login.signIn('a', 'b');
  w.later(HOUR);
  w.answer = () => { throw new TypeError('network'); };
  assert.deepEqual(await login.token(), { ok: false, kind: 'network' });
  w.answer = () => json(503, {});
  assert.deepEqual(await login.token(), { ok: false, kind: 'network' });
  w.answer = null;
  assert.equal((await login.token()).ok, true);
});

test('a login that is refused for good signs him out', async () => {
  const w = setup();
  const login = w.login();
  await login.signIn('a', 'b');
  w.later(HOUR);
  w.answer = () => json(400, { error_code: 'refresh_token_not_found' });
  assert.deepEqual(await login.token(), { ok: false, kind: 'signedOut' });
  assert.equal(login.who(), null);
  assert.equal(w.kept.size, 0);
});

test('a token the service did not take can be renewed at once', async () => {
  const w = setup();
  const login = w.login();
  await login.signIn('a', 'b');
  assert.equal((await login.token({ not: 'access-1' })).token, 'access-2');
  assert.equal((await login.token({ not: 'access-1' })).token, 'access-2'); // renewed already
  assert.equal(renewals(w).length, 1);
});

test('signing out clears the phone, also without a connection', async () => {
  const w = setup();
  const login = w.login();
  await login.signIn('a', 'b');
  w.answer = () => { throw new TypeError('network'); };
  await login.signOut();
  assert.equal(w.kept.size, 0);
  assert.deepEqual(await login.token(), { ok: false, kind: 'signedOut' });
  assert.match(w.calls.at(-1).url.href, /\/logout\?scope=local$/);
});

test('signing out while the login is being renewed stays signed out', async () => {
  const w = setup();
  const login = w.login();
  await login.signIn('a', 'b');
  w.later(HOUR);
  let go;
  w.answer = (c) => (c.url.pathname.endsWith('/token') ? new Promise((r) => { go = () => r(null); }) : json(200, {}));
  const token = login.token();
  await login.signOut();
  go();
  assert.deepEqual(await token, { ok: false, kind: 'signedOut' });
  assert.equal(w.kept.size, 0);
});

test('a phone that cannot keep the renewed login still uses it', async () => {
  const w = setup();
  await w.login().signIn('me@example.test', 'x');
  w.later(HOUR);
  w.kept.set = () => { throw new Error('full'); };
  assert.deepEqual(await w.login().token(), { ok: true, token: 'access-2' });
});
