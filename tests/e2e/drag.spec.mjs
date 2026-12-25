// Holding a block and dragging it, touched as a phone does it. All of it is made up.
import { test, expect } from '@playwright/test';
import { pretendService } from './service.mjs';
import { row, openBlock, openDay, openWeek, moveTo, status } from './ui.mjs';

const TODAY = '2026-12-23';
const at = (day, start, end) => ({ start: `${day}T${start}`, end: `${day}T${end}` });
const DAY = `schedule/2026/12-Dec/${TODAY}.md`;
const FILE = ['---', `date: ${TODAY}`, 'revision: 1', '---',
  '- [ ] 09:00–09:30 Breakfast %%id:e1 routine:meal-prep%%',
  '- [ ] 15:00–15:55 Essay · 2×25 %%id:e3 goal:"Test"%%',
  '- [ ] 17:00–18:30 Climbing %%id:e2 routine:climbing%%', ''].join('\n');
const EVENTS = [
  { id: 'maths', title: 'Maths', ...at(TODAY, '08:00', '08:45'), calendar: 'lessons@example.test' },
  { id: 'food', title: 'Breakfast', ...at(TODAY, '09:00', '09:30'), block: `${TODAY}/e1` },
  { id: 'essay1', title: 'Essay', ...at(TODAY, '15:00', '15:25'), block: `${TODAY}/e3` },
  { id: 'essay2', title: 'Break', ...at(TODAY, '15:25', '15:30'), block: `${TODAY}/e3` },
  { id: 'essay3', title: 'Essay', ...at(TODAY, '15:30', '15:55'), block: `${TODAY}/e3` },
  { id: 'climb', title: 'Climbing', ...at(TODAY, '17:00', '18:30'), block: `${TODAY}/e2` },
  { id: 'film', title: 'Film', ...at(TODAY, '20:00', '21:45') },
];
const more = (...events) => [...EVENTS, ...events];
const clockOf = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const TWENTY = Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, title: `Lesson ${i}`, ...at(TODAY, clockOf(480 + i * 40), clockOf(510 + i * 40)) }));

const huge = (page) => page.locator('#huge');
const subline = (page) => page.locator('#subline');
const ghost = (page) => page.locator('.ghost');
const timeOf = (page, id) => row(page, id).locator('.time');
const requestsIn = (service) => service.puts.filter((p) => p.path.startsWith('schedule/inbox/'));

async function open(page, { events = EVENTS, files = { [DAY]: FILE }, first = 'cal-film', ...rest } = {}) {
  const service = await pretendService(page, { events, files, ...rest });
  await page.goto('/', { waitUntil: 'networkidle' }); // each answer that comes draws the rows again
  await expect(row(page, first)).toBeVisible();
  return service;
}

/** Where it is on the screen, read in one go: a draw puts a new row in its place. */
async function boxOf(target) {
  let box;
  await expect.poll(async () => {
    box = await target.evaluate((n) => { const { x, y, width, height } = n.getBoundingClientRect(); return { x, y, width, height }; });
    return box.width;
  }).toBeGreaterThan(0);
  return box;
}

/** One finger on the glass. The name of a block is touched, because the handle lies over its bone. */
async function finger(page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type, points = []) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  let on = null;
  const f = {
    send,
    async down(target) {
      await target.evaluate((n) => n.scrollIntoViewIfNeeded());
      const box = await boxOf(target);
      on = [box.x + Math.min(20, box.width / 2), box.y + box.height / 2];
      await send('touchStart', [on]);
    },
    async lift(target) { await f.down(target); await expect(ghost(page)).toHaveCount(1); },
    async to(x, y) {
      const from = on;
      for (let i = 1; i <= 6; i++) await send('touchMove', [[from[0] + ((x - from[0]) * i) / 6, from[1] + ((y - from[1]) * i) / 6]]);
      on = [x, y];
    },
    by: (dx, dy) => f.to(on[0] + dx, on[1] + dy),
    up: () => send('touchEnd'),
    get at() { return on; },
  };
  return f;
}
const title = (page, id) => row(page, id).locator('.title');
const HOUR = 48; // px in opened free time

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.install({ time: new Date(`${TODAY}T10:00:00Z`) }); // 12:00 in Tallinn
});

test.describe('in the day', () => {
  test('hold and drag moves a block', async ({ page }) => {
    const service = await open(page);
    const f = await finger(page);
    await f.lift(title(page, 'e2'));
    await expect(huge(page)).toHaveText('17:00');
    await expect(subline(page)).toHaveText('where it is now');
    await f.by(0, HOUR);
    await expect(huge(page)).toHaveText('18:00');
    await expect(page.locator('#headline')).toHaveText('until 19:30');
    await expect(page.locator('#lead')).toHaveText('Climbing');
    await expect(page.locator('#today')).toHaveText('free');
    await expect(subline(page)).toHaveText('was 17:00–18:30');
    expect(service.sent).toEqual([]);
    await f.up();
    await expect(timeOf(page, 'e2')).toHaveText('18:00');
    await expect(ghost(page)).toHaveCount(0);
    await expect(status(page)).toHaveText('Climbing moved to 18:00');
    await expect(page.locator('#today')).toHaveText('Wednesday, 23 December');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ kind: 'move', event: 'climb', by: 'him', mail: false, ...at(TODAY, '18:00', '19:30') });
    await page.clock.runFor(120000);
    expect(service.sent).toHaveLength(1);
    expect(requestsIn(service)).toEqual([]);
    await expect(row(page, 'e2')).not.toHaveClass(/\bon\b/); // letting go is no tap
  });

  test('it stands where he let go of it, and Undo puts it back', async ({ page }) => {
    const service = await open(page, { events: TWENTY, files: {}, first: 'cal-n12' });
    const f = await finger(page);
    await title(page, 'cal-n12').evaluate((n) => n.scrollIntoView({ block: 'center' }));
    await f.lift(title(page, 'cal-n12'));
    await f.by(0, -60);
    const top = (await boxOf(ghost(page))).y;
    await f.up();
    await expect(status(page)).toHaveText(/^Lesson 12 moved to/);
    expect(Math.abs((await boxOf(row(page, 'cal-n12'))).y - top)).toBeLessThan(12);
    await page.click('#undo');
    await expect(timeOf(page, 'cal-n12')).toHaveText('16:00');
    await expect.poll(() => service.sent.length).toBe(2);
  });

  test('the header says what it lies on', async ({ page }) => {
    await open(page);
    const f = await finger(page);
    await f.lift(title(page, 'e2'));
    await f.by(0, 2 * HOUR);
    await expect(huge(page)).toHaveText('19:00');
    await expect(subline(page)).toHaveText('on top of Film');
    await expect(page.locator('#today')).toHaveText('');
    await f.up();
    await expect(timeOf(page, 'e2')).toHaveText('19:00'); // allowed, as in Google Calendar
    await expect(status(page)).toHaveText('Climbing moved to 19:00, on top of Film');
  });

  test('what he holds does not hide the name of the row it lies on', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await open(page);
    const f = await finger(page);
    await f.lift(title(page, 'e2'));
    await f.by(0, 2 * HOUR);
    await expect(subline(page)).toHaveText('on top of Film');
    const name = await boxOf(page.locator('.opened .under .title'));
    const card = await boxOf(ghost(page));
    expect(card.x + card.width + 8).toBeLessThanOrEqual(name.x); // 8 px: its light goes round it
    await expect(ghost(page).locator('.time')).toHaveText('19:00');
  });

  test('letting go where it was sends nothing', async ({ page }) => {
    const service = await open(page);
    const before = await page.locator('#top').innerText();
    const f = await finger(page);
    await f.lift(title(page, 'e2'));
    await f.by(0, HOUR);
    await f.by(0, -HOUR);
    await expect(subline(page)).toHaveText('where it is now');
    await f.up();
    await expect(ghost(page)).toHaveCount(0);
    expect(await page.locator('#top').innerText()).toBe(before);
    await expect(timeOf(page, 'e2')).toHaveText('17:00');
    await expect(status(page)).toBeHidden();
    await page.clock.runFor(5000);
    expect(service.sent).toEqual([]);
  });

  test('a short touch still opens the block', async ({ page }) => {
    const service = await open(page);
    const f = await finger(page);
    await f.down(title(page, 'e2'));
    await f.up();
    await expect(row(page, 'e2')).toHaveClass(/\bon\b/);
    // Then its bone too, which now has a handle over it: a tap closes the block.
    await f.down(row(page, 'e2').locator('.grab'));
    await f.up();
    await expect(row(page, 'e2')).not.toHaveClass(/\bon\b/);
    expect(service.sent).toEqual([]);
  });

  test('moving before the hold scrolls', async ({ page }) => {
    const service = await open(page, { events: TWENTY, files: {}, first: 'cal-n8' });
    const scrolled = () => page.locator('#day-view').evaluate((n) => n.scrollTop);
    await title(page, 'cal-n8').evaluate((n) => n.scrollIntoView({ block: 'center' }));
    const from = await scrolled();
    const f = await finger(page);
    await f.down(title(page, 'cal-n8'));
    await f.by(0, -120);
    await expect.poll(scrolled).toBeGreaterThan(from + 60);
    await page.waitForTimeout(400);
    await expect(ghost(page)).toHaveCount(0);
    await f.up();
    expect(service.sent).toEqual([]);
  });

  test('the bar changes the end', async ({ page }) => {
    const service = await open(page);
    await openBlock(page, 'Climbing');
    const f = await finger(page);
    await f.lift(row(page, 'e2').locator('.stretch'));
    await f.by(0, HOUR / 2);
    await expect(huge(page)).toHaveText('19:00');
    await expect(page.locator('#lead')).toHaveText('Climbing, until');
    await expect(page.locator('#headline')).toHaveText('2 h');
    await f.up();
    await expect(status(page)).toHaveText('Climbing ends at 19:00 now');
    await expect(row(page, 'e2')).toContainText('17:00–19:00');
    await expect(row(page, 'e2')).toHaveClass(/\bon\b/);
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject(at(TODAY, '17:00', '19:00'));
  });

  test('a second finger, or a call coming in, puts it back', async ({ page }) => {
    const service = await open(page);
    const f = await finger(page);
    for (const end of [() => f.send('touchStart', [f.at, [60, 300]]), () => f.send('touchCancel')]) {
      await f.lift(title(page, 'e2'));
      await f.by(0, HOUR);
      await expect(huge(page)).toHaveText('18:00');
      await end();
      await expect(ghost(page)).toHaveCount(0);
      await expect(timeOf(page, 'e2')).toHaveText('17:00');
      await expect(page.locator('#today')).toHaveText('Wednesday, 23 December');
      await f.send('touchCancel').catch(() => {}); // the fingers that are still there
    }
    expect(service.sent).toEqual([]);
  });

  test('arrow keys move a quarter hour, Enter saves, Escape puts it back', async ({ page }) => {
    const service = await open(page);
    await openBlock(page, 'Climbing');
    const start = page.getByRole('slider', { name: 'Start time' });
    const end = page.getByRole('slider', { name: 'End time' });
    await start.press('ArrowDown');
    await start.press('ArrowDown');
    await expect(huge(page)).toHaveText('17:30');
    await expect(start).toHaveAttribute('aria-valuetext', '17:30');
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowDown');
    await expect(start).toHaveAttribute('aria-valuetext', '19:00, on top of Film');
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowUp');
    await expect(start).toHaveAttribute('aria-valuetext', '17:30');
    await start.press('Escape');
    await expect(row(page, 'e2')).toHaveClass(/\bon\b/); // Escape was for the time, not for the block
    await expect(page.locator('#today')).toHaveText('Wednesday, 23 December');
    await expect(row(page, 'e2')).toContainText('17:00–18:30');
    expect(service.sent).toEqual([]);

    await start.press('ArrowUp');
    await start.press('Enter');
    await expect(row(page, 'e2')).toContainText('16:45–18:15');
    await expect(start).toBeFocused();
    await end.press('ArrowDown');
    await end.press('Enter');
    await expect(row(page, 'e2')).toContainText('16:45–18:30');
    await expect.poll(() => service.sent.length).toBe(2);
    expect(service.sent.map(({ start: s, end: e }) => [s.slice(11), e.slice(11)])).toEqual([['16:45', '18:15'], ['16:45', '18:30']]);
    await expect.poll(() => service.events.get('climb').start).toBe(`${TODAY}T16:45`);
  });

  test('leaving the arrow keys without Enter says that nothing was moved', async ({ page }) => {
    const service = await open(page);
    await openBlock(page, 'Climbing');
    const start = page.getByRole('slider', { name: 'Start time' });
    await start.focus();
    await page.keyboard.press('Tab'); // nothing was changed: nothing is said
    await start.focus();
    await expect(status(page)).toHaveText('');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Tab');
    await expect(status(page)).toHaveText('Not moved. Press Enter to save.');
    await expect(timeOf(page, 'e2')).toHaveText('17:00');
    expect(service.sent).toEqual([]);
  });

  test('near the edge the list goes on, and the last of 20 blocks can go above the first', async ({ page }) => {
    const service = await open(page, { events: TWENTY, files: {}, first: 'cal-n0' });
    const f = await finger(page);
    await f.lift(title(page, 'cal-n19'));
    const roll = await page.locator('#day-view').boundingBox();
    await f.to(f.at[0], roll.y + 12);
    await expect(huge(page)).toHaveText('07:00', { timeout: 15000 });
    await f.up();
    await expect(page.locator('#schedule-items li[data-id] .title').first()).toHaveText('Lesson 19');
    await expect(timeOf(page, 'cal-n19')).toHaveText('07:00');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ event: 'n19', ...at(TODAY, '07:00', '07:30') });
  });

  test('what cannot be moved cannot be lifted', async ({ page }) => {
    const copy = { id: 'copy', title: 'Climbing', ...at(TODAY, '17:00', '18:30'), block: `${TODAY}/e2` };
    const files = { [DAY]: `${FILE}- [-] 13:00–13:30 Laundry %%id:e5%%\n` };
    await open(page, { events: more(copy, { id: 'trip', title: 'Trip', start: TODAY, end: '2026-12-24' }), files });
    const f = await finger(page);
    // Not his, already over, skipped, one that stands there twice, and a whole day, which has no time.
    for (const id of ['cal-maths', 'e1', 'e5', 'e2', 'cal-trip']) {
      await f.down(title(page, id));
      await page.waitForTimeout(400);
      await expect(ghost(page), id).toHaveCount(0);
      await f.send('touchCancel');
    }
    await f.lift(title(page, 'cal-film')); // the finger was not the reason
    await f.send('touchCancel');
  });

  test('signed out nothing can be lifted', async ({ page }) => {
    await open(page, { signedIn: false, first: 'e2' });
    const f = await finger(page);
    await f.down(title(page, 'e2'));
    await page.waitForTimeout(400);
    await expect(ghost(page)).toHaveCount(0);
    await f.up();
  });

  test('a redraw while he holds it does not drop it', async ({ page }) => {
    const service = await open(page);
    await expect(page.locator('#schedule-items .now').first()).toContainText('12:00');
    const f = await finger(page);
    await f.lift(title(page, 'e2'));
    await f.by(0, HOUR);
    await page.clock.runFor(61000); // the time on the screen would be drawn
    await service.outside('film', at(TODAY, '21:00', '22:00'));
    await expect(huge(page)).toHaveText('18:00');
    await f.by(0, HOUR / 4);
    await expect(huge(page)).toHaveText('18:15');
    await f.up();
    await expect(timeOf(page, 'e2')).toHaveText('18:15');
    await expect(page.locator('#schedule-items .now').first()).toContainText('12:01'); // drawn once he let go
    await expect.poll(() => service.sent.length).toBe(1);
  });

  test('a redraw as he takes hold of it does not stop him', async ({ page }) => {
    const service = await open(page);
    const f = await finger(page);
    service.delay(600000);
    await f.lift(title(page, 'e2'));
    await f.by(0, HOUR);
    await f.up();
    await expect(timeOf(page, 'e2')).toHaveText('18:00');
    await expect.poll(() => service.sent.length).toBe(1);
    // At once again: the answer to the first one comes before the block is lifted.
    await f.down(title(page, 'e2'));
    service.delay(0);
    await expect(ghost(page)).toHaveCount(1);
    await f.by(0, HOUR / 2);
    await expect(huge(page)).toHaveText('18:30');
    await page.waitForLoadState('networkidle');
    await f.up();
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await expect.poll(() => service.sent.length).toBe(2);
    await expect.poll(() => service.events.get('climb').start).toBe(`${TODAY}T18:30`);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
  });

  test('the day read while his finger is on a block does not scroll away under it', async ({ page }) => {
    await pretendService(page, { events: TWENTY, files: { [DAY]: FILE } });
    let answer;
    const slow = new Promise((resolve) => { answer = resolve; });
    await page.route(`https://api.github.com/**/${TODAY}.md*`, async (route) => { await slow; await route.fallback(); });
    await page.goto('/');
    await expect(title(page, 'cal-n1')).toBeVisible(); // from Google, before the file is here
    const f = await finger(page);
    await f.down(title(page, 'cal-n1'));
    const answered = page.waitForResponse(new RegExp(`${TODAY}.md`));
    answer();
    await answered;
    await expect(ghost(page)).toHaveCount(1);
    await expect(huge(page)).toHaveText('08:40');
    await f.send('touchCancel');
  });

  test('a planned block can be put at an earlier time today, as he really did it', async ({ page }) => {
    const service = await open(page);
    const f = await finger(page);
    await f.lift(title(page, 'e3'));
    await f.by(0, -HOUR * 3.5);
    await f.up();
    await expect(status(page)).toHaveText('Essay moved to 11:30');
    await expect.poll(() => service.sent.length).toBe(1);
  });

  test('a refused move goes back and says why', async ({ page }) => {
    const service = await open(page);
    const f = await finger(page);
    service.fail('refused');
    await f.lift(title(page, 'cal-film'));
    await f.by(0, -HOUR / 2);
    await f.up();
    await expect(status(page)).toHaveText('Film is not yours to change.');
    await expect(timeOf(page, 'cal-film')).toHaveText('20:00');
  });

  test('a Pomodoro block moves whole and has no bar', async ({ page }) => {
    const service = await open(page);
    await openBlock(page, 'Essay');
    await expect(row(page, 'e3').locator('.grab')).toHaveCount(1);
    await expect(row(page, 'e3').locator('.stretch')).toHaveCount(0);
    const f = await finger(page);
    await f.lift(title(page, 'e3'));
    await f.by(0, -HOUR);
    await expect(huge(page)).toHaveText('14:00');
    await f.up();
    await expect(row(page, 'e3')).toContainText('14:00–14:55');
    await expect.poll(() => service.events.get('essay3').start).toBe(`${TODAY}T14:30`);
  });

  test('one that goes on past midnight keeps its length', async ({ page }) => {
    const party = { id: 'party', title: 'Party', start: `${TODAY}T22:30`, end: '2026-12-24T02:00' };
    const service = await open(page, { events: more(party) });
    const f = await finger(page);
    await f.lift(title(page, 'cal-party'));
    await f.by(0, -HOUR / 4);
    await f.up();
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ start: `${TODAY}T22:15`, end: '2026-12-24T01:45' });
  });

  test('a repeating event stands there while he is asked', async ({ page }) => {
    const service = await open(page, { events: more({ id: 'choir_20261223', title: 'Choir', ...at(TODAY, '13:00', '14:00'), repeats: true }) });
    const f = await finger(page);
    const choir = 'cal-choir_20261223';
    await f.lift(title(page, choir));
    await f.by(0, HOUR / 2);
    await f.up();
    await expect(page.locator('#choices button')).toHaveText(['Only this one', 'All', 'Cancel']);
    await expect(timeOf(page, choir)).toHaveText('13:30');
    expect(service.sent).toEqual([]);
    await page.click('#choices button:has-text("Only this one")');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ scope: 'one', ...at(TODAY, '13:30', '14:30') });
  });

  test('the switch for the guests counts for a drag too', async ({ page }) => {
    const service = await open(page, { events: more({ id: 'dinner', title: 'Dinner', ...at(TODAY, '13:00', '14:00'), guests: 2 }) });
    await openBlock(page, 'Dinner');
    await page.getByLabel('Email the guests').check();
    const f = await finger(page);
    await f.lift(title(page, 'cal-dinner'));
    await f.by(0, HOUR / 4);
    await f.up();
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ mail: true, ...at(TODAY, '13:15', '14:15') });
    await expect(page.getByLabel('Email the guests')).not.toBeChecked();
  });

  test('a mouse drags too', async ({ page }) => {
    const service = await open(page);
    const box = await boxOf(title(page, 'e2'));
    const [x, y] = [box.x + 20, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await expect(ghost(page)).toHaveCount(1);
    await page.mouse.move(x, y + HOUR, { steps: 4 });
    await expect(huge(page)).toHaveText('18:00');
    await page.mouse.up();
    await expect(timeOf(page, 'e2')).toHaveText('18:00');
    await expect.poll(() => service.sent.length).toBe(1);
  });

  test('the phone’s Back while he holds a block closes what was open, and nothing hangs', async ({ page }) => {
    const service = await open(page);
    await openBlock(page, 'Climbing');
    const f = await finger(page);
    await f.lift(title(page, 'e2'));
    await f.by(0, HOUR);
    await page.goBack();
    await expect(ghost(page)).toHaveCount(0);
    await expect(row(page, 'e2')).not.toHaveClass(/\bon\b/);
    await expect(timeOf(page, 'e2')).toHaveText('17:00');
    await expect(page.locator('#today')).toHaveText('Wednesday, 23 December');
    await f.up();
    expect(service.sent).toEqual([]);
  });
});

test.describe('in the week', () => {
  const strip = (page, day) => page.locator(`#week-strip [data-day="${day}"]`);
  const line = (page, day) => page.locator(`.week-day[data-day="${day}"] > .line`);
  const TRIP = { id: 'trip', title: 'Trip', start: TODAY, end: '2026-12-25' };
  async function inWeek(page, options) {
    const service = await open(page, options);
    await openDay(page, options?.day ?? TODAY);
    await page.waitForLoadState('networkidle');
    return service;
  }
  /** To the middle of it, below the edge where the list goes on. */
  async function over(f, target) {
    const box = await boxOf(target);
    await f.to(box.x + box.width / 2, box.y + box.height / 2);
  }

  test('a block dropped on a strip goes to that day and keeps its time', async ({ page }) => {
    const service = await inWeek(page);
    const f = await finger(page);
    await f.lift(title(page, 'cal-film'));
    await expect(huge(page)).toHaveText('23');
    await expect(page.locator('#headline')).toHaveText('Film');
    await over(f, strip(page, '2026-12-26'));
    await expect(huge(page)).toHaveText('26');
    await expect(page.locator('#headline')).toHaveText('Sat, Film');
    await expect(subline(page)).toHaveText('20:00–21:45, was Wed 23.12');
    await expect(strip(page, '2026-12-26')).toHaveClass(/\bover\b/);
    expect(service.sent).toEqual([]);
    await f.up();
    await expect(status(page)).toHaveText('Film moved to Sat 26.12 20:00');
    await expect(page.locator('#headline')).toHaveText('This week');
    await expect(row(page, 'cal-film')).toHaveCount(0);
    await expect(line(page, '2026-12-26')).toContainText('Film');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ kind: 'move', event: 'film', ...at('2026-12-26', '20:00', '21:45') });
    await expect(page.locator(`.week-day[data-day="${TODAY}"] #day`)).toBeVisible(); // he stays where he was
    await openDay(page, '2026-12-26');
    await expect(timeOf(page, 'cal-film')).toHaveText('20:00');
  });

  test('dropped on another day it says what it lies on there', async ({ page }) => {
    await inWeek(page, { events: [...EVENTS, { id: 'party', title: 'Party', ...at('2026-12-26', '21:00', '23:00') }] });
    const f = await finger(page);
    await f.lift(title(page, 'cal-film'));
    await over(f, strip(page, '2026-12-26'));
    await f.up();
    await expect(status(page)).toHaveText('Film moved to Sat 26.12 20:00, on top of Party');
  });

  test('what he holds stays on the screen over the first and the last day', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await inWeek(page);
    const f = await finger(page);
    await f.lift(title(page, 'cal-film'));
    await over(f, strip(page, '2026-12-27'));
    await expect(huge(page)).toHaveText('27');
    let card = await boxOf(ghost(page));
    expect(card.x + card.width).toBeLessThanOrEqual(360);
    await over(f, strip(page, '2026-12-21'));
    await expect(huge(page)).toHaveText('21');
    card = await boxOf(ghost(page));
    expect(card.x).toBeGreaterThanOrEqual(0);
    await f.send('touchCancel');
  });

  test('on a day’s line too, and a planned block leaves the day', async ({ page }) => {
    const service = await inWeek(page, { events: EVENTS.filter((e) => e.id === 'climb'), first: 'e2', files: { [DAY]: FILE.replace(/.*(Breakfast|Essay).*\n/g, '') } });
    await openBlock(page, 'Climbing');
    const f = await finger(page);
    await page.locator('#week-view').evaluate((n) => { n.scrollTop = 0; }); // or the line is under the strips
    await f.lift(title(page, 'e2'));
    await over(f, line(page, '2026-12-22'));
    await expect(huge(page)).toHaveText('22');
    await expect(subline(page)).toHaveText('That day has passed.');
    // The next day is further down: near the edge the list goes on.
    const roll = await boxOf(page.locator('#week-view'));
    await f.to(roll.x + roll.width / 2, roll.y + roll.height - 10);
    await expect.poll(async () => { const b = await boxOf(line(page, '2026-12-24')); return b.y + b.height; }).toBeLessThan(roll.y + roll.height - 40);
    await f.by(0, -100); // away from the edge the list stands still
    await over(f, line(page, '2026-12-24'));
    await expect(huge(page)).toHaveText('24');
    await expect(line(page, '2026-12-24')).toHaveClass(/\bover\b/);
    await expect(line(page, '2026-12-22')).not.toHaveClass(/\bover\b/);
    await f.up();
    await expect(status(page)).toHaveText('Climbing moved to tomorrow 17:00');
    await expect(page.locator('#schedule-items li[data-id="e2"]')).toHaveCount(0);
    await expect(page.locator('.item.on')).toHaveCount(0);
    await expect(line(page, '2026-12-24')).toContainText('Climbing');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ event: 'climb', ...at('2026-12-24', '17:00', '18:30') });
    expect(requestsIn(service)).toEqual([]);
  });

  test('letting go beside the days puts it back', async ({ page }) => {
    const service = await inWeek(page);
    const f = await finger(page);
    await f.lift(title(page, 'cal-film'));
    await over(f, strip(page, '2026-12-26'));
    await over(f, page.locator('#headline'));
    await expect(subline(page)).toHaveText('Take it to another day');
    await f.up();
    await expect(ghost(page)).toHaveCount(0);
    await expect(page.locator('#headline')).toHaveText('This week');
    await expect(timeOf(page, 'cal-film')).toHaveText('20:00');
    await expect(status(page)).toBeHidden();
    expect(service.sent).toEqual([]);
  });

  test('a whole-day event goes to another day', async ({ page }) => {
    const service = await inWeek(page, { events: more(TRIP) });
    const f = await finger(page);
    await f.lift(title(page, 'cal-trip'));
    await over(f, strip(page, '2026-12-25'));
    await expect(subline(page)).toHaveText('all day, was Wed 23.12');
    await f.up();
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ start: '2026-12-25', end: '2026-12-27' });
  });

  test('one that goes on past midnight keeps its length, from its second day too', async ({ page }) => {
    const party = { id: 'party', title: 'Party', start: '2026-12-22T22:30', end: `${TODAY}T02:00` };
    const service = await inWeek(page, { events: more(party) });
    const f = await finger(page);
    await f.lift(title(page, 'cal-party'));
    await over(f, strip(page, '2026-12-25'));
    await f.up();
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ start: '2026-12-24T22:30', end: '2026-12-25T02:00' });
  });

  test('a repeating event goes there at once, only this one', async ({ page }) => {
    const service = await inWeek(page, { events: more({ id: 'choir_20261223', title: 'Choir', ...at(TODAY, '13:00', '14:00'), repeats: true }) });
    const f = await finger(page);
    await f.lift(title(page, 'cal-choir_20261223'));
    await over(f, strip(page, '2026-12-27'));
    await f.up();
    await expect(line(page, '2026-12-27')).toContainText('Choir');
    await expect(page.locator('#choices button')).toHaveCount(0);
    await expect(page.locator('#status')).toHaveText('Choir moved to Sun 27.12, only this one');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ scope: 'one', ...at('2026-12-27', '13:00', '14:00') });
  });

  test('a day before today takes nothing planned, but it takes his own event', async ({ page }) => {
    const service = await inWeek(page);
    const f = await finger(page);
    await f.lift(title(page, 'e2'));
    await over(f, strip(page, '2026-12-21'));
    await expect(huge(page)).toHaveText('21');
    await expect(subline(page)).toHaveText('That day has passed.');
    await expect(strip(page, '2026-12-21')).not.toHaveClass(/\bover\b/);
    await f.up();
    await expect(status(page)).toHaveText('That day has passed.');
    await expect(timeOf(page, 'e2')).toHaveText('17:00');
    expect(service.sent).toEqual([]);
    await f.lift(title(page, 'cal-film'));
    await over(f, strip(page, '2026-12-21'));
    await f.up();
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject(at('2026-12-21', '20:00', '21:45'));
  });

  test('a swipe over the bone of the block in focus scrolls, and a hold lifts it', async ({ page }) => {
    const service = await inWeek(page, { events: TWENTY, files: {}, first: 'cal-n0' });
    await openBlock(page, 'Lesson 9');
    const scrolled = () => page.locator('#week-view').evaluate((n) => n.scrollTop);
    const from = await scrolled();
    const f = await finger(page);
    const bone = row(page, 'cal-n9').locator('.grab');
    await f.down(bone);
    await f.by(0, -40);
    await expect(ghost(page)).toHaveCount(0);
    await f.by(0, -160);
    await expect(ghost(page)).toHaveCount(0);
    await expect.poll(scrolled).toBeGreaterThan(from + 60);
    await f.up();
    await page.waitForTimeout(400);
    expect(service.sent).toEqual([]);
    await f.lift(bone);
    await over(f, strip(page, '2026-12-26'));
    await f.up();
    await expect(status(page)).toHaveText('Lesson 9 moved to Sat 26.12 14:00');
  });

  test('a planned block does not come to a time of today that has passed', async ({ page }) => {
    const NEXT = '2026-12-24';
    const files = { [DAY]: FILE, [`schedule/2026/12-Dec/${NEXT}.md`]: `---\ndate: ${NEXT}\nrevision: 1\n---\n- [ ] 10:00–11:00 Reading %%id:e1%%\n` };
    const read = { id: 'read', title: 'Reading', ...at(NEXT, '10:00', '11:00'), block: `${NEXT}/e1` };
    const service = await inWeek(page, { events: more(read), files, day: NEXT });
    const PASSED = 'That time has passed. Choose a later one.';
    const f = await finger(page);
    await f.lift(title(page, 'e1'));
    await over(f, strip(page, TODAY));
    await expect(huge(page)).toHaveText('23');
    await expect(subline(page)).toHaveText(PASSED);
    await expect(strip(page, TODAY)).not.toHaveClass(/\bover\b/);
    await f.up();
    await expect(status(page)).toHaveText(PASSED);
    await expect(timeOf(page, 'e1')).toHaveText('10:00');
    await openBlock(page, 'Reading');
    await moveTo(page, TODAY, '11:00');
    await expect(page.locator('#move-error')).toHaveText(PASSED);
    expect(service.sent).toEqual([]);
    await page.fill('#move-start', '18:45');
    await page.click('#move-send');
    await expect(status(page)).toHaveText('Reading moved to today 18:45');
  });

  // Its entries are kept by day: on another day the block would stand there without them.
  const GYM_NOTE = ['---', 'type: routine-day', 'routine: gym', '---', '', '## Exercises',
    '| Exercise | Sets × reps | Last weight | Last reps | Last done |', '|---|---|---|---|---|',
    '| Squat | 1 × 8 | 60 kg | 8 | 2026-11-20 |', '', '## Changes', '', '## Log', ''].join('\n');
  const FINISH = 'Finish or clear the session first.';
  const SESSIONS = {
    gym: {
      title: 'Gym – Legs', tag: 'routine:gym split:Legs',
      begin: (page) => page.getByRole('button', { name: 'Set 1 done' }).click(),
      empty: (page) => page.getByRole('button', { name: 'Set 1 done' }).click(),
      has: (page) => expect(page.getByRole('button', { name: 'Set 1 done' })).toHaveAttribute('aria-pressed', 'true'),
    },
    cardio: {
      title: 'Easy run', tag: 'routine:running-cardio',
      begin: (page) => page.fill('#cardio-km', '5'), empty: (page) => page.fill('#cardio-km', ''),
      has: (page) => expect(page.locator('#cardio-km')).toHaveValue('5'),
    },
  };
  for (const [name, { title: called, tag, begin, empty, has }] of Object.entries(SESSIONS)) {
    test(`a ${name} session begun keeps its block in the day, until it is cleared`, async ({ page }) => {
      const files = { [DAY]: `---\ndate: ${TODAY}\nrevision: 1\n---\n- [ ] 17:00–18:00 ${called} %%id:e2 ${tag}%%\n`, 'routines/gym/Legs.md': GYM_NOTE };
      const service = await open(page, { events: [{ id: 'train', title: called, ...at(TODAY, '17:00', '18:00'), block: `${TODAY}/e2` }], files, first: 'e2' });
      const back = async () => { await page.click('#nav-out'); await expect(page.locator('#block-page')).toBeHidden(); };
      await openBlock(page, called);
      await begin(page);
      await page.click('#quick-tomorrow');
      await expect(status(page)).toHaveText(FINISH);
      await moveTo(page, '2026-12-26', '17:00');
      await expect(page.locator('#move-error')).toHaveText(FINISH);
      await back();
      const f = await finger(page);
      await openDay(page, TODAY);
      await f.lift(title(page, 'e2'));
      await over(f, strip(page, '2026-12-26'));
      await expect(subline(page)).toHaveText(FINISH);
      await f.up();
      await expect(status(page)).toHaveText(FINISH);
      expect(service.sent).toEqual([]);

      // Within the day it moves, and what he wrote stays.
      await page.click('#nav-out');
      await expect(page.locator('#day-view')).toBeVisible();
      await f.lift(title(page, 'e2'));
      await f.by(0, HOUR);
      await f.up();
      await expect(timeOf(page, 'e2')).toHaveText('18:00');
      await expect.poll(() => service.sent.length).toBe(1);
      await openBlock(page, called);
      await has(page);

      await empty(page);
      await page.click('#quick-tomorrow');
      await expect.poll(() => service.sent.length).toBe(2);
      expect(service.sent[1]).toMatchObject(at('2026-12-24', '18:00', '19:00'));
    });
  }

  test('an hour that the clock skips is refused', async ({ page }) => {
    await page.clock.setSystemTime(new Date('2027-03-27T10:00:00Z'));
    const service = await inWeek(page, { events: [{ id: 'bus', title: 'Night bus', ...at('2027-03-27', '03:00', '03:30') }], files: {}, first: 'cal-bus', day: '2027-03-27' });
    const f = await finger(page);
    await f.lift(title(page, 'cal-bus'));
    await over(f, strip(page, '2027-03-28'));
    await f.up();
    await expect(status(page)).toHaveText('The clock skips that hour in that night.');
    await expect(timeOf(page, 'cal-bus')).toHaveText('03:00');
    expect(service.sent).toEqual([]);
  });

  test('the strips stay on the screen while the list goes on, and hide nothing he opens', async ({ page }) => {
    const service = await inWeek(page, { events: TWENTY, files: {}, first: 'cal-n0' });
    const f = await finger(page);
    await title(page, 'cal-n19').evaluate((n) => n.scrollIntoView({ block: 'center' }));
    await expect(strip(page, '2026-12-26')).toBeInViewport({ ratio: 0.99 });
    await f.lift(title(page, 'cal-n19'));
    await over(f, strip(page, '2026-12-26'));
    await f.up();
    await expect.poll(() => service.sent.length).toBe(1);
    // By the keyboard, up the list: each block that gets the focus is below the strips.
    const bottom = async () => { const b = await boxOf(page.locator('#week-strip')); return b.y + b.height; };
    await openBlock(page, 'Lesson 12');
    for (const n of [11, 10, 9]) {
      await row(page, `cal-n${n}`).locator('.row').evaluate((b) => { b.focus({ preventScroll: true }); b.click(); });
      await expect(row(page, `cal-n${n}`)).toHaveClass(/\bon\b/);
      expect((await boxOf(row(page, `cal-n${n}`))).y).toBeGreaterThanOrEqual(await bottom() - 1);
    }
  });

  test('the week reads its events once, not per day', async ({ page }) => {
    await page.route('**/calendar-store.mjs', async (route) => {
      const response = await route.fetch();
      const text = await response.text();
      const counted = text.replace('events(from, to) {', 'events(from, to) { window.reads = (window.reads ?? 0) + 1;');
      expect(counted).not.toBe(text);
      await route.fulfill({ response, body: counted });
    });
    await inWeek(page);
    const reads = await page.evaluate(() => { window.reads = 0; document.querySelector('#week-strip [data-day="2026-12-25"]').click(); return window.reads; });
    expect(reads).toBe(3); // this month and the ones beside it, for a draw of seven days
  });

  test('signed out nothing can be taken to another day', async ({ page }) => {
    await open(page, { signedIn: false, first: 'e2' });
    await openWeek(page);
    await openDay(page, TODAY);
    const f = await finger(page);
    await f.down(title(page, 'e2'));
    await page.waitForTimeout(400);
    await expect(ghost(page)).toHaveCount(0);
    await f.up();
  });
});

test.describe('abroad', () => {
  test.use({ timezoneId: 'America/New_York' });
  test('on a phone in New York it is still Tallinn’s time', async ({ page }) => {
    const service = await open(page);
    const f = await finger(page);
    await f.lift(title(page, 'e2'));
    await f.by(0, HOUR);
    await expect(huge(page)).toHaveText('18:00');
    await f.up();
    await expect(timeOf(page, 'e2')).toHaveText('18:00');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject(at(TODAY, '18:00', '19:30'));
  });
});
