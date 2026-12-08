// The block sheet (stage 4): tapping a block opens its details; gym and cardio blocks get loggers.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const SETTINGS = { owner: 'martenmaekivirrg', repo: 'm6nsa-vault', branch: 'main', token: 'test-token' };
const CONTENTS = '/repos/martenmaekivirrg/m6nsa-vault/contents/';
const read = (p) => readFileSync(new URL(`../../fixtures/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const DAY = 'schedule/2026/12-Dec/2026-12-07.md';
const DAY_FILE = read('schedule/2026-12-07.md'); // the routine's real Mon 7.12 file
const CHEST_PATH = 'routines/gym/Chest and triceps.md';
const LEGS_PATH = 'routines/gym/Legs.md';
const CARDIO_PATH = 'routines/running-cardio/running-cardio.md';
const CHEST = read('routines/gym/Chest and triceps.md');
const LEGS = read('routines/gym/Legs.md');
const CARDIO = read('routines/running-cardio/running-cardio.md');
// Today's gym block on the Chest split instead of Legs.
const CHEST_DAY = DAY_FILE.replace('Gym – Legs %%id:e3 routine:gym split:Legs%%', 'Gym – Chest and triceps %%id:e3 routine:gym split:"Chest and triceps"%%');
const PLAN_PATH = 'schedule/weeks/2026-W50-plan.md';
const PLAN = '---\nweek: 2026-W50\nfrom: 2026-12-07\nto: 2026-12-13\nrevision: 1\n---\n## Focus\nGym.\n\n'
  + '## Tue 2026-12-08\n- 16:30–18:00 Gym – Chest and triceps %%routine:gym split:"Chest and triceps"%%\n- 18:30–19:00 Dinner %%routine:meal-prep%%\n';

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const unb64 = (s) => Buffer.from(s || '', 'base64').toString('utf8');

// Answers GitHub Contents GETs from `files` ({ path: { text, sha } }, 404 when absent) and records
// every PUT. `conflictOnce(files)` makes the first PUT answer 409 after changing `files`.
async function mockRepo(page, files, { conflictOnce } = {}) {
  const log = { gets: [], puts: [] };
  await page.route('https://api.github.com/**', async (route) => {
    const req = route.request();
    const path = decodeURIComponent(new URL(req.url()).pathname.slice(CONTENTS.length));
    if (req.method() === 'GET') {
      log.gets.push(path);
      const f = files[path];
      if (!f) { await route.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' }); return; }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ path, sha: f.sha, encoding: 'base64', content: b64(f.text) }) });
      return;
    }
    const body = JSON.parse(req.postData() || '{}');
    log.puts.push({ path, body, text: unb64(body.content) });
    if (conflictOnce && log.puts.filter((p) => p.path === path).length === 1 && path !== DAY) {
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
  await expect(page.locator('#schedule-items li.item').first()).toBeVisible();
}

const sheet = (page) => page.locator('#block-sheet');
const openBlock = (page, title) => page.getByRole('button', { name: `Open ${title}` }).click();
const exercise = (page, name) => sheet(page).locator(`.exercise[data-name="${name}"]`);
const setRow = (page, name, n) => exercise(page, name).locator('li.set').nth(n - 1);
const putsTo = (log, path) => log.puts.filter((p) => p.path === path);

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.setFixedTime('2026-12-07T08:00:00Z'); // Mon 10:00 in Tallinn
  await page.addInitScript((s) => localStorage.setItem('ingesture.settings', JSON.stringify(s)), SETTINGS);
});

test.describe('block sheet', () => {
  test('the ring ticks and the title opens the sheet', async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: DAY_FILE, sha: 'sha-d' } });
    await openSchedule(page);
    const box = page.getByRole('checkbox', { name: /Booker testing/ });
    await box.click();
    await expect(box).toBeChecked();
    await expect(sheet(page)).not.toBeVisible();
    await openBlock(page, 'Booker testing');
    await expect(sheet(page)).toBeVisible();
    await expect(sheet(page).locator('#block-sheet-title')).toHaveText('Booker testing');
    await expect(sheet(page).locator('.sheet-time')).toHaveText('19:55–20:10');
    await expect(sheet(page).locator('.sheet-kind')).toHaveText('Routine: booker-testing');
  });

  test('Escape, Close and Back close the sheet', async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: DAY_FILE, sha: 'sha-d' } });
    await openSchedule(page);
    await openBlock(page, 'Dinner');
    await page.keyboard.press('Escape');
    await expect(sheet(page)).not.toBeVisible();
    await openBlock(page, 'Dinner');
    await sheet(page).getByRole('button', { name: 'Close' }).click();
    await expect(sheet(page)).not.toBeVisible();
    await openBlock(page, 'Dinner');
    await page.goBack();
    await expect(sheet(page)).not.toBeVisible();
    await expect(page.locator('#tab-schedule')).toBeVisible(); // Back closed the sheet, not the app
  });

  test('a goal block shows its goal and an ended block its state', async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: DAY_FILE, sha: 'sha-d' } });
    await openSchedule(page);
    await openBlock(page, 'Cambridge: reading feedback (NotebookLM)');
    await expect(sheet(page).locator('.sheet-kind')).toHaveText('Goal: Cambridge test');
    await expect(sheet(page).locator('.sheet-state')).toHaveText('To do');
    await page.keyboard.press('Escape');
    await openBlock(page, 'Breakfast'); // 07:40–08:00 has ended: done by default
    await expect(sheet(page).locator('.sheet-state')).toHaveText('Done');
  });

  test('a draft block opens read only', async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: DAY_FILE, sha: 'sha-d' }, [PLAN_PATH]: { text: PLAN, sha: 'sha-p' }, [CHEST_PATH]: { text: CHEST, sha: 'sha-c' } });
    await openSchedule(page);
    await page.locator('#day-next').click();
    await expect(page.locator('#day-draft')).toBeVisible();
    await openBlock(page, 'Gym – Chest and triceps');
    await expect(sheet(page).locator('.sheet-state')).toHaveText('Draft from the week plan');
    await expect(sheet(page).locator('.sheet-body input')).toHaveCount(0);
    await expect(sheet(page).locator('#move-form')).toBeHidden();
  });
});

test.describe('gym logger', () => {
  const files = () => ({
    [DAY]: { text: CHEST_DAY, sha: 'sha-d' },
    [CHEST_PATH]: { text: CHEST, sha: 'sha-c' },
    [LEGS_PATH]: { text: LEGS, sha: 'sha-l' },
    [PLAN_PATH]: { text: PLAN, sha: 'sha-p' },
  });
  const LINE = '- 2026-12-07: Bench press 100 kg × 5; Incline DB press 27.5 kg × 10, 9';

  async function logSession(page) {
    await openBlock(page, 'Gym – Chest and triceps');
    await setRow(page, 'Incline DB press', 1).getByRole('button', { name: 'Set 1 done' }).click();
    await setRow(page, 'Incline DB press', 2).getByRole('button', { name: 'Set 2 done' }).click();
    await setRow(page, 'Bench press', 3).getByLabel('Set 3 reps').fill('5'); // a changed number ticks its set
    await sheet(page).getByRole('button', { name: 'Finish workout' }).click();
  }

  test('prefills every set from last time, unticked', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await expect(sheet(page).locator('.exercise')).toHaveCount(6);
    const first = setRow(page, 'Incline DB press', 1);
    await expect(first.getByLabel('Set 1 weight, kg')).toHaveValue('27.5');
    await expect(first.getByLabel('Set 1 reps')).toHaveValue('10');
    await expect(first.locator('.prev')).toHaveText('27.5 × 10');
    await expect(exercise(page, 'Bench press').locator('li.set')).toHaveCount(5);
    await expect(setRow(page, 'Elevated deep push-up', 1).getByLabel('Set 1 weight, kg')).toHaveValue('');
    await expect(setRow(page, 'Elevated deep push-up', 1).locator('.prev')).toHaveText('BW × 12');
    await expect(sheet(page).locator('.set-done[aria-pressed="true"]')).toHaveCount(0);
    await expect(sheet(page).getByRole('button', { name: 'Finish workout' })).toBeDisabled();
    await expect(sheet(page).locator('.sheet-foot')).toHaveText('Finish workout'); // nothing logged: no "Logged", no stray text
  });

  test('a set can be added', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await exercise(page, 'Pec deck').getByRole('button', { name: 'Add set' }).click();
    await expect(exercise(page, 'Pec deck').locator('li.set')).toHaveCount(3);
    await expect(setRow(page, 'Pec deck', 3).getByLabel('Set 3 weight, kg')).toHaveValue('45');
  });

  test('finish logs the ticked sets and ticks the block', async ({ page }) => {
    const log = await mockRepo(page, files());
    await openSchedule(page);
    await logSession(page);
    await expect(page.locator('#schedule-status')).toHaveText('✓ logged in Chest and triceps');
    const puts = putsTo(log, CHEST_PATH);
    expect(puts).toHaveLength(1);
    expect(puts[0].text).toContain(`\n${LINE}\n`);
    expect(puts[0].text).toContain('| Incline DB press | 3 × 8–12 | 27.5 kg | 10, 9 | 2026-12-07 |');
    expect(puts[0].text).toContain('| JM press | 3 × 8–12 | 20 kg | 10, 8, 9 | 2026-11-30 |');
    expect(puts[0].body.message).toBe('ingesture: gym Chest and triceps 2026-12-07');
    await expect(page.getByRole('checkbox', { name: /Gym – Chest and triceps/ })).toBeChecked();
    await expect.poll(() => putsTo(log, DAY).at(-1)?.text ?? '').toContain('- [x] 16:30–18:00 Gym – Chest and triceps');
    expect(await page.evaluate(() => localStorage.getItem('ingesture.workout.2026-12-07.Chest and triceps'))).toBeNull();
  });

  test('reopening shows the logged session', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await logSession(page);
    await expect(page.locator('#schedule-status')).toHaveText('✓ logged in Chest and triceps');
    await openBlock(page, 'Gym – Chest and triceps');
    await expect(exercise(page, 'Bench press').locator('li.set')).toHaveCount(1);
    await expect(setRow(page, 'Bench press', 1).getByLabel('Set 1 weight, kg')).toHaveValue('100');
    await expect(setRow(page, 'Bench press', 1).getByLabel('Set 1 reps')).toHaveValue('5');
    await expect(sheet(page).locator('.set-done[aria-pressed="true"]')).toHaveCount(3);
    await expect(sheet(page).locator('.logged')).toHaveText('Logged');
  });

  test("finish retries on a conflict and keeps the routine's change", async ({ page }) => {
    const log = await mockRepo(page, files(), {
      conflictOnce: (f) => {
        f[CHEST_PATH] = { text: f[CHEST_PATH].text.replace('## Log', '- 2026-12-07: Routine change. Why: test.\n\n## Log'), sha: 'sha-c2' };
      },
    });
    await openSchedule(page);
    await logSession(page);
    await expect(page.locator('#schedule-status')).toHaveText('✓ logged in Chest and triceps');
    const puts = putsTo(log, CHEST_PATH);
    expect(puts).toHaveLength(2);
    expect(puts[1].body.sha).toBe('sha-c2');
    expect(puts[1].text).toContain('- 2026-12-07: Routine change. Why: test.');
    expect(puts[1].text).toContain(LINE);
  });

  test('a finish while offline is kept and saved later', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await offline(page);
    await setRow(page, 'Incline DB press', 1).getByRole('button', { name: 'Set 1 done' }).click();
    await sheet(page).getByRole('button', { name: 'Finish workout' }).click();
    await expect(page.locator('#schedule-status')).toHaveText('Offline — the workout is kept on this phone and saved when you are back online.');
    const draft = JSON.parse(await page.evaluate(() => localStorage.getItem('ingesture.workout.2026-12-07.Chest and triceps')));
    expect(draft.finished).toBe(true);
    await page.unroute('https://api.github.com/**');
    const log = await mockRepo(page, files());
    await page.reload();
    await page.getByRole('tab', { name: 'Schedule' }).click();
    await expect.poll(() => putsTo(log, CHEST_PATH).length).toBe(1);
    expect(putsTo(log, CHEST_PATH)[0].text).toContain('- 2026-12-07: Incline DB press 27.5 kg × 10');
    await expect.poll(() => page.evaluate(() => localStorage.getItem('ingesture.workout.2026-12-07.Chest and triceps'))).toBeNull();
  });

  test('a ticked set without reps stops Finish and is marked', async ({ page }) => {
    const log = await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await setRow(page, 'Pec deck', 1).getByLabel('Set 1 reps').fill('');
    await sheet(page).getByRole('button', { name: 'Finish workout' }).click();
    await expect(setRow(page, 'Pec deck', 1).getByLabel('Set 1 reps')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#schedule-status')).toHaveText('Some ticked sets need a weight in kg (or empty for bodyweight) and a number of reps.');
    await expect(sheet(page)).toBeVisible();
    expect(putsTo(log, CHEST_PATH)).toHaveLength(0);
  });

  test('the split file opens offline from the last copy', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await expect(sheet(page).locator('.exercise')).toHaveCount(6);
    await page.keyboard.press('Escape');
    await offline(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await expect(sheet(page).locator('.exercise')).toHaveCount(6);
    await expect(setRow(page, 'Incline DB press', 1).getByLabel('Set 1 weight, kg')).toHaveValue('27.5');
  });

  test('a draft day shows the workout read only', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await page.locator('#day-next').click();
    await openBlock(page, 'Gym – Chest and triceps');
    await expect(sheet(page).locator('.exercise')).toHaveCount(6);
    await expect(sheet(page).locator('.sheet-body input')).toHaveCount(0);
    await expect(sheet(page).locator('#move-form')).toBeHidden();
    await expect(setRow(page, 'Incline DB press', 1).locator('.prev')).toHaveText('27.5 × 10');
    await expect(sheet(page).getByRole('button', { name: 'Finish workout' })).toHaveCount(0);
  });
});

test.describe('cardio', () => {
  const STRAVA_DAY = DAY_FILE.replace('## Notes', '## Recent cardio\n- 2026-12-05: Run 5 km · 27:40 · 5:32/km\n\n## Notes');
  const LOGGED = `${CARDIO.trimEnd()}\n\n## Log\n- 2026-12-02: Bike 18 km · 40:00 · 27.0 km/h · effort 6\n- 2026-12-05: Tempo run 5.2 km · 30:00 · 5:46/km · effort 7\n`;
  const files = (day = DAY_FILE, note = CARDIO) => ({ [DAY]: { text: day, sha: 'sha-d' }, [CARDIO_PATH]: { text: note, sha: 'sha-r' } });

  test('a bike block shows the bike target', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Stationary bike (40 min)');
    await expect(sheet(page).getByRole('radio', { name: 'Bike' })).toBeChecked();
    await expect(sheet(page).locator('.target-text')).toContainText('stationary bike at the gym');
    await expect(sheet(page).locator('.target-pace')).toBeHidden();
    await expect(sheet(page).locator('.sheet-foot')).toHaveText('Save session');
  });

  test('a tempo block shows the pace to hold, and the kind can change', async ({ page }) => {
    await mockRepo(page, files(DAY_FILE.replace('Stationary bike (40 min)', 'Tempo run 30 min')));
    await openSchedule(page);
    await openBlock(page, 'Tempo run 30 min');
    await expect(sheet(page).getByRole('radio', { name: 'Tempo run' })).toBeChecked();
    await expect(sheet(page).locator('.target-pace')).toHaveText('5:40 /km');
    await sheet(page).getByText('Easy run', { exact: true }).click();
    await expect(sheet(page).locator('.target-pace')).toHaveText('6:45 /km');
    // The result field follows the kind: a pace for runs, a speed for the bike.
    const result = sheet(page).locator('p.cardio-field span');
    await expect(result).toHaveText('Pace');
    await sheet(page).getByText('Bike', { exact: true }).click();
    await expect(result).toHaveText('Speed');
  });

  test('recent sessions: Strava first, the vault where Strava has none', async ({ page }) => {
    await mockRepo(page, files(STRAVA_DAY, LOGGED));
    await openSchedule(page);
    await openBlock(page, 'Stationary bike (40 min)');
    const items = sheet(page).locator('.recent li');
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toHaveAttribute('data-source', 'strava');
    await expect(items.nth(0)).toContainText('Run 5 km · 27:40 · 5:32/km');
    await expect(items.nth(0)).toContainText('Strava');
    await expect(items.nth(1)).toHaveAttribute('data-source', 'logged');
    await expect(items.nth(1)).toContainText('Bike 18 km');
  });

  test('save writes the session to the cardio note and ticks the block', async ({ page }) => {
    const log = await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Stationary bike (40 min)');
    const save = sheet(page).getByRole('button', { name: 'Save session' });
    await expect(save).toBeDisabled();
    await sheet(page).getByLabel('Distance, km').fill('5,2');
    await sheet(page).getByLabel('Time').fill('30');
    await sheet(page).getByRole('button', { name: 'Effort 7 of 10' }).click();
    await expect(sheet(page).locator('#cardio-pace')).toHaveText('10.4 km/h');
    await save.click();
    await expect(page.locator('#schedule-status')).toHaveText('✓ logged in running-cardio');
    const puts = putsTo(log, CARDIO_PATH);
    expect(puts).toHaveLength(1);
    expect(puts[0].text.endsWith('## Log\n- 2026-12-07: Bike 5.2 km · 30:00 · 10.4 km/h · effort 7\n')).toBe(true);
    expect(puts[0].body.message).toBe('ingesture: cardio 2026-12-07');
    await expect(page.getByRole('checkbox', { name: /Stationary bike/ })).toBeChecked();
  });

  test('reopening shows the saved session', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Stationary bike (40 min)');
    await sheet(page).getByLabel('Distance, km').fill('18');
    await sheet(page).getByLabel('Time').fill('40:00');
    await sheet(page).getByRole('button', { name: 'Save session' }).click();
    await expect(page.locator('#schedule-status')).toHaveText('✓ logged in running-cardio');
    await openBlock(page, 'Stationary bike (40 min)');
    await expect(sheet(page).getByLabel('Distance, km')).toHaveValue('18');
    await expect(sheet(page).getByLabel('Time')).toHaveValue('40:00');
    await expect(sheet(page).locator('.recent li').first()).toContainText('Bike 18 km · 40:00 · 27.0 km/h');
  });

  test('a draft cardio block shows the target read only', async ({ page }) => {
    const plan = PLAN.replace('- 18:30–19:00 Dinner %%routine:meal-prep%%', '- 18:30–19:00 Tempo run 30 min %%routine:running-cardio%%');
    await mockRepo(page, { ...files(), [PLAN_PATH]: { text: plan, sha: 'sha-p' } });
    await openSchedule(page);
    await page.locator('#day-next').click();
    await openBlock(page, 'Tempo run 30 min');
    await expect(sheet(page).locator('.target-pace')).toHaveText('5:40 /km');
    await expect(sheet(page).locator('.sheet-body input')).toHaveCount(0);
    await expect(sheet(page).locator('#move-form')).toBeHidden();
  });
});
