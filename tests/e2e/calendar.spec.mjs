// Signing in to the calendar service in Settings, and its trial. Supabase is mocked.
import { test, expect } from '@playwright/test';

const SETTINGS = { owner: 'martenmaekivirrg', repo: 'm6nsa-vault', branch: 'main', token: 'test-token' };
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };

let asked;
let password;
let service;

test.beforeEach(async ({ page }) => {
  asked = [];
  password = 'right';
  let event = null;
  let version = 0;
  const before = new Map();
  service = (path, a) => {
    const old = event;
    if (path === 'undo') event = before.get(a.of);
    else if (a.kind === 'create') event = { id: 'test', title: a.title, start: a.start, end: a.end, gone: false };
    else if (a.kind === 'move') event = { ...event, start: a.start, end: a.end };
    else event = { id: 'test', gone: true };
    before.set(a.id, old);
    event = { ...event, etag: `"${++version}"` };
    return { ok: true, event, took: 5 };
  };
  await page.addInitScript((s) => localStorage.setItem('ingesture.settings', JSON.stringify(s)), SETTINGS);
  await page.route('https://api.github.com/**', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
  await page.route('https://zsyiccfbawwxebnysvzt.supabase.co/**', async (route) => {
    const url = new URL(route.request().url());
    const body = route.request().postDataJSON();
    asked.push({ path: url.pathname, body });
    const say = (status, json) => route.fulfill({ status, contentType: 'application/json', headers: CORS, body: JSON.stringify(json) });
    if (url.pathname === '/auth/v1/token') {
      return body.password === password
        ? say(200, { access_token: 'a1', refresh_token: 'r1', expires_in: 3600, user: { email: 'me@example.test' } })
        : say(400, { error_code: 'invalid_credentials' });
    }
    if (url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers: CORS });
    return say(200, service(url.pathname.split('/').at(-1), body));
  });
  await page.goto('/');
});

const openSettings = async (page) => { await page.click('#open-look'); await page.click('#open-settings'); };
const signIn = async (page, word = 'right') => {
  await page.fill('#calendar-email', 'me@example.test');
  await page.fill('#calendar-password', word);
  await page.click('#calendar-sign-in');
};

test('nothing asks Supabase before he signs in', async ({ page }) => {
  await openSettings(page);
  await expect(page.locator('#calendar-email')).toBeVisible();
  await expect(page.locator('#calendar-in')).toBeHidden();
  expect(asked).toEqual([]);
});

test('he signs in once, stays signed in, and can sign out', async ({ page }) => {
  await openSettings(page);
  await signIn(page);
  await expect(page.locator('#calendar-who')).toHaveText('me@example.test');
  await expect(page.locator('#calendar-out')).toBeHidden();
  await expect(page.locator('#settings')).toHaveAttribute('open', ''); // Settings stays open
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('right');
  await expect(page.locator('#calendar-password')).toHaveValue('');

  await page.reload();
  await openSettings(page);
  await expect(page.locator('#calendar-who')).toHaveText('me@example.test');
  await page.click('#calendar-sign-out');
  await expect(page.locator('#calendar-email')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('ingesture.calendar'))).toBeNull();
});

test('a wrong password says so and he can try again', async ({ page }) => {
  await openSettings(page);
  await signIn(page, 'wrong');
  await expect(page.locator('#calendar-status')).toHaveText('That email and password do not match.');
  await signIn(page);
  await expect(page.locator('#calendar-who')).toHaveText('me@example.test');
  await expect(page.locator('#calendar-status')).toHaveText('');
});

test('the trial shows the times and deletes its event', async ({ page }) => {
  await openSettings(page);
  await signIn(page);
  await page.click('#calendar-try');
  await expect(page.locator('#calendar-status')).toContainText('40 changes: half within', { timeout: 15000 });
  await expect(page.locator('#calendar-status')).toContainText('Every undo gave the event back.');
  await expect(page.locator('#calendar-try')).toBeEnabled();
  expect(asked.at(-1).body.kind).toBe('delete');
});

test('signed out in the middle: the trial stops and Settings asks him to sign in', async ({ page }) => {
  await openSettings(page);
  await signIn(page);
  await expect(page.locator('#calendar-who')).toHaveText('me@example.test');
  await page.evaluate(() => localStorage.removeItem('ingesture.calendar'));
  await page.click('#calendar-try');
  await expect(page.locator('#calendar-status')).toContainText('signed out');
  await expect(page.locator('#calendar-email')).toBeVisible();
});
