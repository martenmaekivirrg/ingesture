// A move repairs the rest of the day: the others go with it, and what has no room asks him. All of it is made up.
import { test, expect } from '@playwright/test';
import { pretendService } from './service.mjs';
import { row, status, openBlock, openChat, moveTo } from './ui.mjs';

const TODAY = '2026-12-23';
const at = (start, end, day = TODAY) => ({ start: `${day}T${start}`, end: `${day}T${end}` });
const pathOf = (day) => `schedule/2026/12-Dec/${day}.md`;
const DAY = pathOf(TODAY);
const HEAD = ['---', `date: ${TODAY}`, 'revision: 1', 'wake: 07:00', 'until: 23:00', '---'];
const LINES = [
  ['e1', '14:00', '15:30', 'Gym', 'routine:gym'],
  ['e2', '18:00', '19:00', 'Essay', 'goal:"Test"'],
  ['e3', '19:30', '20:00', 'Dinner', 'routine:meal-prep'],
  ['e4', '20:15', '21:15', 'Math olympiad', 'goal:"Olympiad"'],
  ['e5', '22:00', '22:30', 'Shower', 'routine:evening evening:yes'],
];
const fileOf = (lines, head = HEAD) => [...head, ...lines.map(([id, start, end, title, meta]) => `- [ ] ${start}–${end} ${title} %%id:${id} ${meta}%%`), ''].join('\n');
const eventsOf = (lines) => lines.map(([id, start, end, title]) => ({ id: `g${id}`, title, ...at(start, end), block: `${TODAY}/${id}` }));
const FILM = { id: 'film', title: 'Film', ...at('16:00', '17:45') };

async function open(page, { lines = LINES, events = [], can = ['rest', 'done'], head, tail = '', now = `${TODAY}T10:00:00Z`, ...rest } = {}) {
  await page.clock.install({ time: new Date(now) }); // 12:00 in Tallinn
  const files = { [DAY]: fileOf(lines, head) + tail, [pathOf('2026-12-24')]: '---\ndate: 2026-12-24\nwake: 07:00\n---\n' };
  const service = await pretendService(page, { events: [...eventsOf(lines), ...events], files, can, now: () => Date.parse(now), ...rest });
  await page.goto('/', { waitUntil: 'networkidle' });
  await expect(row(page, 'e1')).toBeVisible();
  return { service, files };
}
/** The planned blocks of the day on screen, each with its time. */
const times = (page) => page.locator('#schedule-items li[data-id]').evaluateAll((list) => list.map((li) => `${li.querySelector('.time').textContent} ${li.querySelector('.title').textContent}`));
const move = async (page, name, time) => { await openBlock(page, name); await moveTo(page, TODAY, time); };
const lineOf = (files, id) => files[DAY].split('\n').find((l) => l.includes(`id:${id} `));

test.beforeEach(({ context }) => context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort()));

test('a drag moves the others at once, and Undo brings every one back', async ({ page }) => {
  const { service, files } = await open(page, { lines: LINES.map((l) => (l[0] === 'e1' ? ['e1', '16:30', '18:00', ...l.slice(3)] : l)) });
  const before = await times(page);
  const box = await row(page, 'e1').locator('.title').boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: box.x + 15, y }] });
  const y = box.y + box.height / 2;
  service.delay(1500);
  await touch('touchStart', y);
  await expect(page.locator('.ghost')).toHaveCount(1);
  for (let i = 1; i <= 6; i++) await touch('touchMove', y + 12 * i);
  await expect(page.locator('#huge')).toHaveText('18:00');
  await touch('touchEnd');
  await expect(row(page, 'e1').locator('.time')).toHaveText('18:00');
  await expect(row(page, 'e2').locator('.time')).not.toHaveText('18:00'); // Google has not answered
  await expect(status(page)).toHaveText('Gym moved to 18:00, 1 other moved');
  await expect.poll(() => service.sent[0]?.rest?.blocks.map((b) => b.block)).toEqual([`${TODAY}/e2`]);
  await expect.poll(() => lineOf(files, 'e2')).not.toContain('18:00–19:00');
  await page.click('#undo');
  await expect.poll(() => times(page)).toEqual(before);
  await expect.poll(() => files[DAY]).toContain('- [ ] 18:00–19:00 Essay');
  expect(service.events.get('ge2').start).toBe(`${TODAY}T18:00`);
});

test('of a repeating event only this one: the others make room for it', async ({ page }) => {
  const { service } = await open(page, { events: [{ ...FILM, id: 'choir_1', title: 'Choir', repeats: true }] });
  await move(page, 'Choir', '18:00');
  await page.getByRole('button', { name: 'Only this one' }).click();
  await expect(status(page)).toHaveText(/^Choir moved to 18:00, only this one|^Choir moved to 18:00, \d others? moved/);
  await expect.poll(() => service.sent[0]?.scope).toBe('one');
  expect(service.sent[0].rest.blocks.length).toBeGreaterThan(0);
});

// Every free minute has something of his own in it, so what gives way finds no place.
const FULL = [
  { id: 'a', title: 'Work', ...at('07:00', '14:00') }, { id: 'b', title: 'Visit', ...at('15:30', '18:00') },
  { id: 'c', title: 'Talk', ...at('19:00', '19:30') }, { id: 'd', title: 'Call', ...at('21:15', '22:00') },
];
const card = (page) => page.locator('#no-room');
async function crowd(page) {
  const all = await open(page, { events: [...FULL, { id: 'guest', title: 'Guest', ...at('12:30', '13:30') }] });
  await move(page, 'Guest', '20:15');
  return all;
}

test('no room: not placed at once, and the card stands until he answers, over a reload too; Undo takes it away', async ({ page }) => {
  const { service, files } = await crowd(page);
  await expect(row(page, 'e4')).toHaveAttribute('data-state', 'unplaced');
  await expect(page.locator('#nav-chat')).toHaveText('1 question for you');
  await expect.poll(() => lineOf(files, 'e4')).toContain('- [>]');
  await openChat(page);
  await expect(card(page)).toContainText('No room for Math olympiad today.');
  await page.click('#undo');
  await expect(card(page)).toBeHidden();
  await expect.poll(() => lineOf(files, 'e4')).toContain('- [ ] 20:15–21:15');
  expect(service.events.get('ge4').start).toBe(`${TODAY}T20:15`);
});

for (const [button, line, then] of [
  ['Leave it out', 'Math olympiad left out today', /- \[>\] .*left:yes/],
  ['Skip', 'Math olympiad skipped', /- \[-\] /],
]) {
  test(`no room: ${button}`, async ({ page }) => {
    const { service, files } = await crowd(page);
    await expect.poll(() => lineOf(files, 'e4')).toContain('- [>]');
    await page.reload({ waitUntil: 'networkidle' });
    await openChat(page);
    await expect(card(page)).toBeVisible();
    await card(page).getByRole('button', { name: button }).click();
    await expect(card(page)).toBeHidden();
    await expect(status(page)).toHaveText(line);
    await page.clock.runFor(65000); // it is saved when Undo has gone
    await expect.poll(() => lineOf(files, 'e4')).toMatch(then);
    await page.reload({ waitUntil: 'networkidle' });
    await expect(row(page, 'e1')).toBeVisible();
    await expect(card(page)).toBeHidden();
    expect(service.sent).toHaveLength(1);
  });
}

test('no room: Another day asks the planner', async ({ page }) => {
  const { service, files } = await crowd(page);
  await expect.poll(() => lineOf(files, 'e4')).toContain('- [>]');
  await openChat(page);
  await card(page).getByRole('button', { name: 'Another day' }).click();
  await expect(card(page)).toBeHidden();
  await expect(status(page)).toHaveText('Math olympiad moved to tomorrow');
  await page.clock.runFor(90000);
  await expect.poll(() => service.puts.filter((p) => p.path.startsWith('schedule/inbox/')).map((p) => p.text).join()).toContain('Math olympiad');
  expect(lineOf(files, 'e4')).not.toContain('[-]');
});

test('a run 30 minutes after dinner is moved, and the line says it; the evening stays where it is', async ({ page }) => {
  const run = ['e6', '12:30', '13:15', 'Run', 'routine:running-cardio'];
  const { service } = await open(page, { lines: [run, LINES[2], LINES[4], ['e1', '16:00', '17:00', 'Gym', 'routine:gym']] });
  await move(page, 'Run', '20:30');
  await expect(status(page)).toHaveText(/^Run moved to 20:30(, \d others? moved)?, 30 minutes after dinner$/);
  await expect(row(page, 'e5').locator('.time')).toHaveText('22:00');
  await expect.poll(() => service.sent.length).toBe(1);
  expect((service.sent[0].rest?.blocks ?? []).some((b) => b.block.endsWith('/e5'))).toBe(false);
});

test('his own event on an evening routine: the routine stays, and the line names it', async ({ page }) => {
  await open(page, { events: [FILM] });
  await move(page, 'Film', '21:30');
  await expect(status(page)).toHaveText('Film moved to 21:30, on top of Shower');
  await expect(row(page, 'e5').locator('.time')).toHaveText('22:00');
});

test('late in the evening nothing else can move: the move is made alone, and nothing is said of others', async ({ page }) => {
  const { service } = await open(page, { now: `${TODAY}T19:40:00Z`, events: [{ id: 'tea', title: 'Tea', ...at('22:50', '23:00') }] }); // 21:40
  await move(page, 'Tea', '23:15');
  await expect(status(page)).toHaveText('Tea moved to 23:15');
  await expect.poll(() => service.sent.length).toBe(1);
  expect(service.sent[0].rest).toBeUndefined();
});

test('an older service gets the move alone, as before', async ({ page }) => {
  const { service } = await open(page, { can: [] });
  await move(page, 'Gym', '18:00');
  await expect(status(page)).toHaveText('Gym moved to 18:00');
  await expect.poll(() => service.sent.length).toBe(1);
  expect(service.sent[0].rest).toBeUndefined();
  await expect(row(page, 'e2').locator('.time')).toHaveText('18:00');
});

test('signed out a move is a request to the planner, as before', async ({ page }) => {
  const { service } = await open(page, { signedIn: false });
  await openBlock(page, 'Essay');
  await moveTo(page, TODAY, '16:00');
  await expect(status(page)).toHaveText('Essay moved to 16:00');
  await page.clock.runFor(90000);
  await expect.poll(() => service.puts.filter((p) => p.path.startsWith('schedule/inbox/')).length).toBe(1);
  expect(service.sent).toEqual([]);
});

test('"reorganize my day" is done at once: the chat closes and keeps what came of it; a wish goes to the planner', async ({ page }) => {
  const { service } = await open(page, { lines: LINES.map((l) => (l[0] === 'e2' ? ['e2', '15:00', '16:00', ...l.slice(3)] : l)), tail: '\n## Matters\n1. e4\n2. e1\n' });
  await page.click('#agenda-toggle');
  await expect(page.locator('#agenda-list li')).toHaveText([/^Math olympiad/, /^Gym/]);
  await openChat(page);
  await page.fill('#text', 'reorganize my day');
  await page.click('#send');
  await expect(page.locator('#chat')).toBeHidden();
  await expect(status(page)).toHaveText(/^The day is in order/);
  await expect.poll(() => service.sent.map((s) => s.kind)).toEqual(['repair']);
  await openChat(page);
  await expect(page.locator('#talk li').last()).toContainText(/reorganize my day.*The day is in order/);
});

test('a block he moved says so', async ({ page }) => {
  await open(page, { lines: LINES.map((l) => (l[0] === 'e2' ? ['e2', '18:00', '19:00', 'Essay', 'goal:"Test" asked:18:00 why:"after the film"'] : l)) });
  await openBlock(page, 'Essay');
  await expect(row(page, 'e2')).toContainText('You put it at 18:00');
  await expect(row(page, 'e2')).toContainText('After the film');
});
