// The month: reached from the week, and a day opens under it. All of it is made up.
import { test, expect } from '@playwright/test';
import { pretendService } from './service.mjs';
import { row, openBlock, openWeek, openMonth, moveTo, signIn, status, textSize } from './ui.mjs';

const TODAY = '2026-12-23';
const at = (day, start, end) => ({ start: `${day}T${start}`, end: `${day}T${end}` });
const pathOf = (day) => `schedule/2026/12-Dec/${day}.md`;
const fileOf = (day, ...lines) => ['---', `date: ${day}`, 'revision: 1', '---', ...lines, ''].join('\n');
const FILES = {
  [pathOf(TODAY)]: fileOf(TODAY, '- [ ] 17:00–18:30 Climbing %%id:e2 routine:climbing%%'),
  [pathOf('2026-12-22')]: fileOf('2026-12-22', '- [ ] 12:30–13:00 Lunch %%id:e1 routine:meal-prep%%', '- [ ] 16:00–17:00 Gym %%id:e2 routine:gym%%'),
  'goals/Test.md': '---\ntype: goal\nstatus: active\ndeadline: 2026-12-30\npriority: 4\n---\n\n## Milestones\n- [ ] First mock · due 2026-12-11\n- [x] Sign up · due 2026-12-02\n- [ ] Second mock · due 2027-01-14\n',
};
const EVENTS = [
  { id: 'climb', title: 'Climbing', ...at(TODAY, '17:00', '18:30'), block: `${TODAY}/e2` },
  { id: 'lunch', title: 'Lunch', ...at('2026-12-22', '12:30', '13:00'), block: '2026-12-22/e1' },
  { id: 'gym', title: 'Gym', ...at('2026-12-22', '16:00', '17:00'), block: '2026-12-22/e2' },
  { id: 'maths_1', title: 'Maths', ...at('2026-12-14', '09:00', '10:35'), calendar: 'lessons@example.test', repeats: true },
  { id: 'film', title: 'Film', ...at(TODAY, '20:00', '21:45') },
  { id: 'market', title: '<b>Market</b>', ...at('2026-12-05', '11:00', '12:00') },
  { id: 'exam', title: 'Exam', ...at('2027-01-20', '10:00', '12:00') },
  { id: 'hike', title: 'Hike', ...at('2027-01-02', '10:00', '15:00') },
];

const cell = (page, day) => page.locator(`#month-grid [data-day="${day}"]`);
const lines = (page) => page.locator('#month-list button');
const earlier = (page) => page.locator('#month-earlier button');
const huge = (page) => page.locator('#huge');
const ghost = (page) => page.locator('.ghost');
const title = (page, id) => row(page, id).locator('.title');

async function open(page, { events = EVENTS, files = { ...FILES }, first = 'e2', ...rest } = {}) {
  const service = await pretendService(page, { events, files, ...rest });
  await page.goto('/', { waitUntil: 'networkidle' });
  await expect(row(page, first)).toBeVisible();
  return service;
}
async function inMonth(page, options) {
  const service = await open(page, options);
  await openMonth(page);
  await page.waitForLoadState('networkidle');
  return service;
}

/** Where the middle of it is on the screen, read in one go: a draw puts a new cell in its place. */
async function middleOf(target) {
  let box;
  await expect.poll(async () => {
    box = await target.evaluate((n) => { const { x, y, width, height } = n.getBoundingClientRect(); return { x: x + width / 2, y: y + height / 2, width }; });
    return box.width;
  }).toBeGreaterThan(0);
  return { x: box.x, y: box.y };
}

/** Holds the name of a block until it is lifted, as a phone does it; gives the way to go on and let go. */
async function lift(page, id) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points });
  let on = await middleOf(row(page, id).locator('.title'));
  await send('touchStart', [on]);
  await expect(ghost(page)).toHaveCount(1);
  return {
    async to(target) {
      const next = await middleOf(target);
      for (let i = 1; i <= 6; i++) await send('touchMove', [{ x: on.x + ((next.x - on.x) * i) / 6, y: on.y + ((next.y - on.y) * i) / 6 }]);
      on = next;
    },
    up: () => send('touchEnd', []),
  };
}

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.install({ time: new Date(`${TODAY}T10:00:00Z`) }); // 12:00 in Tallinn
});

test('the week’s dates open the month', async ({ page }) => {
  await open(page);
  await openWeek(page);
  await expect(page.locator('#subline')).toHaveText('21–27 December');
  await page.getByRole('button', { name: '21–27 December' }).click();
  await expect(page.locator('#month-view')).toBeVisible();
  await expect(page.locator('#week-view')).toBeHidden();
  await expect(huge(page)).toHaveText('Dec');
  await expect(page.locator('#headline')).toHaveText('2026');
  await expect(page.locator('#subline')).toHaveText('2 deadlines');
  await expect(page.locator('#month-grid .cell')).toHaveCount(35);
  await expect(cell(page, TODAY)).toHaveAttribute('aria-current', 'date');
  await expect(cell(page, '2026-12-11')).toHaveClass(/\bdue\b/);
  await expect(page.locator('#agenda')).toBeHidden();
});

test('the left button and the phone’s Back lead to the week, then the day', async ({ page }) => {
  await inMonth(page);
  await expect(page.locator('#nav-out')).toHaveText('Back to the week');
  await page.click('#nav-out');
  await expect(page.locator('#week-view')).toBeVisible();
  await expect(page.locator('#subline')).toHaveText('21–27 December');
  await page.click('#nav-out');
  await expect(page.locator('#day-view')).toBeVisible();
  await openMonth(page);
  await page.goBack();
  await expect(page.locator('#week-view')).toBeVisible();
  await expect(page.locator('#month-view')).toBeHidden();
  await page.goBack();
  await expect(page.locator('#day-view')).toBeVisible();
});

test('a block in focus is closed first, then the month', async ({ page }) => {
  await inMonth(page);
  await cell(page, TODAY).click();
  await openBlock(page, 'Film');
  await expect(page.locator('#nav-out')).toHaveText('Back to the month');
  await page.goBack();
  await expect(row(page, 'cal-film')).not.toHaveClass(/\bon\b/);
  await expect(page.locator('#month-view')).toBeVisible();
  await page.goBack();
  await expect(page.locator('#week-view')).toBeVisible();
  await expect(page.locator('#day')).toBeHidden(); // the day is in its own place again
  await page.goBack();
  await expect(row(page, 'cal-film')).toBeVisible();
});

test('the arrows change the month', async ({ page }) => {
  const service = await inMonth(page);
  await cell(page, '2026-12-05').click();
  await page.click('#month-next');
  await expect(huge(page)).toHaveText('Jan');
  await expect(page.locator('#headline')).toHaveText('2027');
  await expect(cell(page, '2027-01-20')).toHaveAttribute('aria-label', 'Wednesday 20 January, 1 planned');
  await expect(lines(page)).toHaveText([/Hike/, /Second mock/, /Exam/]);
  await expect(page.locator('#month-earlier')).toBeHidden(); // only in the present month
  await expect(page.locator('#month-day')).toBeHidden();
  expect(service.asked.filter((a) => a.path === 'read').map((a) => a.body.from)).toContain('2027-01-01');
  await page.click('#month-prev');
  await page.click('#month-prev');
  await expect(huge(page)).toHaveText('Nov');
  await expect(page.locator('#subline')).toBeHidden(); // no deadlines
});

test('a tap on a day opens it under a lower grid', async ({ page }) => {
  await inMonth(page);
  const heightOf = () => cell(page, TODAY).evaluate((n) => n.getBoundingClientRect().height);
  await expect.poll(heightOf).toBeGreaterThan(50);
  await cell(page, TODAY).click();
  await expect(page.locator('#month-day-name')).toHaveText('Wednesday 23 December');
  await expect(page.locator('#month-day #day')).toBeVisible();
  await expect(row(page, 'cal-film')).toBeVisible();
  await expect(row(page, 'e2').locator('.time')).toHaveText('17:00');
  await expect(page.locator('#month-notes')).toBeHidden();
  await expect.poll(heightOf).toBe(44);
  // Another day takes its place, also one of the month beside it; a second tap closes it.
  await cell(page, '2027-01-02').click();
  await expect(page.locator('#month-day-name')).toHaveText('Saturday 2 January');
  await expect(row(page, 'cal-hike')).toBeVisible();
  await cell(page, '2027-01-02').click();
  await expect(page.locator('#month-day')).toBeHidden();
  await expect(page.locator('#month-notes')).toBeVisible();
});

test('an answer that comes while he taps a day does not lose the tap', async ({ page }) => {
  const service = await inMonth(page);
  service.delay(600000);
  await page.click('#month-next');
  await expect(huge(page)).toHaveText('Jan');
  const finger = await middleOf(cell(page, '2027-01-20'));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [finger] });
  service.delay(0); // the month is drawn again as the answers come
  await page.waitForTimeout(150);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(page.locator('#month-day-name')).toHaveText('Wednesday 20 January');
  await expect(row(page, 'cal-exam')).toBeVisible();
});

test('what he opens in the day is not hidden by the grid', async ({ page }) => {
  const many = Array.from({ length: 14 }, (_, i) => ({ id: `n${i}`, title: `Lesson ${i}`, ...at(TODAY, `${String(8 + i).padStart(2, '0')}:00`, `${String(8 + i).padStart(2, '0')}:40`) }));
  await inMonth(page, { events: many, files: {}, first: 'cal-n5' });
  await cell(page, TODAY).click();
  await openBlock(page, 'Lesson 12');
  await expect(cell(page, TODAY)).toBeInViewport();
  for (const n of [11, 10, 9]) {
    await row(page, `cal-n${n}`).locator('.row').evaluate((b) => { b.focus({ preventScroll: true }); b.click(); });
    await expect(row(page, `cal-n${n}`)).toHaveClass(/\bon\b/);
    const grid = await page.locator('#month-grid').boundingBox();
    expect((await row(page, `cal-n${n}`).boundingBox()).y).toBeGreaterThanOrEqual(grid.y + grid.height - 1);
  }
});

test('a block dropped on a day of the grid goes there', async ({ page }) => {
  const service = await inMonth(page);
  await cell(page, TODAY).click();
  await page.waitForLoadState('networkidle');
  const held = await lift(page, 'cal-film');
  await held.to(cell(page, '2026-12-31'));
  await expect(huge(page)).toHaveText('31');
  await expect(page.locator('#headline')).toHaveText('Thu, Film');
  await expect(cell(page, '2026-12-31')).toHaveClass(/\bover\b/);
  expect(service.sent).toEqual([]);
  await held.up();
  await expect(status(page)).toHaveText('Film moved to Thu 31.12 20:00');
  await expect(huge(page)).toHaveText('Dec');
  await expect(row(page, 'cal-film')).toHaveCount(0);
  await expect(page.locator('#month-day-name')).toHaveText('Wednesday 23 December'); // he stays where he was
  await expect(cell(page, '2026-12-31')).toHaveAttribute('aria-label', 'Thursday 31 December, 1 planned');
  await expect.poll(() => service.sent.length).toBe(1);
  expect(service.sent[0]).toMatchObject({ kind: 'move', event: 'film', by: 'him', ...at('2026-12-31', '20:00', '21:45') });
  await page.click('#undo');
  await expect(row(page, 'cal-film')).toBeVisible();
});

test('a day that has passed takes nothing planned', async ({ page }) => {
  const service = await inMonth(page);
  await cell(page, TODAY).click();
  await page.waitForLoadState('networkidle');
  const held = await lift(page, 'e2');
  await held.to(cell(page, '2026-12-10'));
  await expect(page.locator('#subline')).toHaveText('That day has passed.');
  await held.up();
  await expect(row(page, 'e2').locator('.time')).toHaveText('17:00');
  expect(service.sent).toEqual([]);
});

test('a line under "Not every week" opens its day', async ({ page }) => {
  await inMonth(page);
  await expect(page.getByRole('heading', { name: 'Not every week' })).toBeVisible();
  await expect(lines(page)).toHaveText([/Wed 23Film20:00/, /Wed 30Testdeadline/]);
  await expect(earlier(page)).toHaveText([/Sat 5<b>Market<\/b>11:00/, /Fri 11First mockdeadline/]); // what is over is one closed line
  await expect(earlier(page).first()).toBeHidden();
  await page.getByText('2 earlier', { exact: true }).click();
  await earlier(page).filter({ hasText: 'Market' }).click();
  await expect(page.locator('#month-day-name')).toHaveText('Saturday 5 December');
  await expect(row(page, 'cal-market')).toBeVisible();
});

test('a strip shows what a day is about, and the label counts all of it', async ({ page }) => {
  await inMonth(page);
  const day = cell(page, '2026-12-22'); // its file is not on the phone before he comes here
  await expect(day).toHaveAttribute('aria-label', 'Tuesday 22 December, 2 planned');
  await expect(day.locator('u')).toHaveCount(1); // the gym, not lunch
});

test('a calendar that could not be read is named', async ({ page }) => {
  const service = await pretendService(page, { events: EVENTS, files: { ...FILES } });
  service.unreadable('lessons@example.test');
  await page.goto('/');
  await openMonth(page);
  await expect(page.locator('#month-missing')).toHaveText('Lessons could not be read. Its events are missing here.');
});

test('signed out it shows deadlines and says how to see the rest', async ({ page }) => {
  await inMonth(page, { signedIn: false });
  await expect(page.locator('#month-sign-in')).toHaveText('Sign in to the calendar in Settings.');
  await expect(page.locator('#month-sign-in')).toBeVisible();
  await expect(lines(page)).toHaveText([/Test/]);
  await expect(earlier(page)).toHaveText([/First mock/]);
  await expect(cell(page, '2026-12-11')).toHaveAttribute('aria-label', 'Friday 11 December, deadline');
  await expect(page.locator('#month-missing')).toBeHidden();
});

test('signed in nothing is said about signing in', async ({ page }) => {
  await inMonth(page);
  await expect(page.locator('#month-sign-in')).toBeHidden();
  await expect(page.locator('#month-missing')).toBeHidden();
});

test('the app opens on the day after a reload in the month', async ({ page }) => {
  await inMonth(page);
  await page.reload();
  await expect(page.locator('#day-view')).toBeVisible();
  await expect(page.locator('#month-view')).toBeHidden();
  await expect(row(page, 'cal-film')).toBeVisible();
});

test('the current block is one tap away from the month', async ({ page }) => {
  await inMonth(page);
  await page.click('#nav-now');
  await expect(page.locator('#day-view')).toBeVisible();
  await expect(row(page, 'e2')).toHaveClass(/\bon\b/);
});

test('a month that could not be read says so, until it can be', async ({ page }) => {
  const service = await inMonth(page);
  await expect(cell(page, '2027-01-02')).toHaveAttribute('aria-label', 'Saturday 2 January, 1 planned'); // January has been read
  service.fail('service');
  await page.click('#month-next');
  await expect(page.locator('#month-missing')).toBeHidden();
  await page.click('#month-next');
  await expect(huge(page)).toHaveText('Feb');
  await expect(page.locator('#month-missing')).toHaveText('This month could not be read.');
  await expect(page.locator('#month-missing')).toBeVisible();
  service.fail(null);
  await page.click('#month-prev');
  await expect(page.locator('#month-missing')).toBeHidden();
  await page.click('#month-next');
  await expect(cell(page, '2027-02-10')).toHaveAttribute('aria-label', 'Wednesday 10 February, nothing planned');
  await expect(page.locator('#month-missing')).toBeHidden();
});

/** Two planned days: on one a meal, on the other a run. */
const mealAndRun = (FROM, TO) => ({
  events: [...EVENTS, { id: 'cook', title: 'Cooking', ...at(FROM, '12:30', '13:00'), block: `${FROM}/m1` }, { id: 'run', title: 'Run', ...at(TO, '09:00', '10:00'), block: `${TO}/r1` }],
  files: { ...FILES, [pathOf(FROM)]: fileOf(FROM, '- [ ] 12:30–13:00 Cooking %%id:m1 routine:meal-prep%%'), [pathOf(TO)]: fileOf(TO, '- [ ] 09:00–10:00 Run %%id:r1 routine:gym%%') },
});

test('a meal moved to a day that is on the phone stays a small thing there', async ({ page }) => {
  const [FROM, TO] = ['2026-12-28', '2026-12-29'];
  const service = await inMonth(page, mealAndRun(FROM, TO));
  await expect(cell(page, TO).locator('u')).toHaveCount(1);
  await cell(page, FROM).click();
  await openBlock(page, 'Cooking');
  await moveTo(page, TO);
  await expect(cell(page, TO)).toHaveAttribute('aria-label', 'Tuesday 29 December, 2 planned');
  await expect.poll(() => service.events.get('cook').start).toBe(`${TO}T12:30`);
  await page.clock.runFor(6000); // the service writes the files after its answer
  await expect(cell(page, TO).locator('u')).toHaveCount(1); // the run, not the meal
});

test('the same when the move had to wait for a connection', async ({ page }) => {
  const [FROM, TO] = ['2026-12-28', '2026-12-29'];
  const service = await inMonth(page, mealAndRun(FROM, TO));
  await cell(page, FROM).click();
  await openBlock(page, 'Cooking');
  service.offline(true);
  await moveTo(page, TO);
  await expect(status(page)).toContainText('Waits for a connection.');
  service.offline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => service.events.get('cook').start).toBe(`${TO}T12:30`);
  await page.clock.runFor(6000);
  await expect(cell(page, TO)).toHaveAttribute('aria-label', 'Tuesday 29 December, 2 planned');
  await expect(cell(page, TO).locator('u')).toHaveCount(1);
});

test('by key the focus goes to the day that opens', async ({ page }) => {
  await inMonth(page);
  await cell(page, TODAY).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#month-day-name')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('#month-day button').first()).toBeVisible();
  expect(await page.evaluate(() => document.querySelector('#month-day').contains(document.activeElement))).toBe(true);
  // The same from a line of the list, and closing leaves it on the day in the grid.
  await cell(page, TODAY).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#month-day')).toBeHidden();
  await expect(cell(page, TODAY)).toBeFocused();
  await page.getByText('2 earlier', { exact: true }).click();
  await earlier(page).filter({ hasText: 'Market' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#month-day-name')).toBeFocused();
  await expect(page.locator('#month-day-name')).toHaveText('Saturday 5 December');
});

// ---------- he signs in, or the connection is back, with a view open ----------

const readsFrom = (service, from) => service.asked.filter((a) => a.path === 'read' && a.body.from === from).length;
const online = (page) => page.evaluate(() => window.dispatchEvent(new Event('online')));

test('signing in with a month open reads that month', async ({ page }) => {
  await inMonth(page, { signedIn: false });
  await page.click('#month-next');
  await expect(cell(page, '2027-01-20')).toHaveAttribute('aria-label', 'Wednesday 20 January');
  await signIn(page);
  await expect(cell(page, '2027-01-20')).toHaveAttribute('aria-label', 'Wednesday 20 January, 1 planned');
  await expect(page.locator('#month-sign-in')).toBeHidden();
  await expect(page.locator('#month-missing')).toBeHidden();
});

test('signing in with another week open reads that week', async ({ page }) => {
  await open(page, { signedIn: false });
  await openWeek(page);
  for (let i = 0; i < 4; i++) await page.click('#week-next');
  const line = page.locator('.week-day[data-day="2027-01-20"] .names');
  await expect(line).not.toContainText('Exam');
  await signIn(page);
  await expect(line).toHaveText('Exam');
});

test('a month that could not be read is read when the connection is back', async ({ page }) => {
  const service = await inMonth(page);
  await expect(cell(page, '2027-01-02')).toHaveAttribute('aria-label', 'Saturday 2 January, 1 planned');
  service.offline(true);
  await page.click('#month-next');
  await page.click('#month-next');
  await expect(page.locator('#month-missing')).toHaveText('This month could not be read.');
  service.offline(false);
  await online(page);
  await expect(cell(page, '2027-02-10')).toHaveAttribute('aria-label', 'Wednesday 10 February, nothing planned');
  await expect(page.locator('#month-missing')).toBeHidden();
});

test('on the day nothing is read twice when the connection is back', async ({ page }) => {
  const service = await open(page);
  await expect.poll(() => readsFrom(service, '2026-12-01')).toBe(1);
  await online(page);
  await expect.poll(() => readsFrom(service, '2026-12-01')).toBe(2);
  await page.waitForTimeout(300);
  expect(readsFrom(service, '2026-12-01')).toBe(2);
});

// ---------- while it is being read ----------

const READING = 'Reading your calendar…';

test('a month that is being read says so, and the day opened in it too', async ({ page }) => {
  const service = await inMonth(page);
  await expect(cell(page, '2027-01-02')).toHaveAttribute('aria-label', 'Saturday 2 January, 1 planned');
  service.delay(600000);
  await page.click('#month-next');
  await page.click('#month-next');
  await expect(huge(page)).toHaveText('Feb');
  await expect(page.locator('#month-missing')).toBeHidden(); // a quick answer shows no line
  await expect(page.locator('#month-missing')).toHaveText(READING);
  await cell(page, '2027-02-10').click();
  await expect(page.locator('#day-missing')).toHaveText(READING);
  await expect(page.locator('#day-missing')).toBeVisible();
  service.delay(0);
  await expect(page.locator('#day-missing')).toBeHidden();
});

test('a day opened in a month that could not be read says so', async ({ page }) => {
  const service = await inMonth(page);
  await expect(cell(page, '2027-01-02')).toHaveAttribute('aria-label', 'Saturday 2 January, 1 planned');
  service.offline(true);
  for (let i = 0; i < 3; i++) await page.click('#month-next');
  await expect(huge(page)).toHaveText('Mar');
  await expect(page.locator('#month-missing')).toHaveText('This month could not be read.');
  await cell(page, '2027-03-14').click();
  await expect(page.locator('#day-missing')).toHaveText('Your calendar could not be read.');
  await expect(page.locator('#day-missing')).toBeVisible();
});

test('the first opening claims nothing before the calendar has been read', async ({ page }) => {
  const service = await pretendService(page, { events: EVENTS, files: { ...FILES } });
  service.delay(600000);
  await page.goto('/');
  await expect(row(page, 'e2')).toBeVisible(); // the plan is here
  await expect(page.locator('#day-missing')).toHaveText(READING);
  await expect(page.locator('#headline')).toHaveText('Today');
  await expect(huge(page)).toBeHidden();
  await expect(page.locator('#day .air')).toHaveCount(0);
  await expect(page.locator('#nav-now')).toBeHidden();
  service.delay(0);
  await expect(page.locator('#headline')).toHaveText('Climbing');
  await expect(page.locator('#day .air').first()).toBeVisible();
  await expect(page.locator('#day-missing')).toBeHidden();
});

test('when that reading fails the plan stands as it is, and the line says why', async ({ page }) => {
  const service = await pretendService(page, { events: EVENTS, files: { ...FILES } });
  service.fail('service');
  await page.goto('/');
  await expect(page.locator('#day-missing')).toHaveText('Your calendar could not be read.');
  await expect(page.locator('#headline')).toHaveText('Climbing');
  await expect(page.locator('#nav-now')).toBeVisible();
});

test('the words about signing in lead to it', async ({ page }) => {
  await inMonth(page, { signedIn: false });
  await page.getByRole('button', { name: 'Sign in to the calendar in Settings.' }).click();
  await expect(page.locator('#settings')).toBeVisible();
  await expect(page.locator('#calendar-email')).toBeInViewport();
});

// ---------- by key and by ear ----------

test('the grid is one stop for Tab, and the arrow keys go from day to day', async ({ page }) => {
  await inMonth(page);
  await page.focus('#month-next');
  await page.keyboard.press('Tab');
  await expect(cell(page, TODAY)).toBeFocused();
  for (const [key, day] of [['ArrowRight', '2026-12-24'], ['ArrowDown', '2026-12-31'], ['ArrowLeft', '2026-12-30'], ['ArrowUp', TODAY]]) {
    await page.keyboard.press(key);
    await expect(cell(page, day)).toBeFocused();
  }
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Tab');
  await expect(page.locator('#month-earlier summary')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(cell(page, '2026-12-22')).toBeFocused(); // where he was
});

test('what is over is dim, and the plan is as bright as his events', async ({ page }) => {
  await inMonth(page, mealAndRun('2026-12-28', '2026-12-29'));
  // Read in one go: each draw puts new cells there.
  const colours = () => page.evaluate((sels) => sels.map((sel) => { const n = document.querySelector(`#month-grid ${sel}`); return n && getComputedStyle(n).backgroundColor; }),
    [`[data-day="${TODAY}"] u.event`, '[data-day="2026-12-29"] u:not(.event)', '[data-day="2026-12-05"] u']);
  await expect.poll(async () => { const [bright, run, over] = await colours(); return !!bright && bright === run && !!over && over !== bright; }).toBe(true);
});

test('a step to another week, month or year is said', async ({ page }) => {
  await inMonth(page);
  const said = page.locator('#stepped');
  await expect(said).toHaveText('');
  await page.click('#month-next');
  await expect(said).toHaveText('January 2027');
  await page.click('#headline button');
  await page.click('#year-next');
  await expect(said).toHaveText('2028');
  await page.click('#nav-out');
  await page.click('#nav-out');
  await page.click('#week-next');
  await expect(said).toHaveText('Next week, 28 December–3 January');
});

// ---------- large text, and a keyboard ----------

const LONG = { id: 'call', title: 'Call about the very long plan for the spring trip', ...at(TODAY, '13:00', '13:30') };
const heightOf = (target) => target.evaluate((n) => n.getBoundingClientRect().height);
/** Whether nothing goes past the right edge, in the page or in one of its parts. */
const fits = (page) => page.evaluate(() => [document.documentElement, ...document.querySelectorAll('.top, .place, .roll:not([hidden])')].every((n) => n.scrollWidth <= n.clientWidth + 1));

for (const [width, height, percent] of [[360, 780, 200], [360, 640, 200], [412, 915, 200], [360, 640, 150]]) {
  test(`text at ${percent} % on ${width} × ${height}: every view can be read`, async ({ page }) => {
    await textSize(page, percent);
    await page.setViewportSize({ width, height });
    await open(page, { events: [...EVENTS, LONG] });
    await expect(page.locator('#headline')).toHaveText(LONG.title);
    expect(await heightOf(page.locator('#place'))).toBeGreaterThanOrEqual(height / 4 - 1);
    expect(await fits(page)).toBe(true);
    const nav = await page.locator('#nav').boundingBox();
    expect(nav.y + nav.height).toBeLessThanOrEqual(height + 1);

    await openWeek(page);
    await page.locator('.week-day').last().locator('.line').click();
    const last = page.locator('.week-day').last().locator('.line b');
    await last.scrollIntoViewIfNeeded();
    const onTop = (n) => { const b = n.getBoundingClientRect(); return n.contains(document.elementFromPoint(b.x + 5, b.y + b.height / 2)); };
    expect(await last.evaluate(onTop)).toBe(true);
    expect(await fits(page)).toBe(true);

    await openMonth(page);
    await page.waitForLoadState('networkidle');
    expect(await fits(page)).toBe(true);
    await cell(page, TODAY).click();
    await expect(page.locator('#month-day-name')).toBeInViewport({ ratio: 1 });
    await title(page, 'e2').scrollIntoViewIfNeeded();
    expect(await title(page, 'e2').evaluate(onTop)).toBe(true);

    await page.click('#headline button');
    await expect(page.locator('#year-view')).toBeVisible();
    expect(await fits(page)).toBe(true);
    const box = (sel) => page.locator(sel).evaluate((n) => { const r = document.createRange(); r.selectNodeContents(n); const { left, right, top, bottom } = r.getBoundingClientRect(); return { left, right, top, bottom }; });
    const [name, arrows] = [await box('#headline'), await box('#year-arrows')];
    expect(name.right <= arrows.left || name.top >= arrows.bottom).toBe(true); // not under the arrows
  });
}

test('while he types in a form the grid makes room for it', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 480 }); // the keyboard is open
  await inMonth(page);
  await cell(page, TODAY).click();
  await openBlock(page, 'Film');
  await page.click('#block-edit');
  await page.locator('#event-place').focus();
  await expect(page.locator('#month-grid')).toHaveCSS('position', 'relative');
  await expect(page.locator('#event-place')).toBeInViewport({ ratio: 1 });
});
