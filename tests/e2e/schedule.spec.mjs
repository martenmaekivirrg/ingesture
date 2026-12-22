import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { row, openBlock, openWeek, openDay, openGoals, openChat, say, message, status, panel } from './ui.mjs';

const SETTINGS = { owner: 'martenmaekivirrg', repo: 'm6nsa-vault', branch: 'main', token: 'test-token' };
const CONTENTS = '/repos/martenmaekivirrg/m6nsa-vault/contents/';
const DAY = 'schedule/2026/11-Nov/2026-11-28.md';
const YESTERDAY = 'schedule/2026/11-Nov/2026-11-27.md';
// The checkout may have CRLF (core.autocrlf); the day file on GitHub is LF.
const FIXTURE = readFileSync(new URL('../../fixtures/schedule/2026-11-28.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
// The routine re-planned the day: e1 is gone, revision went up.
const WITHOUT_E1 = FIXTURE
  .replace('revision: 2', 'revision: 3')
  .replace(/^- \[ \] 17:00.*\n/m, '');
// The same plan a day earlier: every block has ended by now.
const YESTERDAY_FILE = FIXTURE.replace('date: 2026-11-28', 'date: 2026-11-27');
// Today with a breakfast that ended at 09:30 (it is 12:00), never ticked.
const WITH_BREAKFAST = FIXTURE.replace('- [ ] 17:00', '- [ ] 09:00–09:30 Breakfast %%id:e4 routine:meal-prep%%\n- [ ] 17:00');

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const unb64 = (s) => Buffer.from(s || '', 'base64').toString('utf8');

async function withToken(page) {
  await page.addInitScript((s) => localStorage.setItem('ingesture.settings', JSON.stringify(s)), SETTINGS);
}

// Answers GitHub Contents GETs from `files` ({ path: { text, sha } }, 404 when absent) and
// records every PUT. `conflictOnce(files)` makes the first PUT answer 409 after letting the
// test change `files`, like the routine committing a new revision in between.
async function mockRepo(page, files, { conflictOnce } = {}) {
  const log = { gets: [], puts: [] };
  await page.route('https://api.github.com/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = decodeURIComponent(url.pathname.slice(CONTENTS.length));
    if (req.method() === 'GET') {
      log.gets.push(path);
      const f = files[path];
      // A folder: GitHub answers with an array of its entries (here: every file under it).
      const inside = Object.keys(files).filter((k) => k.startsWith(`${path}/`) && !k.slice(path.length + 1).includes('/'));
      if (!f && inside.length) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(inside.map((k) => ({ name: k.split('/').pop(), path: k, type: 'file', sha: files[k].sha }))) });
        return;
      }
      if (!f) { await route.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' }); return; }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ path, sha: f.sha, encoding: 'base64', content: b64(f.text) }) });
      return;
    }
    const body = JSON.parse(req.postData() || '{}');
    log.puts.push({ path, auth: req.headers().authorization, body, text: unb64(body.content) });
    if (conflictOnce && log.puts.length === 1) {
      conflictOnce(files);
      await route.fulfill({ status: 409, contentType: 'application/json', body: '{"message":"sha mismatch"}' });
      return;
    }
    files[path] = { text: unb64(body.content), sha: `sha-after-${log.puts.length}` };
    await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ content: { path } }) });
  });
  return log;
}

async function offline(page) {
  await page.unroute('https://api.github.com/**');
  await page.route('https://api.github.com/**', (r) => r.abort('internetdisconnected'));
}

async function openSchedule(page) {
  await page.goto('/');
}

const blocks = (page) => page.locator('#schedule-items li[data-id]');
const ticks = async (page, day = '2026-11-28') => JSON.parse(await page.evaluate((d) => localStorage.getItem(`ingesture.ticks.${d}`), day));

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.setFixedTime('2026-11-28T10:00:00Z'); // 12:00 in Tallinn
  await withToken(page);
});

test("the app opens on today's schedule from the year/month folder", async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.locator('#today')).toHaveText('Saturday, 28 November');
  await expect(page.locator('#lead')).toHaveText('Free now, next is');
  await expect(page.locator('#huge')).toHaveText('17:00');
  await expect(page.locator('#headline')).toHaveText('Essay writing (Cambridge) · 2×25');
  await expect(page.locator('#subline')).toHaveText('in 5 h, until 18:00');
  await expect(blocks(page)).toHaveCount(3);
  await expect(page.locator('#goals-view')).toBeHidden();
  await expect(page.locator('#chat')).toBeHidden();
  await expect(row(page, 'e1')).toHaveAttribute('data-state', 'open'); // 17:00, still ahead
  await expect(row(page, 'e2')).toHaveAttribute('data-state', 'done');
  await expect(row(page, 'e3')).toHaveAttribute('data-state', 'skipped');
  await expect(row(page, 'e3')).toContainText('skipped by you');
  await openBlock(page, 'Easy run 6 km');
  await expect(page.locator('#place')).toContainText('You skipped it: town with friends');
  await expect(page.locator('#skip-reason')).toHaveValue('town with friends');
  expect(log.gets).toContain(DAY);
});

test('the day opens at the current time, with what has passed above it', async ({ page }) => {
  const line = (h, id) => `- [ ] ${String(h).padStart(2, '0')}:00–${String(h).padStart(2, '0')}:50 Lesson ${id} %%id:${id}%%`;
  const lines = Array.from({ length: 21 }, (_, i) => line(i + 1, `m${i + 1}`)).join('\n');
  await mockRepo(page, { [DAY]: { text: `---\ndate: 2026-11-28\nrevision: 1\n---\n${lines}\n`, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.locator('#schedule-items .now').first()).toBeInViewport();
  await expect(row(page, 'm6')).not.toBeInViewport();
  await expect(row(page, 'm13')).toBeInViewport();
});

test('a block that has ended counts as done without a tick', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' }, [YESTERDAY]: { text: YESTERDAY_FILE, sha: 'sha-y' } });
  await openSchedule(page);
  await openDay(page, '2026-11-27');
  await expect(row(page, 'e1')).toHaveAttribute('data-state', 'done');
  await expect(row(page, 'e3')).toHaveAttribute('data-state', 'skipped'); // a skip stays a skip
  await openGoals(page);
  await expect(row(page, 't1')).toHaveAttribute('data-state', 'open'); // goals never tick themselves
});

test('missing day shows the empty message', async ({ page }) => {
  await mockRepo(page, {});
  await openSchedule(page);
  await expect(page.locator('#day-empty')).toHaveText('Nothing planned. The routine plans at 06:30, or write below and it plans now.');
  await expect(page.locator('#headline')).toHaveText('Nothing planned');
  await expect(blocks(page)).toHaveCount(0);
});

test('words from the vault are shown as text, on every view', async ({ page }) => {
  const evil = '<img src=x onerror="window.pwned=1">';
  const text = FIXTURE.replace('Essay writing (Cambridge)', `${evil} essay`).replace('Cambridge mock test', `${evil} step`).replace('Why the schedule', `${evil} note`);
  await mockRepo(page, {
    [DAY]: { text, sha: 'sha-1' },
    'schedule/inbox/2026-11-28-113000-schedule.md': { text: INBOX_REQUEST.replace('no gym today', evil), sha: 'sha-req' },
  });
  await openSchedule(page);
  await expect(page.locator('#headline')).toContainText('<img');
  await openBlock(page, `${evil} essay · 2×25`);
  await openChat(page);
  await expect(page.locator('#talk')).toContainText('<img');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await openWeek(page);
  await expect(page.locator('.week-day[data-day="2026-11-28"] .names')).toContainText('<img');
  await openGoals(page);
  await expect(page.locator('#goal-items')).toContainText('<img');
  await expect(page.locator('#app img:not(#photo-preview)')).toHaveCount(0);
  expect(await page.evaluate(() => window.pwned)).toBeUndefined();
});

test('sending a request PUTs schedule/inbox with the schedule commit', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await openChat(page);
  await expect(page.locator('#text')).toBeFocused();
  await expect(page.locator('#send')).toBeDisabled();
  await say(page, 'Move the run to tomorrow morning');
  await expect(status(page)).toHaveText('✓ sent — the schedule updates in a few minutes');
  expect(log.puts).toHaveLength(1);
  const [put] = log.puts;
  expect(put.path).toMatch(/^schedule\/inbox\/\d{4}-\d{2}-\d{2}-\d{6}-schedule\.md$/);
  expect(put.body.message).toBe(`ingesture: schedule ${put.path.split('/').pop().replace('.md', '')}`);
  expect(put.text).toContain('source: schedule');
  expect(put.text).toContain('Move the run to tomorrow morning');
  await expect(page.locator('#text')).toHaveValue('');
  await expect(message(page, 'Move the run')).toHaveCount(1); // once, though GitHub lists it now as well
  await expect(message(page, 'Move the run')).toContainText('Sent to your planner.');
});

const INBOX_REQUEST = '---\ncaptured: 2026-11-28T11:30:00+02:00\nsource: schedule\n---\nno gym today\n';
const SCHEDULE_LOG = [
  '%% One line per routine run. %%',
  '- 2026-11-28 06:31 morning → [[2026-11-28]] rev 2: planned the day',
  '- 2026-11-28 10:01 request → [[2026-11-28]] rev 3: 2026-11-28-100000-schedule "dentist 6-7:30pm" → Dentist 18:00–19:30 added; no task changes',
  '',
].join('\n');

test('the chat shows a handled and a waiting request, oldest first', async ({ page }) => {
  await mockRepo(page, {
    [DAY]: { text: FIXTURE, sha: 'sha-1' },
    'schedule/log.md': { text: SCHEDULE_LOG, sha: 'sha-log' },
    'schedule/inbox/.gitkeep': { text: '', sha: 'sha-keep' },
    'schedule/inbox/2026-11-28-113000-schedule.md': { text: INBOX_REQUEST, sha: 'sha-req' },
  });
  await openSchedule(page);
  await openChat(page);
  const items = page.locator('#talk > li');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toHaveAttribute('data-state', 'handled');
  await expect(items.nth(0)).toContainText('10:00');
  await expect(items.nth(0)).toContainText('dentist 6-7:30pm');
  await expect(items.nth(0)).toContainText('Dentist 18:00–19:30 added');
  await expect(items.nth(1)).toHaveAttribute('data-state', 'waiting');
  await expect(items.nth(1)).toContainText('no gym today');
});

test('an offline request is kept on the phone', async ({ page, context }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(blocks(page)).toHaveCount(3);
  await context.setOffline(true);
  await offline(page);
  await say(page, 'Add reading at 20:00');
  await expect(status(page)).toHaveText('Saved on this phone. It will send when you are online.');
  await expect(message(page, 'Add reading')).toContainText('Kept on this phone until you are online.');
});

test('a skip is saved by itself with its reason, and the cursor stays', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: WITH_BREAKFAST, sha: 'sha-1' } });
  await openSchedule(page);
  await openBlock(page, 'Breakfast');
  await page.click('#block-skip');
  await expect(row(page, 'e4')).toHaveAttribute('data-state', 'skipped');
  await page.locator('#skip-reason').click();
  await page.keyboard.type('late');
  await expect.poll(() => log.puts.at(-1)?.text ?? '').toContain('- [-] 09:00–09:30 Breakfast %%id:e4 routine:meal-prep skip:"late"%%');
  const [put] = log.puts;
  expect(put.path).toBe(DAY);
  expect(put.body.sha).toBe('sha-1');
  expect(put.body.message).toBe('ingesture: checklist 2026-11-28');
  expect(put.body.branch).toBe('main');
  await expect.poll(() => ticks(page)).toBeNull();
  await expect(row(page, 'e4')).toHaveAttribute('data-unsaved', 'false');
  await expect(page.locator('#skip-reason')).toBeFocused();
  await expect(page.locator('#skip-reason')).toHaveValue('late');
});

test('Did it on a block that is still ahead saves it as done', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await openBlock(page, 'Essay writing (Cambridge) · 2×25');
  await page.click('#block-did');
  await expect(row(page, 'e1')).toHaveAttribute('data-state', 'done');
  await expect.poll(() => log.puts.length).toBe(1);
  expect(log.puts[0].text).toBe(FIXTURE.replace('- [ ] 17:00–18:00', '- [x] 17:00–18:00'));
});

test('a block ticked too early can be opened again', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await openBlock(page, 'Dinner'); // [x] in the file, 18:00 is still ahead
  await page.getByRole('button', { name: 'Not done yet' }).click();
  await expect(row(page, 'e2')).toHaveAttribute('data-state', 'open');
  await expect(status(page)).toHaveText('✓ saved');
  expect(log.puts[0].text).toContain('- [ ] 18:00–18:45 Dinner %%id:e2 routine:meal-prep%%');
});

test('a tap undone before the save sends nothing', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await openBlock(page, 'Essay writing (Cambridge) · 2×25');
  await page.click('#block-did');
  await page.click('#undo');
  await page.waitForTimeout(2000);
  expect(log.puts).toHaveLength(0);
  expect(await ticks(page)).toBeNull();
});

test('a skip made offline stays on the phone and is saved when back online', async ({ page, context }) => {
  await mockRepo(page, { [DAY]: { text: WITH_BREAKFAST, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(blocks(page)).toHaveCount(4);
  await offline(page);
  await openBlock(page, 'Breakfast');
  await page.click('#block-skip');
  await expect(status(page)).toHaveText('Breakfast skipped. Offline: kept on this phone.');
  expect(await ticks(page)).toEqual({ e4: { state: 'skipped' } });
  await expect(row(page, 'e4')).toHaveAttribute('data-unsaved', 'true');
  await page.unroute('https://api.github.com/**');
  const log = await mockRepo(page, { [DAY]: { text: WITH_BREAKFAST, sha: 'sha-1' } });
  await context.setOffline(true);
  await context.setOffline(false); // fires 'online'
  await expect(status(page)).toHaveText('Breakfast skipped');
  expect(log.puts[0].text).toContain('- [-] 09:00–09:30 Breakfast');
});

test('a change not saved yet is still there after a reload, and is saved then', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await openGoals(page);
  await expect(page.locator('#goal-items li.step')).toHaveCount(1);
  await offline(page);
  await page.getByRole('checkbox', { name: /Cambridge mock test/ }).click();
  await expect(status(page)).toHaveText(/^Offline/);
  await page.unroute('https://api.github.com/**');
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await page.reload();
  await openGoals(page);
  await expect(page.getByRole('checkbox', { name: /Cambridge mock test/ })).toBeChecked();
  await expect(status(page)).toHaveText('✓ saved');
  expect(log.puts[0].text).toContain('- [x] Cambridge mock test');
});

test('sha conflict re-applies the changes and reports missing items', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } }, {
    conflictOnce: (files) => { files[DAY] = { text: WITHOUT_E1, sha: 'sha-2' }; },
  });
  await openSchedule(page);
  await openBlock(page, 'Essay writing (Cambridge) · 2×25');
  await page.click('#block-did');
  await openBlock(page, 'Dinner'); // both taps go in one save
  await page.getByRole('button', { name: 'Not done yet' }).click();
  await expect(status(page)).toHaveText(
    'Saved. The schedule changed meanwhile; these were no longer in it: 17:00–18:00 Essay writing (Cambridge) · 2×25',
  );
  expect(log.puts).toHaveLength(2);
  expect(log.puts[0].body.sha).toBe('sha-1');
  expect(log.puts[1].body.sha).toBe('sha-2');
  expect(log.puts[1].text).toContain('revision: 3');
  expect(log.puts[1].text).toContain('- [ ] 18:00–18:45 Dinner');
  expect(log.puts[1].text).not.toContain('Essay writing');
  await expect(blocks(page)).toHaveCount(2);
});

test("a goal's milestones are shown once, under the goal's name", async ({ page }) => {
  const goals = [
    '- [ ] Go through the physio routine · due 2026-12-06 %%id:t1 goal:"Refine stretching routine"%%',
    '- [ ] Write the refined routine down · due 2026-12-06 %%id:t2 goal:"Refine stretching routine"%%',
    '- [ ] Cambridge test · due 2026-12-01 %%id:t3 goal:"Cambridge test"%%',
  ].join('\n');
  const text = FIXTURE.replace(/^- \[ \] Cambridge mock test.*$/m, goals);
  await mockRepo(page, { [DAY]: { text, sha: 'sha-1' } });
  await openSchedule(page);
  await openGoals(page);
  await expect(page.locator('#goal-items li.step')).toHaveCount(3);
  await expect(page.locator('#goal-items .goal-group')).toHaveText(['Refine stretching routine']);
});

test('an old ?view=checklist link still opens the day', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await page.goto('/?tab=schedule&view=checklist');
  await expect(page.locator('#day-view')).toBeVisible();
  await expect(page.locator('#chat')).toBeHidden();
  await expect(blocks(page)).toHaveCount(3);
});

// ---------- how the day was ----------

test('while something is still to come, nobody asks how the day was', async ({ page }) => {
  await page.clock.setFixedTime('2026-11-28T16:30:00Z'); // 18:30, a party until 21:00
  await mockRepo(page, { [DAY]: { text: FIXTURE.replace('- [-] 19:00–19:45 Easy run 6 km', '- [ ] 19:00–21:00 Party'), sha: 'sha-1' } });
  await openSchedule(page);
  await expect(blocks(page)).toHaveCount(3);
  await expect(page.locator('#evening')).toBeHidden();
});

test('when the day is over, one tap and a sentence save into ## Evening by themselves', async ({ page }) => {
  await page.clock.setFixedTime('2026-11-28T17:00:00Z'); // 19:00 in Tallinn, nothing left to do
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.locator('#evening-heading')).toHaveText('How was today?');
  await expect(page.locator('#top #evening')).toBeVisible();
  await expect(page.locator('#evening-note')).toBeHidden();
  await page.getByRole('button', { name: 'Energy 2 of 5' }).click();
  await expect(page.getByRole('button', { name: 'Energy 2 of 5' })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#evening-note').fill('Long day');
  await expect.poll(() => log.puts.at(-1)?.text.endsWith('## Evening\nenergy: 2\nLong day\n')).toBe(true);
  const last = log.puts.at(-1);
  expect(last.path).toBe(DAY);
  expect(last.body.message).toBe('ingesture: checklist 2026-11-28');
  expect(last.text.match(/## Evening/g)).toHaveLength(1);
  await expect(page.locator('#evening-note')).toBeFocused(); // saved while typing: the cursor stays
  await expect(page.locator('#evening-note')).toHaveValue('Long day');
});

test('yesterday, opened in the week, asks "How was yesterday?" and saves there', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' }, [YESTERDAY]: { text: YESTERDAY_FILE, sha: 'sha-y' } });
  await openSchedule(page);
  await openDay(page, '2026-11-27');
  await expect(page.locator('#evening-heading')).toHaveText('How was yesterday?');
  await page.getByRole('button', { name: 'Energy 4 of 5' }).click();
  await expect.poll(() => log.puts.length).toBe(1);
  expect(log.puts[0].path).toBe(YESTERDAY);
});

test('tapping the pressed energy clears it', async ({ page }) => {
  await page.clock.setFixedTime('2026-11-28T17:00:00Z');
  const log = await mockRepo(page, { [DAY]: { text: `${FIXTURE}\n## Evening\nenergy: 4\nFine\n`, sha: 'sha-1' } });
  await openSchedule(page);
  const four = page.getByRole('button', { name: 'Energy 4 of 5' });
  await expect(four).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#evening-note')).toHaveValue('Fine');
  await four.click();
  await expect(status(page)).toHaveText('✓ saved');
  expect(log.puts.at(-1).text.endsWith('## Evening\nFine\n')).toBe(true);
});

test('the chat keeps refreshing after a failed check while a request waits', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-28T10:00:00Z') });
  const files = {
    [DAY]: { text: FIXTURE, sha: 'sha-1' },
    'schedule/log.md': { text: SCHEDULE_LOG, sha: 'sha-log' },
    'schedule/inbox/2026-11-28-113000-schedule.md': { text: INBOX_REQUEST, sha: 'sha-req' },
  };
  const log = await mockRepo(page, files);
  await openSchedule(page);
  await openChat(page);
  const asked = message(page, 'no gym today');
  await expect(asked).toHaveAttribute('data-state', 'waiting');
  await page.keyboard.press('Escape');
  // The next check fails (GitHub hiccup)…
  await page.route('**/contents/schedule/log.md*', (r) => r.fulfill({ status: 500, body: '{}' }), { times: 1 });
  await page.clock.runFor(8500); // a request that just started waiting is checked every 8 s
  await expect.poll(() => log.gets.filter((p) => p === 'schedule/inbox').length).toBe(2);
  // …meanwhile the routine handles the request; the check after that still comes and shows it.
  delete files['schedule/inbox/2026-11-28-113000-schedule.md'];
  files['schedule/log.md'] = { text: `${SCHEDULE_LOG}- 2026-11-28 11:35 request → [[2026-11-28]] rev 4: 2026-11-28-113000-schedule "no gym today" → Gym skipped\n`, sha: 'sha-log2' };
  files[DAY] = { text: WITHOUT_E1, sha: 'sha-3' };
  await expect(blocks(page)).toHaveCount(3);
  await page.clock.runFor(8500);
  // The day on screen is read again by itself once the request is handled, and the footer tells.
  await expect(blocks(page)).toHaveCount(2);
  await expect(page.locator('#nav-chat')).toHaveText('1 new answer');
  await openChat(page);
  await expect(asked).toHaveAttribute('data-state', 'handled');
  await expect(asked).toContainText('Gym skipped');
});

// ---------- calendar events ----------
const EVENTS = '## Events\n- all day: Trip\n- 08:45–09:55 Maths lesson\n- 19:00–22:00 Birthday party\n';

test('the day lists calendar events among the blocks, read only', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE.replace('## Goals', `${EVENTS}\n## Goals`), sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.locator('#schedule-items li[data-id] .title'))
    .toHaveText(['Trip', 'Maths lesson', 'Essay writing (Cambridge) · 2×25', 'Dinner', 'Easy run 6 km', 'Birthday party']);
  const party = page.locator('#schedule-items li[data-kind="event"]', { hasText: 'Birthday party' });
  await party.locator('.row').click();
  await expect(party).toContainText('19:00–22:00');
  await expect(party).toContainText('From your calendar');
  await expect(party.locator('button:visible, input:visible')).toHaveCount(1); // its own row, to close it
});

// ---------- week view (stage 3) ----------
const PLAN_PATH = 'schedule/weeks/2026-W50-plan.md';
const PLAN = readFileSync(new URL('../../fixtures/schedule/2026-W50-plan.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const MON = 'schedule/2026/12-Dec/2026-12-07.md';
const SAT = 'schedule/2026/12-Dec/2026-12-12.md';
const MON_FILE = '---\ndate: 2026-12-07\nrevision: 2\n---\n- [x] 07:15–07:35 Breakfast %%id:e1 routine:meal-prep%%\n- [-] 16:00–17:30 Gym – Legs %%id:e2 routine:gym split:Legs skip:"ill"%%\n';
const SAT_FILE = '---\ndate: 2026-12-12\nrevision: 1\n---\n- [ ] 14:00–15:00 Long run %%id:e1 routine:running-cardio%%\n- [ ] 20:00–23:59 Party (until 02:00) %%id:e2%%\n';
const weekFiles = (extra = {}) => ({
  [PLAN_PATH]: { text: PLAN, sha: 'sha-p' },
  [MON]: { text: MON_FILE, sha: 'sha-m' },
  [SAT]: { text: SAT_FILE, sha: 'sha-s' },
  ...extra,
});
const card = (page, d) => page.locator(`.week-day[data-day="${d}"]`);
const names = (page, d) => card(page, d).locator('.names');

test.describe('week view', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime('2026-12-12T10:00:00Z'); // Sat 12:00 in Tallinn
  });

  test('calendar events stand on their day, in time order', async ({ page }) => {
    const events = '\n## Events\n- 08:45–09:55 Maths lesson\n- 19:30–22:30 Concert\n';
    await mockRepo(page, weekFiles({ [SAT]: { text: SAT_FILE + events, sha: 'sha-s2' } }));
    await openSchedule(page);
    await openWeek(page);
    await expect(names(page, '2026-12-12')).toHaveText('Maths lesson, Long run, Concert, Party');
    await expect(page.locator('.ray[data-day="2026-12-12"] u.event')).toHaveCount(2);
  });

  test('shows 7 days from the day files and the plan', async ({ page }) => {
    await mockRepo(page, weekFiles());
    await openSchedule(page);
    await openWeek(page);
    await expect(page.locator('#huge')).toHaveText('50');
    await expect(page.locator('#headline')).toHaveText('This week');
    await expect(page.locator('#subline')).toHaveText('7–13 December');
    await expect(page.locator('.week-day')).toHaveCount(7);
    await expect(page.locator('.ray')).toHaveCount(7);
    await expect(page.locator('.ray[data-day="2026-12-12"]')).toHaveAttribute('data-today', 'true');
    await expect(names(page, '2026-12-07')).toHaveText('Breakfast'); // the gym was skipped
    await expect(names(page, '2026-12-13')).toContainText('Cambridge: reading feedback');
    await page.click('#agenda-toggle');
    await expect(page.locator('#week-focus')).toContainText('Gym 5×');
  });

  test('a day with neither a file nor a plan section shows Not planned', async ({ page }) => {
    await mockRepo(page, weekFiles());
    await openSchedule(page);
    await openWeek(page);
    await expect(names(page, '2026-12-10')).toHaveText('Not planned');
    // Tuesday has no day file but a plan section: the draft shows even though it is past.
    await expect(names(page, '2026-12-08')).toHaveText('Train to Tallinn and back');
  });

  test('a day opens in its place in the week, from its line or its column', async ({ page }) => {
    await mockRepo(page, weekFiles());
    await openSchedule(page);
    await openDay(page, '2026-12-07');
    await expect(card(page, '2026-12-07').locator('.line')).toHaveAttribute('aria-expanded', 'true');
    await expect(row(page, 'e2')).toHaveAttribute('data-state', 'skipped');
    await page.locator('.ray[data-day="2026-12-12"]').click();
    await expect(card(page, '2026-12-12').locator('#day')).toBeVisible();
    await expect(card(page, '2026-12-07').locator('#day')).toHaveCount(0);
    await page.locator('.ray[data-day="2026-12-12"]').click();
    await expect(page.locator('#day')).toBeHidden();
  });

  test('the arrows move by a week', async ({ page }) => {
    const log = await mockRepo(page, weekFiles());
    await openSchedule(page);
    await openWeek(page);
    await page.getByRole('button', { name: 'Next week' }).click();
    await expect(page.locator('#headline')).toHaveText('Next week');
    await expect(page.locator('#subline')).toHaveText('14–20 December');
    await expect.poll(() => log.gets).toContain('schedule/weeks/2026-W51-plan.md');
    await page.getByRole('button', { name: 'Previous week' }).click();
    await page.getByRole('button', { name: 'Previous week' }).click();
    await expect(page.locator('#huge')).toHaveText('49');
    await expect(page.locator('#subline')).toHaveText('30 November–6 December');
  });

  test('a draft day is read only and saves nothing', async ({ page }) => {
    const log = await mockRepo(page, weekFiles());
    await openSchedule(page);
    await openDay(page, '2026-12-13');
    await expect(page.locator('#day-draft')).toBeVisible();
    await expect(blocks(page)).toHaveCount(2);
    await blocks(page).last().locator('.row').click();
    await expect(panel(page).locator('button:visible, input:visible, select:visible')).toHaveCount(0);
    await page.waitForTimeout(1500);
    expect(log.puts).toEqual([]);
  });

  // The routine plans the whole week into day files, so a later day shows its real blocks.
  const SUN = 'schedule/2026/12-Dec/2026-12-13.md';
  const SUN_FILE = '---\ndate: 2026-12-13\nrevision: 1\nplanned: 2026-12-07\n---\n- [ ] 12:00–13:00 Linear algebra: lecture 2 %%id:e1 goal:"Try CS50 and linear algebra"%%\n- [-] 15:00–15:30 Stretching %%id:e2 routine:stretching skip:"away"%%\n\n## Goals\n- [ ] Mock test · due 2026-12-13 %%id:t1 goal:"Cambridge test"%%\n';

  test('a later day with a day file shows the file, read only', async ({ page }) => {
    const log = await mockRepo(page, weekFiles({ [SUN]: { text: SUN_FILE, sha: 'sha-sun' } }));
    await openSchedule(page);
    await openWeek(page);
    await expect(names(page, '2026-12-13')).toHaveText('Linear algebra: lecture 2');
    await openDay(page, '2026-12-13');
    await expect(page.locator('#day-draft')).toBeHidden();
    await expect(blocks(page)).toHaveCount(2);
    await expect(row(page, 'e2')).toHaveAttribute('data-state', 'skipped');
    await openBlock(page, 'Linear algebra: lecture 2');
    await expect(panel(page).locator('button:visible, input:visible, select:visible')).toHaveCount(0);
    await page.waitForTimeout(1500);
    expect(log.puts).toEqual([]);
  });

  test('a missing plan file is not an error', async ({ page }) => {
    const files = weekFiles();
    delete files[PLAN_PATH];
    await mockRepo(page, files);
    await openSchedule(page);
    await openWeek(page);
    await expect(names(page, '2026-12-07')).toHaveText('Breakfast');
    await expect(names(page, '2026-12-13')).toHaveText('Not planned');
    await expect(status(page)).toHaveText('');
  });
});

// ---------- goals ----------
const goalNote = (status, deadline, priority, milestones = '', extra = '') =>
  `---\ntype: goal\nstatus: ${status}\ndeadline: ${deadline}\npriority: ${priority}\n${extra}---\n\n## Why\n- x\n\n## Milestones\n${milestones}\n## Notes\n`;
const GOALS = {
  'goals/Cambridge test.md': { text: goalNote('active', '2027-03-21', 'high', '- [x] Take a mock %% source: a %%\n- [ ] Get feedback · due 2026-12-13\n'), sha: 'g1' },
  'goals/100 km bike ride.md': { text: goalNote('active', '2027-08-28', 'normal', '', 'plan: "[[school/Ülikoolivalik TalTech või välismaa, ja milline eriala#Kahe nädala testiplaan (10.–23. detsember)]]"\n'), sha: 'g2' },
  'goals/Refine stretching.md': { text: goalNote('done', '2026-12-06', 'normal', '- [x] Done it\n'), sha: 'g3' },
};

test.describe('goals view', () => {
  test("shows this week's steps and every goal", async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' }, ...GOALS });
    await openSchedule(page);
    await openGoals(page);
    await expect(page.locator('#headline')).toHaveText('Goals');
    await expect(page.locator('#subline')).toHaveText('2 to work on');
    await expect(page.locator('#week-arrows')).toBeHidden();
    await expect(page.locator('#replan')).toBeHidden();
    await expect(page.locator('#goals-heading')).toHaveText('Due this week');
    await expect(page.locator('#goal-items li.step')).toHaveCount(1);
    const cards = page.locator('#all-goals details.goal');
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0)).toHaveAttribute('data-goal', 'Cambridge test');
    await expect(cards.nth(0).locator('summary')).toContainText('1/2');
    await expect(cards.nth(0).locator('summary')).toContainText('due 21.3.2027');
    await expect(cards.nth(1)).toHaveAttribute('data-goal', '100 km bike ride');
    await expect(cards.nth(0).locator('.milestones li').first()).toBeHidden();
    await cards.nth(0).locator('summary').click();
    await expect(cards.nth(0).locator('.milestones li')).toHaveText(['Take a mock', 'Get feedback · due 13.12']);
    await expect(cards.nth(0).locator('.milestones input')).toHaveCount(0);
    await expect(page.locator('#done-goals summary').first()).toHaveText('Finished (1)');
    await expect(page.locator('#done-goals details.goal').first()).toBeHidden();
  });

  test('a goal with a plan links to it in Obsidian; a goal without one has no link', async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' }, ...GOALS });
    await openSchedule(page);
    await openGoals(page);
    const cards = page.locator('#all-goals details.goal');
    await expect(cards.nth(0).locator('a.text-btn')).toHaveCount(0);
    const link = cards.nth(1).locator('a.text-btn');
    await expect(link).toHaveText('Open plan →');
    await expect(link).toHaveAttribute('href', 'obsidian://open?vault=m6nsa&file=school%2F%C3%9Clikoolivalik%20TalTech%20v%C3%B5i%20v%C3%A4lismaa%2C%20ja%20milline%20eriala');
  });

  test('a step ticked on the Goals page is saved into today\'s file, and an open goal stays open', async ({ page }) => {
    const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' }, ...GOALS });
    await openSchedule(page);
    await openGoals(page);
    const card0 = page.locator('#all-goals details.goal').first();
    await card0.locator('summary').click();
    await page.getByRole('checkbox', { name: /Cambridge mock test/ }).click();
    await expect(status(page)).toHaveText('✓ saved');
    expect(log.puts[0].path).toBe(DAY);
    expect(log.puts[0].text).toContain('- [x] Cambridge mock test');
    await expect(card0).toHaveAttribute('open', '');
  });

  test('no goal notes shows No goals yet, and offline keeps the last list', async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
    await openSchedule(page);
    await openGoals(page);
    await expect(page.locator('#goals-none')).toHaveText('No goals yet.');
    await page.unroute('https://api.github.com/**');
    await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' }, ...GOALS });
    await page.keyboard.press('Escape');
    await openGoals(page);
    await expect(page.locator('#all-goals details.goal')).toHaveCount(2);
    await offline(page);
    await page.keyboard.press('Escape');
    await openGoals(page);
    await expect(status(page)).toHaveText(/^Offline/);
    await expect(page.locator('#all-goals details.goal')).toHaveCount(2);
  });
});

// ---------- add a goal ----------
test('Add goal sends one request and closes the form', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await openGoals(page);
  await expect(page.locator('#goal-name')).toBeHidden();
  await page.getByText('+ Add goal').click();
  await expect(page.locator('#goal-priority')).toHaveValue('3');
  await page.locator('#goal-form button').click(); // no name: nothing is sent
  expect(log.puts).toHaveLength(0);
  await page.locator('#goal-name').fill('Learn to swim');
  await page.locator('#goal-deadline').fill('2027-06-01');
  await page.locator('#goal-priority').selectOption('4');
  await page.locator('#goal-form button').click();
  await expect(status(page)).toHaveText('✓ sent — the schedule updates in a few minutes');
  expect(log.puts).toHaveLength(1);
  expect(log.puts[0].path).toMatch(/^schedule\/inbox\/\d{4}-\d{2}-\d{2}-\d{6}-schedule\.md$/);
  expect(log.puts[0].text).toContain('add a goal: Learn to swim; deadline 2027-06-01; priority 4 of 5');
  await expect(page.locator('#goal-name')).toBeHidden();
  await page.getByText('+ Add goal').click();
  await expect(page.locator('#goal-name')).toHaveValue('');
});

// ---------- Re-plan ----------
test.describe('Re-plan button', () => {
  test('sends one calendar re-plan request and leaves the draft alone', async ({ page }) => {
    const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
    await openSchedule(page);
    await openChat(page);
    await page.fill('#text', 'half-typed thought');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Re-plan' }).click();
    await expect(status(page)).toHaveText('✓ sent — the schedule updates in a few minutes');
    expect(log.puts).toHaveLength(1);
    expect(log.puts[0].path).toMatch(/^schedule\/inbox\/\d{4}-\d{2}-\d{2}-\d{6}-schedule\.md$/);
    expect(log.puts[0].text).toContain('re-plan from my calendar');
    await expect(page.locator('#text')).toHaveValue('half-typed thought');
  });

  test('a second tap while it is sending does nothing', async ({ page }) => {
    const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
    let release;
    const held = new Promise((r) => { release = r; });
    await page.route('https://api.github.com/**', async (route) => {
      if (route.request().method() === 'PUT') await held;
      await route.fallback();
    });
    await openSchedule(page);
    const button = page.locator('#replan');
    await button.click();
    await expect(button).toBeDisabled();
    await button.click({ force: true });
    release();
    await expect(button).toBeEnabled();
    await page.waitForTimeout(500);
    expect(log.puts).toHaveLength(1);
  });
});
