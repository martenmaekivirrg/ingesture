// Signing in to the calendar service in Settings, and changes that wait for a connection. Supabase is mocked.
import { test, expect } from '@playwright/test';

const SETTINGS = { owner: 'martenmaekivirrg', repo: 'm6nsa-vault', branch: 'main', token: 'test-token' };
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };

let asked;
let password;
let offline;
let lost; // the paths of what was asked without a connection

test.beforeEach(async ({ page }) => {
  asked = [];
  password = 'right';
  offline = false;
  lost = [];
  await page.addInitScript((s) => localStorage.setItem('ingesture.settings', JSON.stringify(s)), SETTINGS);
  await page.route('https://api.github.com/**', (route) => route.fulfill({ status: 404, contentType: 'application/json', body: '{}' }));
  await page.route('https://zsyiccfbawwxebnysvzt.supabase.co/**', async (route) => {
    const url = new URL(route.request().url());
    const body = route.request().postDataJSON();
    if (offline) { lost.push(url.pathname.split('/').pop()); await route.abort('internetdisconnected'); return undefined; }
    asked.push({ path: url.pathname, body });
    const say = (status, json) => route.fulfill({ status, contentType: 'application/json', headers: CORS, body: JSON.stringify(json) });
    if (url.pathname === '/auth/v1/token') {
      return body.password === password
        ? say(200, { access_token: 'a1', refresh_token: 'r1', expires_in: 3600, user: { email: 'me@example.test' } })
        : say(400, { error_code: 'invalid_credentials' });
    }
    if (url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers: CORS });
    return say(200, { ok: true, event: { id: 'gym' }, events: [{ id: 'gym' }], dayFile: 'none' });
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

// The list that the app's changes go through, in a real browser.
test('a change made offline waits on the phone and goes out once there is a connection', async ({ page }) => {
  await openSettings(page);
  await signIn(page);
  await expect(page.locator('#calendar-who')).toHaveText('me@example.test');
  const waiting = (work) => page.evaluate(`(async () => {
    const [{ createWaiting }, { createCalendar }, { createLogin }] = await Promise.all(
      ['queue', 'api', 'login'].map((n) => import(\`/lib/calendar-\${n}.mjs\`)));
    const waiting = createWaiting({ calendar: createCalendar({ login: createLogin({ storage: localStorage }) }) });
    return (${work})(waiting);
  })()`);
  const move = "{ id: 'n1', by: 'him', kind: 'move', calendar: 'schedule', event: 'gym', etag: 'x', start: 'a', end: 'b' }";
  offline = true;
  expect(await waiting(`(w) => w.change(${move})`)).toEqual({ ok: false, kind: 'network', waiting: true });
  lost = [];
  await page.reload(); // it is on the phone, not in the page
  await expect.poll(() => [...lost].sort()).toEqual(['change', 'read']); // the app itself tried, and could not
  expect(await waiting('async (w) => (await w.list()).map((i) => i.id)')).toEqual(['n1']);
  offline = false;
  asked = [];
  expect((await waiting('(w) => w.flush()')).map((d) => [d.id, d.answer.ok])).toEqual([['n1', true]]);
  expect(asked.map((a) => a.body.id)).toEqual(['n1']);
  expect(await waiting('(w) => w.list()')).toEqual([]);
});
