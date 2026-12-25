// One tap in the header says that a block has ended, and the rest of the day counts from there. All of it is made up.
import { test, expect } from '@playwright/test';
import { pretendService } from './service.mjs';
import { row, status, openBlock } from './ui.mjs';

const TODAY = '2026-12-23';
const DAY = `schedule/2026/12-Dec/${TODAY}.md`;
const LINES = [
  ['e1', '17:45', '19:15', 'Climbing', 'routine:climbing'],
  ['e2', '19:30', '20:00', 'Dinner', 'routine:meal-prep'],
  ['e3', '20:15', '21:15', 'Sorting', 'routine:sorting'],
  ['e4', '22:15', '22:45', 'Shower', 'routine:evening evening:yes'],
];
const fileOf = (lines) => ['---', `date: ${TODAY}`, 'revision: 1', 'wake: 07:00', 'until: 23:00', '---', ...lines.map(([id, start, end, title, meta]) => `- [ ] ${start}–${end} ${title} %%id:${id} ${meta}%%`), ''].join('\n');
const button = (page) => page.locator('#done-now');
const lineOf = (files, id) => files[DAY].split('\n').find((l) => l.includes(`id:${id} `));

/** `clock`: the time in Tallinn, which is two hours ahead. */
async function open(page, clock, { lines = LINES, more = {}, can = ['rest', 'done'], ...rest } = {}) {
  const ms = (t) => Date.parse(`${TODAY}T${t}:00+02:00`);
  let now = ms(clock);
  await page.clock.install({ time: new Date(now) });
  const files = { [DAY]: fileOf(lines), 'schedule/2026/12-Dec/2026-12-24.md': '---\ndate: 2026-12-24\nwake: 07:00\n---\n', ...more };
  const events = lines.map(([id, start, end, title]) => ({ id: `g${id}`, title, start: `${TODAY}T${start}`, end: `${TODAY}T${end}`, block: `${TODAY}/${id}` }));
  const service = await pretendService(page, { events, files, can, now: () => now, ...rest });
  await page.goto('/', { waitUntil: 'networkidle' });
  await expect(row(page, lines[0][0])).toBeVisible();
  return { service, files, async until(t) { const by = ms(t) - now; now = ms(t); await page.clock.runFor(by); } };
}

test.beforeEach(({ context }) => context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort()));

test('a late Done at 20:25: dinner ends then, the next block follows, the evening stays, and Undo takes it all back', async ({ page }) => {
  const { service, files } = await open(page, '20:25');
  await expect(button(page)).toHaveText('Dinner done');
  await button(page).dblclick(); // a double tap is one
  await expect(status(page)).toHaveText('Dinner done, 1 other moved');
  await expect(button(page)).toBeHidden(); // what comes next has not begun
  await expect(row(page, 'e2')).toHaveAttribute('data-state', 'done');
  await expect(row(page, 'e3').locator('.time')).toHaveText('20:25');
  await expect(row(page, 'e4').locator('.time')).toHaveText('22:15');
  await expect.poll(() => lineOf(files, 'e2')).toContain('- [x] 19:30–20:25 Dinner');
  expect(lineOf(files, 'e2')).toContain('ended:20:25 len:30');
  expect(service.sent).toHaveLength(1);
  expect(service.sent[0]).toMatchObject({ kind: 'done', event: 'ge2', ended: `${TODAY}T20:25` });
  expect(service.sent[0].began).toBeUndefined();
  await page.click('#undo');
  await expect(button(page)).toHaveText('Dinner done');
  await expect(row(page, 'e3')).toContainText('20:15–21:15'); // it runs again
  await expect.poll(() => lineOf(files, 'e2')).toContain('- [ ] 19:30–20:00 Dinner');
});

test('two Dones in a row: the second one began at the first', async ({ page }) => {
  const { service, files, until } = await open(page, '19:20');
  await button(page).click();
  await expect(status(page)).toHaveText(/^Climbing done/);
  await expect.poll(() => lineOf(files, 'e1')).toContain('ended:19:20');
  await until('19:58');
  await expect(button(page)).toHaveText('Dinner done');
  await button(page).click();
  await expect.poll(() => service.sent.length).toBe(2);
  expect(service.sent[1]).toMatchObject({ event: 'ge2', began: `${TODAY}T19:20`, ended: `${TODAY}T19:58` });
});

test('"Did it" on the running block ends it; one that is over does not offer it', async ({ page }) => {
  const { service, files } = await open(page, '19:45');
  await openBlock(page, 'Climbing');
  await expect(page.locator('#block-did')).toBeHidden(); // it counts as done already
  await openBlock(page, 'Dinner');
  await page.click('#block-did');
  await expect.poll(() => service.sent.map((s) => s.event)).toEqual(['ge2']);
  await expect.poll(() => lineOf(files, 'e2')).toContain('ended:19:45');
});

test('offline it keeps the time of the tap', async ({ page, context }) => {
  const { service, files, until } = await open(page, '20:25');
  await context.setOffline(true);
  service.offline(true);
  await button(page).click();
  await expect(status(page)).toHaveText('Dinner done, 1 other moved. Waits for a connection.');
  await expect(row(page, 'e2')).toHaveAttribute('data-state', 'done');
  await until('20:40');
  service.offline(false);
  await context.setOffline(false);
  await expect.poll(() => lineOf(files, 'e2')).toContain('- [x] 19:30–20:25 Dinner');
  expect(service.sent.at(-1).ended).toBe(`${TODAY}T20:25`);
});

test('signed out it is a tick, and the line says so', async ({ page }) => {
  const { service, files } = await open(page, '20:25', { signedIn: false });
  await button(page).click();
  await expect(status(page)).toHaveText('Dinner done. Sign in to the calendar to move the rest.');
  await page.clock.runFor(3000);
  await expect.poll(() => lineOf(files, 'e2')).toContain('- [x] 19:30–20:00 Dinner');
  expect(service.sent).toEqual([]);
});

const GYM = '---\ntype: routine-day\nroutine: gym\n---\n## Exercises\n| Exercise | Sets | Reps | Last weight | Last reps |\n|---|---|---|---|---|\n| Squat | 1 | 5 | 60 | 5 |\n\n## Changes\n\n## Log\n';
for (const [name, title, meta, tap, more, fill] of [
  ['Finish workout', 'Gym – Push', 'routine:gym split:"Push"', 'Finish workout', { 'routines/gym/Push.md': GYM }, async (page) => { await page.locator('#block li.set button').first().click(); }],
  ['Save session', 'Run', 'routine:running-cardio', 'Save session', { 'routines/running-cardio/running-cardio.md': '---\ntype: routine\n---\n## Log\n' }, async (page) => { await page.fill('#cardio-km', '5'); await page.fill('#cardio-time', '25:00'); }],
]) {
  test(`${name} ends the block`, async ({ page }) => {
    const { service, files } = await open(page, '18:50', { lines: [['e1', '17:45', '19:15', title, meta], ...LINES.slice(1)], more });
    await row(page, 'e1').locator('.row').click();
    await fill(page);
    await page.getByRole('button', { name: tap }).click();
    await expect(status(page)).toHaveText(new RegExp(`^${title} done`));
    await expect.poll(() => service.sent.map((s) => [s.kind, s.ended])).toEqual([['done', `${TODAY}T18:50`]]);
    await page.clock.runFor(5000);
    await expect.poll(() => lineOf(files, 'e1')).toMatch(/- \[x\] 17:45–18:50 .*ended:18:50/);
    await expect(page.locator('#undo')).toBeVisible();
  });
}

test('a workout with a set just ticked goes on, the rest moves, and after Undo it stays', async ({ page }) => {
  const lines = [['e1', '17:45', '19:15', 'Gym', 'routine:gym split:"Push"'], ...LINES.slice(1)];
  const { service, files, until } = await open(page, '19:00', { lines, more: { 'routines/gym/Push.md': GYM } });
  const planned = lineOf(files, 'e1');
  await row(page, 'e1').locator('.row').click();
  await page.locator('#block li.set button').first().click();
  await until('19:15');
  await expect(status(page)).toHaveText(/^Gym goes on until 19:45, \d others? moved/);
  await expect.poll(() => service.sent.map((s) => [s.kind, s.end])).toEqual([['move', `${TODAY}T19:45`]]);
  expect(service.sent[0].rest.blocks.length).toBeGreaterThan(0);
  await expect.poll(() => lineOf(files, 'e1')).toContain('17:45–19:45 Gym %%id:e1 routine:gym split:"Push" len:90%%');
  await page.click('#undo');
  await expect.poll(() => lineOf(files, 'e1')).toBe(planned);
  await expect.poll(() => service.events.get('ge1').end).toBe(`${TODAY}T19:15`);
  await until('19:30');
  expect(service.sent).toHaveLength(2); // the move and its Undo, nothing more
});

test('with an older service an unfinished workout is left as it is', async ({ page }) => {
  const lines = [['e1', '17:45', '19:15', 'Gym', 'routine:gym split:"Push"'], ...LINES.slice(1)];
  const { service, until } = await open(page, '19:00', { lines, can: ['done'], more: { 'routines/gym/Push.md': GYM } });
  await row(page, 'e1').locator('.row').click();
  await page.locator('#block li.set button').first().click();
  await until('19:17');
  expect(service.sent).toEqual([]);
});
