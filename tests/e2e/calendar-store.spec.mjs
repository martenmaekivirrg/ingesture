// When the app reads his calendar and sends what waits. What is shown of it is in workspace.spec.mjs.
import { test, expect } from '@playwright/test';
import { pretendService } from './service.mjs';

const GYM = { id: 'gym', title: 'Gym', start: '2026-12-23T17:00', end: '2026-12-23T18:00', block: '2026-12-23/e1' };

// Of December only: which other days are read is for the views to say.
const reads = () => service.asked.filter((a) => a.path === 'read' && a.body.from === '2026-12-01').map((a) => Object.keys(a.body.sync).length);
/** The ids of what a database of the app holds. */
const onPhone = (page, name) => page.evaluate(async (db) => {
  const { idbStore } = await import('/lib/queue.mjs');
  return (await idbStore(db).all()).map((i) => i.id).sort();
}, name);
/** A change that was made in an earlier visit and still waits. */
const leaveWaiting = (page, id, etag) => page.evaluate(async (action) => {
  const { idbStore } = await import('/lib/queue.mjs');
  await idbStore('ingesture-calendar').add({ id: action.id, path: 'change', action, refused: null, fileTries: 0, createdAt: 1 });
}, { id, by: 'him', kind: 'move', calendar: 'schedule', event: 'gym', etag, start: '2026-12-23T18:00', end: '2026-12-23T19:00' });

let service;
test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.install({ time: new Date('2026-12-23T08:00:00Z') });
  service = await pretendService(page, { events: [GYM] });
  await page.goto('/');
  await expect.poll(() => onPhone(page, 'ingesture-events')).toEqual(expect.arrayContaining(['2026-12', 'calendars']));
  await page.waitForTimeout(200); // what else is read on opening
});

test('opening reads the month once, and then only what changed', async ({ page }) => {
  const opened = reads(); // how many tokens each of them had
  expect(opened[0]).toBe(0);
  expect(opened.slice(1)).not.toContain(0);
  await page.reload();
  await expect.poll(() => reads().length).toBeGreaterThan(opened.length);
  expect(reads().slice(1)).not.toContain(0);
});

test('coming back after a minute reads again, sooner it does not', async ({ page }) => {
  const comeBack = () => page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
  const { length } = reads();
  await page.clock.fastForward(30000);
  await comeBack();
  await page.waitForTimeout(200);
  expect(reads().length).toBe(length);
  await page.clock.fastForward(31000);
  await comeBack();
  await expect.poll(() => reads().length).toBeGreaterThan(length);
});

for (const [when, act] of [
  ['the app opens', (page) => page.reload()],
  ['the connection returns', (page) => page.evaluate(() => { window.dispatchEvent(new Event('online')); })],
  ['he comes back to the app', (page) => page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); })],
]) {
  test(`what waits goes out when ${when}`, async ({ page }) => {
    await leaveWaiting(page, '00000000-0000-4000-8000-000000000001', service.events.get('gym').etag);
    await act(page);
    await expect.poll(() => service.sent.length).toBe(1);
    await expect.poll(() => onPhone(page, 'ingesture-calendar')).toEqual([]);
    expect(service.events.get('gym').start).toBe('2026-12-23T18:00');
  });
}

test('signing out takes the events off the phone, signing in brings them back', async ({ page }) => {
  await page.click('#open-look');
  await page.click('#open-settings');
  await page.click('#calendar-sign-out');
  await expect.poll(() => onPhone(page, 'ingesture-events')).toEqual([]);
  await page.fill('#calendar-email', 'me@example.test');
  await page.fill('#calendar-password', 'right');
  await page.click('#calendar-sign-in');
  await expect.poll(() => onPhone(page, 'ingesture-events')).toEqual(expect.arrayContaining(['2026-12', 'calendars']));
});

test('signing in again after the login ended by itself starts with an empty calendar', async ({ page }) => {
  await page.evaluate(() => localStorage.removeItem('ingesture.calendar'));
  await page.reload();
  expect(await onPhone(page, 'ingesture-events')).toContain('2026-12');
  const { length } = reads();
  await page.click('#open-look');
  await page.click('#open-settings');
  await page.fill('#calendar-email', 'me@example.test');
  await page.fill('#calendar-password', 'right');
  await page.click('#calendar-sign-in');
  await expect.poll(() => reads().slice(length)[0]).toBe(0); // read whole, not what changed
});

test('the connection returns: the calendar is read again', async ({ page }) => {
  const { length } = reads();
  await page.evaluate(() => { window.dispatchEvent(new Event('online')); });
  await expect.poll(() => reads().length).toBeGreaterThan(length);
});

test('a read that failed does not count: coming back soon tries again', async ({ page }) => {
  await page.clock.fastForward(61000);
  const comeBack = () => page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
  service.offline(true);
  await comeBack();
  await page.waitForTimeout(200);
  service.offline(false);
  const { length } = reads();
  await comeBack();
  await expect.poll(() => reads().length).toBeGreaterThan(length);
});
