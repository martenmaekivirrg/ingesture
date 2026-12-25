// The pretend calendar service itself, asked by the app's own modules: what the other browser tests rest on.
import { test, expect } from '@playwright/test';
import { pretendService } from './service.mjs';

const DAY = 'schedule/2026/12-Dec/2026-12-23.md';
const FILE = [
  '---', 'date: 2026-12-23', 'revision: 1', '---',
  '- [ ] 17:00–18:00 Climbing %%id:e1 routine:climbing%%',
  '- [ ] 19:00–19:55 Essay · 2×25 %%id:e2 goal:"Test"%%',
  '',
].join('\n');
const events = () => [
  { id: 'climb', title: 'Climbing', start: '2026-12-23T17:00', end: '2026-12-23T18:00', block: '2026-12-23/e1' },
  { id: 'essay1', title: 'Essay', start: '2026-12-23T19:00', end: '2026-12-23T19:25', block: '2026-12-23/e2' },
  { id: 'essay2', title: 'Break', start: '2026-12-23T19:25', end: '2026-12-23T19:30', block: '2026-12-23/e2' },
  { id: 'essay3', title: 'Essay', start: '2026-12-23T19:30', end: '2026-12-23T19:55', block: '2026-12-23/e2' },
  { id: 'dentist', title: 'Dentist', start: '2026-12-23T15:00', end: '2026-12-23T15:30' },
  { id: 'choir_20261223T180000Z', title: 'Choir', start: '2026-12-23T20:00', end: '2026-12-23T21:00', repeats: true },
  { id: 'choir_20261230T180000Z', title: 'Choir', start: '2026-12-30T20:00', end: '2026-12-30T21:00', repeats: true },
  { id: 'maths', title: 'Maths', start: '2026-12-23T08:00', end: '2026-12-23T09:00', calendar: 'lessons@example.test' },
];
const RANGE = { from: '2026-12-23', to: '2026-12-31' };

let service;
let files;

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  files = { [DAY]: FILE };
  service = await pretendService(page, { events: events(), files });
  await page.goto('/');
});

/** Asks through the app's own login and client, as the app does. */
const ask = (page, path, action) => page.evaluate(async ([p, a]) => {
  const { createCalendar, newId } = await import('/lib/calendar-api.mjs');
  const { createLogin } = await import('/lib/calendar-login.mjs');
  const calendar = createCalendar({ login: createLogin({ storage: localStorage }) });
  return calendar[p](p === 'read' ? a : { id: newId(), ...a });
}, [path, action]);
const change = (page, kind, id, more = {}) => {
  const { calendar, etag } = service.events.get(id);
  return ask(page, 'change', { by: 'him', kind, calendar, event: id, etag, ...more });
};
const at = (day, start, end) => ({ start: `${day}T${start}`, end: `${day}T${end}` });
const starts = (...ids) => ids.map((id) => service.events.get(id).start.slice(5));

test('it reads in the real shape, and with a sync token only what changed', async ({ page }) => {
  const first = await ask(page, 'read', RANGE);
  expect(first.events).toHaveLength(8);
  expect(first.calendars.map((c) => [c.title, c.canEdit, c.schedule])).toEqual([['Me', true, false], ['Schedule', true, true], ['Lessons', false, false]]);
  expect(first.full).toHaveLength(3);
  expect(first.events.find((e) => e.id === 'dentist')).toEqual({
    calendar: 'me@example.test', id: 'dentist', etag: '"1"', title: 'Dentist', ...at('2026-12-23', '15:00', '15:30'),
    description: '', place: '', block: null, repeats: false, guests: 0, gone: false, canEdit: true,
  });
  for (const e of first.events) expect(service.events.get(e.id)).toEqual(e);
  expect((await ask(page, 'read', { from: '2026-12-30', to: '2026-12-30' })).events.map((e) => e.start)).toEqual(['2026-12-30T20:00']);

  await service.outside('dentist', at('2026-12-23', '16:00', '16:30'));
  await service.outside('climb', { gone: true });
  const next = await ask(page, 'read', { ...RANGE, sync: first.sync });
  expect(next.events.map((e) => [e.id, e.start])).toEqual([['dentist', '2026-12-23T16:00']]);
  expect(next.gone.map((e) => e.id)).toEqual(['climb']);
  expect(next.full).toEqual([]);
});

test('a move changes the event and the day file; an old version is refused; undo takes it back', async ({ page }) => {
  const old = service.events.get('climb').etag;
  const moved = await change(page, 'move', 'climb', at('2026-12-23', '18:00', '19:00'));
  expect(moved).toMatchObject({ ok: true, event: { id: 'climb', start: '2026-12-23T18:00', was: old, schedule: true } });
  expect(service.events.get('climb')).toMatchObject({ start: '2026-12-23T18:00', etag: moved.event.etag });
  await expect.poll(() => files[DAY]).toContain('18:00–19:00 Climbing');

  const refused = await change(page, 'move', 'climb', { etag: old, ...at('2026-12-23', '12:00', '13:00') });
  expect(refused).toMatchObject({ ok: false, kind: 'changed', event: { start: '2026-12-23T18:00' } });

  expect(await ask(page, 'undo', { of: service.sent[0].id })).toMatchObject({ ok: true, event: { start: '2026-12-23T17:00' } });
  await expect.poll(() => files[DAY]).toBe(FILE);
  expect(service.sent.map((a) => a.kind ?? 'undo')).toEqual(['move', 'move', 'undo']);

  const next = DAY.replace('-23.md', '-24.md'); // a day without a file yet
  await change(page, 'move', 'climb', at('2026-12-24', '10:00', '11:00'));
  expect(files[next]).toContain('10:00–11:00 Climbing');
  expect(files[DAY]).toContain('- [>] 17:00–18:00 Climbing');
  await ask(page, 'undo', { of: service.sent.at(-1).id });
  expect(files).toEqual({ [DAY]: FILE });
  expect(service.puts).toEqual([]); // the service wrote the files, not the app
});

test('a Pomodoro block moves whole, and "all" the whole series', async ({ page }) => {
  await change(page, 'move', 'essay3', at('2026-12-23', '21:00', '21:55'));
  expect(starts('essay1', 'essay2', 'essay3')).toEqual(['12-23T21:00', '12-23T21:25', '12-23T21:30']);

  const choir = ['choir_20261223T180000Z', 'choir_20261230T180000Z'];
  await change(page, 'move', choir[0], { scope: 'all', ...at('2026-12-23', '18:30', '19:30') });
  expect(starts(...choir)).toEqual(['12-23T18:30', '12-30T18:30']);
  await change(page, 'delete', choir[0], { scope: 'all' });
  expect(choir.some((id) => service.events.has(id))).toBe(false);
  await ask(page, 'undo', { of: service.sent.at(-1).id });
  expect(starts(...choir)).toEqual(['12-23T18:30', '12-30T18:30']);

  // Once a single day was changed, the series no longer goes as one.
  await change(page, 'move', choir[1], at('2026-12-30', '12:00', '13:00'));
  expect(starts(...choir)).toEqual(['12-23T18:30', '12-30T12:00']);
  expect(await change(page, 'delete', choir[0], { scope: 'all' })).toMatchObject({ ok: false, kind: 'series' });
});

test('it says no as the real one does, and when a test tells it to', async ({ page }) => {
  expect(await change(page, 'delete', 'maths')).toMatchObject({ ok: false, kind: 'refused' });
  const dentist = service.events.get('dentist');
  await service.outside('dentist', { gone: true });
  expect(await ask(page, 'change', { by: 'him', kind: 'delete', calendar: dentist.calendar, event: 'dentist', etag: dentist.etag })).toMatchObject({ ok: false, kind: 'gone' });

  service.fail('busy');
  expect(await change(page, 'delete', 'climb')).toMatchObject({ ok: false, kind: 'busy' });
  service.fail(null);
  expect(await change(page, 'delete', 'climb')).toMatchObject({ ok: true, event: { gone: true } });

  service.fail('signedOut'); // the login ended: the phone forgets it
  expect(await ask(page, 'read', RANGE)).toEqual({ ok: false, kind: 'signedOut', unsent: true });
  expect(await page.evaluate(() => localStorage.getItem('ingesture.calendar'))).toBeNull();
  await page.reload();
  expect(await page.evaluate(() => localStorage.getItem('ingesture.calendar'))).toBeNull();
});

test('offline nothing arrives; a slow answer comes when it is let go', async ({ page }) => {
  service.offline(true);
  expect(await change(page, 'delete', 'climb')).toEqual({ ok: false, kind: 'network' });
  expect([service.sent.length, service.events.has('climb')]).toEqual([0, true]);
  service.offline(false);

  service.delay(15000);
  let answer = null;
  const asking = change(page, 'delete', 'climb').then((a) => { answer = a; });
  await expect.poll(() => service.events.has('climb')).toBe(false); // done in Google, not yet told
  expect(answer).toBeNull();
  service.delay(0);
  await asking;
  expect(answer.ok).toBe(true);
});

test('a test can start signed out', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, serviceWorkers: 'block' });
  const other = await pretendService(page, { signedIn: false });
  await page.goto('/');
  expect(await ask(page, 'read', RANGE)).toEqual({ ok: false, kind: 'signedOut', unsent: true });
  expect(other.asked).toEqual([]);
  await page.close();
});
