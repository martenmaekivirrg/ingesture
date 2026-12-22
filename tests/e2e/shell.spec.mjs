// What holds the views together: where the app opens, the phone's Back, the chat sheet and the themes.
import { test, expect } from '@playwright/test';
import { row, openBlock, openWeek, openGoals, openChat, panel, status } from './ui.mjs';

const SETTINGS = { owner: 'martenmaekivirrg', repo: 'm6nsa-vault', branch: 'main', token: 'test-token' };
const CONTENTS = '/repos/martenmaekivirrg/m6nsa-vault/contents/';
const DAY = 'schedule/2026/11-Nov/2026-11-28.md';
const DAY_FILE = '---\ndate: 2026-11-28\nrevision: 1\n---\n- [ ] 17:00–18:00 Essay writing %%id:e1 goal:"Cambridge test"%%\n- [ ] 20:00–20:30 Reading %%id:e2%%\n';

test.use({ timezoneId: 'Europe/Tallinn' });

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-28T10:00:00Z') }); // 12:00 in Tallinn
  await page.addInitScript((s) => localStorage.setItem('ingesture.settings', JSON.stringify(s)), SETTINGS);
  await page.route('https://api.github.com/**', async (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname.slice(CONTENTS.length));
    if (route.request().method() === 'PUT') { await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ content: { path } }) }); return; }
    if (path !== DAY) { await route.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' }); return; }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ path, sha: 's', encoding: 'base64', content: Buffer.from(DAY_FILE, 'utf8').toString('base64') }) });
  });
  await page.goto('/');
  await expect(page.locator('#schedule-items li[data-id]')).toHaveCount(2);
});

const nothingOpen = async (page) => {
  await expect(page.locator('#day-view')).toBeVisible();
  await expect(page.locator('#week-view')).toBeHidden();
  await expect(page.locator('#goals-view')).toBeHidden();
  await expect(page.locator('#chat')).toBeHidden();
  await expect(panel(page)).toBeHidden();
};

test('the icon opens the day, whatever was open before', async ({ page }) => {
  for (const leaveOpen of [openWeek, openGoals, openChat, (p) => openBlock(p, 'Reading')]) {
    await leaveOpen(page);
    await page.goto('/'); // what a tap on the icon does
    await expect(page.locator('#schedule-items li[data-id]')).toHaveCount(2);
    await nothingOpen(page);
  }
});

test('the manifest takes an app that is already open to the day', async ({ page }) => {
  const manifest = await (await page.request.get('/manifest.webmanifest')).json();
  expect(manifest.launch_handler).toEqual({ client_mode: 'navigate-existing' });
  expect(new URL(manifest.start_url, 'http://x/').search).toBe('');
});

test('Back closes one thing at a time', async ({ page }) => {
  await openWeek(page);
  await openGoals(page);
  await openChat(page);
  await page.goBack();
  await expect(page.locator('#chat')).toBeHidden();
  await expect(page.locator('#goals-view')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#goals-view')).toBeHidden();
  await expect(page.locator('#week-view')).toBeVisible();
  await page.goBack();
  await nothingOpen(page);
});

test('the chat over a block leaves the block in focus when it closes', async ({ page }) => {
  await openBlock(page, 'Reading');
  await openChat(page);
  await page.goBack();
  await expect(page.locator('#chat')).toBeHidden();
  await expect(row(page, 'e2').locator('#block')).toBeVisible();
  await page.goBack();
  await nothingOpen(page);
});

test('closing by hand leaves no empty Back steps', async ({ page }) => {
  await openChat(page);
  await page.keyboard.press('Escape');
  await expect(page.locator('#chat')).toBeHidden();
  await openWeek(page);
  await page.click('#nav-out');
  await nothingOpen(page);
  await expect.poll(() => page.evaluate(() => history.state?.depth ?? 0)).toBe(0);
});

test('a draft waits in the footer and in the box, also after the app was closed', async ({ page }) => {
  await openChat(page);
  await page.fill('#text', 'friends at 19:30');
  await page.keyboard.press('Escape');
  await expect(page.locator('#nav-chat')).toHaveText('friends at 19:30');
  await page.goto('/');
  await expect(page.locator('#nav-chat')).toHaveText('friends at 19:30');
  await openChat(page);
  await expect(page.locator('#text')).toHaveValue('friends at 19:30');
});

test('the clock redraws the day without taking the cursor out of a reason', async ({ page }) => {
  await openBlock(page, 'Reading');
  await page.click('#block-skip');
  await page.locator('#skip-reason').click();
  await page.keyboard.type('too');
  await page.clock.runFor(130000); // two minutes: the day is drawn again twice
  await page.keyboard.type(' tired');
  await expect(page.locator('#skip-reason')).toBeFocused();
  await expect(page.locator('#skip-reason')).toHaveValue('too tired');
});

test('the chat grows to the whole screen and back', async ({ page }) => {
  await openChat(page);
  await page.getByRole('button', { name: 'Make the chat larger' }).click();
  await expect(page.locator('#chat')).toHaveAttribute('data-size', 'full');
  await page.getByRole('button', { name: 'Make the chat smaller' }).click();
  await expect(page.locator('#chat')).toHaveAttribute('data-size', 'half');
});

test('pulling the grip down closes the chat', async ({ page }) => {
  await openChat(page);
  const grip = await page.locator('#chat .grip').boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 40);
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 330, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('#chat')).toBeHidden();
});

test('a theme stays after the app was closed, and an unknown one falls back', async ({ page }) => {
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-look', 'xray');
  await page.click('#open-look');
  await expect(page.locator('#looks button')).toHaveCount(5);
  const last = page.locator('#looks button').last();
  await last.click();
  await expect(last).toHaveAttribute('aria-pressed', 'true');
  const look = await root.getAttribute('data-look');
  expect(look).not.toBe('xray');
  await page.goto('/');
  await expect(root).toHaveAttribute('data-look', look);
  await page.evaluate(() => localStorage.setItem('ingesture-look', 'gone'));
  await page.goto('/');
  await expect(root).toHaveAttribute('data-look', 'xray');
  await expect(status(page)).toHaveText('');
});

test.describe('with motion', () => {
  test.use({ contextOptions: { reducedMotion: 'no-preference' } });

  test('the chat slides away, and can be opened again at once', async ({ page }) => {
    await openChat(page);
    await page.keyboard.press('Escape');
    await expect(page.locator('#chat')).toBeHidden();
    await openChat(page);
    await page.keyboard.press('Escape');
    await page.click('#nav-chat'); // while it is still on its way out
    await page.waitForTimeout(400);
    await expect(page.locator('#chat')).toBeVisible();
    await page.fill('#text', 'still here');
  });
});
