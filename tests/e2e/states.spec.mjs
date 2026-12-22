// Moved, not placed and skipped are three different things: only his own skips are crossed out.
import { test, expect } from '@playwright/test';

const SETTINGS = { owner: 'martenmaekivirrg', repo: 'm6nsa-vault', branch: 'main', token: 'test-token' };
const CONTENTS = '/repos/martenmaekivirrg/m6nsa-vault/contents/';
const DAY = 'schedule/2026/11-Nov/2026-11-28.md';
const YESTERDAY = 'schedule/2026/11-Nov/2026-11-27.md';
const FILE = [
  '---', 'date: 2026-11-28', 'revision: 4', '---',
  '- [ ] 09:00–09:30 Breakfast %%id:e1 routine:meal-prep%%',
  '- [ ] 13:00–14:00 Cooking %%id:e2 routine:meal-prep was:15:00%%',
  '- [>] 14:00–15:00 Bike %%id:e3 routine:running-cardio to:2026-12-01 why:"party in the evening"%%',
  '- [-] 16:00–16:15 App testing %%id:e4 routine:booker-testing skip:"cooking moved here" by:planner%%',
  '- [ ] 17:00–18:00 Essay writing %%id:e5 goal:"Cambridge test"%%',
  '- [ ] 18:30–23:00 Party %%id:e6 fixed:yes%%',
  '- [>] 20:45–20:55 Night smoothie %%id:e7 routine:meal-prep why:"party in the evening"%%',
  '- [-] 21:00–21:30 Stretching %%id:e8 routine:stretching skip:"tired"%%',
  '', '## Receipt', 'at: 2026-11-28T11:40',
  '- moved: Bike · 14:00 → Tue 1.12 · party in the evening %%id:e3%%',
  '- skipped: Stretching · 21:00 · tired %%id:e8%%',
  '- new: Party · 18:30 %%id:e6%%',
  '- stayed: 3',
  '', '## Notes', 'The evening is the party.', 'When does the party end?', '',
].join('\n');

async function mockRepo(page, files) {
  const puts = [];
  await page.route('https://api.github.com/**', async (route) => {
    const req = route.request();
    const path = decodeURIComponent(new URL(req.url()).pathname.slice(CONTENTS.length));
    const json = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (req.method() === 'PUT') {
      files[path] = Buffer.from(JSON.parse(req.postData()).content, 'base64').toString('utf8');
      puts.push({ path, text: files[path] });
      return json(201, { content: { path } });
    }
    if (files[path] === undefined) return json(404, { message: 'Not Found' });
    return json(200, { path, sha: `sha-${puts.length}`, encoding: 'base64', content: Buffer.from(files[path], 'utf8').toString('base64') });
  });
  return puts;
}

const requestsIn = (puts) => puts.filter((p) => p.path.startsWith('schedule/inbox/'));
const row = (page, id) => page.locator(`li[data-id="${id}"]`);
const more = (page) => page.locator('#day-more > summary');
const inDay = (page) => page.locator('#schedule-items li').evaluateAll((list) => list.map((li) => li.dataset.id));

async function open(page) {
  await page.goto('/');
  await page.getByRole('tab', { name: 'Schedule' }).click();
  await expect(page.locator('#schedule-items li').first()).toBeVisible();
}

async function doLater(page, day, time) {
  await page.selectOption('#move-day', day);
  if (time !== undefined) await page.fill('#move-start', time);
  await page.click('#move-send');
}

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.install({ time: new Date('2026-11-28T10:00:00Z') }); // 12:00 in Tallinn
  await page.addInitScript((s) => localStorage.setItem('ingesture.settings', JSON.stringify(s)), SETTINGS);
});

test('the day shows what is planned, done or skipped by him; the rest is one closed line', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE });
  await open(page);
  expect(await inDay(page)).toEqual(['e1', 'e2', 'e5', 'e6', 'e8']);
  await expect(row(page, 'e8')).toHaveAttribute('data-state', 'skipped');
  await expect(more(page)).toHaveText('2 moved · 2 not placed · Notes');
  await expect(page.locator('#day-notes')).toBeHidden();
  await expect(page.locator('#day-questions')).toHaveText('Needs your answerWhen does the party end?');
});

test('opening the line shows where each activity went and why, the last change and the notes', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await more(page).click();
  await expect(page.locator('#aside-moved')).toContainText('Cooking');
  await expect(page.locator('#aside-moved')).toContainText('13:00–14:00 CookingFrom 15:00');
  await expect(row(page, 'e3')).toHaveText('BikeWas 14:00 · to Tue 1.12 · party in the evening');
  await expect(row(page, 'e3').locator('button, input')).toHaveCount(0); // it is planned on its new day
  await expect(row(page, 'e4')).toContainText('cooking moved here');
  await expect(row(page, 'e7')).toContainText('Was 20:45 · party in the evening');
  await expect(row(page, 'e7').locator('.title')).toHaveCSS('text-decoration-line', 'none');
  await expect(page.locator('#day-changes')).toHaveText('Last change 11:40Skipped: Stretching · 21:00 · tiredNew: Party · 18:303 stayed');
  await expect(page.locator('#day-notes')).toHaveText('The evening is the party.');
});

test('the week view leaves out what is not in the day any more', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await page.locator('.view-switch [data-view="week"]').click();
  const day = page.locator('.week-day[data-day="2026-11-28"]');
  await expect(day).toContainText('Stretching');
  await expect(day).not.toContainText('Bike');
  await expect(day).not.toContainText('Night smoothie');
  expect(await day.getAttribute('aria-label')).not.toContain('Bike');
});

test('on a past day the question is closed too', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE, [YESTERDAY]: FILE.replace('date: 2026-11-28', 'date: 2026-11-27') });
  await open(page);
  await page.getByRole('button', { name: 'Previous day' }).click();
  await expect(page.locator('#day-label')).toHaveText('Fri 27.11');
  await expect(page.locator('#day-questions')).toBeHidden();
  await more(page).click();
  await expect(page.locator('#day-notes')).toContainText('When does the party end?');
});

test('a day with nothing moved and no notes has no line', async ({ page }) => {
  await mockRepo(page, { [DAY]: '---\ndate: 2026-11-28\nrevision: 1\n---\n- [ ] 17:00–18:00 Essay %%id:e5%%\n' });
  await open(page);
  await expect(page.locator('#day-more')).toBeHidden();
  await expect(page.locator('#day-questions')).toBeHidden();
});

test('unticking an ended block asks first and saves nothing', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await page.getByRole('checkbox', { name: /Breakfast/ }).click();
  await expect(row(page, 'e1').getByRole('button', { name: 'Do it later' })).toBeVisible();
  await expect(row(page, 'e1')).toHaveAttribute('data-state', 'open'); // not done, and not skipped
  await page.clock.runFor(120000);
  expect(puts).toEqual([]);
  // Ticking it again takes the question back.
  await page.getByRole('checkbox', { name: /Breakfast/ }).click();
  await expect(row(page, 'e1').getByRole('button', { name: 'Do it later' })).toHaveCount(0);
  await expect(row(page, 'e1')).toHaveAttribute('data-state', 'done');
  await page.clock.runFor(5000);
  expect(puts).toEqual([]);
});

test('several unticked blocks each keep their question, also after the app was closed', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE.replace('13:00–14:00 Cooking', '10:00–11:00 Cooking') });
  await open(page);
  await page.getByRole('checkbox', { name: /Breakfast/ }).click();
  await page.getByRole('checkbox', { name: /Cooking/ }).click();
  await expect(page.locator('.choice')).toHaveCount(2);
  await page.reload();
  await open(page);
  await expect(page.locator('.choice')).toHaveCount(2);
  await row(page, 'e1').getByRole('button', { name: 'Skip' }).click();
  await expect(page.locator('.choice')).toHaveCount(1);
  await expect(row(page, 'e2')).toHaveAttribute('data-state', 'open');
});

test('the suggested time keeps clear of a fixed event', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE });
  await page.clock.setSystemTime(new Date('2026-11-28T16:00:00Z')); // 18:00 in Tallinn
  await open(page);
  await page.getByRole('checkbox', { name: /Breakfast/ }).click();
  await row(page, 'e1').getByRole('button', { name: 'Do it later' }).click();
  await expect(page.locator('#move-start')).toHaveValue('23:00'); // the party is 18:30–23:00
});

test('from the question, the sheet asks only when', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await page.getByRole('checkbox', { name: /Breakfast/ }).click();
  await row(page, 'e1').getByRole('button', { name: 'Do it later' }).click();
  await expect(page.locator('#move-form')).toBeVisible();
  await expect(page.locator('#sheet-actions')).toBeHidden();
});

test('a move says where the block went, and the focus stays with it', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await page.getByRole('button', { name: 'Open Essay writing' }).click();
  await doLater(page, '2026-11-28', '17:15');
  await expect(page.locator('#schedule-status')).toHaveText('✓ Essay writing moved to 17:15');
  await expect(row(page, 'e5').locator('.open')).toBeFocused();
  await page.getByRole('button', { name: 'Open Essay writing' }).click();
  await doLater(page, '2026-12-01', '');
  await expect(page.locator('#schedule-status')).toHaveText('✓ Essay writing moved to Tue 1.12');
  await expect(more(page)).toBeFocused();
});

test('skipping from the not placed list stays in the list', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await more(page).click();
  await row(page, 'e7').locator('.skip').click();
  await expect(row(page, 'e7')).toHaveAttribute('data-state', 'skipped');
  await expect(row(page, 'e7').locator('.reason')).not.toBeFocused();
  await expect(more(page)).toBeFocused();
});

test('Do it later today: the block is back at the new time, and one request goes out', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await page.getByRole('checkbox', { name: /Breakfast/ }).click();
  await row(page, 'e1').getByRole('button', { name: 'Do it later' }).click();
  await expect(page.locator('#move-day')).toHaveValue('2026-11-28');
  await expect(page.locator('#move-start')).toHaveValue('12:15');
  await doLater(page, '2026-11-28', '15:00');
  await expect(page.locator('#block-sheet')).toBeHidden();
  await expect(row(page, 'e1')).toContainText('15:00–15:30');
  await expect(row(page, 'e1')).toHaveAttribute('data-state', 'open');
  expect(await inDay(page)).toEqual(['e2', 'e1', 'e5', 'e6', 'e8']); // in its new place in the day
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  expect(requestsIn(puts)[0].text).toContain('changed in the app today: moved "Breakfast" from 09:00 to 15:00.');
});

test('today needs a time that has not passed', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await page.getByRole('button', { name: 'Open Breakfast' }).click();
  await page.locator('#block-sheet').getByRole('button', { name: 'Do it later' }).click();
  await doLater(page, '2026-11-28', '');
  await expect(page.locator('#move-error')).toHaveText('Choose a start time for today.');
  await expect(page.locator('#move-start')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#move-start')).toBeFocused();
  await doLater(page, '2026-11-28', '11:00');
  await expect(page.locator('#move-error')).toHaveText('That time has passed. Choose a later one.');
  await expect(page.locator('#block-sheet')).toBeVisible();
});

test('Do it later on another day needs no time, and leaves the day at once', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await page.getByRole('button', { name: 'Open Breakfast' }).click();
  await page.locator('#block-sheet').getByRole('button', { name: 'Do it later' }).click();
  await page.selectOption('#move-day', { label: 'Tomorrow' });
  await expect(page.locator('#move-start')).toHaveValue(''); // the suggested time was for today
  await page.click('#move-send');
  expect(await inDay(page)).toEqual(['e2', 'e5', 'e6', 'e8']);
  await expect(more(page)).toHaveText('3 moved · 2 not placed · Notes');
  await more(page).click();
  await expect(row(page, 'e1')).toContainText('Was 09:00 · to tomorrow');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  expect(requestsIn(puts)[0].text).toContain('moved "Breakfast" (2026-11-28 09:00) to 2026-11-29.');
  expect(puts.filter((p) => p.path === DAY)).toEqual([]); // the routine writes the new mark, not the app
});

test('a block still to come can go to another day with a time', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await page.getByRole('button', { name: 'Open Essay writing' }).click();
  await doLater(page, '2026-12-01', '16:00');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  expect(requestsIn(puts)[0].text).toContain('moved "Essay writing" (2026-11-28 17:00) to 2026-12-01 at 16:00.');
});

test('a tick takes back a move to another day that was not sent', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await page.getByRole('button', { name: 'Open Essay writing' }).click();
  await doLater(page, '2026-11-29');
  await more(page).click();
  await page.getByRole('checkbox', { name: /Essay writing/ }).click();
  expect(await inDay(page)).toContain('e5');
  await page.clock.runFor(61000);
  await expect.poll(() => puts.length).toBe(1);
  expect(requestsIn(puts)).toEqual([]);
  expect(puts.at(-1).text).toContain('- [x] 17:00–18:00 Essay writing %%id:e5 goal:"Cambridge test"%%');
});

test('a not placed activity can be ticked, unticked again, skipped or put back', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await more(page).click();
  await page.getByRole('checkbox', { name: /Night smoothie/ }).click();
  expect(await inDay(page)).toContain('e7');
  await page.getByRole('checkbox', { name: /Night smoothie/ }).click();
  expect(await inDay(page)).not.toContain('e7');
  await page.clock.runFor(5000);
  expect(puts).toEqual([]);
  await page.getByRole('button', { name: 'Open Night smoothie' }).click();
  await page.locator('#block-sheet').getByRole('button', { name: 'Do it later' }).click();
  await doLater(page, '2026-11-28', '20:45');
  await expect(row(page, 'e7')).toHaveAttribute('data-state', 'open');
  await row(page, 'e4').locator('.skip').click();
  await page.fill('li[data-id="e4"] .reason', 'no energy');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  // Skipping something that held no time leaves nothing to rebuild, so only the first is asked for.
  expect(requestsIn(puts)[0].text).toContain('changed in the app today: put back "Night smoothie" (20:45).');
  expect(puts.find((p) => p.path === DAY).text).toContain('- [-] 16:00–16:15 App testing %%id:e4 routine:booker-testing skip:"no energy"%%');
});

test("the sheet of an ended block: Did it and Skip", async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await page.getByRole('button', { name: 'Open Breakfast' }).click();
  await page.locator('#block-sheet').getByRole('button', { name: 'Did it' }).click();
  await expect(page.locator('#block-sheet')).toBeHidden();
  await page.clock.runFor(2000);
  await expect.poll(() => puts.length).toBe(1);
  expect(puts[0].text).toContain('- [x] 09:00–09:30 Breakfast');
  await page.getByRole('button', { name: 'Open Breakfast' }).click();
  await page.locator('#block-sheet').getByRole('button', { name: 'Skip' }).click();
  await expect(row(page, 'e1')).toHaveAttribute('data-state', 'skipped');
  await expect(row(page, 'e1').locator('.reason')).toBeFocused();
});

test("yesterday's block can be done today", async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE, [YESTERDAY]: FILE.replace('date: 2026-11-28', 'date: 2026-11-27') });
  await open(page);
  await page.getByRole('button', { name: 'Previous day' }).click();
  await page.getByRole('checkbox', { name: /Essay writing/ }).click();
  await row(page, 'e5').getByRole('button', { name: 'Do it later' }).click();
  await expect(page.locator('#move-day')).toHaveValue('2026-11-28');
  await doLater(page, '2026-11-28', '15:30');
  await expect(row(page, 'e5')).toContainText('to today 15:30');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  expect(requestsIn(puts)[0].text).toContain('moved "Essay writing" (2026-11-27 17:00) to 2026-11-28 at 15:30.');
});

test('a move to another day made just before midnight is still sent after it', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await page.clock.setSystemTime(new Date('2026-11-28T21:59:30Z')); // 23:59:30 in Tallinn
  await open(page);
  await row(page, 'e5').locator('.skip').click(); // this one has nothing left to rebuild tomorrow
  await page.getByRole('button', { name: 'Open Breakfast' }).click();
  await page.locator('#block-sheet').getByRole('button', { name: 'Do it later' }).click();
  await expect(page.locator('#move-day')).toHaveValue('2026-11-29'); // nothing fits today any more
  await doLater(page, '2026-11-30');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  expect(requestsIn(puts)[0].text).toContain('changed in the app today: moved "Breakfast" (2026-11-28 09:00) to 2026-11-30.');
});

test('once the routine has planned the move, its own mark is shown', async ({ page }) => {
  const files = { [DAY]: FILE };
  await mockRepo(page, files);
  await open(page);
  await page.getByRole('button', { name: 'Open Breakfast' }).click();
  await page.locator('#block-sheet').getByRole('button', { name: 'Do it later' }).click();
  await doLater(page, '2026-11-29');
  files[DAY] = FILE.replace('revision: 4', 'revision: 5')
    .replace('- [ ] 09:00–09:30 Breakfast %%id:e1 routine:meal-prep%%', '- [>] 09:00–09:30 Breakfast %%id:e1 routine:meal-prep to:2026-11-29 why:"you moved it"%%');
  await page.getByRole('button', { name: 'Next day' }).click();
  await page.getByRole('button', { name: 'Previous day' }).click();
  await more(page).click();
  await expect(row(page, 'e1')).toContainText('to tomorrow · you moved it');
});

test('blocks with the same id on two days are both sent', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE, [YESTERDAY]: FILE.replace('date: 2026-11-28', 'date: 2026-11-27') });
  await open(page);
  await page.getByRole('button', { name: 'Previous day' }).click();
  await page.getByRole('checkbox', { name: /Breakfast/ }).click();
  await row(page, 'e1').getByRole('button', { name: 'Do it later' }).click();
  await doLater(page, '2026-11-29', '10:00');
  await page.getByRole('button', { name: 'Next day' }).click();
  await page.getByRole('checkbox', { name: /Breakfast/ }).click();
  await row(page, 'e1').getByRole('button', { name: 'Do it later' }).click();
  await doLater(page, '2026-11-28', '15:00');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  expect(requestsIn(puts)[0].text).toContain('moved "Breakfast" (2026-11-27 09:00) to 2026-11-29 at 10:00; moved "Breakfast" from 09:00 to 15:00.');
});

test('done after all, when the move was already sent: the routine hears of it', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await page.getByRole('button', { name: 'Open Essay writing' }).click();
  await doLater(page, '2026-11-29');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  await more(page).click();
  await page.getByRole('checkbox', { name: /Essay writing/ }).click();
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(2);
  expect(requestsIn(puts)[1].text).toContain('changed in the app today: kept "Essay writing" (2026-11-28 17:00) on its day, not on 2026-11-29.');
});

test('the week view shows a block moved to later today as still to come', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await page.getByRole('checkbox', { name: /Breakfast/ }).click();
  await row(page, 'e1').getByRole('button', { name: 'Do it later' }).click();
  await doLater(page, '2026-11-28', '15:00');
  await page.locator('.view-switch [data-view="week"]').click();
  await expect(page.locator('.week-day[data-day="2026-11-28"] .week-item', { hasText: 'Breakfast' })).toHaveAttribute('data-state', 'open');
});

test('a move to another day that was already sent can be taken back', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await page.getByRole('button', { name: 'Open Essay writing' }).click();
  await doLater(page, '2026-11-29');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  await more(page).click();
  await page.getByRole('button', { name: 'Open Essay writing' }).click();
  await page.locator('#block-sheet').getByRole('button', { name: 'Do it later' }).click();
  await doLater(page, '2026-11-28', '17:00');
  await expect(row(page, 'e5')).toHaveAttribute('data-state', 'open');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(2);
  expect(requestsIn(puts)[1].text).toContain('changed in the app today: put back "Essay writing" (17:00).');
});
