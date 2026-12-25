// The year: reached from the month. All of it is made up.
import { test, expect } from '@playwright/test';
import { pretendService } from './service.mjs';
import { row, openMonth, openYear, signIn } from './ui.mjs';

const TODAY = '2026-12-23';
const at = (day, start, end) => ({ start: `${day}T${start}`, end: `${day}T${end}` });
const goal = (deadline, status = 'active', steps = '') => `---\ntype: goal\nstatus: ${status}\ndeadline: ${deadline}\npriority: 4\n---\n\n## Milestones\n${steps}`;
const FILES = {
  'goals/Test.md': goal('2026-12-30', 'active', '- [ ] First mock · due 2026-05-11\n- [ ] Second mock · due 2027-02-14\n'),
  'goals/Old one.md': goal('2026-03-01', 'done'),
};
const EVENTS = [
  { id: 'film', title: 'Film', ...at(TODAY, '20:00', '21:45') },
  { id: 'camp', title: 'Camp', ...at('2026-07-08', '08:00', '20:00') },
  { id: 'exam', title: 'Exam', ...at('2026-05-20', '10:00', '14:00') },
  { id: 'later', title: 'Later', ...at('2027-03-03', '10:00', '14:00') },
];

const month = (page, m) => page.locator(`#year-months [data-month="${m}"]`);
const bones = (page) => page.locator('#year-months .weeks i');
const readsOfYear = (service) => service.asked.filter((a) => a.path === 'read' && !a.body.from.endsWith('-01')); // a month is read from its first day

async function open(page, { events = EVENTS, files = { ...FILES }, ...rest } = {}) {
  const service = await pretendService(page, { events, files, ...rest });
  await page.goto('/', { waitUntil: 'networkidle' });
  return service;
}
async function inYear(page, options) {
  const service = await open(page, options);
  await openYear(page);
  if (options?.signedIn !== false) await expect(bones(page)).toHaveCount(53); // the year has been read
  return service;
}

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.install({ time: new Date(`${TODAY}T10:00:00Z`) }); // 12:00 in Tallinn
});

test('the year in the month’s header opens it', async ({ page }) => {
  await open(page);
  await openMonth(page);
  await page.getByRole('button', { name: '2026' }).click();
  await expect(page.locator('#year-view')).toBeVisible();
  await expect(page.locator('#month-view')).toBeHidden();
  await expect(page.locator('#huge')).toHaveText('2026');
  await expect(page.locator('#headline')).toHaveText('This year');
  await expect(page.locator('#subline')).toHaveText('2 deadlines');
  await expect(page.locator('#year-months .mo')).toHaveCount(12);
  await expect(bones(page)).toHaveCount(53);
  await expect(page.locator('.weeks .is')).toHaveCount(1);
  await expect(month(page, '2026-12')).toHaveAttribute('aria-current', 'date');
  await expect(month(page, '2026-12')).toBeInViewport();
});

test('the wider, the busier', async ({ page }) => {
  await inYear(page);
  const widths = await month(page, '2026-07').locator('i').evaluateAll((l) => l.map((n) => n.style.width));
  expect(widths).toEqual(['12%', '100%', '12%', '12%', '12%']);
  await expect(month(page, '2026-07')).toHaveAttribute('aria-label', 'July; busiest week 6–12 July');
});

test('deadlines stand beside their month', async ({ page }) => {
  await inYear(page);
  await expect(month(page, '2026-05').locator('.dues')).toHaveText('11 First mock');
  await expect(month(page, '2026-12').locator('.dues')).toHaveText('30 Test');
  await expect(month(page, '2026-03').locator('.dues')).toHaveText('');
  await expect(month(page, '2026-05')).toHaveAttribute('aria-label', 'May; deadline: 11 First mock; busiest week 18–24 May');
});

test('a month opens that month', async ({ page }) => {
  await inYear(page);
  await month(page, '2026-05').click();
  await expect(page.locator('#month-view')).toBeVisible();
  await expect(page.locator('#huge')).toHaveText('May');
  await expect(page.locator('#month-grid [data-day="2026-05-20"]')).toHaveAttribute('aria-label', 'Wednesday 20 May, 1 planned');
  await page.goBack(); // from the month to the week, as always
  await expect(page.locator('#week-view')).toBeVisible();
});

test('it is read once a day', async ({ page }) => {
  const service = await inYear(page);
  expect(readsOfYear(service)).toHaveLength(2); // 53 weeks are more than one read may ask for
  await page.click('#nav-out');
  await page.click('#headline button');
  await expect(bones(page)).toHaveCount(53);
  await page.reload({ waitUntil: 'networkidle' });
  await openYear(page);
  await expect(bones(page)).toHaveCount(53);
  await page.waitForLoadState('networkidle');
  expect(readsOfYear(service)).toHaveLength(2);
});

test('the arrows change the year', async ({ page }) => {
  await inYear(page);
  await page.click('#year-next');
  await expect(page.locator('#huge')).toHaveText('2027');
  await expect(page.locator('#headline')).toHaveText('Next year');
  await expect(month(page, '2027-02').locator('.dues')).toHaveText('14 Second mock');
  await expect(bones(page)).toHaveCount(52);
  await expect(page.locator('.weeks .is')).toHaveCount(0);
  await expect(month(page, '2027-03')).toHaveAttribute('aria-label', 'March; busiest week 1–7 March');
  await page.click('#year-next');
  await expect(page.locator('#headline')).toHaveText('In 2 years');
  await page.click('#year-prev');
  await page.click('#year-prev');
  await page.click('#year-prev');
  await expect(page.locator('#headline')).toHaveText('Last year');
});

test('Back leads through month and week to the day', async ({ page }) => {
  await inYear(page);
  for (const view of ['#month-view', '#week-view', '#day-view']) {
    await page.goBack();
    await expect(page.locator(view)).toBeVisible();
  }
  await openYear(page);
  await expect(page.locator('#nav-out')).toHaveText('Back to the month');
  await page.click('#nav-out');
  await expect(page.locator('#month-view')).toBeVisible();
  await expect(page.locator('#huge')).toHaveText('Dec');
});

test('nothing can be lifted here', async ({ page }) => {
  const service = await inYear(page);
  await month(page, '2026-07').hover();
  await page.mouse.down();
  await page.waitForTimeout(500);
  await expect(page.locator('.ghost')).toHaveCount(0);
  await page.mouse.up();
  expect(service.sent).toEqual([]);
});

test('"This year" is one line on a narrow phone', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await inYear(page);
  const lines = await page.locator('#headline').evaluate((n) => { const r = document.createRange(); r.selectNodeContents(n); return r.getClientRects().length; });
  expect(lines).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});

test('signed out it shows months and deadlines, and says how to see the rest', async ({ page }) => {
  await inYear(page, { signedIn: false });
  await expect(page.locator('#year-sign-in')).toHaveText('Sign in to the calendar in Settings.');
  await expect(page.locator('#year-sign-in')).toBeVisible();
  await expect(bones(page)).toHaveCount(0);
  await expect(month(page, '2026-12')).toHaveAttribute('aria-label', 'December; deadline: 30 Test');
});

test('without a connection the months and what was read stay', async ({ page }) => {
  const service = await open(page);
  service.offline(true);
  await openYear(page);
  await expect(page.locator('#year-months .mo')).toHaveCount(12);
  await expect(bones(page)).toHaveCount(0); // never read: no bone says that a week is empty
  service.offline(false);
  await page.click('#nav-out');
  await page.click('#headline button');
  await expect(bones(page)).toHaveCount(53);
});

test('the app opens on the day after a reload in the year', async ({ page }) => {
  await inYear(page);
  await page.reload();
  await expect(page.locator('#day-view')).toBeVisible();
  await expect(row(page, 'cal-film')).toBeVisible();
});

test('a year that could not be read says so, until it can be', async ({ page }) => {
  const service = await open(page);
  service.fail('service');
  await openYear(page);
  await expect(page.locator('#year-missing')).toHaveText('This year could not be read.');
  await expect(page.locator('#year-missing')).toBeVisible();
  await expect(bones(page)).toHaveCount(0);
  service.fail(null);
  await page.click('#nav-out');
  await page.click('#headline button');
  await expect(bones(page)).toHaveCount(53);
  await expect(page.locator('#year-missing')).toBeHidden();
});

test('signed out nothing is said about reading', async ({ page }) => {
  await inYear(page, { signedIn: false });
  await expect(page.locator('#year-sign-in')).toBeVisible();
  await expect(page.locator('#year-missing')).toBeHidden();
});

test('a calendar that the year is missing is named, and asked for again at the next visit', async ({ page }) => {
  const service = await pretendService(page, { events: EVENTS, files: { ...FILES } });
  service.unreadable('lessons@example.test');
  await page.goto('/');
  await openYear(page);
  await expect(bones(page)).toHaveCount(53); // what was read is shown
  await expect(page.locator('#year-missing')).toHaveText('Lessons could not be read. Its events are missing here.');
  service.unreadable(null);
  await page.click('#nav-out');
  await page.click('#headline button');
  await expect(page.locator('#year-missing')).toBeHidden();
  await expect(bones(page)).toHaveCount(53);
});

test('signing in with the year open reads it', async ({ page }) => {
  await inYear(page, { signedIn: false });
  await signIn(page);
  await expect(bones(page)).toHaveCount(53);
  await expect(page.locator('#year-sign-in')).toBeHidden();
});

test('after a login that ended by itself the year of the next one is read anew', async ({ page }) => {
  const service = await inYear(page);
  await expect(month(page, '2026-07')).toHaveAttribute('aria-label', 'July; busiest week 6–12 July');
  await page.evaluate(() => localStorage.removeItem('ingesture.calendar')); // as when the service no longer knows it
  await service.outside('camp', at('2026-07-22', '08:00', '20:00'));
  await signIn(page);
  await expect(month(page, '2026-07')).toHaveAttribute('aria-label', 'July; busiest week 20–26 July');
});

test('a year that is being read says so, if it takes long', async ({ page }) => {
  const service = await open(page);
  service.delay(600000);
  await openYear(page);
  await expect(page.locator('#year-missing')).toBeHidden();
  await expect(page.locator('#year-missing')).toHaveText('Reading your calendar…');
  await expect(page.locator('#year-missing')).toBeVisible();
  service.delay(0);
  await expect(bones(page)).toHaveCount(53);
  await expect(page.locator('#year-missing')).toBeHidden();
});

test('the words about signing in lead to it', async ({ page }) => {
  await inYear(page, { signedIn: false });
  await page.getByRole('button', { name: 'Sign in to the calendar in Settings.' }).click();
  await expect(page.locator('#calendar-email')).toBeInViewport();
});
