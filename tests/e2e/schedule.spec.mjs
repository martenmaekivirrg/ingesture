import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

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
  await page.getByRole('tab', { name: 'Schedule' }).click();
}

const row = (page, id) => page.locator(`li[data-id="${id}"]`);
const view = (page, name) => page.locator(`.view-switch [data-view="${name}"]`);
const ticks = async (page, day = '2026-11-28') => JSON.parse(await page.evaluate((d) => localStorage.getItem(`ingesture.ticks.${d}`), day));

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.setFixedTime('2026-11-28T10:00:00Z'); // 12:00 in Tallinn
  await withToken(page);
});

test("tab switch shows today's schedule from the year/month folder", async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.getByRole('tab', { name: 'Schedule' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#tab-ingest')).toBeHidden();
  await expect(page.locator('#day-label')).toHaveText('Today · Sat 28.11');
  await expect(page.locator('#schedule-items li')).toHaveCount(3);
  await expect(page.locator('#goals-view')).toBeHidden();
  await expect(page.getByRole('checkbox', { name: /Dinner/ })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: /Essay writing/ })).not.toBeChecked(); // 17:00, still ahead
  await expect(row(page, 'e3')).toHaveAttribute('data-state', 'skipped');
  await expect(row(page, 'e3').locator('.reason')).toHaveValue('town with friends');
  await expect(page.locator('#save-ticks')).toHaveCount(0);
  expect(log.gets).toContain(DAY);
});

test('a block that has ended counts as done without a tick', async ({ page }) => {
  await mockRepo(page, {
    [DAY]: { text: FIXTURE, sha: 'sha-1' },
    [YESTERDAY]: { text: YESTERDAY_FILE, sha: 'sha-y' },
  });
  await openSchedule(page);
  await page.getByRole('button', { name: 'Previous day' }).click();
  await expect(page.locator('#day-label')).toHaveText('Fri 27.11');
  await expect(row(page, 'e1')).toHaveAttribute('data-state', 'done');
  await expect(page.getByRole('checkbox', { name: /Essay writing/ })).toBeChecked();
  await expect(row(page, 'e3')).toHaveAttribute('data-state', 'skipped'); // a skip stays a skip
  await view(page, 'goals').click();
  await expect(row(page, 't1')).toHaveAttribute('data-state', 'open'); // goals never tick themselves
});

test('missing day shows the empty message', async ({ page }) => {
  await mockRepo(page, {});
  await openSchedule(page);
  await expect(page.locator('#day-empty')).toHaveText('Nothing planned. The routine plans at 06:30, or type below and it plans now.');
  await expect(page.locator('#schedule-items li')).toHaveCount(0);
});

test('the arrows move to tomorrow and yesterday', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.locator('#schedule-items li')).toHaveCount(3);
  await page.getByRole('button', { name: 'Next day' }).click();
  await expect(page.locator('#day-label')).toHaveText('Tomorrow · Sun 29.11');
  await expect(page.locator('#day-empty')).toBeVisible();
  await page.getByRole('button', { name: 'Previous day' }).click();
  await page.getByRole('button', { name: 'Previous day' }).click();
  await expect(page.locator('#day-label')).toHaveText('Fri 27.11');
  expect(log.gets).toEqual(expect.arrayContaining(['schedule/2026/11-Nov/2026-11-29.md', YESTERDAY]));
});

test('sending a request PUTs schedule/inbox with the schedule commit', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.locator('#schedule-send')).toBeDisabled();
  await page.fill('#schedule-text', 'Move the run to tomorrow morning');
  await page.click('#schedule-send');
  await expect(page.locator('#schedule-status')).toHaveText('✓ sent — the schedule updates in a few minutes');
  expect(log.puts).toHaveLength(1);
  const [put] = log.puts;
  expect(put.path).toMatch(/^schedule\/inbox\/\d{4}-\d{2}-\d{2}-\d{6}-schedule\.md$/);
  expect(put.body.message).toBe(`ingesture: schedule ${put.path.split('/').pop().replace('.md', '')}`);
  expect(put.text).toContain('source: schedule');
  expect(put.text).toContain('Move the run to tomorrow morning');
  await expect(page.locator('#schedule-text')).toHaveValue('');
  await expect(page.locator('#queued')).toBeHidden();
});

const INBOX_REQUEST = '---\ncaptured: 2026-11-28T11:30:00+02:00\nsource: schedule\n---\nno gym today\n';
const SCHEDULE_LOG = [
  '%% One line per routine run. %%',
  '- 2026-11-28 06:31 morning → [[2026-11-28]] rev 2: planned the day',
  '- 2026-11-28 10:01 request → [[2026-11-28]] rev 3: 2026-11-28-100000-schedule "dentist 6-7:30pm" → Dentist 18:00–19:30 added; no task changes',
  '',
].join('\n');

test('request status shows a waiting and a handled request', async ({ page }) => {
  await mockRepo(page, {
    [DAY]: { text: FIXTURE, sha: 'sha-1' },
    'schedule/log.md': { text: SCHEDULE_LOG, sha: 'sha-log' },
    'schedule/inbox/.gitkeep': { text: '', sha: 'sha-keep' },
    'schedule/inbox/2026-11-28-113000-schedule.md': { text: INBOX_REQUEST, sha: 'sha-req' },
  });
  await openSchedule(page);
  const items = page.locator('#request-list li');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('no gym today');
  await expect(items.nth(0)).toContainText('waiting');
  await expect(items.nth(0)).toHaveAttribute('data-state', 'waiting');
  await expect(items.nth(1)).toContainText('dentist 6-7:30pm');
  await expect(items.nth(1)).toContainText('Sat 28.11 · rev 3');
  await expect(items.nth(1)).toContainText('Dentist 18:00–19:30 added');
  await expect(items.nth(1)).toHaveAttribute('data-state', 'handled');
});

test('no requests hides the request list', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.locator('#schedule-items li')).toHaveCount(3);
  await expect.poll(() => log.gets).toContain('schedule/log.md');
  await expect(page.locator('#request-status')).toBeHidden();
  await expect(page.locator('#requests-toggle')).toBeHidden();
});

test('an offline request is queued', async ({ page, context }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.locator('#schedule-items li')).toHaveCount(3);
  await context.setOffline(true);
  await offline(page);
  await page.fill('#schedule-text', 'Add reading at 20:00');
  await page.click('#schedule-send');
  await expect(page.locator('#queued')).toHaveText('queued (1)');
  await expect(page.locator('#schedule-status')).toHaveText('Saved on this phone. It will send when you are online.');
});

test('unticking a done block and choosing Skip marks it skipped and saves it by itself', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: WITH_BREAKFAST, sha: 'sha-1' } });
  await openSchedule(page);
  await page.getByRole('checkbox', { name: /Breakfast/ }).click();
  await row(page, 'e4').locator('.choice').getByRole('button', { name: 'Skip' }).click();
  await expect(row(page, 'e4')).toHaveAttribute('data-state', 'skipped');
  await expect(row(page, 'e4').locator('.reason')).toBeFocused();
  await page.keyboard.type('late');
  await expect(page.locator('#schedule-status')).toHaveText('✓ saved');
  expect(log.puts).toHaveLength(1);
  const [put] = log.puts;
  expect(put.path).toBe(DAY);
  expect(put.body.sha).toBe('sha-1');
  expect(put.body.message).toBe('ingesture: checklist 2026-11-28');
  expect(put.body.branch).toBe('main');
  expect(put.text).toContain('- [-] 09:00–09:30 Breakfast %%id:e4 routine:meal-prep skip:"late"%%');
  expect(await ticks(page)).toBeNull();
  await expect(row(page, 'e4')).toHaveAttribute('data-unsaved', 'false'); // saved while typing: the dot goes
  await expect(row(page, 'e4').locator('.reason')).toBeFocused(); // and the cursor stays
});

test('ticking a block that is still ahead saves it as done', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await page.getByRole('checkbox', { name: /Essay writing/ }).click();
  await expect(page.getByRole('checkbox', { name: /Essay writing/ })).toBeChecked();
  await expect(page.locator('#schedule-status')).toHaveText('✓ saved');
  expect(log.puts[0].text).toBe(FIXTURE.replace('- [ ] 17:00–18:00', '- [x] 17:00–18:00'));
});

test('the Skip button skips a block that is still ahead, with a reason', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await row(page, 'e1').getByRole('button', { name: /Skip/ }).click();
  await expect(row(page, 'e1')).toHaveAttribute('data-state', 'skipped');
  await row(page, 'e1').locator('.reason').fill('too tired');
  await expect(page.locator('#schedule-status')).toHaveText('✓ saved');
  expect(log.puts.at(-1).text).toContain('- [-] 17:00–18:00 Essay writing (Cambridge) · 2×25 %%id:e1 goal:"Cambridge test" skip:"too tired"%%');
});

test('unticking a block that is still ahead does not mark it skipped', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await page.getByRole('checkbox', { name: /Dinner/ }).click(); // [x] in the file, 18:00 is still ahead
  await expect(row(page, 'e2')).toHaveAttribute('data-state', 'open');
  await expect(page.locator('#schedule-status')).toHaveText('✓ saved');
  expect(log.puts[0].text).toContain('- [ ] 18:00–18:45 Dinner %%id:e2 routine:meal-prep%%');
});

test('a tap undone before the save sends nothing', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  const box = page.getByRole('checkbox', { name: /Essay writing/ });
  await box.click();
  await box.click();
  await page.waitForTimeout(2000);
  expect(log.puts).toHaveLength(0);
  expect(await ticks(page)).toBeNull();
});

test('a skip made offline stays on the phone and is saved when back online', async ({ page, context }) => {
  await mockRepo(page, { [DAY]: { text: WITH_BREAKFAST, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.locator('#schedule-items li')).toHaveCount(4);
  await offline(page);
  await page.getByRole('checkbox', { name: /Breakfast/ }).click();
  await row(page, 'e4').locator('.choice').getByRole('button', { name: 'Skip' }).click();
  await expect(page.locator('#schedule-status')).toHaveText('Offline — your changes are kept on this phone and saved when you are back online.');
  expect(await ticks(page)).toEqual({ e4: { state: 'skipped' } });
  await expect(row(page, 'e4')).toHaveAttribute('data-unsaved', 'true');
  await page.unroute('https://api.github.com/**');
  const log = await mockRepo(page, { [DAY]: { text: WITH_BREAKFAST, sha: 'sha-1' } });
  await context.setOffline(true);
  await context.setOffline(false); // fires 'online'
  await expect(page.locator('#schedule-status')).toHaveText('✓ saved');
  expect(log.puts[0].text).toContain('- [-] 09:00–09:30 Breakfast');
});

test('a change not saved yet is still there after a reload, and is saved then', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await view(page, 'goals').click();
  await expect(page.locator('#goal-items li.item')).toHaveCount(1);
  await offline(page);
  await page.getByRole('checkbox', { name: /Cambridge mock test/ }).click();
  await expect(page.locator('#schedule-status')).toHaveText(/^Offline/);
  await page.unroute('https://api.github.com/**');
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await page.reload();
  await view(page, 'goals').click();
  await expect(page.getByRole('checkbox', { name: /Cambridge mock test/ })).toBeChecked();
  await expect(page.locator('#schedule-status')).toHaveText('✓ saved');
  expect(log.puts[0].text).toContain('- [x] Cambridge mock test');
});

test('sha conflict re-applies the changes and reports missing items', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } }, {
    conflictOnce: (files) => { files[DAY] = { text: WITHOUT_E1, sha: 'sha-2' }; },
  });
  await openSchedule(page);
  await page.getByRole('checkbox', { name: /Essay writing/ }).click();
  await view(page, 'goals').click();
  await page.getByRole('checkbox', { name: /Cambridge mock test/ }).click();
  await expect(page.locator('#schedule-status')).toHaveText(
    'Saved. The schedule changed meanwhile; these were no longer in it: 17:00–18:00 Essay writing (Cambridge) · 2×25',
  );
  expect(log.puts).toHaveLength(2);
  expect(log.puts[0].body.sha).toBe('sha-1');
  expect(log.puts[1].body.sha).toBe('sha-2');
  expect(log.puts[1].text).toContain('revision: 3');
  expect(log.puts[1].text).toContain('- [x] Cambridge mock test');
  expect(log.puts[1].text).not.toContain('Essay writing');
  await view(page, 'day').click();
  await expect(page.locator('#schedule-items li')).toHaveCount(2);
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
  await view(page, 'goals').click();
  await expect(page.locator('#goal-items li.item')).toHaveCount(3);
  await expect(page.locator('#goal-items .goal-group')).toHaveText(['Refine stretching routine']);
  await expect(page.locator('#goal-items .skip')).toHaveCount(0);
});

// A touch swipe as the phone sends it: pointerdown, then pointerup further along.
async function swipe(page, selector, dx) {
  await page.locator(selector).evaluate((node, dx) => {
    const r = node.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = r.top + Math.min(r.height / 2, 80);
    const opts = { bubbles: true, pointerType: 'touch', isPrimary: true, pointerId: 7 };
    node.dispatchEvent(new PointerEvent('pointerdown', { ...opts, clientX: x, clientY: y }));
    node.dispatchEvent(new PointerEvent('pointerup', { ...opts, clientX: x + dx, clientY: y + 5 }));
  }, dx);
}

test('the slider follows the active tab', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await page.goto('/?tab=ingest');
  await expect(page.locator('.tabs')).toHaveAttribute('data-active', 'ingest');
  await page.getByRole('tab', { name: 'Schedule' }).click();
  await expect(page.locator('.tabs')).toHaveAttribute('data-active', 'schedule');
});

test('swiping left on Ingest opens Schedule, swiping right goes back', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await page.goto('/?tab=ingest');
  await swipe(page, '#tab-ingest .dock', -150);
  await expect(page.getByRole('tab', { name: 'Schedule' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#tab-schedule')).toBeVisible();
  await swipe(page, '#day-body', 150);
  await expect(page.getByRole('tab', { name: 'Ingest' })).toHaveAttribute('aria-selected', 'true');
});

test('a swipe that starts in the writing field does not switch tabs', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await page.goto('/?tab=ingest');
  await swipe(page, '#text', -150);
  await expect(page.getByRole('tab', { name: 'Ingest' })).toHaveAttribute('aria-selected', 'true');
});

test('the Ingest screen shows today\'s date', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await page.goto('/?tab=ingest');
  await expect(page.locator('#today')).toHaveText('Saturday, 28 November');
});

test('an old ?view=checklist link still opens the Schedule tab', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await page.goto('/?tab=schedule&view=checklist');
  await expect(page.getByRole('tab', { name: 'Schedule' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#tab-schedule')).toBeVisible();
  await expect(page.locator('#schedule-items li')).toHaveCount(3);
});

test('the last tab is remembered and ?tab=ingest wins over it', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Schedule' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#tab-schedule')).toBeVisible();
  await page.goto('/?tab=ingest');
  await expect(page.getByRole('tab', { name: 'Ingest' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#text')).toBeVisible();
});

test('?tab=schedule&focus=1 opens Schedule with the cursor in the request box', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await page.goto('/?tab=schedule&focus=1');
  await expect(page.locator('#schedule-text')).toBeFocused();
  await expect(page.locator('#text')).toHaveValue('');
});

// ---------- evening line ----------

test('the evening line is hidden at noon', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.locator('#schedule-items li')).toHaveCount(3);
  await expect(page.locator('#evening')).toBeHidden();
});

test('after 18:00 an energy tap and a sentence save into ## Evening by themselves', async ({ page }) => {
  await page.clock.setFixedTime('2026-11-28T17:00:00Z'); // 19:00 in Tallinn
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.locator('#evening-heading')).toHaveText('How was today?');
  await page.getByRole('button', { name: 'Energy 2 of 5' }).click();
  await expect(page.getByRole('button', { name: 'Energy 2 of 5' })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#evening-note').fill('Long day');
  await expect(page.locator('#schedule-status')).toHaveText('✓ saved');
  const last = log.puts.at(-1);
  expect(last.path).toBe(DAY);
  expect(last.body.message).toBe('ingesture: checklist 2026-11-28');
  expect(last.text.endsWith('## Evening\nenergy: 2\nLong day\n')).toBe(true);
  expect(last.text.match(/## Evening/g)).toHaveLength(1);
  await expect(page.locator('#evening-note')).toBeFocused(); // saved while typing: the cursor stays
  await expect(page.locator('#evening-note')).toHaveValue('Long day');
});

test('yesterday asks "How was yesterday?"', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' }, [YESTERDAY]: { text: YESTERDAY_FILE, sha: 'sha-y' } });
  await openSchedule(page);
  await page.click('#day-prev');
  await expect(page.locator('#day-label')).toHaveText('Fri 27.11');
  await expect(page.locator('#evening-heading')).toHaveText('How was yesterday?');
});

test('tapping the pressed energy clears it', async ({ page }) => {
  await page.clock.setFixedTime('2026-11-28T17:00:00Z');
  const log = await mockRepo(page, { [DAY]: { text: `${FIXTURE}\n## Evening\nenergy: 4\nFine\n`, sha: 'sha-1' } });
  await openSchedule(page);
  const four = page.getByRole('button', { name: 'Energy 4 of 5' });
  await expect(four).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#evening-note')).toHaveValue('Fine');
  await four.click();
  await expect(page.locator('#schedule-status')).toHaveText('✓ saved');
  expect(log.puts.at(-1).text.endsWith('## Evening\nFine\n')).toBe(true);
});

test('the request list keeps refreshing after a failed check while a request waits', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-11-28T10:00:00Z') });
  const files = {
    [DAY]: { text: FIXTURE, sha: 'sha-1' },
    'schedule/log.md': { text: SCHEDULE_LOG, sha: 'sha-log' },
    'schedule/inbox/2026-11-28-113000-schedule.md': { text: INBOX_REQUEST, sha: 'sha-req' },
  };
  const log = await mockRepo(page, files);
  await openSchedule(page);
  await expect(page.locator('#request-list li').first()).toHaveAttribute('data-state', 'waiting');
  // The next check fails (GitHub hiccup)…
  await page.route('**/contents/schedule/log.md*', (r) => r.fulfill({ status: 500, body: '{}' }), { times: 1 });
  await page.clock.runFor(8500); // a request that just started waiting is checked every 8 s
  await expect.poll(() => log.gets.filter((p) => p === 'schedule/inbox').length).toBe(2);
  // …meanwhile the routine handles the request; the check after that still comes and shows it.
  delete files['schedule/inbox/2026-11-28-113000-schedule.md'];
  files['schedule/log.md'] = { text: `${SCHEDULE_LOG}- 2026-11-28 11:35 request → [[2026-11-28]] rev 4: 2026-11-28-113000-schedule "no gym today" → Gym skipped\n`, sha: 'sha-log2' };
  files[DAY] = { text: WITHOUT_E1, sha: 'sha-3' };
  await expect(page.locator('#schedule-items li')).toHaveCount(3);
  await page.clock.runFor(8500);
  await expect(page.locator('#request-list li').first()).toHaveAttribute('data-state', 'handled');
  await expect(page.locator('#request-list li').first()).toContainText('Gym skipped');
  // The day on screen is read again by itself once the request is handled.
  await expect(page.locator('#schedule-items li')).toHaveCount(2);
});

// ---------- calendar events ----------
const EVENTS = '## Events\n- all day: Trip\n- 08:45–09:55 Maths lesson\n- 19:00–22:00 Birthday party\n';

test('the day view lists calendar events among the blocks, read only', async ({ page }) => {
  await mockRepo(page, { [DAY]: { text: FIXTURE.replace('## Goals', `${EVENTS}\n## Goals`), sha: 'sha-1' } });
  await openSchedule(page);
  await expect(page.locator('#schedule-items .time'))
    .toHaveText(['all day', '08:45–09:55', '17:00–18:00', '18:00–18:45', '19:00–19:45', '19:00–22:00']);
  const party = page.locator('#schedule-items .event', { hasText: 'Birthday party' });
  await expect(party).toContainText('calendar');
  await expect(party.locator('input, button')).toHaveCount(0);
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

test.describe('week view', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime('2026-12-12T10:00:00Z'); // Sat 12:00 in Tallinn
  });

  test('calendar events show on their day, in time order', async ({ page }) => {
    const events = '\n## Events\n- 08:45–09:55 Maths lesson\n- 19:30–22:30 Concert\n';
    await mockRepo(page, weekFiles({ [SAT]: { text: SAT_FILE + events, sha: 'sha-s2' } }));
    await openSchedule(page);
    await view(page, 'week').click();
    await expect(card(page, '2026-12-12').locator('.week-item .title'))
      .toHaveText(['Maths lesson', 'Long run', 'Concert', 'Party (until 02:00)']);
    await expect(card(page, '2026-12-12').locator('.week-item.event')).toHaveCount(2);
  });

  test('shows 7 days from the day files and the plan', async ({ page }) => {
    await mockRepo(page, weekFiles());
    await openSchedule(page);
    await view(page, 'week').click();
    await expect(page.locator('#day-label')).toHaveText('Week 50 · 7–13 Dec');
    await expect(view(page, 'week')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.week-day')).toHaveCount(7);
    await expect(card(page, '2026-12-07')).toHaveAttribute('data-source', 'file');
    await expect(card(page, '2026-12-07').locator('.week-item[data-state="skipped"]')).toHaveText(/Gym – Legs/);
    await expect(card(page, '2026-12-12')).toHaveAttribute('data-today', 'true');
    await expect(card(page, '2026-12-12')).toHaveAttribute('data-source', 'file');
    await expect(card(page, '2026-12-13')).toHaveAttribute('data-source', 'plan');
    await expect(card(page, '2026-12-13')).toContainText('Cambridge: reading feedback');
    await expect(card(page, '2026-12-13')).toContainText('draft');
    await expect(page.locator('#week-focus')).toContainText('Gym 5×');
    await expect(page.locator('#schedule-items li')).toHaveCount(0);
  });

  test('a day with neither a file nor a plan section shows Not planned', async ({ page }) => {
    await mockRepo(page, weekFiles());
    await openSchedule(page);
    await view(page, 'week').click();
    await expect(card(page, '2026-12-10')).toHaveAttribute('data-source', 'none');
    await expect(card(page, '2026-12-10')).toContainText('Not planned');
    // Tuesday has no day file but a plan section: the draft shows even though it is past.
    await expect(card(page, '2026-12-08')).toHaveAttribute('data-source', 'plan');
  });

  test('tapping a day opens it in the day view', async ({ page }) => {
    await mockRepo(page, weekFiles());
    await openSchedule(page);
    await view(page, 'week').click();
    await card(page, '2026-12-07').click();
    await expect(page.locator('#day-label')).toHaveText('Mon 7.12');
    await expect(page.locator('#week-days')).toBeHidden();
    await expect(view(page, 'day')).toHaveAttribute('aria-pressed', 'true');
    await expect(row(page, 'e2')).toHaveAttribute('data-state', 'skipped');
  });

  test('the arrows move by a week', async ({ page }) => {
    const log = await mockRepo(page, weekFiles());
    await openSchedule(page);
    await view(page, 'week').click();
    await page.locator('#day-next').click();
    await expect(page.locator('#day-label')).toHaveText('Week 51 · 14–20 Dec');
    expect(log.gets).toContain('schedule/weeks/2026-W51-plan.md');
    await page.locator('#day-prev').click();
    await page.locator('#day-prev').click();
    await expect(page.locator('#day-label')).toHaveText('Week 49 · 30 Nov–6 Dec');
  });

  test('a draft day is read only and saves nothing', async ({ page }) => {
    const log = await mockRepo(page, weekFiles());
    await openSchedule(page);
    await view(page, 'week').click();
    await card(page, '2026-12-13').click();
    await expect(page.locator('#day-label')).toHaveText('Tomorrow · Sun 13.12');
    await expect(page.locator('#day-draft')).toBeVisible();
    await expect(page.locator('#schedule-items li')).toHaveCount(2);
    await expect(page.locator('#schedule-items input[type="checkbox"]')).toHaveCount(0);
    await expect(page.locator('#schedule-items .skip')).toHaveCount(0);
    await expect(page.locator('#day-empty')).toBeHidden();
    await page.waitForTimeout(1500);
    expect(log.puts).toEqual([]);
  });

  // The routine plans the whole week into day files, so a later day shows its real blocks.
  const SUN = 'schedule/2026/12-Dec/2026-12-13.md';
  const SUN_FILE = '---\ndate: 2026-12-13\nrevision: 1\nplanned: 2026-12-07\n---\n- [ ] 12:00–13:00 Linear algebra: lecture 2 %%id:e1 goal:"Try CS50 and linear algebra"%%\n- [-] 15:00–15:30 Stretching %%id:e2 routine:stretching skip:"away"%%\n\n## Goals\n- [ ] Mock test · due 2026-12-13 %%id:t1 goal:"Cambridge test"%%\n';

  test('a later day with a day file shows the file, read only', async ({ page }) => {
    const log = await mockRepo(page, weekFiles({ [SUN]: { text: SUN_FILE, sha: 'sha-sun' } }));
    await openSchedule(page);
    await view(page, 'week').click();
    await expect(card(page, '2026-12-13')).toHaveAttribute('data-source', 'file');
    await expect(card(page, '2026-12-13')).toContainText('Linear algebra: lecture 2');
    await expect(card(page, '2026-12-13')).not.toContainText('draft');
    await card(page, '2026-12-13').click();
    await expect(page.locator('#day-label')).toHaveText('Tomorrow · Sun 13.12');
    await expect(page.locator('#day-draft')).toBeHidden();
    await expect(page.locator('#schedule-items li')).toHaveCount(2);
    await expect(row(page, 'e2')).toHaveAttribute('data-state', 'skipped');
    await expect(page.locator('#schedule-items input')).toHaveCount(0);
    await expect(page.locator('#schedule-items .skip')).toHaveCount(0);
    await page.getByRole('button', { name: 'Open Linear algebra: lecture 2' }).click();
    await expect(page.locator('#block-sheet .sheet-body input')).toHaveCount(0);
    await expect(page.locator('#move-form')).toBeHidden();
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1500);
    expect(log.puts).toEqual([]);
  });

  test('a missing plan file is not an error', async ({ page }) => {
    const files = weekFiles();
    delete files[PLAN_PATH];
    await mockRepo(page, files);
    await openSchedule(page);
    await view(page, 'week').click();
    await expect(card(page, '2026-12-07')).toHaveAttribute('data-source', 'file');
    await expect(card(page, '2026-12-13')).toContainText('Not planned');
    await expect(page.locator('#schedule-status')).toHaveText('');
  });
});

// ---------- requests fold behind one button ----------
test.describe('requests button', () => {
  const files = () => ({
    [DAY]: { text: FIXTURE, sha: 'sha-1' },
    'schedule/log.md': { text: SCHEDULE_LOG, sha: 'sha-log' },
    'schedule/inbox/2026-11-28-113000-schedule.md': { text: INBOX_REQUEST, sha: 'sha-req' },
  });

  test('the list is closed until the button is tapped', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    const button = page.locator('#requests-toggle');
    await expect(button).toHaveText('Requests · 1 waiting');
    await expect(button).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#request-status')).toBeHidden();
    await button.click();
    await expect(button).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('#request-list li')).toHaveCount(2);
    await expect(page.locator('#request-list li').first()).toBeVisible();
    await button.click();
    await expect(page.locator('#request-status')).toBeHidden();
  });

  test('an answer that arrives while closed is announced, and opening clears it', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-11-28T10:00:00Z') });
    const repo = files();
    await mockRepo(page, repo);
    await openSchedule(page);
    const button = page.locator('#requests-toggle');
    await expect(button).toHaveText('Requests · 1 waiting');
    delete repo['schedule/inbox/2026-11-28-113000-schedule.md'];
    repo['schedule/log.md'] = { text: `${SCHEDULE_LOG}- 2026-11-28 11:35 request → [[2026-11-28]] rev 4: 2026-11-28-113000-schedule "no gym today" → Gym skipped\n`, sha: 'sha-log2' };
    await page.clock.runFor(61000);
    await expect(button).toHaveText('Requests · 1 new answer');
    await button.click();
    await expect(button).toHaveText('Requests');
  });
});

// ---------- Week | Day | Goals ----------
const goalNote = (status, deadline, priority, milestones = '', extra = '') =>
  `---\ntype: goal\nstatus: ${status}\ndeadline: ${deadline}\npriority: ${priority}\n${extra}---\n\n## Why\n- x\n\n## Milestones\n${milestones}\n## Notes\n`;
const GOALS = {
  'goals/Cambridge test.md': { text: goalNote('active', '2027-03-21', 'high', '- [x] Take a mock %% source: a %%\n- [ ] Get feedback · due 2026-12-13\n'), sha: 'g1' },
  'goals/100 km bike ride.md': { text: goalNote('active', '2027-08-28', 'normal', '', 'plan: "[[school/Ülikoolivalik TalTech või välismaa, ja milline eriala#Kahe nädala testiplaan (10.–23. detsember)]]"\n'), sha: 'g2' },
  'goals/Refine stretching.md': { text: goalNote('done', '2026-12-06', 'normal', '- [x] Done it\n'), sha: 'g3' },
};

test.describe('goals view', () => {
  test('the switch has Week, Day and Goals, and Day starts pressed', async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' }, ...GOALS });
    await openSchedule(page);
    await expect(page.locator('.view-switch button')).toHaveText(['Week', 'Day', 'Goals']);
    await expect(view(page, 'day')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#goals-view')).toBeHidden();
    await expect(page.locator('#goal-items li')).toHaveCount(0);
  });

  test('shows this week\'s steps and every goal, without arrows or the request box', async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' }, ...GOALS });
    await openSchedule(page);
    await view(page, 'goals').click();
    await expect(page.locator('#day-label')).toHaveText('Goals');
    await expect(page.locator('#day-prev')).toBeHidden();
    await expect(page.locator('#day-next')).toBeHidden();
    await expect(page.locator('#tab-schedule .request')).toBeHidden();
    await expect(page.locator('#request-foot')).toBeHidden();
    await expect(page.locator('#schedule-items li')).toHaveCount(0);
    await expect(page.locator('#goals-heading')).toHaveText('Due this week');
    await expect(page.locator('#goal-items li.item')).toHaveCount(1);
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
    await view(page, 'goals').click();
    const cards = page.locator('#all-goals details.goal');
    await expect(cards.nth(0).locator('a.text-btn')).toHaveCount(0);
    const link = cards.nth(1).locator('a.text-btn');
    await expect(link).toHaveText('Open plan →');
    await expect(link).toHaveAttribute('href', 'obsidian://open?vault=m6nsa&file=school%2F%C3%9Clikoolivalik%20TalTech%20v%C3%B5i%20v%C3%A4lismaa%2C%20ja%20milline%20eriala');
  });

  test('a step ticked on the Goals page is saved into today\'s file, and an open goal stays open', async ({ page }) => {
    const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' }, ...GOALS });
    await openSchedule(page);
    await view(page, 'goals').click();
    const card0 = page.locator('#all-goals details.goal').first();
    await card0.locator('summary').click();
    await page.getByRole('checkbox', { name: /Cambridge mock test/ }).click();
    await expect(page.locator('#schedule-status')).toHaveText('✓ saved');
    expect(log.puts[0].path).toBe(DAY);
    expect(log.puts[0].text).toContain('- [x] Cambridge mock test');
    await expect(card0).toHaveAttribute('open', '');
  });

  test('another day is still on screen after a look at Goals', async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' }, ...GOALS });
    await openSchedule(page);
    await page.getByRole('button', { name: 'Next day' }).click();
    await expect(page.locator('#day-label')).toHaveText('Tomorrow · Sun 29.11');
    await view(page, 'goals').click();
    await expect(page.locator('#goal-items li.item')).toHaveCount(1);
    await view(page, 'day').click();
    await expect(page.locator('#day-label')).toHaveText('Tomorrow · Sun 29.11');
    await expect(page.locator('#tab-schedule .request')).toBeVisible();
    await expect(page.locator('#day-prev')).toBeVisible();
  });

  test('no goal notes shows No goals yet, and offline keeps the last list', async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
    await openSchedule(page);
    await view(page, 'goals').click();
    await expect(page.locator('#goals-none')).toHaveText('No goals yet.');
    await page.unroute('https://api.github.com/**');
    await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' }, ...GOALS });
    await view(page, 'day').click();
    await view(page, 'goals').click();
    await expect(page.locator('#all-goals details.goal')).toHaveCount(2);
    await offline(page);
    await view(page, 'day').click();
    await view(page, 'goals').click();
    await expect(page.locator('#schedule-status')).toHaveText(/^Offline/);
    await expect(page.locator('#all-goals details.goal')).toHaveCount(2);
  });
});

// ---------- add a goal ----------
test('Add goal sends one request and closes the form', async ({ page }) => {
  const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
  await openSchedule(page);
  await view(page, 'goals').click();
  await expect(page.locator('#goal-name')).toBeHidden();
  await page.getByText('+ Add goal').click();
  await expect(page.locator('#goal-priority')).toHaveValue('3');
  await page.locator('#goal-form button').click(); // no name: nothing is sent
  expect(log.puts).toHaveLength(0);
  await page.locator('#goal-name').fill('Learn to swim');
  await page.locator('#goal-deadline').fill('2027-06-01');
  await page.locator('#goal-priority').selectOption('4');
  await page.locator('#goal-form button').click();
  await expect(page.locator('#schedule-status')).toHaveText('✓ sent — the schedule updates in a few minutes');
  expect(log.puts).toHaveLength(1);
  expect(log.puts[0].path).toMatch(/^schedule\/inbox\/\d{4}-\d{2}-\d{2}-\d{6}-schedule\.md$/);
  expect(log.puts[0].text).toContain('add a goal: Learn to swim; deadline 2027-06-01; priority 4 of 5');
  await expect(page.locator('#goal-name')).toBeHidden();
  await page.getByText('+ Add goal').click();
  await expect(page.locator('#goal-name')).toHaveValue('');
});

// ---------- Re-plan ----------
test.describe('Re-plan button', () => {
  test('sends one calendar re-plan request and leaves the request box alone', async ({ page }) => {
    const log = await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
    await openSchedule(page);
    await page.fill('#schedule-text', 'half-typed thought');
    await page.getByRole('button', { name: 'Re-plan' }).click();
    await expect(page.locator('#schedule-status')).toHaveText('✓ sent — the schedule updates in a few minutes');
    expect(log.puts).toHaveLength(1);
    const [put] = log.puts;
    expect(put.path).toMatch(/^schedule\/inbox\/\d{4}-\d{2}-\d{2}-\d{6}-schedule\.md$/);
    expect(put.body.message.startsWith('ingesture: schedule ')).toBe(true);
    expect(put.text).toContain('re-plan from my calendar');
    await expect(page.locator('#schedule-text')).toHaveValue('half-typed thought');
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

  test('is not on the Goals page', async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: FIXTURE, sha: 'sha-1' } });
    await openSchedule(page);
    await expect(page.locator('#replan')).toBeVisible();
    await view(page, 'goals').click();
    await expect(page.locator('#replan')).toBeHidden();
  });
});
