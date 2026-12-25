// The day with his real calendar in it: he is signed in to the calendar service (service.mjs).
import { test, expect } from '@playwright/test';
import { pretendService } from './service.mjs';
import { row, openBlock, openWeek, openDay } from './ui.mjs';

const TODAY = '2026-12-23';
const pathOf = (day) => `schedule/${day.slice(0, 4)}/${{ 12: '12-Dec', '01': '01-Jan' }[day.slice(5, 7)]}/${day}.md`;
const DAY = pathOf(TODAY);
const NEXT = pathOf('2026-12-24');
const fileOf = (day, lines, more = []) => ['---', `date: ${day}`, 'revision: 1', '---', ...lines, '', ...more].join('\n');
const FILE = fileOf(TODAY, [
  '- [ ] 09:00–09:30 Breakfast %%id:e1 routine:meal-prep%%',
  '- [ ] 17:00–18:00 Climbing %%id:e2 routine:climbing%%',
  '- [ ] 20:00–20:55 Essay · 2×25 %%id:e3 goal:"Test"%%',
], ['## Events', '- 08:45–09:55 Old lesson', '']);
const at = (day, start, end) => ({ start: `${day}T${start}`, end: `${day}T${end}` });
const EVENTS = [
  { id: 'climb', title: 'Climbing', ...at(TODAY, '18:30', '19:30'), block: `${TODAY}/e2`, description: 'Shoes are in the car' },
  { id: 'essay1', title: 'Essay', ...at(TODAY, '20:00', '20:25'), block: `${TODAY}/e3` },
  { id: 'essay2', title: 'Break', ...at(TODAY, '20:25', '20:30'), block: `${TODAY}/e3` },
  { id: 'essay3', title: 'Essay', ...at(TODAY, '20:30', '20:55'), block: `${TODAY}/e3` },
  { id: 'dentist', title: 'Dentist', ...at(TODAY, '15:00', '15:30'), description: '<b>x</b> &amp; y<br>Bring <i>the card</i>' },
  { id: 'maths', title: 'Maths', ...at(TODAY, '08:00', '08:45'), calendar: 'lessons@example.test' },
];

const titles = (page) => page.locator('#schedule-items li[data-id] .title');
const timeOf = (page, id) => row(page, id).locator('.time');

async function open(page, { events = EVENTS, files = { [DAY]: FILE }, ...more } = {}) {
  const service = await pretendService(page, { events, files, ...more });
  await page.goto('/');
  return service;
}

/** Puts a change in the waiting list as if he had made it without a connection. The app sends it when it opens next. */
async function changeOffline(page, service, id, { kind = 'move', ...more }) {
  const { calendar, etag } = service.events.get(id);
  service.offline(true);
  await page.evaluate(async (action) => {
    const { createWaiting } = await import('/lib/calendar-queue.mjs');
    const { newId } = await import('/lib/calendar-api.mjs');
    const no = async () => ({ ok: false, kind: 'network' });
    await createWaiting({ calendar: { change: no, undo: no } }).change({ id: newId(), by: 'him', ...action });
  }, { kind, calendar, event: id, etag, ...more });
}

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.install({ time: new Date(`${TODAY}T10:00:00Z`) }); // 12:00 in Tallinn
});

test('a planned block stands where Google has it', async ({ page }) => {
  await open(page);
  await expect(timeOf(page, 'e2')).toHaveText('18:30');
  await expect(titles(page)).toHaveText(['Maths', 'Breakfast', 'Dentist', 'Climbing', 'Essay']);
  await expect(row(page, 'e2')).toContainText('moved from 17:00');
  await openBlock(page, 'Essay');
  await expect(row(page, 'e3')).toContainText('20:00–20:55'); // its pieces are one block
});

test('the description stands under the block in focus', async ({ page }) => {
  await open(page);
  await openBlock(page, 'Dentist');
  await expect(row(page, 'cal-dentist').locator('#block-text')).toBeVisible();
  expect(await page.locator('#block-text').innerText()).toBe('x & y\nBring the card');
  await openBlock(page, 'Climbing');
  await expect(row(page, 'e2').locator('#block-text')).toHaveText('Shoes are in the car');
  await expect(page.locator('#block-skip')).toBeVisible();
  await openBlock(page, 'Essay'); // nothing written about it
  await expect(page.locator('#block-text')).toBeHidden();
});

test('text from Google is only text', async ({ page }) => {
  await open(page, { events: [
    { id: 'a', title: '<b>Bold</b> %%id:e2%%', ...at(TODAY, '13:00', '14:00'), description: 'if a < b <img src=x onerror=alert(1)>' },
    { id: 'b', title: '', ...at(TODAY, '14:00', '15:00') },
  ] });
  await expect(row(page, 'cal-a').locator('.title')).toHaveText('<b>Bold</b> %%id:e2%%');
  await expect(row(page, 'cal-b').locator('.title')).toHaveText('(no title)');
  await row(page, 'cal-a').locator('.row').click();
  await expect(page.locator('#block-text')).toHaveText('if a < b <img src=x onerror=alert(1)>');
  await expect(page.locator('#block-text img')).toHaveCount(0);
});

test('an event from another calendar comes from Google', async ({ page }) => {
  await open(page);
  await expect(row(page, 'cal-maths')).toHaveAttribute('data-kind', 'event');
  await expect(timeOf(page, 'cal-maths')).toHaveText('08:00');
  await expect(page.locator('#schedule-items')).not.toContainText('Old lesson'); // the file's own list of them
  await openBlock(page, 'Dentist');
  await expect(row(page, 'cal-dentist')).toContainText('From your calendar');
});

test('a whole day stands at the top, and a night belongs to both its days', async ({ page }) => {
  await open(page, { events: [
    ...EVENTS,
    { id: 'trip', title: 'Trip', start: '2026-12-22', end: '2026-12-25', description: 'Tickets' },
    { id: 'party', title: 'Party', start: `${TODAY}T22:00`, end: '2026-12-24T02:00' },
  ] });
  await expect(titles(page)).toHaveText(['Trip', 'Maths', 'Breakfast', 'Dentist', 'Climbing', 'Essay', 'Party']);
  await expect(row(page, 'cal-trip').locator('small')).toHaveText('all day');
  await row(page, 'cal-trip').locator('.row').click();
  await expect(row(page, 'cal-trip')).toContainText('All day');
  await expect(page.locator('#block-text')).toHaveText('Tickets');
  await row(page, 'cal-party').locator('.row').click();
  await expect(row(page, 'cal-party')).toContainText('22:00–02:00');
  await page.keyboard.press('Escape');
  await openDay(page, '2026-12-24');
  await expect(titles(page)).toHaveText(['Trip', 'Party']);
  await row(page, 'cal-party').locator('.row').click();
  await expect(row(page, 'cal-party')).toContainText('00:00–02:00');
});

test('a planned event without a line in the file stands in the day once', async ({ page }) => {
  await open(page, { files: { [DAY]: fileOf(TODAY, ['- [ ] 09:00–09:30 Breakfast %%id:e1 routine:meal-prep%%']) } });
  await expect(titles(page)).toHaveText(['Maths', 'Breakfast', 'Dentist', 'Climbing', 'Essay']);
  await expect(row(page, 'cal-climb')).toHaveAttribute('data-kind', ''); // it is a block, not an event of another calendar
  await openBlock(page, 'Climbing');
  await expect(row(page, 'cal-climb')).toContainText('18:30–19:30');
});

test('a copy of a planned block, made in Google, has no buttons and says why', async ({ page }) => {
  await open(page, { events: [...EVENTS, { id: 'copy', title: 'Climbing', ...at('2026-12-24', '18:30', '19:30'), block: `${TODAY}/e2`, description: 'Shoes' }] });
  await openBlock(page, 'Climbing');
  await expect(row(page, 'e2')).not.toContainText('copy'); // the block itself
  await expect(page.locator('#block-skip')).toBeVisible();
  await page.keyboard.press('Escape');
  await openDay(page, '2026-12-24');
  const copy = row(page, 'cal-copy');
  await copy.locator('.row').click();
  await expect(copy).toContainText('This is a copy. Change it in Google Calendar.');
  await expect(copy.locator('button:visible, input:visible')).toHaveCount(1); // its own row, to close it
});

/** The months that the phone keeps: they are on screen a moment before they are stored. */
const kept = (page) => page.evaluate(() => new Promise((done) => {
  const asked = indexedDB.open('ingesture-events');
  asked.onsuccess = () => {
    const db = asked.result;
    const all = db.transaction(db.objectStoreNames[0]).objectStore(db.objectStoreNames[0]).getAllKeys();
    all.onsuccess = () => { db.close(); done(all.result); };
  };
}));

test('offline, the day still has them after a reload', async ({ page }) => {
  const service = await open(page);
  await expect(timeOf(page, 'e2')).toHaveText('18:30');
  await expect.poll(() => kept(page)).toContain('2026-12');
  service.offline(true);
  await page.reload();
  await expect(titles(page)).toHaveText(['Maths', 'Dentist', 'Climbing', 'Essay']);
  await openBlock(page, 'Climbing');
  service.offline(false);
  await page.clock.runFor(61000);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // back in the app
  // The file is there again: the same block, still in focus, now with its line.
  await expect(row(page, 'e2').locator('.row')).toHaveAttribute('aria-expanded', 'true');
  await expect(titles(page)).toHaveText(['Maths', 'Breakfast', 'Dentist', 'Climbing', 'Essay']);
});

test('signed out, the day comes from the file', async ({ page }) => {
  const service = await open(page, { signedIn: false });
  await expect(titles(page)).toHaveText(['Old lesson', 'Breakfast', 'Climbing', 'Essay · 2×25']);
  await expect(timeOf(page, 'e2')).toHaveText('17:00');
  await openWeek(page);
  await expect(page.locator('.week-day')).toHaveCount(7);
  expect(service.asked).toEqual([]);
});

test("the header's next block uses Google's time", async ({ page }) => {
  await open(page, { events: EVENTS.filter((e) => e.id !== 'dentist') });
  await expect(page.locator('#huge')).toHaveText('18:30');
  await expect(page.locator('#headline')).toHaveText('Climbing');
  await expect(page.locator('#subline')).toHaveText('in 6 h 30 min, until 19:30');
});

test.describe('a block that goes to another day', () => {
  const tomorrow = () => fileOf('2026-12-24', ['- [ ] 09:00–09:30 Breakfast %%id:e1 routine:meal-prep%%']);

  test('it stands in that day only, while it waits and after the answer', async ({ page }) => {
    const files = { [DAY]: FILE, [NEXT]: tomorrow() };
    const service = await open(page, { files });
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await changeOffline(page, service, 'climb', at('2026-12-24', '10:00', '11:00'));
    await page.reload();
    // Without a connection the file is not there: only what Google has.
    await expect(titles(page)).toHaveText(['Maths', 'Dentist', 'Essay']);
    service.offline(false);
    // The files on the phone stay as they were before the service corrected them.
    const old = { [DAY]: FILE, [NEXT]: tomorrow() };
    await page.route('https://api.github.com/**', (route) => {
      const path = decodeURIComponent(new URL(route.request().url()).pathname).split('/contents/')[1];
      return old[path] ? route.fulfill({ json: { path, sha: 'old', encoding: 'base64', content: Buffer.from(old[path]).toString('base64') } }) : route.fallback();
    });
    service.delay(600000);
    await page.reload();
    await expect(titles(page)).toHaveText(['Maths', 'Breakfast', 'Dentist', 'Essay']);
    await page.locator('#day-more > summary').click();
    await expect(page.locator('#aside-moved')).toContainText('moved to tomorrow 10:00');
    await openDay(page, '2026-12-24');
    await expect(titles(page)).toHaveText(['Breakfast', 'Climbing']);

    service.delay(0); // answered: the event has the new day's label, the old file still has the line
    await expect.poll(() => files[DAY]).toContain('- [>] 17:00–18:00 Climbing');
    await expect.poll(() => page.evaluate(async () => (await (await import('/lib/queue.mjs')).idbStore('ingesture-calendar').all()).length)).toBe(0);
    await expect(titles(page)).toHaveText(['Breakfast', 'Climbing']);
    await openDay(page, TODAY);
    await expect(titles(page)).toHaveText(['Maths', 'Breakfast', 'Dentist', 'Essay']);

    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('the files are read once more after the answer', async ({ page }) => {
    const files = { [DAY]: FILE, [NEXT]: tomorrow() };
    const service = await open(page, { files });
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await changeOffline(page, service, 'climb', at(TODAY, '16:00', '17:00'));
    service.offline(false);
    let reads = 0;
    page.on('request', (r) => { if (r.url().includes(`${TODAY}.md`)) reads += 1; });
    await page.reload();
    await expect(timeOf(page, 'e2')).toHaveText('16:00');
    await expect.poll(() => files[DAY]).toContain('16:00–17:00 Climbing');
    expect(reads).toBe(1);
    await page.clock.runFor(5000);
    await expect.poll(() => reads).toBe(2);
    await page.clock.runFor(60000);
    expect(reads).toBe(2); // no loop
  });
});

test('a week outside the months on the phone is read when he comes to it', async ({ page }) => {
  const service = await open(page, { events: [...EVENTS, { id: 'exam', title: 'Exam', ...at('2027-02-03', '10:00', '12:00') }] });
  await expect(timeOf(page, 'e2')).toHaveText('18:30');
  await openWeek(page);
  await expect(page.locator('.week-day[data-day="2026-12-23"] .names')).toHaveText('Maths, Dentist, Essay');
  const reads = () => service.asked.filter((a) => a.path === 'read').map((a) => a.body.from);
  expect(reads()).toEqual(['2026-12-01']); // the week needed nothing new
  for (let n = 0; n < 6; n++) await page.click('#week-next');
  await expect(page.locator('.week-day[data-day="2027-02-03"] .names')).toHaveText('Exam');
  expect(reads()).toContain('2027-02-01');
  await page.locator('.week-day[data-day="2027-02-03"] > .line').click();
  await expect(titles(page)).toHaveText(['Exam']);
});

test('one invitation in two calendars is two rows, each with its own focus', async ({ page }) => {
  // Google gives it the same id in both.
  await open(page, { events: [...EVENTS, { id: 'dentist', title: 'Dentist too', ...at(TODAY, '15:00', '15:30'), calendar: 'lessons@example.test' }] });
  await expect(titles(page)).toHaveText(['Maths', 'Breakfast', /^Dentist/, /^Dentist/, 'Climbing', 'Essay']);
  await page.locator('#schedule-items .row', { hasText: 'Dentist too' }).click();
  await expect(page.locator('#schedule-items .item.on')).toHaveCount(1);
  await expect(page.locator('#schedule-items .item.on .title')).toHaveText('Dentist too');
  await expect(titles(page)).toHaveCount(6);
});

for (const [name, id] of [['the same line id', 'e2'], ['a new line id', 'e9']]) {
  test(`when the planner has answered, Google is read again too: ${name}`, async ({ page }) => {
    const request = 'schedule/inbox/2026-12-23-115500-schedule.md';
    const files = { [DAY]: FILE, [request]: '---\nsource: text\n---\n\nclimb later\n' };
    const service = await open(page, { files });
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    // The planner moves the block in Google and in the file, and writes down that it did.
    await service.outside('climb', { ...at(TODAY, '21:00', '22:00'), block: `${TODAY}/${id}` });
    files[DAY] = FILE.replace('17:00–18:00 Climbing %%id:e2', `21:00–22:00 Climbing %%id:${id}`).replace('revision: 1', 'revision: 2');
    delete files[request];
    files['schedule/log.md'] = `- 2026-12-23 12:01 · ${TODAY} rev 2: 2026-12-23-115500-schedule "climb later" → moved Climbing\n`;
    await page.clock.runFor(20000);
    await expect(timeOf(page, id)).toHaveText('21:00');
    await expect(titles(page)).toHaveText(['Maths', 'Breakfast', 'Dentist', 'Essay', 'Climbing']);
  });
}

test('a copy at the same time cannot be told from the block: neither has buttons', async ({ page }) => {
  const copy = { id: 'copy', title: 'Climbing', ...at(TODAY, '17:00', '18:00'), block: `${TODAY}/e2` };
  await open(page, { events: [...EVENTS.filter((e) => e.id !== 'climb'), { ...copy, id: 'climb' }, copy] });
  await expect(titles(page)).toHaveText(['Maths', 'Breakfast', 'Dentist', 'Climbing', 'Climbing', 'Essay']);
  await row(page, 'e2').locator('.row').click();
  await expect(row(page, 'e2')).toContainText('This is a copy. Change it in Google Calendar.');
  await expect(row(page, 'e2').locator('button:visible, input:visible, select:visible')).toHaveCount(1); // to close it
});

test('a copy still says that it is done', async ({ page }) => {
  const copy = { id: 'copy', title: 'Breakfast', ...at(TODAY, '09:00', '09:30'), block: `${TODAY}/e1` };
  await open(page, { events: [...EVENTS, { ...copy, id: 'food' }, copy] });
  await row(page, 'e1').locator('.row').click();
  await expect(row(page, 'e1')).toContainText('Counted as done');
  await expect(row(page, 'e1')).toContainText('This is a copy.');
});

test('a calendar that could not be read is named in the open day', async ({ page }) => {
  const service = await pretendService(page, { events: EVENTS, files: { [DAY]: FILE } });
  service.unreadable('lessons@example.test');
  await page.goto('/');
  await expect(page.locator('#day-missing')).toHaveText('Lessons could not be read. Its events are missing here.');
  await expect(titles(page)).toHaveText(['Breakfast', 'Dentist', 'Climbing', 'Essay']);
});

test.describe('a week that is not on the phone', () => {
  const TRIP = { id: 'trip', title: 'Trip', ...at('2027-02-02', '10:00', '12:00') };
  const ray = (page, day) => page.locator(`#week-strip [data-day="${day}"]`);
  const names = (page, day) => page.locator(`.week-day[data-day="${day}"] .names`);
  const missing = (page) => page.locator('#week-missing');
  async function sixWeeksOn(page) {
    for (let i = 0; i < 6; i++) await page.click('#week-next');
    await expect(ray(page, '2027-02-02')).toBeVisible();
  }
  async function claimsNothing(page) {
    for (const d of ['2027-02-01', '2027-02-02', '2027-02-07']) {
      await expect(ray(page, d)).not.toHaveAttribute('aria-label', /planned/);
      await expect(names(page, d)).toHaveText('');
    }
  }

  for (const [why, fail] of [['offline', (s, is) => s.offline(is)], ['the service is down', (s, is) => s.fail(is ? 'service' : null)]]) {
    test(`could not be read (${why}): it says so, and no day looks free`, async ({ page }) => {
      const service = await open(page, { events: [...EVENTS, TRIP] });
      await expect(timeOf(page, 'e2')).toHaveText('18:30');
      await openWeek(page);
      fail(service, true);
      await sixWeeksOn(page);
      await expect(missing(page)).toHaveText('This week could not be read.');
      await expect(missing(page)).toBeVisible();
      await claimsNothing(page);
      await openDay(page, '2027-02-02');
      await expect(page.locator('#day-missing')).toHaveText('Your calendar could not be read.');
      await expect(page.locator('#day-empty')).toBeHidden();
      fail(service, false);
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await expect(missing(page)).toBeHidden();
      await expect(names(page, '2027-02-02')).toHaveText('Trip');
      await expect(ray(page, '2027-02-02')).toHaveAttribute('aria-label', 'Tue 2.2, 1 activity');
      await expect(ray(page, '2027-02-01')).toHaveAttribute('aria-label', 'Mon 1.2, nothing planned');
    });
  }

  test('being read: it says so when that takes long', async ({ page }) => {
    const service = await open(page, { events: [...EVENTS, TRIP] });
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openWeek(page);
    service.delay(600000);
    await sixWeeksOn(page);
    await expect(missing(page)).toHaveText('Reading your calendar…');
    await claimsNothing(page);
    service.delay(0);
    await expect(names(page, '2027-02-02')).toHaveText('Trip');
    await expect(missing(page)).toBeHidden();
  });

  test('a calendar that is missing in it is named', async ({ page }) => {
    const service = await pretendService(page, { events: EVENTS, files: { [DAY]: FILE } });
    service.unreadable('lessons@example.test');
    await page.goto('/');
    await openWeek(page);
    await expect(missing(page)).toHaveText('Lessons could not be read. Its events are missing here.');
  });
});

test('today is not called free when the calendar could not be read', async ({ page }) => {
  const service = await pretendService(page, { events: EVENTS, files: {} });
  service.fail('service');
  await page.goto('/');
  await expect(page.locator('#day-missing')).toHaveText('Your calendar could not be read.');
  await expect(page.locator('#headline')).toHaveText('Today');
  await expect(page.locator('#day-empty')).toBeHidden();
});

test('without that, nothing is said about calendars', async ({ page }) => {
  await open(page);
  await expect(timeOf(page, 'e2')).toHaveText('18:30');
  await expect(page.locator('#day-missing')).toBeHidden();
});

test('a skip taken back after the block has ended asks for nothing', async ({ page }) => {
  // He moved it to the morning in Google; the file still says 17:00.
  const files = { [DAY]: FILE };
  const service = await open(page, { files, events: [{ ...EVENTS[0], ...at(TODAY, '10:00', '11:00') }, ...EVENTS.slice(1)] });
  await openBlock(page, 'Climbing');
  await page.click('#block-skip');
  await page.clock.runFor(61000);
  await expect.poll(() => files[DAY]).toContain('- [-] 17:00–18:00 Climbing');
  await page.click('#block-back');
  await page.clock.runFor(120000);
  await expect.poll(() => files[DAY]).toContain('- [ ] 17:00–18:00 Climbing');
  expect(service.puts.filter((p) => p.path.startsWith('schedule/inbox/'))).toEqual([]);
});
