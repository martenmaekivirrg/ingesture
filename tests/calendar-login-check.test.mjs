import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyLogin } from '../calendar/login.mjs';
import { makeKeys, NOW, USER } from './calendar-world.mjs';

const { sign, jwks } = await makeKeys();
const check = (token, keys = jwks) => verifyLogin(token, keys, NOW);

test('a login signed by the project is let in, with its user', async () => {
  assert.equal((await check(await sign()))?.sub, USER);
});

test('a login signed with another key is refused, also under the same key name', async () => {
  const other = await makeKeys('k1');
  assert.equal(await check(await other.sign()), null);
});

test('a login that says it needs no signature is refused', async () => {
  const [, body] = (await sign()).split('.');
  const header = btoa(JSON.stringify({ alg: 'none', kid: 'k1' })).replace(/=+$/, '');
  assert.equal(await check(`${header}.${body}.`), null);
});

test('a changed login is refused', async () => {
  const [header, , sig] = (await sign()).split('.');
  const [, body] = (await sign({ sub: 'someone-else' })).split('.');
  assert.equal(await check(`${header}.${body}.${sig}`), null);
});

test('an expired login is refused', async () => {
  assert.equal(await check(await sign({ exp: NOW / 1000 - 1 })), null);
  assert.equal(await check(await sign({ exp: undefined })), null);
});

test('only a real signed-in user counts', async () => {
  assert.equal(await check(await sign({ role: 'anon' })), null);
  assert.equal(await check(await sign({ is_anonymous: true })), null);
});

test('nonsense is refused without an error', async () => {
  for (const t of [undefined, '', 'a.b.c', 'sb_publishable_x', '..']) assert.equal(await check(t), null);
  assert.equal(await check(await sign(), { keys: [] }), null);
});
