import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const SETTINGS = { owner: 'martenmaekivirrg', repo: 'm6nsa-vault', branch: 'main', token: 'test-token' };
const CONTENTS = '/repos/martenmaekivirrg/m6nsa-vault/contents/';
const DAY = 'schedule/days/2026-11-28.md';
const FIXTURE = readFileSync(new URL('../../fixtures/schedule/2026-11-28.md', import.meta.url), 'utf8');
// The routine re-planned the day: e1 is gone, revision went up.
const WITHOUT_E1 = FIXTURE
  .replace('revision: 2', 'revision: 3')
  .replace(/^- \[ \] 17:00.*\r?\n/m, ''); // the checkout may have CRLF (core.autocrlf)

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const unb64 = (s) => Buffer.from(s || '', 'base64').toString('utf8');

async function withToken(page) {
  await page.addInitScript((s) => localStorage.setItem('ingesture.settings', JSON.stringify(s)), SETTINGS);
}

// Answers GitHub Contents GETs from `files` ({ path: { text, sha } }, 404 when absent) and
// records every PUT. `conflictOnce(files)` makes the first PUT answer 409 after letting the
// test change `files`, like the routine committing a new revision in between.
async function mockRepo(page, files, { conflictOnce } = {}) {
  const log = { gets: [], puts: [] };
  await page.route('https://api.github.com/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = decodeURIComponent(url.pathname.slice(CONTENTS.length));
    if (req.method() === 'GET') {
      log.gets.push(path);
      const f = files[path];
      if (!f) { await route.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' }); return; }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ path, sha: f.sha, encoding: 'base64', content: b64(f.text) }) });
      return;
    }
    const body = JSON.parse(req.postData() || '{}');
    log.puts.push({ path, auth: req.headers().authorization, body, text: unb64(body.content) });
    if (conflictOnce && log.puts.length === 1) {
      conflictOnce(files);
      await route.fulfill({ status: 409, contentType: 'application/json', body: '{"message":"sha mismatch"}' });
      return;
    }
    files[path] = { text: unb64(body.content), sha: `sha-after-${log.puts.length}` };
    await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ content: { path } }) });
  });
  return log;
}

async function openSchedule(page) {
  await page.goto('/');
  await page.getByRole('tab', { name: 'Schedule' }).click();
}

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.setFixedTime('2026-11-28T10:00:00Z'); // 12:00 in Tallinn
  await withToken(page);
});

test("tab switch shows today's schedule", async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.getByRole('tab', { name: 'Schedule' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#tab-ingest')).toBeHidden();
  await expect(page.locator('#day-label')).toHaveText('Today · Sat 28.11');
  await expect(page.locator('#schedule-items li')).toHaveCount(3);
  await expect(page.locator('#goal-items li')).toHaveCount(1);
  await expect(page.getByRole('checkbox', { name: /Dinner/ })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: /Essay writing/ })).not.toBeChecked();
  await expect(page.locator('#schedule-items li[data-id="e3"]')).toHaveAttribute('data-state', 'skipped');
  await expect(page.locator('#schedule-items li[data-id="e3"] .reason')).toHaveValue('town with friends');
  expect(log.gets).toContain(DAY);
});

test('missing day shows the empty message', async ({ page }) => {
  await mockRepo(page, {});
  await openSchedule(page);
  await expect(page.locator('#day-empty')).toHaveText('No schedule yet — it is made at 06:30.');
  await expect(page.locator('#schedule-items li')).toHaveCount(0);
});

test('the arrows move to tomorrow and yesterday', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.locator('#schedule-items li')).toHaveCount(3);
  await page.getByRole('button', { name: 'Next day' }).click();
  await expect(page.locator('#day-label')).toHaveText('Tomorrow · Sun 29.11');
  await expect(page.locator('#day-empty')).toBeVisible();
  await page.getByRole('button', { name: 'Previous day' }).click();
  await page.getByRole('button', { name: 'Previous day' }).click();
  await expect(page.locator('#day-label')).toHaveText('Fri 27.11');
  expect(log.gets).toEqual(expect.arrayContaining(['schedule/days/2026-11-29.md', 'schedule/days/2026-11-27.md']));
});

test('sending a request PUTs schedule/inbox with the schedule commit', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.locator('#schedule-send')).toBeDisabled();
  await page.fill('#schedule-text', 'Move the run to tomorrow morning');
  await page.click('#schedule-send');
  await expect(page.locator('#schedule-status')).toHaveText('✓ sent — the schedule updates in a few minutes');
  expect(log.puts).toHaveLength(1);
  const [put] = log.puts;
  expect(put.path).toMatch(/^schedule\/inbox\/\d{4}-\d{2}-\d{2}-\d{6}-schedule\.md$/);
  expect(put.body.message).toMatch(/^ingesture: schedule /);
  expect(put.body.message).toBe(`ingesture: schedule ${put.path.split('/').pop().replace('.md', '')}`);
  expect(put.text).toContain('source: schedule');
  expect(put.text).toContain('Move the run to tomorrow morning');
  await expect(page.locator('#schedule-text')).toHaveValue('');
  await expect(page.locator('#queued')).toBeHidden();
});

test('an offline request is queued', async ({ page, context }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.locator('#schedule-items li')).toHaveCount(3);
  await context.setOffline(true);
  await page.unroute('https://api.github.com/**');
  await page.route('https://api.github.com/**', (r) => r.abort('internetdisconnected'));
  await page.fill('#schedule-text', 'Add reading at 20:00');
  await page.click('#schedule-send');
  await expect(page.locator('#queued')).toHaveText('queued (1)');
  await expect(page.locator('#schedule-status')).toHaveText('Saved on this phone. It will send when you are online.');
});

test('saving ticks PUTs the day file with sha and checklist commit', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await page.getByRole('checkbox', { name: /Essay writing/ }).click();
  await expect(page.getByRole('checkbox', { name: /Essay writing/ })).toBeChecked();
  await expect(page.locator('#unsaved')).toHaveText('1 unsaved');
  await page.click('#save-ticks');
  await expect(page.locator('#schedule-status')).toHaveText('✓ saved');
  expect(log.puts).toHaveLength(1);
  const [put] = log.puts;
  expect(put.path).toBe(DAY);
  expect(put.body.sha).toBe('sha-1');
  expect(put.body.message).toBe('ingesture: checklist 2026-11-28');
  expect(put.body.branch).toBe('main');
  expect(put.text).toContain('- [x] 17:00–18:00');
  expect(put.text).toBe(FIXTURE.replace('- [ ] 17:00–18:00', '- [x] 17:00–18:00'));
  expect(await page.evaluate(() => localStorage.getItem('ingesture.ticks.2026-11-28'))).toBeNull();
  await expect(page.locator('#unsaved')).toBeHidden();
});

test('skipping asks for an optional reason and saves it', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  const row = page.locator('#schedule-items li[data-id="e1"]');
  await row.getByRole('button', { name: /Skip/ }).click();
  await expect(row).toHaveAttribute('data-state', 'skipped');
  await row.locator('.reason').fill('too tired');
  await page.click('#save-ticks');
  await expect(page.locator('#schedule-status')).toHaveText('✓ saved');
  expect(log.puts[0].text).toContain('- [-] 17:00–18:00 Essay writing (Cambridge) · 2×25 %%id:e1 goal:"Cambridge test" skip:"too tired"%%');
});

test('unsaved ticks survive a reload', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await page.getByRole('checkbox', { name: /Cambridge mock test/ }).click();
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Schedule' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('checkbox', { name: /Cambridge mock test/ })).toBeChecked();
  await expect(page.locator('#unsaved')).toHaveText('1 unsaved');
});

test('saving offline keeps the ticks on the phone', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.locator('#schedule-items li')).toHaveCount(3);
  await page.unroute('https://api.github.com/**');
  await page.route('https://api.github.com/**', (r) => r.abort('internetdisconnected'));
  await page.getByRole('checkbox', { name: /Essay writing/ }).click();
  await page.click('#save-ticks');
  await expect(page.locator('#schedule-status')).toHaveText('Offline — your ticks are kept on this phone. Try again later.');
  const ticks = JSON.parse(await page.evaluate(() => localStorage.getItem('ingesture.ticks.2026-11-28')));
  expect(ticks).toEqual({ e1: { state: 'done' } });
  await expect(page.locator('#schedule-items li')).toHaveCount(3);
});

test('sha conflict re-applies ticks and reports missing items', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } }, {
    conflictOnce: (files) => { files[DAY] = { text: WITHOUT_E1, sha: 'sha-2' }; },
  });
  await openSchedule(page);
  await page.getByRole('checkbox', { name: /Essay writing/ }).click();
  await page.getByRole('checkbox', { name: /Cambridge mock test/ }).click();
  await page.click('#save-ticks');
  await expect(page.locator('#schedule-status')).toHaveText(/^Saved\. The schedule changed meanwhile/);
  await expect(page.locator('#schedule-status')).toHaveText(
    'Saved. The schedule changed meanwhile; these were no longer in it: 17:00–18:00 Essay writing (Cambridge) · 2×25',
  );
  expect(log.puts).toHaveLength(2);
  expect(log.puts[0].body.sha).toBe('sha-1');
  expect(log.puts[1].body.sha).toBe('sha-2');
  expect(log.puts[1].text).toContain('revision: 3');
  expect(log.puts[1].text).toContain('- [x] Cambridge mock test');
  expect(log.puts[1].text).not.toContain('Essay writing');
  await expect(page.locator('#schedule-items li')).toHaveCount(2);
});

// A touch swipe as the phone sends it: pointerdown, then pointerup further along.
async function swipe(page, selector, dx) {
  await page.locator(selector).evaluate((node, dx) => {
    const r = node.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + Math.min(r.height / 2, 80);
    const opts = { bubbles: true, pointerType: 'touch', isPrimary: true, pointerId: 7 };
    node.dispatchEvent(new PointerEvent('pointerdown', { ...opts, clientX: x, clientY: y }));
    node.dispatchEvent(new PointerEvent('pointerup', { ...opts, clientX: x + dx, clientY: y + 5 }));
  }, dx);
}

test('the slider follows the active tab', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await page.goto('/?tab=ingest');
  await expect(page.locator('.tabs')).toHaveAttribute('data-active', 'ingest');
  await page.getByRole('tab', { name: 'Schedule' }).click();
  await expect(page.locator('.tabs')).toHaveAttribute('data-active', 'schedule');
});

test('swiping left on Ingest opens Schedule, swiping right goes back', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await page.goto('/?tab=ingest');
  await swipe(page, '#tab-ingest .dock', -150);
  await expect(page.getByRole('tab', { name: 'Schedule' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#tab-schedule')).toBeVisible();
  await swipe(page, '#day-body', 150);
  await expect(page.getByRole('tab', { name: 'Ingest' })).toHaveAttribute('aria-selected', 'true');
});

test('a swipe that starts in the writing field does not switch tabs', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await page.goto('/?tab=ingest');
  await swipe(page, '#text', -150);
  await expect(page.getByRole('tab', { name: 'Ingest' })).toHaveAttribute('aria-selected', 'true');
});

test('the Ingest screen shows today\'s date', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await page.goto('/?tab=ingest');
  await expect(page.locator('#today')).toHaveText('Saturday, 28 November');
});

test('?tab=schedule&view=checklist opens the Schedule tab', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await page.goto('/?tab=schedule&view=checklist');
  await expect(page.getByRole('tab', { name: 'Schedule' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#tab-schedule')).toBeVisible();
  await expect(page.locator('#tab-ingest')).toBeHidden();
  await expect(page.locator('#day-label')).toHaveText('Today · Sat 28.11');
  await expect(page.locator('#schedule-items li')).toHaveCount(3);
  await expect(page.locator('#save-ticks')).toBeFocused();
  await expect(page.locator('#save-ticks')).toBeInViewport();
});

test('the last tab is remembered and ?tab=ingest wins over it', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Schedule' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#tab-schedule')).toBeVisible();
  await page.goto('/?tab=ingest');
  await expect(page.getByRole('tab', { name: 'Ingest' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#text')).toBeVisible();
});

test('mic=1 starts dictation into the Schedule input', async ({ page }) => {
  await page.addInitScript(() => {
    window.__recs = [];
    const Fake = class {
      constructor() { window.__recs.push(this); }
      start() { this.started = true; }
      stop() { setTimeout(() => this.onend?.(), 0); }
      say(...parts) {
        const results = parts.map((t) => Object.assign([{ transcript: t }], { isFinal: true }));
        this.onresult?.({ resultIndex: 0, results });
      }
    };
    window.SpeechRecognition = Fake;
    window.webkitSpeechRecognition = Fake;
  });
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await page.goto('/?tab=schedule&mic=1');
  await expect(page.locator('#schedule-mic')).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => window.__recs.at(-1).say('study chemistry tonight'));
  await expect(page.locator('#schedule-text')).toHaveValue('study chemistry tonight');
  await expect(page.locator('#schedule-send')).toBeEnabled();
  await expect(page.locator('#text')).toHaveValue('');
});
