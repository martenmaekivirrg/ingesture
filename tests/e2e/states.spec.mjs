// Moved, not placed and skipped are three different things: only his own skips are crossed out.
import { test, expect } from '@playwright/test';
import { row, openBlock, moveTo, openWeek, openDay, openGoals, openChat, status, panel } from './ui.mjs';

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
const more = (page) => page.locator('#day-more > summary');
const inDay = (page) => page.locator('#schedule-items li[data-id]').evaluateAll((list) => list.map((li) => li.dataset.id));

async function open(page) {
  await page.goto('/');
  await expect(page.locator('#schedule-items li[data-id]').first()).toBeAttached();
}

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.install({ time: new Date('2026-11-28T10:00:00Z') }); // 12:00 in Tallinn
  await page.addInitScript((s) => localStorage.setItem('ingesture.settings', JSON.stringify(s)), SETTINGS);
});

const TODAY = '2026-11-28';
const yesterdayToo = () => ({ [DAY]: FILE, [YESTERDAY]: FILE.replace('date: 2026-11-28', 'date: 2026-11-27') });

test('the day shows what is planned, done or skipped by him; the rest is one closed line', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE });
  await open(page);
  expect(await inDay(page)).toEqual(['e1', 'e2', 'e5', 'e6', 'e8']);
  await expect(row(page, 'e1')).toHaveAttribute('data-state', 'done');
  await expect(row(page, 'e8')).toHaveAttribute('data-state', 'skipped');
  await expect(row(page, 'e8').locator('.title')).toHaveCSS('text-decoration-line', 'line-through');
  await expect(row(page, 'e2')).toContainText('moved from 15:00');
  await expect(more(page)).toHaveText('2 moved · 2 not placed · Notes');
  await expect(page.locator('#day-notes')).toBeHidden();
  await expect(page.locator('#nav-chat')).toHaveText('1 question for you');
  await openChat(page);
  await expect(page.locator('#day-questions')).toHaveText('Needs your answerWhen does the party end?');
});

test('opening the line shows where each activity went and why, the last change and the notes', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await more(page).click();
  await expect(page.locator('#aside-moved .within')).toHaveText('Cooking13:00, was 15:00');
  await expect(row(page, 'e3').locator('.what')).toHaveText('Bikemoved to Tue 1.12 · party in the evening');
  await expect(row(page, 'e4')).toContainText('cooking moved here');
  await expect(row(page, 'e7')).toContainText('party in the evening');
  await expect(row(page, 'e7').locator('.title')).toHaveCSS('text-decoration-line', 'none');
  await expect(page.locator('#day-changes')).toHaveText('Last change 11:40Skipped: Stretching · 21:00 · tiredNew: Party · 18:303 stayed');
  await expect(page.locator('#day-notes')).toHaveText('The evening is the party.');
  await openBlock(page, 'Bike');
  await expect(panel(page).locator('button:visible, input:visible, select:visible')).toHaveCount(0); // it is planned on its new day
});

test('the week leaves out what is not in the day any more', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await openWeek(page);
  await expect(page.locator(`.week-day[data-day="${TODAY}"] .names`)).toHaveText('Essay writing, Party');
  await expect(page.locator(`.ray[data-day="${TODAY}"]`)).toHaveAttribute('aria-label', 'Sat 28.11, 4 activities');
});

test('a question in the notes of a past day is not asked any more', async ({ page }) => {
  await mockRepo(page, { [DAY]: '---\ndate: 2026-11-28\nrevision: 1\n---\n- [ ] 17:00–18:00 Essay %%id:e5%%\n', [YESTERDAY]: yesterdayToo()[YESTERDAY] });
  await open(page);
  await openDay(page, '2026-11-27');
  await more(page).click();
  await expect(page.locator('#day-notes')).toContainText('When does the party end?');
  await expect(page.locator('#nav-chat')).toHaveText('Write anything…');
});

test('a day with nothing moved and no notes has no line', async ({ page }) => {
  await mockRepo(page, { [DAY]: '---\ndate: 2026-11-28\nrevision: 1\n---\n- [ ] 17:00–18:00 Essay %%id:e5%%\n' });
  await open(page);
  await expect(page.locator('#day-more')).toBeHidden();
  await openChat(page);
  await expect(page.locator('#day-questions')).toBeHidden();
});

test('looking at an ended block changes nothing', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await openBlock(page, 'Breakfast');
  await expect(row(page, 'e1')).toContainText('Counted as done');
  await row(page, 'e1').locator('.row').click();
  await expect(panel(page)).toBeHidden();
  await expect(row(page, 'e1')).toHaveAttribute('data-state', 'done');
  await page.clock.runFor(120000);
  expect(puts).toEqual([]);
});

test('the suggested time keeps clear of a fixed event', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE });
  await page.clock.setSystemTime(new Date('2026-11-28T16:00:00Z')); // 18:00 in Tallinn
  await open(page);
  await openBlock(page, 'Breakfast');
  await expect(page.locator('#quick-time')).toHaveValue('23:00'); // the party is 18:30–23:00
  await page.selectOption('#quick-time', 'other');
  await expect(page.locator('#move-day')).toHaveValue(TODAY);
  await expect(page.locator('#move-start')).toHaveValue('23:00');
});

test('the suggested time keeps clear of a planned block he placed', async ({ page }) => {
  // `fixed:yes` on a planned block is the old way of writing `asked:`.
  await mockRepo(page, { [DAY]: FILE.replace('18:30–23:00 Party %%id:e6 fixed:yes%%', '18:30–23:00 Gym %%id:e6 routine:gym fixed:yes%%') });
  await page.clock.setSystemTime(new Date('2026-11-28T16:00:00Z')); // 18:00 in Tallinn
  await open(page);
  await openBlock(page, 'Breakfast');
  await expect(page.locator('#quick-time')).toHaveValue('23:00');
});

test('a move says where the block went, and the block stays in focus', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await openBlock(page, 'Essay writing');
  await moveTo(page, TODAY, '17:15');
  await expect(status(page)).toHaveText('Essay writing moved to 17:15');
  await expect(row(page, 'e5').locator('.row')).toHaveAttribute('aria-expanded', 'true');
  await moveTo(page, '2026-12-01', '');
  await expect(status(page)).toHaveText('Essay writing moved to Tue 1.12');
  await expect(panel(page)).toBeHidden();
  await expect(more(page)).toHaveText('3 moved · 2 not placed · Notes');
});

test('one tap moves a block to a free time today, and one request goes out', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await openBlock(page, 'Breakfast');
  await expect(page.locator('#quick-time')).toHaveValue('12:15'); // it is 12:00
  await page.selectOption('#quick-time', '15:00');
  await page.click('#quick-move');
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
  await openBlock(page, 'Breakfast');
  await moveTo(page, TODAY, '');
  await expect(page.locator('#move-error')).toHaveText('Choose a start time for today.');
  await expect(page.locator('#move-start')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#move-start')).toBeFocused();
  await moveTo(page, TODAY, '11:00');
  await expect(page.locator('#move-error')).toHaveText('That time has passed. Choose a later one.');
  await expect(page.locator('#move-form')).toBeVisible();
});

test('another day needs no time', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await openBlock(page, 'Breakfast');
  await page.selectOption('#quick-time', 'other');
  await page.selectOption('#move-day', { label: 'Tomorrow' });
  await expect(page.locator('#move-start')).toHaveValue(''); // the suggested time was for today
  await page.click('#move-send');
  await expect(status(page)).toHaveText('Breakfast moved to tomorrow');
});

test('Tomorrow takes the block out of the day at once', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await openBlock(page, 'Breakfast');
  await page.click('#quick-tomorrow');
  expect(await inDay(page)).toEqual(['e2', 'e5', 'e6', 'e8']);
  await expect(more(page)).toHaveText('3 moved · 2 not placed · Notes');
  await more(page).click();
  await expect(row(page, 'e1')).toContainText('moved to tomorrow');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  expect(requestsIn(puts)[0].text).toContain('moved "Breakfast" (2026-11-28 09:00) to 2026-11-29.');
  expect(puts.filter((p) => p.path === DAY)).toEqual([]); // the routine writes the new mark, not the app
});

test('a block still to come can go to another day with a time', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await openBlock(page, 'Essay writing');
  await moveTo(page, '2026-12-01', '16:00');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  expect(requestsIn(puts)[0].text).toContain('moved "Essay writing" (2026-11-28 17:00) to 2026-12-01 at 16:00.');
});

test('done after all takes back a move to another day that was not sent', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await openBlock(page, 'Essay writing');
  await moveTo(page, '2026-11-29');
  await more(page).click();
  await openBlock(page, 'Essay writing');
  await page.click('#block-did');
  expect(await inDay(page)).toContain('e5');
  await page.clock.runFor(61000);
  await expect.poll(() => puts.length).toBe(1);
  expect(requestsIn(puts)).toEqual([]);
  expect(puts.at(-1).text).toContain('- [x] 17:00–18:00 Essay writing %%id:e5 goal:"Cambridge test"%%');
});

test('a not placed activity can be done, taken back, put in the day or skipped', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await more(page).click();
  await openBlock(page, 'Night smoothie');
  await page.click('#block-did');
  expect(await inDay(page)).toContain('e7');
  await page.click('#undo');
  expect(await inDay(page)).not.toContain('e7');
  await page.clock.runFor(5000);
  expect(puts).toEqual([]);
  await openBlock(page, 'Night smoothie');
  await moveTo(page, TODAY, '20:45');
  await expect(row(page, 'e7')).toHaveAttribute('data-state', 'open');
  await openBlock(page, 'App testing');
  await page.click('#block-skip');
  await expect(row(page, 'e4')).toHaveAttribute('data-state', 'skipped');
  await page.fill('#skip-reason', 'no energy');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  // Skipping something that held no time leaves nothing to rebuild, so only the first is asked for.
  expect(requestsIn(puts)[0].text).toContain('changed in the app today: put back "Night smoothie" (20:45).');
  expect(puts.findLast((p) => p.path === DAY).text).toContain('- [-] 16:00–16:15 App testing %%id:e4 routine:booker-testing skip:"no energy"%%');
});

test("yesterday's block can be done today", async ({ page }) => {
  const puts = await mockRepo(page, yesterdayToo());
  await open(page);
  await openDay(page, '2026-11-27');
  await openBlock(page, 'Essay writing');
  await page.selectOption('#quick-time', '15:30');
  await page.getByRole('button', { name: 'Move to today' }).click();
  await more(page).click();
  await expect(row(page, 'e5')).toContainText('moved to today 15:30');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  expect(requestsIn(puts)[0].text).toContain('moved "Essay writing" (2026-11-27 17:00) to 2026-11-28 at 15:30.');
});

test('a move to another day made just before midnight is still sent after it', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await page.clock.setSystemTime(new Date('2026-11-28T21:59:30Z')); // 23:59:30 in Tallinn
  await open(page);
  await openBlock(page, 'Essay writing');
  await page.click('#block-skip'); // this one has nothing left to rebuild tomorrow
  await openBlock(page, 'Breakfast');
  await expect(page.locator('#quick-time')).toBeHidden(); // nothing fits today any more
  await page.click('#quick-move');
  await expect(page.locator('#move-day')).toHaveValue('2026-11-29');
  await moveTo(page, '2026-11-30');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  expect(requestsIn(puts)[0].text).toContain('changed in the app today: moved "Breakfast" (2026-11-28 09:00) to 2026-11-30.');
});

test('once the routine has planned the move, its own mark is shown', async ({ page }) => {
  const files = { [DAY]: FILE };
  await mockRepo(page, files);
  await open(page);
  await openBlock(page, 'Breakfast');
  await moveTo(page, '2026-11-29');
  files[DAY] = FILE.replace('revision: 4', 'revision: 5')
    .replace('- [ ] 09:00–09:30 Breakfast %%id:e1 routine:meal-prep%%', '- [>] 09:00–09:30 Breakfast %%id:e1 routine:meal-prep to:2026-11-29 why:"you moved it"%%');
  await openWeek(page);
  await page.click('#nav-out');
  await more(page).click();
  await expect(row(page, 'e1')).toContainText('moved to tomorrow · you moved it');
});

test('blocks with the same id on two days are both sent', async ({ page }) => {
  const puts = await mockRepo(page, yesterdayToo());
  await open(page);
  await openDay(page, '2026-11-27');
  await openBlock(page, 'Breakfast');
  await moveTo(page, '2026-11-29', '10:00');
  await openDay(page, TODAY);
  await openBlock(page, 'Breakfast');
  await moveTo(page, TODAY, '15:00');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  expect(requestsIn(puts)[0].text).toContain('moved "Breakfast" (2026-11-27 09:00) to 2026-11-29 at 10:00; moved "Breakfast" from 09:00 to 15:00.');
});

test('done after all, when the move was already sent: the routine hears of it', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await openBlock(page, 'Essay writing');
  await moveTo(page, '2026-11-29');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  await more(page).click();
  await openBlock(page, 'Essay writing');
  await page.click('#block-did');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(2);
  expect(requestsIn(puts)[1].text).toContain('changed in the app today: kept "Essay writing" (2026-11-28 17:00) on its day, not on 2026-11-29.');
});

test('a move to another day that was already sent can be taken back', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await openBlock(page, 'Essay writing');
  await moveTo(page, '2026-11-29');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  await more(page).click();
  await openBlock(page, 'Essay writing');
  await moveTo(page, TODAY, '17:00');
  await expect(row(page, 'e5')).toHaveAttribute('data-state', 'open');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(2);
  expect(requestsIn(puts)[1].text).toContain('changed in the app today: put back "Essay writing" (17:00).');
});

// Only the planner may write its own mark, so the app must not write over it before Undo has gone.
test('Undo of a skip keeps the reason why the planner did not place it', async ({ page }) => {
  const files = { [DAY]: FILE };
  const puts = await mockRepo(page, files);
  await open(page);
  await more(page).click();
  await openBlock(page, 'Night smoothie');
  await page.click('#block-skip');
  await page.fill('#skip-reason', 'not hungry');
  await page.clock.runFor(20000);
  await page.click('#undo');
  await page.clock.runFor(120000);
  expect(puts).toEqual([]);
  await expect(row(page, 'e7')).toContainText('Party in the evening');
});

test('after Skip the whole block is still on the screen, above the line with Undo', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE });
  await page.setViewportSize({ width: 360, height: 640 });
  await open(page);
  await openBlock(page, 'Essay writing');
  await page.click('#block-skip');
  await expect(page.locator('#undo')).toBeVisible();
  await expect(page.locator('#skip-reason')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#block-back')).toBeInViewport({ ratio: 1 });
});

test('a second skip saves the first, and its own Undo still works', async ({ page }) => {
  const files = { [DAY]: FILE };
  await mockRepo(page, files);
  await open(page);
  await more(page).click();
  await openBlock(page, 'App testing');
  await page.click('#block-skip');
  await openBlock(page, 'Night smoothie');
  await page.click('#block-skip');
  await page.clock.runFor(5000);
  await expect.poll(() => files[DAY]).toContain('- [-] 16:00–16:15 App testing %%id:e4 routine:booker-testing%%');
  await page.click('#undo');
  await page.clock.runFor(120000);
  expect(files[DAY]).toContain('- [>] 20:45–20:55 Night smoothie %%id:e7 routine:meal-prep why:"party in the evening"%%');
});

for (const [when, wait] of [
  ['once Undo has gone', (page) => page.clock.runFor(63000)],
  ['when the app is put away', (page) => page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  })],
  ['when the app is opened again', async (page) => { await open(page); }],
]) {
  test(`a skip of a not placed activity is saved ${when}`, async ({ page }) => {
    const files = { [DAY]: FILE };
    await mockRepo(page, files);
    await open(page);
    await more(page).click();
    await openBlock(page, 'Night smoothie');
    await page.click('#block-skip');
    await wait(page);
    await expect.poll(() => files[DAY]).toContain('- [-] 20:45–20:55 Night smoothie %%id:e7 routine:meal-prep%%');
  });
}

test('a not placed activity can go back to its own time when that is free', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE.replace('- [ ] 18:30–23:00 Party %%id:e6 fixed:yes%%\n', '') });
  await open(page);
  await more(page).click();
  await openBlock(page, 'Night smoothie');
  await expect(page.locator('#quick-time option[value="20:45"]')).toHaveCount(1);
});

// ---------- the app stays open for days ----------

const TOMORROW = 'schedule/2026/11-Nov/2026-11-29.md';
const NEXT_FILE = '---\ndate: 2026-11-29\nrevision: 1\n---\n- [ ] 10:00–11:00 Sunday run %%id:e1 routine:walk%%\n- [ ] 12:00–12:30 Lunch %%id:e2%%\n\n## Goals\n- [ ] Essay draft · due 2026-11-30 %%id:g1 goal:"Cambridge test"%%\n';

test('a block left open overnight closes, and the new day is shown', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE, [TOMORROW]: NEXT_FILE });
  await open(page);
  await openBlock(page, 'Essay writing');
  await page.clock.fastForward('13:00:00');
  await expect(row(page, 'e1')).toContainText('Sunday run');
  await expect(panel(page)).toBeHidden();
});

test('after midnight a goal step is ticked in the new day', async ({ page }) => {
  const files = { [DAY]: FILE, [TOMORROW]: NEXT_FILE };
  const puts = await mockRepo(page, files);
  await open(page);
  await openGoals(page);
  await page.clock.fastForward('13:00:00');
  await page.getByLabel('Essay draft').check();
  await page.clock.runFor(3000);
  await expect.poll(() => puts.map((p) => p.path)).toEqual([TOMORROW]);
  expect(files[TOMORROW]).toContain('- [x] Essay draft');
});

test('midnight does not take away what he is typing', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE, [TOMORROW]: NEXT_FILE });
  await open(page);
  await openBlock(page, 'Essay writing');
  await page.click('#block-skip');
  await page.locator('#skip-reason').click();
  await page.keyboard.type('too');
  await page.clock.fastForward('13:00:00');
  await page.keyboard.type(' tired');
  await expect(page.locator('#skip-reason')).toHaveValue('too tired');
});

test('a session he is still logging stays open over midnight, and the new day follows it', async ({ page }) => {
  const legs = '---\ntype: routine-day\nroutine: gym\n---\n\n## Exercises\n| Exercise | Sets × reps | Last weight | Last reps | Last done |\n|---|---|---|---|---|\n| Squat | 1 × 8 | 60 kg | 8 | 2026-11-20 |\n\n## Changes\n\n## Log\n';
  const files = { [DAY]: FILE.replace('Essay writing %%id:e5 goal:"Cambridge test"%%', 'Gym – Legs %%id:e5 routine:gym split:Legs%%'), [TOMORROW]: NEXT_FILE, 'routines/gym/Legs.md': legs };
  await mockRepo(page, files);
  await open(page);
  await openBlock(page, 'Gym – Legs');
  await page.getByRole('button', { name: 'Set 1 done' }).click();
  await page.clock.fastForward('13:00:00');
  await expect(page.locator('#block-when')).toContainText('Sat 28.11');
  await page.getByRole('button', { name: 'Finish workout' }).click();
  await expect(row(page, 'e1')).toContainText('Sunday run');
  await expect.poll(() => files['routines/gym/Legs.md']).toContain('- 2026-11-28');
  await page.clock.runFor(3000);
  await expect.poll(() => files[DAY]).toContain('- [x] 17:00–18:00 Gym – Legs');
});

test('coming back to the app shows what the planner has changed meanwhile', async ({ page }) => {
  const files = { [DAY]: FILE };
  await mockRepo(page, files);
  await open(page);
  files[DAY] = FILE.replace('17:00–18:00 Essay writing', '17:30–18:30 Essay writing');
  await page.clock.fastForward('10:00');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(row(page, 'e5').locator('.time')).toHaveText('17:30');
});

test('the block in focus also shows what its name says in brackets', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE.replace('Essay writing', 'Essay writing (room 204)') });
  await open(page);
  await expect(row(page, 'e5')).not.toContainText('room 204');
  await openBlock(page, 'Essay writing');
  await expect(row(page, 'e5')).toContainText('room 204');
});
