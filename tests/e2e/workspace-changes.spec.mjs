// Changing his real calendar with the buttons under a block.
import { test, expect } from '@playwright/test';
import { pretendService } from './service.mjs';
import { row, openBlock, openWeek, openDay, openMonth, moveTo, signIn, status } from './ui.mjs';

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


test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.install({ time: new Date(`${TODAY}T10:00:00Z`) }); // 12:00 in Tallinn
});

// ---------- changing it ----------

const requestsIn = (service) => service.puts.filter((p) => p.path.startsWith('schedule/inbox/'));
const strip = (page) => page.locator('#strip');
const more = (...events) => [...EVENTS, ...events];
const CHOIR = { id: 'choir_20261223', title: 'Choir', ...at(TODAY, '13:00', '14:00'), repeats: true };
const DINNER = { id: 'dinner', title: 'Dinner', ...at(TODAY, '16:00', '17:00'), guests: 2 };

async function quickMove(page, title, time) {
  await openBlock(page, title);
  await page.selectOption('#quick-time', time);
  await page.click('#quick-move');
}
/** Opens a block and chooses its time. A block that is opened reads the days it can go to: that is over then. */
async function chooseTime(page, service, title, time) {
  await openBlock(page, title);
  await expect.poll(() => service.asked.some((a) => a.path === 'read' && a.body.from === '2027-01-01')).toBe(true);
  await page.selectOption('#quick-time', time);
}
const online = (page) => page.evaluate(() => window.dispatchEvent(new Event('online')));

test.describe('buttons', () => {
  test('Move sends one change and no request', async ({ page }) => {
    const files = { [DAY]: FILE };
    const service = await open(page, { files });
    await quickMove(page, 'Climbing', '16:00');
    await expect(timeOf(page, 'e2')).toHaveText('16:00');
    await expect(status(page)).toHaveText('Climbing moved to 16:00');
    await expect.poll(() => files[DAY]).toContain('16:00–17:00 Climbing');
    await page.clock.runFor(120000);
    expect(service.sent).toHaveLength(1);
    expect(service.sent[0]).toMatchObject({ kind: 'move', event: 'climb', by: 'him', mail: false, ...at(TODAY, '16:00', '17:00') });
    expect(requestsIn(service)).toEqual([]);
  });

  test('Tomorrow keeps the time', async ({ page }) => {
    const service = await open(page, { files: { [DAY]: FILE, [NEXT]: fileOf('2026-12-24', []) } });
    await openBlock(page, 'Climbing');
    await page.click('#quick-tomorrow');
    await expect(status(page)).toHaveText('Climbing moved to tomorrow 18:30');
    await expect(titles(page)).toHaveText(['Maths', 'Breakfast', 'Dentist', 'Essay']);
    await expect(page.locator('.item.on')).toHaveCount(0);
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject(at('2026-12-24', '18:30', '19:30'));
    await openDay(page, '2026-12-24');
    await expect(titles(page)).toHaveText(['Climbing']);
  });

  test('the form changes the end', async ({ page }) => {
    const service = await open(page);
    await openBlock(page, 'Climbing');
    await page.selectOption('#quick-time', 'other');
    await expect(page.locator('#move-end')).toHaveValue('19:30');
    await page.fill('#move-start', '17:00');
    await expect(page.locator('#move-end')).toHaveValue('18:00'); // as long as before, until he says otherwise
    await page.fill('#move-end', '16:00');
    await page.click('#move-send');
    await expect(page.locator('#move-error')).toHaveText('It ends before it starts.');
    expect(service.sent).toEqual([]);
    await page.fill('#move-end', '19:00');
    await page.click('#move-send');
    await expect(status(page)).toHaveText('Climbing moved to 17:00–19:00');
    await expect(row(page, 'e2')).toContainText('17:00–19:00');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject(at(TODAY, '17:00', '19:00'));
  });

  test('another day in the form keeps the time of the block', async ({ page }) => {
    const service = await open(page);
    await openBlock(page, 'Dentist');
    await moveTo(page, '2026-12-28');
    await expect(status(page)).toHaveText('Dentist moved to Mon 28.12 15:00');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject(at('2026-12-28', '15:00', '15:30'));
  });

  test('a whole day moves to another day, without a time', async ({ page }) => {
    const service = await open(page, { events: more({ id: 'trip', title: 'Trip', start: TODAY, end: '2026-12-25' }) });
    await openBlock(page, 'Trip');
    await page.click('#quick-move');
    await expect(page.locator('#move-start')).toBeHidden();
    await expect(page.locator('#move-end')).toBeHidden();
    await moveTo(page, '2026-12-26');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ start: '2026-12-26', end: '2026-12-28' });
  });

  test('Skip removes a block that is still ahead', async ({ page }) => {
    const files = { [DAY]: FILE };
    const service = await open(page, { files });
    await openBlock(page, 'Climbing');
    await page.click('#block-skip');
    await expect(status(page)).toHaveText('Climbing skipped');
    await expect(row(page, 'e2')).toHaveAttribute('data-state', 'skipped');
    await expect.poll(() => files[DAY]).toContain('- [-] 17:00–18:00 Climbing');
    expect(service.events.has('climb')).toBe(false);
    await page.clock.runFor(120000);
    await expect(row(page, 'e2')).toHaveAttribute('data-state', 'skipped');
    expect(service.sent).toHaveLength(1);
    expect(service.sent[0]).toMatchObject({ kind: 'delete', event: 'climb' });
    expect(requestsIn(service)).toEqual([]);
  });

  test('Skip of an ended block only marks it', async ({ page }) => {
    const files = { [DAY]: FILE };
    const service = await open(page, { files, events: more({ id: 'food', title: 'Breakfast', ...at(TODAY, '09:00', '09:30'), block: `${TODAY}/e1` }) });
    await openBlock(page, 'Breakfast');
    await page.click('#block-skip');
    await expect(row(page, 'e1')).toHaveAttribute('data-state', 'skipped');
    await page.clock.runFor(120000);
    await expect.poll(() => files[DAY]).toContain('- [-] 09:00–09:30 Breakfast');
    expect(service.sent).toEqual([]);
    expect(service.events.has('food')).toBe(true);
    expect(requestsIn(service)).toEqual([]);
  });

  test('a reason for a skip is saved in the day file', async ({ page }) => {
    const files = { [DAY]: FILE };
    const service = await open(page, { files });
    await openBlock(page, 'Climbing');
    await page.click('#block-skip');
    await page.fill('#skip-reason', 'a sore finger');
    await expect.poll(() => service.sent.length).toBe(1);
    await page.clock.runFor(120000);
    await expect.poll(() => files[DAY]).toMatch(/- \[-\] 17:00–18:00 Climbing.*skip:"a sore finger"/);
    await expect(page.locator('#skip-reason')).toHaveValue('a sore finger');
    expect(requestsIn(service)).toEqual([]);
  });

  test('Put it back undoes that skip', async ({ page }) => {
    const files = { [DAY]: FILE };
    const service = await open(page, { files });
    await openBlock(page, 'Climbing');
    await page.click('#block-skip');
    await expect.poll(() => files[DAY]).toContain('- [-] 17:00–18:00 Climbing');
    await expect.poll(() => kept(page)).toBe(0); // answered: else the app rightly sends it again after the reload
    await page.reload();
    await expect(row(page, 'e2')).toHaveAttribute('data-state', 'skipped');
    await openBlock(page, 'Climbing');
    await page.click('#block-back');
    await expect(row(page, 'e2')).toHaveAttribute('data-state', 'open');
    await expect.poll(() => service.sent.length).toBe(2);
    expect(service.sent[1]).toMatchObject({ of: service.sent[0].id });
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await page.clock.runFor(120000);
    expect(files[DAY]).toContain('- [ ] 17:00–18:00 Climbing');
    expect(requestsIn(service)).toEqual([]);
  });

  test('Undo sends the undo of that change', async ({ page }) => {
    const service = await open(page);
    await quickMove(page, 'Climbing', '16:00');
    await expect.poll(() => service.sent.length).toBe(1);
    await page.click('#undo');
    await expect(status(page)).toHaveText('Climbing is back as it was');
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await expect.poll(() => service.sent.length).toBe(2);
    expect(service.sent[1]).toMatchObject({ of: service.sent[0].id });
    await expect.poll(() => service.events.get('climb').start).toBe(`${TODAY}T18:30`);
  });

  test('Remove takes his own event out of Google, and Undo brings it back', async ({ page }) => {
    const service = await open(page);
    await openBlock(page, 'Dentist');
    await expect(page.locator('#block-skip')).toHaveText('Remove');
    await expect(page.locator('#block-did')).toBeHidden();
    await page.click('#block-skip');
    await expect(status(page)).toHaveText('Dentist removed');
    await expect(titles(page)).toHaveText(['Maths', 'Breakfast', 'Climbing', 'Essay']);
    await expect.poll(() => service.events.has('dentist')).toBe(false);
    await page.click('#undo');
    await expect(titles(page)).toHaveText(['Maths', 'Breakfast', 'Dentist', 'Climbing', 'Essay']);
    await expect.poll(() => service.events.has('dentist')).toBe(true);
  });

  test('what is not his to change has no buttons', async ({ page }) => {
    await open(page);
    await row(page, 'cal-maths').locator('.row').click();
    await expect(row(page, 'cal-maths')).toContainText('From your calendar');
    await expect(row(page, 'cal-maths').locator('button:visible, input:visible, select:visible')).toHaveCount(1);
  });

  test('a day ahead can be changed too', async ({ page }) => {
    const files = { [DAY]: FILE, [NEXT]: fileOf('2026-12-24', ['- [ ] 10:00–11:00 Run %%id:e1 routine:cardio%%', '- [ ] 12:00–13:00 Reading %%id:e2%%']) };
    const service = await open(page, { files, events: more({ id: 'read', title: 'Reading', ...at('2026-12-24', '12:00', '13:00'), block: '2026-12-24/e2' }) });
    await openDay(page, '2026-12-24');
    await openBlock(page, 'Reading');
    await expect(page.locator('#quick-tomorrow')).toBeHidden(); // it is there already
    await expect(page.locator('#block-did')).toBeHidden();
    await page.selectOption('#quick-time', '14:00');
    await page.click('#quick-move');
    await expect(row(page, 'e2').locator('.time')).toHaveText('14:00');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject(at('2026-12-24', '14:00', '15:00'));
  });

  test('a Pomodoro block has no end field', async ({ page }) => {
    const service = await open(page);
    await openBlock(page, 'Essay');
    await page.selectOption('#quick-time', 'other');
    await expect(page.locator('#move-start')).toBeVisible();
    await expect(page.locator('#move-end')).toBeHidden();
    await page.fill('#move-start', '21:00');
    await page.click('#move-send');
    await expect(row(page, 'e3')).toContainText('21:00–21:55');
    await expect.poll(() => service.events.get('essay3').start).toBe(`${TODAY}T21:30`);
  });

  test('a block without an event still sends a request', async ({ page }) => {
    const files = { [DAY]: fileOf(TODAY, ['- [ ] 16:00–16:30 Walk %%id:e4%%']) };
    const service = await open(page, { files });
    await openBlock(page, 'Walk');
    await expect(page.locator('#move-end')).toBeHidden();
    await page.click('#block-skip');
    await page.clock.runFor(61000);
    await expect.poll(() => requestsIn(service).length).toBe(1);
    expect(requestsIn(service)[0].text).toContain('Walk');
    expect(service.sent).toEqual([]);
  });

  test('a change in Google takes the place of a request that waits', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    // Asked of the routine before he signed in.
    await page.evaluate((day) => {
      localStorage.setItem(`ingesture.moves.${day}`, JSON.stringify({ e2: { start: '21:00', end: '22:00', rev: 1 } }));
      localStorage.setItem('ingesture.changes', JSON.stringify({ day, at: Date.now(), items: { [`move ${day} e2`]: { type: 'move', title: 'Climbing', start: '17:00', to: '21:00' } } }));
    }, TODAY);
    await quickMove(page, 'Climbing', '16:00');
    await expect(timeOf(page, 'e2')).toHaveText('16:00');
    // Out first: two minutes on the clock would end the time that an answer may take.
    await expect.poll(() => service.sent.length).toBe(1);
    await page.clock.runFor(120000);
    await expect(timeOf(page, 'e2')).toHaveText('16:00');
    expect(service.sent).toHaveLength(1);
    expect(requestsIn(service)).toEqual([]);
  });
});

test.describe('a skipped block and its copies', () => {
  const LINE = '17:00–18:00 Climbing';
  const climb = (id, day, more) => ({ id, title: 'Climbing', ...at(day, '17:00', '18:00'), block: `${TODAY}/e2`, ...more });
  const others = EVENTS.filter((e) => e.id !== 'climb');
  const files = () => ({ [DAY]: FILE, [NEXT]: fileOf('2026-12-24', []) });

  async function skipIt(page, service, file) {
    await expect(titles(page)).toContainText(['Dentist']);
    await row(page, 'e2').locator('.row').click();
    service.delay(600000); // first while only this phone knows
    await page.click('#block-skip');
    await expect(row(page, 'e2')).toHaveAttribute('data-state', 'skipped');
    await expect(page.locator('#day-more')).toBeHidden(); // nothing has moved
    service.delay(0);
    await expect.poll(() => file[DAY]).toContain(`- [-] ${LINE}`);
    await page.clock.runFor(10000);
    await page.reload(); // now the file says so
    await expect(titles(page)).toContainText(['Dentist']);
    await expect(row(page, 'e2')).toHaveAttribute('data-state', 'skipped');
    await expect(page.locator('#day-more')).toBeHidden();
  }

  test('a copy tomorrow does not make a skip a move, and has no buttons', async ({ page }) => {
    const file = files();
    const service = await open(page, { files: file, events: [...others, climb('climb', TODAY), climb('copy', '2026-12-24')] });
    await skipIt(page, service, file);
    await openDay(page, '2026-12-24');
    await row(page, 'cal-copy').locator('.row').click();
    await expect(row(page, 'cal-copy')).toContainText('This is a copy. Change it in Google Calendar.');
    await expect(row(page, 'cal-copy').locator('button:visible')).toHaveCount(1); // its own row
    expect(file[DAY]).toContain(`- [-] ${LINE}`);
    expect(service.events.has('copy')).toBe(true);
  });

  test('nor when the planner then gives the copy a line of its own', async ({ page }) => {
    const service = await open(page, { files: files(), events: [...others, climb('climb', TODAY), climb('copy', '2026-12-24')] });
    await expect(titles(page)).toContainText(['Dentist']);
    await row(page, 'e2').locator('.row').click();
    await page.click('#block-skip');
    await expect.poll(() => service.events.has('climb')).toBe(false);
    await page.keyboard.press('Escape');
    await service.outside('copy', { block: '2026-12-24/e9' });
    await page.reload();
    await expect(titles(page)).toContainText(['Dentist']);
    await page.waitForTimeout(500); // Google's answer after the reload
    await expect(row(page, 'e2')).toHaveAttribute('data-state', 'skipped');
    await expect(page.locator('#day-more')).toBeHidden();
  });

  test('nor does the next one of a weekly block', async ({ page }) => {
    const file = files();
    const service = await open(page, { files: file, events: [...others, climb('climb_20261223', TODAY, { repeats: true }), climb('climb_20261230', '2026-12-30', { repeats: true })] });
    await skipIt(page, service, file);
  });

  test('a copy later the same day stays, as a copy', async ({ page }) => {
    const file = files();
    const service = await open(page, { files: file, events: [...others, climb('climb', TODAY), climb('copy', TODAY, at(TODAY, '18:30', '19:30'))] });
    await skipIt(page, service, file);
    await expect(row(page, 'cal-copy').locator('.time')).toHaveText('18:30');
    await row(page, 'cal-copy').locator('.row').click();
    await expect(row(page, 'cal-copy')).toContainText('This is a copy.');
    await expect(row(page, 'cal-copy').locator('button:visible')).toHaveCount(1);
  });

  test('an event moved here in Google has its buttons once the file of its own day is read', async ({ page }) => {
    const file = { [DAY]: FILE, [pathOf('2026-12-22')]: fileOf('2026-12-22', ['- [ ] 17:00–18:00 Swimming %%id:e9%%', '- [-] 19:00–20:00 Walking %%id:e8%%']) };
    await open(page, { files: file, events: [...EVENTS,
      { id: 'swim', title: 'Swimming', ...at(TODAY, '21:30', '22:00'), block: '2026-12-22/e9' },
      { id: 'walk', title: 'Walking', ...at(TODAY, '22:30', '23:00'), block: '2026-12-22/e8' }] });
    await openBlock(page, 'Swimming');
    await expect(page.locator('#block-skip')).toBeVisible();
    await row(page, 'cal-walk').locator('.row').click();
    await expect(row(page, 'cal-walk')).toContainText('This is a copy.');
    await expect(row(page, 'cal-walk').locator('button:visible')).toHaveCount(1);
  });
});

test.describe('while it is being saved', () => {
  test('a slow save says saving… after two seconds', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    service.delay(600000);
    await quickMove(page, 'Climbing', '16:00');
    await expect(row(page, 'e2')).toContainText('16:00–17:00');
    await expect(row(page, 'e2')).not.toContainText('saving…');
    await page.clock.runFor(2100);
    await expect(row(page, 'e2')).toContainText('saving…');
    await page.keyboard.press('Escape');
    await expect(row(page, 'e2')).toContainText('saving…'); // in its row as well
    service.delay(0);
    await expect(row(page, 'e2')).not.toContainText('saving…');
  });

  test('a refused move puts the block back and says why', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openBlock(page, 'Breakfast');
    await page.click('#block-skip'); // saved a little later
    service.fail('refused');
    await quickMove(page, 'Climbing', '16:00');
    await expect(status(page)).toHaveText('Climbing is not yours to change.');
    await expect(strip(page)).toHaveAttribute('data-kind', 'error');
    await expect(page.locator('#undo')).toBeHidden();
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    // The day file is saved after it: its "saved" does not take the place of the reason.
    const saved = () => service.puts.some((p) => p.path === DAY);
    expect(saved()).toBe(false);
    await page.clock.runFor(61000);
    await expect.poll(saved).toBe(true);
    await page.clock.runFor(1000);
    await expect(status(page)).toHaveText('Climbing is not yours to change.');
  });

  test('changed elsewhere shows where it is now', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'cal-dentist')).toHaveText('15:00');
    await chooseTime(page, service, 'Dentist', '14:00');
    await service.outside('dentist', at(TODAY, '16:00', '16:30'));
    await page.click('#quick-move');
    await expect(status(page)).toHaveText('Dentist was changed elsewhere. It is at 16:00 now.');
    await expect(timeOf(page, 'cal-dentist')).toHaveText('16:00');
  });

  test('offline it waits, then goes out, after a reload too', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    service.offline(true);
    await quickMove(page, 'Climbing', '16:00');
    await expect(status(page)).toHaveText('Climbing moved to 16:00. Waits for a connection.');
    await expect(page.locator('#undo')).toBeVisible();
    await expect(row(page, 'e2')).toContainText('waits for a connection');
    await page.reload();
    const climbing = page.locator('#schedule-items li', { hasText: 'Climbing' });
    await expect(climbing.locator('.time')).toHaveText('16:00');
    await expect(climbing).toContainText('waits for a connection');
    service.offline(false);
    await online(page);
    await expect.poll(() => service.sent.length).toBe(1);
    await expect(climbing).not.toContainText('waits');
    await expect(climbing.locator('.time')).toHaveText('16:00');
    expect(requestsIn(service)).toEqual([]);
  });

  test('a refusal after being offline stays until he taps it', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'cal-dentist')).toHaveText('15:00');
    service.offline(true);
    await quickMove(page, 'Dentist', '14:00');
    await expect(status(page)).toContainText('Waits for a connection.');
    await service.outside('dentist', at(TODAY, '16:00', '16:30'));
    await page.reload();
    service.offline(false);
    await online(page);
    const line = page.locator('#refusals button');
    await expect(line).toContainText('Dentist was changed elsewhere. It is at 16:00 now.');
    await expect(timeOf(page, 'cal-dentist')).toHaveText('16:00');
    await quickMove(page, 'Climbing', '17:00'); // another message does not take it away
    await expect(status(page)).toHaveText('Climbing moved to 17:00');
    await expect(line).toHaveCount(1);
    await page.reload();
    await expect(line).toHaveCount(1);
    await line.click();
    await expect(line).toHaveCount(0);
    await page.reload();
    await expect(timeOf(page, 'e2')).toHaveText('17:00');
    await expect(line).toHaveCount(0);
  });

  test('the line stops saying that it waits when it has gone out', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    service.offline(true);
    await quickMove(page, 'Climbing', '16:00');
    await expect(status(page)).toHaveText('Climbing moved to 16:00. Waits for a connection.');
    service.offline(false);
    await online(page);
    await expect(status(page)).toHaveText('Climbing moved to 16:00');
    await page.click('#undo');
    await expect.poll(() => service.events.get('climb').start).toBe(`${TODAY}T18:30`);
  });

  test('an undo that waited stops saying so when it has gone out, and then the line is free', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    service.offline(true);
    await quickMove(page, 'Climbing', '16:00');
    await expect(status(page)).toHaveText('Climbing moved to 16:00. Waits for a connection.');
    await page.click('#undo');
    await expect(status(page)).toHaveText('Climbing is back as it was. Waits for a connection.');
    service.offline(false);
    await online(page);
    await expect(status(page)).toHaveText('Climbing is back as it was');
    await expect(page.locator('#undo')).toBeHidden();
    expect(service.events.get('climb').start).toBe(`${TODAY}T18:30`);
    await page.clock.runFor(6000);
    await expect(status(page)).toHaveText(''); // as after any other undo
  });

  test('an undo that waited and is refused does not go on saying that it waits', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await quickMove(page, 'Climbing', '16:00');
    await expect.poll(() => service.events.get('climb').start).toBe(`${TODAY}T16:00`);
    service.offline(true);
    await page.click('#undo');
    await expect(status(page)).toHaveText('Climbing is back as it was. Waits for a connection.');
    await service.outside('climb', at(TODAY, '17:15', '18:15'));
    service.offline(false);
    await online(page);
    await expect(page.locator('#refusals button')).toHaveCount(1);
    await expect(status(page)).toHaveText('');
  });

  test('the line does not say that a refused change waits', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    service.offline(true);
    await quickMove(page, 'Climbing', '16:00');
    await expect(status(page)).toHaveText('Climbing moved to 16:00. Waits for a connection.');
    service.fail('refused');
    service.offline(false);
    await online(page);
    await expect(page.locator('#refusals button')).toContainText('Climbing is not yours to change.');
    await expect(status(page)).toHaveText('');
    await expect(page.locator('#undo')).toBeHidden();
  });

  test('the answer to another change does not say that this one went out', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    service.offline(true);
    await quickMove(page, 'Dentist', '14:00');
    await expect(status(page)).toHaveText('Dentist moved to 14:00. Waits for a connection.');
    await quickMove(page, 'Climbing', '16:00');
    await expect(status(page)).toHaveText('Climbing moved to 16:00. Waits for a connection.');
    await service.outside('climb', at(TODAY, '17:15', '18:15'));
    service.offline(false);
    await online(page);
    await expect(page.locator('#refusals button')).toContainText('Climbing was changed elsewhere.');
    expect(service.events.get('dentist').start).toBe(`${TODAY}T14:00`);
    await expect(status(page)).toHaveText('');
    await expect(page.locator('#undo')).toBeHidden();
  });

  test('two quick moves end at the second', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    service.delay(600000);
    await quickMove(page, 'Climbing', '16:00');
    await quickMove(page, 'Climbing', '17:00');
    await expect(timeOf(page, 'e2')).toHaveText('17:00');
    await expect.poll(() => service.sent.length).toBe(1);
    service.delay(0); // the first one's answer comes when he has made the second
    await expect.poll(() => service.sent.length).toBe(2);
    await expect.poll(() => service.events.get('climb').start).toBe(`${TODAY}T17:00`);
    expect(service.sent[1]).toMatchObject(at(TODAY, '17:00', '18:00'));
    await expect(timeOf(page, 'e2')).toHaveText('17:00');
    await expect(status(page)).toHaveText('Climbing moved to 17:00');
    await page.clock.runFor(10000);
    await expect(timeOf(page, 'e2')).toHaveText('17:00');
  });

  test('login ended: it waits, no request is written', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await chooseTime(page, service, 'Climbing', '16:00');
    service.fail('signedOut');
    await page.click('#quick-move');
    await expect(status(page)).toHaveText('Climbing waits. Sign in to the calendar.');
    await expect(row(page, 'e2')).toContainText('waits for you to sign in');
    await expect(row(page, 'e2')).toContainText('16:00–17:00');
    await page.clock.runFor(120000);
    expect(requestsIn(service)).toEqual([]);
    // The words lead to the calendar's part of Settings, and the change goes out after that.
    await page.getByRole('button', { name: 'Sign in to the calendar.' }).click();
    await expect(page.locator('#calendar-email')).toBeInViewport();
    service.fail(null);
    await page.fill('#calendar-email', 'me@example.test');
    await page.fill('#calendar-password', 'right');
    await page.click('#calendar-sign-in');
    await page.click('#close-settings');
    await expect.poll(() => service.events.get('climb').start).toBe(`${TODAY}T16:00`);
    await expect(status(page)).toHaveText('Climbing moved to 16:00');
    await expect(page.locator('#undo')).toBeVisible();
  });

  test('the service does not answer: the block does not speak of a connection', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    service.fail('service');
    await quickMove(page, 'Climbing', '16:00');
    await expect(row(page, 'e2')).toContainText('waits for the calendar');
    await expect(row(page, 'e2')).not.toContainText('connection');
  });
});

test.describe('a repeating event', () => {
  test('a repeating event asks first', async ({ page }) => {
    const service = await open(page, { events: more(CHOIR) });
    await quickMove(page, 'Choir', '16:00');
    await expect(timeOf(page, 'cal-choir_20261223')).toHaveText('16:00'); // it stands there already
    const choices = strip(page).locator('#choices button');
    await expect(choices).toHaveText(['Only this one', 'All', 'Cancel']);
    await expect(choices.first()).toBeFocused();
    await page.clock.runFor(5000);
    expect(service.sent).toEqual([]);

    await page.keyboard.press('Escape'); // he leaves without saying
    await expect(choices).toHaveCount(0);
    await expect(status(page)).toHaveText('Choir was not moved.');
    await expect(timeOf(page, 'cal-choir_20261223')).toHaveText('13:00');
    expect(service.sent).toEqual([]);

    await quickMove(page, 'Choir', '16:00');
    await page.keyboard.press('Tab');
    await expect(choices.nth(1)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(status(page)).toHaveText('Choir moved to 16:00, all of them');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ kind: 'move', scope: 'all' });
  });

  test('to another day it goes without a question', async ({ page }) => {
    const service = await open(page, { events: more(CHOIR) });
    await openBlock(page, 'Choir');
    await page.click('#quick-tomorrow');
    await expect(page.locator('#choices button')).toHaveCount(0);
    await expect(status(page)).toHaveText('Choir moved to tomorrow, only this one');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ scope: 'one', ...at('2026-12-24', '13:00', '14:00') });
  });

  test('a second try still offers All, and back where it was there is nothing to ask', async ({ page }) => {
    const service = await open(page, { events: more(CHOIR) });
    const choices = page.locator('#choices button');
    await quickMove(page, 'Choir', '16:00');
    await expect(choices).toHaveCount(3);
    await quickMove(page, 'Choir', '13:00');
    await expect(choices).toHaveCount(0);
    await expect(timeOf(page, 'cal-choir_20261223')).toHaveText('13:00');
    await quickMove(page, 'Choir', '16:00');
    await quickMove(page, 'Choir', '17:00');
    await expect(choices).toHaveText(['Only this one', 'All', 'Cancel']);
    await choices.nth(1).click();
    await expect(status(page)).toHaveText('Choir moved to 17:00, all of them');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ scope: 'all', ...at(TODAY, '17:00', '18:00') });
  });

  test('the mail switch counts as it is when he answers, and stays when he only left the question', async ({ page }) => {
    const service = await open(page, { events: more({ ...CHOIR, guests: 3 }) });
    const mail = page.getByLabel('Email the guests');
    const choices = page.locator('#choices button');
    await openBlock(page, 'Choir');
    await mail.check();
    await page.click('#block-skip');
    await expect(choices).toHaveCount(3);
    await page.selectOption('#quick-time', '16:00');
    await page.click('#quick-move'); // something else instead
    await expect(page.locator('#status')).toHaveText('Move Choir: only this one, or all?');
    await expect(mail).toBeChecked();
    await mail.uncheck();
    await choices.first().click();
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ kind: 'move', mail: false });
    await page.click('#block-skip');
    await mail.check();
    await choices.first().click();
    await expect.poll(() => service.sent.length).toBe(2);
    expect(service.sent[1]).toMatchObject({ kind: 'delete', mail: true });
  });

  test('another message does not answer for him', async ({ page }) => {
    const service = await open(page, { events: more(CHOIR) });
    await openBlock(page, 'Choir');
    await page.click('#block-skip');
    await expect(page.locator('#choices button')).toHaveCount(3);
    await openBlock(page, 'Dentist'); // another block is leaving too
    await expect(page.locator('#choices button')).toHaveCount(0);
    await expect(titles(page)).toContainText(['Choir']);
    expect(service.sent).toEqual([]);
  });
});

test('one invitation in two calendars: what he opened stays the one he changes', async ({ page }) => {
  const calendars = [
    { id: 'me@example.test', title: 'Me', color: '#0000ff', canEdit: true },
    { id: 'family@example.test', title: 'Family', color: '#00ff00', canEdit: true },
    { id: 'plan@example.test', title: 'Schedule', color: '#ff0000', canEdit: true, schedule: true },
  ];
  const service = await open(page, { calendars, events: more(
    { id: 'twin', title: 'Mine', ...at(TODAY, '13:00', '13:30'), calendar: 'me@example.test' },
    { id: 'twin', title: 'Family one', ...at(TODAY, '13:30', '14:00'), calendar: 'family@example.test' },
  ).filter((e) => e.id !== 'maths') });
  await quickMove(page, 'Mine', '16:00');
  await expect(status(page)).toHaveText('Mine moved to 16:00');
  await expect(page.locator('#schedule-items li.on .title')).toHaveText('Mine');
  await expect.poll(() => service.sent.length).toBe(1);
  await page.click('#block-skip');
  await expect(status(page)).toHaveText('Mine removed');
  await expect.poll(() => service.sent.length).toBe(2);
  expect(service.sent[1]).toMatchObject({ kind: 'delete', event: 'twin', calendar: 'me@example.test' });
  await expect(titles(page)).toContainText(['Family one']);
});

test('guests get no mail unless he turns it on', async ({ page }) => {
  const service = await open(page, { events: more(DINNER) });
  await openBlock(page, 'Dentist');
  await expect(page.locator('#move-mail')).toBeHidden(); // nobody else is in it
  await openBlock(page, 'Dinner');
  await expect(page.getByLabel('Email the guests')).not.toBeChecked();
  await quickMove(page, 'Dinner', '13:00');
  await expect.poll(() => service.sent.length).toBe(1);
  expect(service.sent[0]).toMatchObject({ event: 'dinner', mail: false });
  await page.getByLabel('Email the guests').check();
  await quickMove(page, 'Dinner', '14:00');
  await expect.poll(() => service.sent.length).toBe(2);
  expect(service.sent[1]).toMatchObject({ event: 'dinner', mail: true });
  await expect(page.getByLabel('Email the guests')).not.toBeChecked(); // each time he says so
});

// ---------- his own words, and new events ----------

const field = (page, name) => page.locator(`#event-${name}`);
async function openEdit(page, title) {
  await openBlock(page, title);
  await page.click('#block-edit');
  await expect(field(page, 'form')).toBeVisible();
}

const refused = (page) => page.locator('#refusals button');
/** How many changes are still on the phone. */
const kept = (page) => page.evaluate(async () => (await (await import('/lib/queue.mjs')).idbStore('ingesture-calendar').all()).length);

/** Not on the phone, and nobody said that it is deleted: no form opens, and his words stay. */
async function notFound(page, name) {
  await expect(status(page)).toHaveText(`${name} was not found on this phone. Go to its day and tap Open again.`);
  await expect(field(page, 'form')).toBeHidden();
  await expect(refused(page)).toHaveCount(1);
}
async function throwAway(page) {
  await page.clock.runFor(700); // a tap right after the line came does nothing
  await page.getByRole('button', { name: 'Throw away' }).click();
  await expect(refused(page)).toHaveCount(0);
  await expect(status(page)).toHaveText('');
  await expect.poll(() => kept(page)).toBe(0);
}

test.describe('his words are never lost', () => {
  const lookAgain = async (page) => {
    await page.clock.runFor(120000);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  };

  test('refused while the app is closed: the line opens the form with them', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'cal-dentist')).toHaveText('15:00');
    service.offline(true);
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Long Street 14');
    await field(page, 'text').fill('Second floor');
    await page.click('#event-send');
    await expect(status(page)).toHaveText('Dentist changed. Waits for a connection.');
    await service.outside('dentist', { ...at('2026-12-24', '16:00', '16:30'), title: 'Dentist B' });
    await page.reload();
    service.offline(false);
    await online(page);
    await expect(refused(page)).toContainText('Dentist was changed elsewhere.');
    await expect(refused(page)).toContainText('Open');
    await page.reload(); // still there
    await refused(page).click();
    await expect(page.locator('[data-day="2026-12-24"] #event-form')).toBeVisible();
    await expect(field(page, 'title')).toHaveValue('Dentist B');
    await expect(field(page, 'place')).toHaveValue('Long Street 14');
    await expect(field(page, 'text')).toHaveValue('Second floor');
    await expect(refused(page)).toHaveCount(0);
    await page.goBack(); // closed without a choice: the line is there again
    await expect(refused(page)).toHaveCount(1);
    await refused(page).click();
    await page.click('#event-cancel'); // he does not want them
    await expect(refused(page)).toHaveCount(0);
    await expect.poll(() => kept(page)).toBe(0);
  });

  test('refused at once and the app closed: they are there when it opens', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Long Street 14');
    service.fail('bad');
    await page.click('#event-send');
    await expect(status(page)).toHaveText('That text is too long for the calendar.');
    service.fail(null);
    await page.reload();
    await refused(page).click();
    await expect(field(page, 'place')).toHaveValue('Long Street 14');
  });

  test('refused after he went on to something else: they do not take that away', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Long Street 14');
    await service.outside('dentist', { place: 'New clinic' });
    service.delay(600000);
    await page.click('#event-send');
    await page.click('#new-event');
    await field(page, 'title').fill('Haircut');
    service.delay(0);
    await expect(refused(page)).toContainText('Dentist was changed elsewhere.');
    await expect(field(page, 'title')).toHaveValue('Haircut');
    await refused(page).click();
    await expect(status(page)).toHaveText('Save or cancel what is open first.');
    await expect(field(page, 'title')).toHaveValue('Haircut');
    await page.click('#event-cancel');
    await refused(page).click();
    await expect(field(page, 'place')).toHaveValue('Long Street 14');
  });

  test('the event leaves the day while he types', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Long Street 14');
    await service.outside('dentist', at('2026-12-24', '16:00', '16:30'));
    await lookAgain(page);
    await expect(titles(page).getByText('Dentist')).toHaveCount(0);
    await expect(refused(page)).toContainText('Dentist was changed elsewhere.');
    await refused(page).click();
    await expect(field(page, 'title')).toHaveValue('Dentist');
    await expect(field(page, 'place')).toHaveValue('Long Street 14');
    await page.click('#event-send');
    await expect.poll(() => service.events.get('dentist').place).toBe('Long Street 14');
    await expect(refused(page)).toHaveCount(0);
  });

  test('the login ends while he types: they wait until he has signed in, and make no second event', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Long Street 14');
    service.fail('signedOut');
    await lookAgain(page);
    await expect(titles(page).getByText('Dentist')).toHaveCount(0);
    await expect(refused(page)).toContainText('Sign in to the calendar in Settings.');
    await refused(page).click();
    await expect(field(page, 'form')).toBeHidden();
    await expect(refused(page)).toHaveCount(1);
    await status(page).getByRole('button', { name: 'Sign in to the calendar in Settings.' }).click();
    await expect(page.locator('#calendar-email')).toBeInViewport();
  });

  test('thrown away they are not in Edit either', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Long Street 14');
    service.fail('signedOut');
    await lookAgain(page);
    await expect(refused(page)).toContainText('Sign in to the calendar in Settings.');
    await refused(page).click();
    await throwAway(page);
    expect(await page.evaluate(() => localStorage.getItem('ingesture.event-words'))).toBe(null);
  });

  test('one that he only looked at says nothing when its event goes', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openEdit(page, 'Dentist');
    await service.outside('dentist', { gone: true });
    await lookAgain(page);
    await expect(titles(page).getByText('Dentist')).toHaveCount(0);
    await expect(refused(page)).toHaveCount(0);
  });

  test('left for later it is said once, and when the event is not found by then he can throw them away', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Long Street 14');
    await service.outside('dentist', at(TODAY, '16:00', '16:30'));
    await page.click('#event-send');
    await expect(status(page)).toHaveText('Dentist was changed elsewhere. It is at 16:00 now.');
    await page.goBack();
    await expect(refused(page)).toHaveCount(1);
    await expect(status(page)).toHaveText('');
    await service.outside('dentist', { gone: true });
    await lookAgain(page);
    await expect(titles(page).getByText('Dentist')).toHaveCount(0);
    await refused(page).click();
    await notFound(page, 'Dentist');
    await throwAway(page);
    expect([...service.events.values()].some((e) => e.title === 'Dentist')).toBe(false);
  });

  test('a second tap or Enter on the line does not throw them away', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Long Street 14');
    await service.outside('dentist', at(TODAY, '16:00', '16:30'));
    await page.click('#event-send');
    await expect(status(page)).toHaveText('Dentist was changed elsewhere. It is at 16:00 now.');
    await page.goBack();
    await service.outside('dentist', { gone: true });
    await lookAgain(page);
    await expect(titles(page).getByText('Dentist')).toHaveCount(0);
    const away = page.getByRole('button', { name: 'Throw away' });

    await refused(page).focus();
    await page.keyboard.press('Enter');
    await notFound(page, 'Dentist');
    await expect(away).not.toBeFocused();
    await page.clock.runFor(700);
    await page.keyboard.press('Enter');
    await expect(refused(page)).toHaveCount(1);
    await expect(away).toBeVisible();

    await page.clock.runFor(700);
    await refused(page).click();
    await away.click(); // where his finger still was
    await expect(refused(page)).toHaveCount(1);
    await expect(away).toBeVisible();
    await throwAway(page);
  });

  for (const [what, change] of [['its event', at(TODAY, '16:00', '16:30')], ['a new one', { gone: true }]]) {
    test(`from the week the line opens the day, for ${what}`, async ({ page }) => {
      const service = await open(page);
      await expect(timeOf(page, 'e2')).toHaveText('18:30');
      await openEdit(page, 'Dentist');
      await field(page, 'place').fill('Long Street 14');
      await service.outside('dentist', change);
      service.fail('changed');
      await page.click('#event-send');
      await expect.poll(() => service.sent.length).toBe(1);
      service.fail(null);
      await page.reload();
      await expect(refused(page)).toHaveCount(1);
      await openWeek(page);
      await refused(page).click();
      await expect(field(page, 'form')).toBeVisible();
      await expect(field(page, 'place')).toHaveValue('Long Street 14');
    });
  }

  test('of an event that is gone they make a new one', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openEdit(page, 'Dentist');
    await field(page, 'title').fill('Dentist B');
    await field(page, 'text').fill('Second floor');
    await service.outside('dentist', { gone: true });
    await page.click('#event-send');
    await expect(refused(page)).toContainText('Dentist is no longer in your calendar.');
    await refused(page).click();
    await expect(page.getByRole('form', { name: 'New event' })).toBeVisible();
    await expect(field(page, 'title')).toHaveValue('Dentist B');
    await expect(field(page, 'text')).toHaveValue('Second floor');
    await page.click('#event-send');
    await expect.poll(() => [...service.events.values()].find((e) => e.title === 'Dentist B')?.description).toBe('Second floor');
    await expect(refused(page)).toHaveCount(0);
  });

  // Months away from today, so it is in none of the three that a day looks into.
  const TRIP = { id: 'trip', title: 'Trip', ...at('2027-02-10', '10:00', '12:00') };
  const trips = (service) => [...service.events.values()].filter((e) => /^Trip/.test(e.title)).map((e) => [e.id, e.place]);
  /** Refused in February, the form closed with Back, and he is on today again. */
  async function refusedInFebruary(page, change) {
    const service = await open(page, { events: more(TRIP) });
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openMonth(page);
    await page.click('#month-next');
    await page.click('#month-next');
    await page.locator('#month-grid [data-day="2027-02-10"]').click();
    await openEdit(page, 'Trip');
    await field(page, 'place').fill('Harbour');
    await change(service);
    await page.click('#event-send');
    await expect.poll(() => service.sent.length).toBe(1);
    service.fail(null);
    // Back closes the form, if it stands open again; when the event has left the month there is none.
    while (await page.locator('#day-view').isHidden()) await page.goBack();
    await expect(refused(page)).toHaveCount(1);
    return service;
  }
  async function saveOnTheTrip(page, service, day) {
    await refused(page).click();
    await expect(page.locator(`[data-day="${day}"] #event-form`)).toBeVisible(); // with the first tap
    await expect(page.getByRole('form', { name: 'Edit' })).toBeVisible();
    await expect(field(page, 'place')).toHaveValue('Harbour');
    await page.click('#event-send');
    await expect.poll(() => trips(service)).toEqual([['trip', 'Harbour']]);
    await expect(refused(page)).toHaveCount(0);
  }
  const REFUSED = [
    ['changed elsewhere', (service) => service.outside('trip', { description: 'By boat' })],
    ['a text the calendar does not take', (service) => service.fail('bad')], // this answer does not say where the event is
  ];
  for (const [why, change] of REFUSED) {
    test(`an event of another month, ${why}: from today they go to that event`, async ({ page }) => {
      const service = await refusedInFebruary(page, change);
      await saveOnTheTrip(page, service, '2027-02-10');
    });

    test(`an event of another month, ${why}: the same after a reload`, async ({ page }) => {
      const service = await refusedInFebruary(page, change);
      await page.reload();
      await expect(timeOf(page, 'e2')).toHaveText('18:30');
      await saveOnTheTrip(page, service, '2027-02-10');
    });
  }

  test('an event that went to a month never read: that month is read, and the first tap opens it', async ({ page }) => {
    const service = await refusedInFebruary(page, (s) => s.outside('trip', at('2027-05-12', '10:00', '12:00')));
    await saveOnTheTrip(page, service, '2027-05-12');
  });

  test('without a connection to read that month nothing opens, and the line stays', async ({ page }) => {
    const service = await refusedInFebruary(page, (s) => s.outside('trip', at('2027-05-12', '10:00', '12:00')));
    service.offline(true);
    await refused(page).click();
    await expect(status(page)).toHaveText('Your calendars are not on this phone yet.');
    await expect(field(page, 'form')).toBeHidden();
    await expect(refused(page)).toHaveCount(1);
    await expect(page.locator('#day-view')).toBeVisible();
  });

  test('what he does while that month is read is not taken away', async ({ page }) => {
    const service = await refusedInFebruary(page, (s) => s.outside('trip', at('2027-05-12', '10:00', '12:00')));
    service.delay(600000);
    await refused(page).click();
    await openBlock(page, 'Climbing');
    service.delay(0);
    await expect.poll(() => service.asked.some((a) => a.path === 'read' && a.body.from === '2027-05-01')).toBe(true);
    await page.waitForTimeout(300);
    await expect(row(page, 'e2')).toHaveClass(/\bon\b/);
    await expect(field(page, 'form')).toBeHidden();
    await expect(refused(page)).toHaveCount(1);
  });

  test('an event that goes to a far month while he types is not said to be gone', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Long Street 14');
    await service.outside('dentist', at('2027-05-12', '16:00', '16:30'));
    await lookAgain(page);
    await expect(refused(page)).toContainText('Dentist is not on Wed 23.12 any more. It may be in another month.');
    await refused(page).click(); // not a new event: that would be the second
    await notFound(page, 'Dentist');
    await openWeek(page); // another thing he does is no answer
    await expect(refused(page)).toHaveCount(1);
    await refused(page).click();
    await throwAway(page);
    expect(service.sent).toEqual([]);
  });

  test('refused, and the phone emptied since: he finds the event himself, or lets the words go', async ({ page }) => {
    const service = await open(page, { events: more(TRIP) });
    await openMonth(page);
    await page.click('#month-next');
    await page.click('#month-next');
    await page.locator('#month-grid [data-day="2027-02-10"]').click();
    await openEdit(page, 'Trip');
    await field(page, 'place').fill('Harbour');
    service.fail('bad'); // does not say where the event is
    await page.click('#event-send');
    await expect.poll(() => service.sent.length).toBe(1);
    service.fail(null);
    while (await page.locator('#day-view').isHidden()) await page.goBack();
    await page.evaluate(() => localStorage.removeItem('ingesture.calendar')); // the login ended by itself
    await signIn(page); // a new login begins with an empty phone
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await refused(page).click();
    await notFound(page, 'Trip');
    await openMonth(page);
    await page.click('#month-next');
    await page.click('#month-next');
    await expect(page.locator('#month-grid [data-day="2027-02-10"]')).toHaveAttribute('aria-label', 'Wednesday 10 February, 1 planned');
    await refused(page).click();
    await expect(field(page, 'place')).toHaveValue('Harbour');
    await expect(page.getByRole('form', { name: 'Edit' })).toBeVisible();
  });

  test('an event that is not his to change any more: no second one, and the words can go', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Long Street 14');
    await service.outside('dentist', { block: `${TODAY}/e9` }); // the planner has made it a block of the plan
    await page.click('#event-send');
    await expect.poll(() => service.sent.length).toBe(1);
    await page.reload(); // and it is read as it is now
    await expect(refused(page)).toHaveCount(1);
    await lookAgain(page);
    await refused(page).click();
    await expect(status(page)).toHaveText('Dentist cannot be changed here any more.');
    await expect(field(page, 'form')).toBeHidden();
    await throwAway(page);
  });

  test('without a connection his words can go too', async ({ page }) => {
    const service = await refusedInFebruary(page, (s) => s.outside('trip', at('2027-05-12', '10:00', '12:00')));
    service.offline(true);
    await refused(page).click();
    await expect(status(page)).toHaveText('Your calendars are not on this phone yet.');
    await throwAway(page);
  });

  test('a new event that is refused opens again as he wrote it', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await page.click('#new-event');
    await field(page, 'title').fill('Haircut');
    await field(page, 'start').fill('16:10');
    await field(page, 'end').fill('16:40');
    service.fail('bad');
    await page.click('#event-send');
    await expect(status(page)).toHaveText('That text is too long for the calendar.');
    await expect(field(page, 'form')).toBeVisible();
    await expect(field(page, 'title')).toHaveValue('Haircut');
    await expect(field(page, 'start')).toHaveValue('16:10');
    await expect(field(page, 'end')).toHaveValue('16:40');
    await expect(field(page, 'place')).toBeHidden();
    service.fail(null);
    await page.click('#event-send');
    await expect(status(page)).toHaveText('Haircut added, 16:10');
    await expect.poll(() => [...service.events.values()].some((e) => e.title === 'Haircut')).toBe(true);
    await expect.poll(() => kept(page)).toBe(0);
  });

  test('a change he took back before it was refused is not offered again', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Long Street 14');
    service.fail('refused');
    service.delay(600000);
    await page.click('#event-send');
    await page.click('#undo');
    service.delay(0);
    await expect(status(page)).toHaveText('Dentist is not yours to change.');
    await expect(field(page, 'form')).toBeHidden();
    await expect(refused(page)).toHaveCount(0);
  });
});

test.describe('Edit', () => {
  test('Edit changes name, place and description', async ({ page }) => {
    const service = await open(page);
    await openEdit(page, 'Dentist');
    await expect(field(page, 'title')).toHaveValue('Dentist');
    await expect(field(page, 'title')).toBeFocused();
    await expect(field(page, 'text')).toHaveValue('x & y\nBring the card');
    await expect(field(page, 'start')).toBeHidden(); // its time has its own form
    await field(page, 'title').fill('Dentist <b>& gums</b>');
    await field(page, 'place').fill('Long Street 14');
    await field(page, 'text').fill('Second floor');
    await page.click('#event-send');
    await expect(status(page)).toHaveText('Dentist renamed to Dentist <b>& gums</b>');
    await expect(titles(page)).toContainText(['Dentist <b>& gums</b>']);
    await expect(row(page, 'cal-dentist')).toContainText('Long Street 14');
    await expect(row(page, 'cal-dentist')).toContainText('Second floor');
    await expect(field(page, 'form')).toBeHidden();
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ kind: 'edit', event: 'dentist', title: 'Dentist <b>& gums</b>', place: 'Long Street 14', description: 'Second floor', by: 'him', mail: false });
  });

  test('a description in HTML that he did not touch is not sent', async ({ page }) => {
    const service = await open(page);
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Long Street 14');
    await page.click('#event-send');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ kind: 'edit', place: 'Long Street 14' });
    expect(service.sent[0]).not.toHaveProperty('description');
    expect(service.sent[0]).not.toHaveProperty('title');
  });

  test('an empty name is not sent', async ({ page }) => {
    const service = await open(page);
    await openEdit(page, 'Dentist');
    await field(page, 'title').fill('  ');
    await page.click('#event-send');
    await expect(field(page, 'error')).toHaveText('Give it a name.');
    await expect(field(page, 'title')).toBeFocused();
    expect(service.sent).toEqual([]);
  });

  test('what he types stays while the day is drawn again, and Cancel leaves it', async ({ page }) => {
    const service = await open(page);
    await openEdit(page, 'Dentist');
    await field(page, 'title').fill('Dentist, second');
    await service.outside('climb', at(TODAY, '19:00', '20:00'));
    await page.clock.runFor(61000);
    await online(page);
    await expect(field(page, 'title')).toHaveValue('Dentist, second');
    await page.click('#event-cancel');
    await expect(field(page, 'form')).toBeHidden();
    await expect(page.locator('#block-edit')).toBeFocused();
    await expect(titles(page)).toContainText(['Dentist']);
    expect(service.sent).toEqual([]);
  });

  test('of a repeating event it asks which, and keeps his words until he says', async ({ page }) => {
    const service = await open(page, { events: more(CHOIR) });
    await openEdit(page, 'Choir');
    await field(page, 'place').fill('Church');
    await page.click('#event-send');
    await expect(page.locator('#choices button')).toHaveText(['Only this one', 'All', 'Cancel']);
    await page.click('#event-send'); // asked again, the first question has no answer
    await expect(page.locator('#choices button')).toHaveCount(3);
    await expect(field(page, 'form')).toBeVisible();
    await expect(field(page, 'place')).toHaveValue('Church');
    expect(service.sent).toEqual([]);
    await page.locator('#choices button').first().click();
    await expect(field(page, 'form')).toBeHidden();
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ kind: 'edit', scope: 'one', place: 'Church' });
  });

  test('his own move, answered while he types, does not count as changed elsewhere', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    service.delay(600000);
    await quickMove(page, 'Dentist', '14:00');
    await expect.poll(() => service.sent.length).toBe(1);
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Long Street 14');
    service.delay(0);
    await page.clock.runFor(3000);
    await expect(row(page, 'cal-dentist')).not.toContainText('saving…');
    await page.click('#event-send');
    await expect.poll(() => service.sent.length).toBe(2);
    await expect.poll(() => service.events.get('dentist').place).toBe('Long Street 14');
    await expect(status(page)).toHaveText('Dentist changed');
    await expect(timeOf(page, 'cal-dentist')).toHaveText('14:00');
  });

  test('changed elsewhere while he types: his words do not overwrite it', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openEdit(page, 'Dentist');
    await field(page, 'place').fill('Long Street 14');
    await service.outside('dentist', { ...at(TODAY, '16:00', '16:30'), place: 'New clinic' });
    await page.click('#event-send');
    await expect(status(page)).toHaveText('Dentist was changed elsewhere. It is at 16:00 now.');
    expect(service.events.get('dentist').place).toBe('New clinic');
    // They stand in the form again, on the event as it is now.
    await expect(field(page, 'form')).toBeVisible();
    await expect(field(page, 'place')).toHaveValue('Long Street 14');
    await expect(refused(page)).toHaveCount(0);
    await page.click('#event-send');
    await expect.poll(() => service.events.get('dentist').place).toBe('Long Street 14');
    await expect(field(page, 'form')).toBeHidden();
    await expect.poll(() => kept(page)).toBe(0);
    expect(service.events.get('dentist').start).toBe(`${TODAY}T16:00`);
  });

  test('one that is not his to change any more: Cancel goes back to its row', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openEdit(page, 'Dentist');
    await service.outside('dentist', { canEdit: false });
    await page.clock.runFor(120000);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.locator('#block-skip')).toBeHidden();
    await page.click('#event-cancel');
    await expect(row(page, 'cal-dentist').locator('.row')).toBeFocused();
    expect(errors).toEqual([]);
  });

  test('while it is open there is no New event, which would take the form away', async ({ page }) => {
    await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openEdit(page, 'Dentist');
    await expect(page.locator('#new-event')).toBeHidden();
    await page.click('#event-cancel');
    await expect(page.locator('#new-event')).toBeVisible();
    await expect(page.locator('#block-edit')).toBeFocused();
  });

  test('Save and Add do not stand right against the bar below', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 600 });
    await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    const room = () => page.evaluate(() => {
      const box = (el) => el.getBoundingClientRect();
      return box(document.querySelector('#event-send').closest('.roll')).bottom - box(document.querySelector('#event-send')).bottom;
    });
    await openEdit(page, 'Dentist');
    expect(await room()).toBeGreaterThanOrEqual(12);
    await page.click('#event-cancel');
    await page.click('#new-event');
    await expect(field(page, 'start')).toBeVisible();
    expect(await room()).toBeGreaterThanOrEqual(12);
  });

  test('a planned block has no Edit', async ({ page }) => {
    await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openBlock(page, 'Climbing');
    await expect(page.locator('#block-edit')).toBeHidden();
  });

  test('the mail switch counts for Edit too', async ({ page }) => {
    const service = await open(page, { events: more(DINNER) });
    await openEdit(page, 'Dinner');
    await page.check('#move-mail');
    await field(page, 'place').fill('Home');
    await page.click('#event-send');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ kind: 'edit', mail: true });
  });
});

test.describe('New event', () => {
  test('New event puts it in the main calendar on the open day', async ({ page }) => {
    // 12:00 now, and taken until 13:10: the next free quarter hour is 13:15.
    const service = await open(page, { events: more({ id: 'lunch', title: 'Lunch', ...at(TODAY, '12:00', '13:10') }) });
    await page.click('#new-event');
    await expect(field(page, 'title')).toBeFocused();
    await expect(field(page, 'start')).toHaveValue('13:15');
    await expect(field(page, 'end')).toHaveValue('14:15');
    await expect(field(page, 'place')).toBeHidden();
    await field(page, 'title').fill('Haircut');
    await page.keyboard.press('Enter');
    await expect(status(page)).toHaveText('Haircut added, 13:15');
    await expect(titles(page)).toContainText(['Haircut']);
    await expect(field(page, 'form')).toBeHidden();
    await expect(page.locator('#new-event')).toBeVisible();
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ kind: 'create', calendar: 'me@example.test', title: 'Haircut', by: 'him', ...at(TODAY, '13:15', '14:15') });
  });

  test('on a day opened in the week it stands in that day', async ({ page }) => {
    const service = await open(page, { files: { [DAY]: FILE, [NEXT]: fileOf('2026-12-24', []) } });
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await openDay(page, '2026-12-24');
    await page.click('#new-event');
    await expect(field(page, 'start')).toHaveValue('07:00');
    await field(page, 'title').fill('Shopping');
    await field(page, 'start').fill('23:30'); // the end goes along, past midnight
    await expect(field(page, 'end')).toHaveValue('00:30');
    await page.click('#event-send');
    await expect.poll(() => service.sent.length).toBe(1);
    expect(service.sent[0]).toMatchObject({ start: '2026-12-24T23:30', end: '2026-12-25T00:30' });
  });

  test('an end before the start says so and sends nothing', async ({ page }) => {
    const service = await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await page.click('#new-event');
    await field(page, 'title').fill('Haircut');
    await field(page, 'start').fill('15:00');
    await field(page, 'end').fill('14:00');
    await page.click('#event-send');
    await expect(field(page, 'error')).toHaveText('It ends before it starts.');
    await expect(field(page, 'end')).toBeFocused();
    await expect(field(page, 'title')).toHaveValue('Haircut');
    expect(service.sent).toEqual([]);
  });

  test('without a name nothing is sent', async ({ page }) => {
    const service = await open(page);
    await page.click('#new-event');
    await page.click('#event-send');
    await expect(field(page, 'error')).toHaveText('Give it a name.');
    expect(service.sent).toEqual([]);
  });

  test('saving Settings closes the form: it never stands on another day than it is for', async ({ page }) => {
    const service = await open(page);
    await openDay(page, '2026-12-24');
    await page.click('#new-event');
    await field(page, 'title').fill('Haircut');
    await page.locator('#open-settings').dispatchEvent('click');
    await page.locator('#settings-form button[type="submit"]').click();
    await expect(page.locator('#day-view')).toBeVisible();
    await expect(field(page, 'form')).toBeHidden();
    await page.click('#new-event');
    await field(page, 'title').fill('Haircut');
    await page.click('#event-send');
    await expect.poll(() => [...service.events.values()].find((e) => e.title === 'Haircut')?.start.slice(0, 10)).toBe(TODAY);
    // The week begins with no day open.
    await openWeek(page);
    await expect(page.locator('.week-day #day')).toHaveCount(0);
  });

  test('New event is not there while signed out', async ({ page }) => {
    await open(page, { signedIn: false });
    await expect(titles(page)).toContainText(['Climbing']);
    await expect(page.locator('#new-event')).toBeHidden();
  });

  test('Undo removes the new event', async ({ page }) => {
    const service = await open(page);
    await page.click('#new-event');
    await field(page, 'title').fill('Haircut');
    await page.click('#event-send');
    await expect.poll(() => service.sent.length).toBe(1);
    await expect(titles(page)).toContainText(['Haircut']);
    await page.click('#undo');
    await expect(status(page)).toHaveText('Haircut is gone again');
    await expect(titles(page).getByText('Haircut')).toHaveCount(0);
    await expect.poll(() => [...service.events.values()].some((e) => e.title === 'Haircut')).toBe(false);
  });

  test('Back closes it, and so does opening a block', async ({ page }) => {
    await open(page);
    await expect(timeOf(page, 'e2')).toHaveText('18:30');
    await page.click('#new-event');
    await expect(field(page, 'form')).toBeVisible();
    await page.goBack();
    await expect(field(page, 'form')).toBeHidden();
    await expect(page.locator('#new-event')).toBeFocused();
    await page.click('#new-event');
    await openBlock(page, 'Dentist');
    await expect(field(page, 'form')).toBeHidden();
    await expect(page.locator('#block-edit')).toBeVisible();
  });
});
