import { test, expect } from '@playwright/test';

const SETTINGS = { owner: 'martenmaekivirrg', repo: 'm6nsa-vault', branch: 'main', token: 'test-token' };
const CONTENTS = '/repos/martenmaekivirrg/m6nsa-vault/contents/';
const DAY = 'schedule/2026/11-Nov/2026-11-28.md';
const DAY_FILE = '---\ndate: 2026-11-28\nrevision: 1\n---\n- [ ] 17:00–18:00 Essay writing %%id:e1 goal:"Cambridge test"%%\n';
const PREFS_PATH = 'schedule/preferences.md';
const QUESTIONS_PATH = 'schedule/questions.md';
const PREFS = [
  '# Preferences',
  '- 2026-12-08: Dinner right after school. Why: cannot run full. %% id:p1 %%',
  '- 2026-12-08: <img src=x onerror=alert(1)> never. %% id:p2 %%',
  '- 2026-11-01: Old rule. Why: gone. %% id:p3 removed:2026-11-20 %%',
  '',
].join('\n');
const QUESTIONS = [
  '# Questions',
  '- [ ] removed "Stretching" on Sat 28.11 15:00 %% id:q1 asked:2026-11-28 %%',
  '- [ ] moved "Reading" from Sat 28.11 20:00 to 21:00 %% id:q2 asked:2026-11-28 %%',
  '',
].join('\n');

const files = () => ({ [DAY]: DAY_FILE, [PREFS_PATH]: PREFS, [QUESTIONS_PATH]: QUESTIONS });

async function mockRepo(page, store) {
  const puts = [];
  await page.route('https://api.github.com/**', async (route) => {
    const req = route.request();
    const path = decodeURIComponent(new URL(req.url()).pathname.slice(CONTENTS.length));
    if (req.method() === 'PUT') {
      const body = JSON.parse(req.postData() || '{}');
      puts.push({ path, text: Buffer.from(body.content, 'base64').toString('utf8') });
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ content: { path } }) });
      return;
    }
    const text = store[path];
    if (text === undefined) { await route.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' }); return; }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ path, sha: 's', encoding: 'base64', content: Buffer.from(text, 'utf8').toString('base64') }) });
  });
  return puts;
}

async function openSchedule(page) {
  await page.goto('/');
  await page.getByRole('tab', { name: 'Schedule' }).click();
}

const view = (page, name) => page.locator(`.view-switch [data-view="${name}"]`);

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.setFixedTime('2026-11-28T10:00:00Z');
  await page.addInitScript((s) => localStorage.setItem('ingesture.settings', JSON.stringify(s)), SETTINGS);
});

test.describe('why prompt', () => {
  test('asks about the oldest open question, and the answer goes as a request', async ({ page }) => {
    const puts = await mockRepo(page, files());
    await openSchedule(page);
    await expect(page.locator('#why-heading')).toHaveText('Why did you remove this?');
    await expect(page.locator('#why-text')).toHaveText('removed "Stretching" on Sat 28.11 15:00');
    await expect(page.locator('#why-send')).toBeDisabled();
    await page.fill('#why-answer', 'my back hurts');
    await page.click('#why-send');
    await expect(page.locator('#why-heading')).toHaveText('Why did you move this?');
    await expect(page.locator('#why-answer')).toHaveValue('');
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].path).toMatch(/^schedule\/inbox\//);
    expect(puts[0].text).toContain('why q1 (removed "Stretching" on Sat 28.11 15:00): my back hurts');
  });

  test('Not now hides the question on this phone, also after a reload', async ({ page }) => {
    const puts = await mockRepo(page, files());
    await openSchedule(page);
    await page.click('#why-later');
    await expect(page.locator('#why-text')).toContainText('Reading');
    await page.click('#why-later');
    await expect(page.locator('#why')).toBeHidden();
    await page.reload();
    await openSchedule(page);
    await expect(page.locator('#schedule-items li')).toHaveCount(1);
    await expect(page.locator('#why')).toBeHidden();
    expect(puts).toEqual([]);
  });

  test('is only on today in the day view', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await expect(page.locator('#why')).toBeVisible();
    await page.locator('#day-next').click();
    await expect(page.locator('#why')).toBeHidden();
    await page.locator('#day-prev').click();
    await expect(page.locator('#why')).toBeVisible();
    await view(page, 'week').click();
    await expect(page.locator('#why')).toBeHidden();
    await view(page, 'goals').click();
    await expect(page.locator('#why')).toBeHidden();
  });

  test('no files means no prompt, no rules and no error', async ({ page }) => {
    await mockRepo(page, { [DAY]: DAY_FILE });
    await openSchedule(page);
    await expect(page.locator('#schedule-items li')).toHaveCount(1);
    await expect(page.locator('#why')).toBeHidden();
    await view(page, 'goals').click();
    await expect(page.locator('#rules')).toBeHidden();
    await expect(page.locator('#schedule-status')).toHaveText('');
  });
});

test.describe('learned rules', () => {
  test('lists the rules that still count, as text', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await view(page, 'goals').click();
    await expect(page.locator('#rules summary')).toHaveText('How I plan (2)');
    await page.click('#rules summary');
    await expect(page.locator('#rule-list li')).toHaveCount(2);
    await expect(page.locator('#rule-list')).toContainText('Dinner right after school.');
    await expect(page.locator('#rule-list')).toContainText('<img src=x onerror=alert(1)> never.');
    await expect(page.locator('#rule-list img')).toHaveCount(0);
    await expect(page.locator('#rule-list')).not.toContainText('Old rule');
  });

  test('Remove needs two taps and sends one request', async ({ page }) => {
    const puts = await mockRepo(page, files());
    await openSchedule(page);
    await view(page, 'goals').click();
    await page.click('#rules summary');
    const remove = page.locator('#rule-list li[data-id="p1"] button');
    await expect(remove).toHaveText('Remove');
    await remove.click();
    await expect(remove).toHaveText('Tap again to remove');
    expect(puts).toEqual([]);
    await remove.click();
    await expect(page.locator('#rule-list li[data-id="p1"]')).toContainText('Removal requested');
    await expect(page.locator('#rule-list li[data-id="p1"] button')).toHaveCount(0);
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].text).toContain('remove preference p1: Dinner right after school. Why: cannot run full.');
  });
});
