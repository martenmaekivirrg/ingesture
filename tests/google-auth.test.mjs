import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authUrl, exchangeCode } from '../scripts/google-auth.mjs';

test('authUrl contains offline access, all three scopes and S256', () => {
  const u = new URL(authUrl({
    clientId: 'fake-id', redirectUri: 'http://127.0.0.1:5555', challenge: 'chal', state: 'st',
  }));
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  const p = u.searchParams;
  assert.equal(p.get('response_type'), 'code');
  assert.equal(p.get('client_id'), 'fake-id');
  assert.equal(p.get('redirect_uri'), 'http://127.0.0.1:5555');
  assert.equal(p.get('access_type'), 'offline');
  assert.equal(p.get('prompt'), 'consent');
  assert.equal(p.get('code_challenge'), 'chal');
  assert.equal(p.get('code_challenge_method'), 'S256');
  assert.equal(p.get('state'), 'st');
  assert.equal(p.get('scope'),
    'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/tasks https://www.googleapis.com/auth/calendar.calendarlist.readonly');
});

test('exchangeCode posts the verifier and returns refresh_token', async () => {
  let call;
  const fetchFn = async (url, init) => {
    call = { url, init };
    return { ok: true, status: 200, json: async () => ({ refresh_token: 'fake-refresh', access_token: 'fake-access' }) };
  };
  const out = await exchangeCode(fetchFn, {
    clientId: 'fake-id', clientSecret: 'fake-secret', code: 'fake-code', verifier: 'ver', redirectUri: 'http://127.0.0.1:5555',
  });
  assert.deepEqual(out, { refreshToken: 'fake-refresh' });
  assert.equal(call.url, 'https://oauth2.googleapis.com/token');
  assert.equal(call.init.method, 'POST');
  const body = new URLSearchParams(call.init.body);
  assert.equal(body.get('grant_type'), 'authorization_code');
  assert.equal(body.get('code'), 'fake-code');
  assert.equal(body.get('code_verifier'), 'ver');
  assert.equal(body.get('client_id'), 'fake-id');
  assert.equal(body.get('client_secret'), 'fake-secret');
  assert.equal(body.get('redirect_uri'), 'http://127.0.0.1:5555');
});

test('exchangeCode throws when no refresh_token is returned', async () => {
  const fetchFn = async () => ({ ok: true, status: 200, json: async () => ({ access_token: 'x' }) });
  await assert.rejects(
    exchangeCode(fetchFn, { clientId: 'a', clientSecret: 'b', code: 'c', verifier: 'd', redirectUri: 'e' }),
    /prompt=consent/,
  );
});

test('exchangeCode throws a readable error on HTTP failure without leaking secrets', async () => {
  const fetchFn = async () => ({ ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }) });
  await assert.rejects(
    exchangeCode(fetchFn, { clientId: 'a', clientSecret: 'sekrit', code: 'c', verifier: 'd', redirectUri: 'e' }),
    (e) => /invalid_grant/.test(e.message) && !/sekrit/.test(e.message),
  );
});

test('without the env vars the script prints a copy-pasteable PowerShell hint and exits 1', async () => {
  const { spawnSync } = await import('node:child_process');
  const env = { ...process.env };
  delete env.GOOGLE_CLIENT_ID;
  delete env.GOOGLE_CLIENT_SECRET;
  const r = spawnSync(process.execPath, ['scripts/google-auth.mjs'], { env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /\$env:GOOGLE_CLIENT_ID = '<your client id>'/);
  assert.match(r.stderr, /\$env:GOOGLE_CLIENT_SECRET = '<your client secret>'/);
  assert.doesNotMatch(r.stderr, /…/);
});
