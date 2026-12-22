// A block in focus grows in the day; one with more to show, like the gym and cardio loggers, gets the screen.
import { test, expect } from '@playwright/test';
import { row, openBlock, openDay, panel, status } from './ui.mjs';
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
  await expect(page.locator('#schedule-items li.item').first()).toBeAttached();
}

const sheet = (page) => page.locator('#place');
const exercise = (page, name) => sheet(page).locator(`.exercise[data-name="${name}"]`);
const setRow = (page, name, n) => exercise(page, name).locator('li.set').nth(n - 1);
const putsTo = (log, path) => log.puts.filter((p) => p.path === path);

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.setFixedTime('2026-12-07T08:00:00Z'); // Mon 10:00 in Tallinn
  await page.addInitScript((s) => localStorage.setItem('ingesture.settings', JSON.stringify(s)), SETTINGS);
});

test.describe('block sheet', () => {
  test('a block grows where it stands, and the day stays around it', async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: DAY_FILE, sha: 'sha-d' } });
    await openSchedule(page);
    await openBlock(page, 'Booker testing');
    await expect(row(page, 'e6')).toContainText('19:55–20:10');
    await expect(row(page, 'e6').locator('#block')).toBeVisible();
    await expect(page.locator('#block-page')).toBeHidden();
    await expect(row(page, 'e5')).toBeInViewport(); // dinner, before it
    await expect(row(page, 'e7')).toBeInViewport();
    await openBlock(page, 'Dinner'); // straight to another one
    await expect(row(page, 'e5').locator('#block')).toBeVisible();
    await expect(row(page, 'e6').locator('.row')).toHaveAttribute('aria-expanded', 'false');
  });

  test('a second tap, Escape, the footer and Back close it', async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: DAY_FILE, sha: 'sha-d' } });
    await openSchedule(page);
    const ways = [() => row(page, 'e5').locator('.row').click(), () => page.keyboard.press('Escape'), () => page.click('#nav-out'), () => page.goBack()];
    for (const close of ways) {
      await openBlock(page, 'Dinner');
      await expect(page.locator('#nav-out')).toHaveText('Back to the day');
      await close();
      await expect(panel(page)).toBeHidden();
      await expect(page.locator('#nav-out')).toHaveText('Week');
      await expect(page.locator('#day-view')).toBeVisible();
    }
  });

  test('a goal block names its goal; a block without a description says nothing about it', async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: DAY_FILE, sha: 'sha-d' } });
    await openSchedule(page);
    await openBlock(page, 'Cambridge: reading feedback');
    await expect(page.locator('#block-about')).toHaveText('Goal: Cambridge test');
    await openBlock(page, 'Breakfast'); // 07:40–08:00 has ended: done by default
    await expect(row(page, 'e1')).toContainText('Counted as done');
    await expect(page.locator('#block-about')).toBeHidden();
  });

  test('a block that has more to show than the day has room for gets the screen', async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: DAY_FILE, sha: 'sha-d' } });
    await page.setViewportSize({ width: 412, height: 330 });
    await openSchedule(page);
    await openBlock(page, 'Dinner');
    await expect(page.locator('#block-page')).toBeVisible();
    await expect(page.locator('#block-title')).toHaveText('Dinner');
    await expect(page.locator('#nav')).toBeInViewport();
  });

  test('a draft block opens read only', async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: DAY_FILE, sha: 'sha-d' }, [PLAN_PATH]: { text: PLAN, sha: 'sha-p' }, [CHEST_PATH]: { text: CHEST, sha: 'sha-c' } });
    await openSchedule(page);
    await openDay(page, '2026-12-08');
    await expect(page.locator('#day-draft')).toBeVisible();
    await openBlock(page, 'Dinner');
    await expect(row(page, 'p2')).toContainText('Draft from the week plan');
    await expect(panel(page).locator('button:visible, input:visible, select:visible')).toHaveCount(0);
  });

  test('the edges of the screen lead to the blocks before and after', async ({ page }) => {
    await mockRepo(page, { [DAY]: { text: DAY_FILE, sha: 'sha-d' }, [LEGS_PATH]: { text: LEGS, sha: 'sha-l' }, [CARDIO_PATH]: { text: CARDIO, sha: 'sha-r' } });
    await openSchedule(page);
    await openBlock(page, 'Gym – Legs');
    await expect(page.locator('#block-title')).toHaveText('Gym – Legs');
    await page.locator('#block-after button').click();
    await expect(page.locator('#block-title')).toHaveText('Stationary bike');
    await page.locator('#block-after button').click(); // dinner has little to show: back in the day
    await expect(page.locator('#block-page')).toBeHidden();
    await expect(row(page, 'e5').locator('#block')).toBeVisible();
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
    await expect(status(page)).toHaveText('✓ logged in Chest and triceps');
    const puts = putsTo(log, CHEST_PATH);
    expect(puts).toHaveLength(1);
    expect(puts[0].text).toContain(`\n${LINE}\n`);
    expect(puts[0].text).toContain('| Incline DB press | 3 × 8–12 | 27.5 kg | 10, 9 | 2026-12-07 |');
    expect(puts[0].text).toContain('| JM press | 3 × 8–12 | 20 kg | 10, 8, 9 | 2026-11-30 |');
    expect(puts[0].body.message).toBe('ingesture: gym Chest and triceps 2026-12-07');
    await expect(row(page, 'e3')).toHaveAttribute('data-state', 'done');
    await expect.poll(() => putsTo(log, DAY).at(-1)?.text ?? '').toContain('- [x] 16:30–18:00 Gym – Chest and triceps');
    expect(await page.evaluate(() => localStorage.getItem('ingesture.workout.2026-12-07.Chest and triceps'))).toBeNull();
  });

  test('reopening shows the logged session', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await logSession(page);
    await expect(status(page)).toHaveText('✓ logged in Chest and triceps');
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
    await expect(status(page)).toHaveText('✓ logged in Chest and triceps');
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
    await expect(status(page)).toHaveText('Offline — the workout is kept on this phone and saved when you are back online.');
    const draft = JSON.parse(await page.evaluate(() => localStorage.getItem('ingesture.workout.2026-12-07.Chest and triceps')));
    expect(draft.finished).toBe(true);
    await page.unroute('https://api.github.com/**');
    const log = await mockRepo(page, files());
    await page.reload();
    await expect.poll(() => putsTo(log, CHEST_PATH).length).toBe(1);
    expect(putsTo(log, CHEST_PATH)[0].text).toContain('- 2026-12-07: Incline DB press 27.5 kg × 10');
    await expect.poll(() => page.evaluate(() => localStorage.getItem('ingesture.workout.2026-12-07.Chest and triceps'))).toBeNull();
  });

  test('a ticked set that cannot be read stops Finish, with the reason in the sheet', async ({ page }) => {
    const log = await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await setRow(page, 'Pec deck', 1).getByLabel('Set 1 reps').fill('0');
    await sheet(page).getByRole('button', { name: 'Finish workout' }).click();
    await expect(setRow(page, 'Pec deck', 1).getByLabel('Set 1 reps')).toHaveAttribute('aria-invalid', 'true');
    const error = sheet(page).locator('.sheet-foot [role="alert"]');
    await expect(error).toHaveText('Some ticked sets need a weight in kg (or empty for bodyweight) and a number of reps.');
    await expect(error).toBeInViewport();
    await expect(status(page)).toHaveText('');
    await expect(page.locator('#block-page')).toBeVisible();
    expect(putsTo(log, CHEST_PATH)).toHaveLength(0);
    await setRow(page, 'Pec deck', 1).getByLabel('Set 1 reps').fill('12');
    await expect(error).toHaveText('');
  });

  test('clearing the reps unticks the set', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    const row = setRow(page, 'Pec deck', 1);
    await row.getByLabel('Set 1 reps').fill('');
    await expect(row.getByRole('button', { name: 'Set 1 done' })).toHaveAttribute('aria-pressed', 'false');
    await row.getByLabel('Set 1 reps').fill('11');
    await expect(row.getByRole('button', { name: 'Set 1 done' })).toHaveAttribute('aria-pressed', 'true');
    await row.getByLabel('Set 1 reps').fill('');
    await expect(row.getByRole('button', { name: 'Set 1 done' })).toHaveAttribute('aria-pressed', 'false');
    await expect(sheet(page).getByRole('button', { name: 'Finish workout' })).toBeDisabled();
  });

  test('ticking a set with no reps asks for the reps instead', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    const row = setRow(page, 'Pec deck', 1);
    await row.getByLabel('Set 1 reps').fill('');
    await row.getByRole('button', { name: 'Set 1 done' }).click();
    await expect(row.getByRole('button', { name: 'Set 1 done' })).toHaveAttribute('aria-pressed', 'false');
    await expect(row.getByLabel('Set 1 reps')).toBeFocused();
    await expect(sheet(page).getByRole('button', { name: 'Finish workout' })).toBeDisabled();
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

  const names = (page) => sheet(page).locator('.exercise').evaluateAll((els) => els.map((e) => e.dataset.name));
  const option = async (page, name, label) => {
    await exercise(page, name).getByRole('button', { name: `Options for ${name}` }).click();
    return exercise(page, name).getByRole('button', { name: label });
  };

  test('an exercise moves up and down, and keeps its place after a reload', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await (await option(page, 'Pec deck', 'Move up')).click();
    const moved = ['Bench press', 'Incline DB press', 'JM press', 'Pec deck', 'Single-arm cable pushdown', 'Elevated deep push-up'];
    expect(await names(page)).toEqual(moved);
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    expect(await names(page)).toEqual(moved);
    await expect(await option(page, 'Bench press', 'Move up')).toBeDisabled();
    await expect(await option(page, 'Elevated deep push-up', 'Move down')).toBeDisabled();
  });

  test('an exercise can be skipped today and brought back', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await (await option(page, 'JM press', 'Skip today')).click();
    await expect(exercise(page, 'JM press')).toHaveAttribute('data-skipped', 'true');
    await expect(exercise(page, 'JM press')).toHaveText('JM press · skipped today');
    await expect(exercise(page, 'JM press').locator('li.set')).toHaveCount(0);
    await exercise(page, 'JM press').getByRole('button', { name: 'JM press · skipped today' }).click();
    await expect(exercise(page, 'JM press').locator('li.set')).toHaveCount(3);
    await expect(exercise(page, 'JM press')).not.toHaveAttribute('data-skipped', 'true');
  });

  test('an exercise with a ticked set cannot be skipped', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await setRow(page, 'Incline DB press', 1).getByRole('button', { name: 'Set 1 done' }).click();
    await expect(await option(page, 'Incline DB press', 'Skip today')).toBeDisabled();
  });

  test('ticking a set while the menu is open turns Skip off', async ({ page }) => {
    const log = await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    const skip = await option(page, 'JM press', 'Skip today');
    await expect(skip).toBeEnabled();
    await setRow(page, 'JM press', 1).getByRole('button', { name: 'Set 1 done' }).click();
    await expect(skip).toBeDisabled();
    await setRow(page, 'JM press', 1).getByRole('button', { name: 'Set 1 done' }).click();
    await expect(skip).toBeEnabled();
    expect(putsTo(log, CHEST_PATH)).toHaveLength(0);
  });

  test('skipping changes nothing in the plan', async ({ page }) => {
    const log = await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await (await option(page, 'JM press', 'Skip today')).click();
    await page.keyboard.press('Escape');
    await logSession(page);
    await expect(status(page)).toHaveText('✓ logged in Chest and triceps');
    const [put] = putsTo(log, CHEST_PATH);
    expect(put.text).toContain('| JM press | 3 × 8–12 | 20 kg | 10, 8, 9 | 2026-11-30 |');
    expect(put.text).toContain(`\n${LINE}\n`);
  });

  const addExercise = async (page, name) => {
    await sheet(page).getByRole('button', { name: 'Add exercise' }).click();
    await sheet(page).getByLabel('Exercise name').fill(name);
    await sheet(page).getByRole('button', { name: 'Add', exact: true }).click();
  };

  test('an exercise from the log is added with last time’s sets', async ({ page }) => {
    await mockRepo(page, { ...files(), [CHEST_PATH]: { text: `${CHEST.trimEnd()}\n- 2026-12-01: Cable fly 15 kg × 12, 10\n`, sha: 'sha-c' } });
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await sheet(page).getByRole('button', { name: 'Add exercise' }).click();
    await expect(sheet(page).locator('#exercise-names option[value="Cable fly"]')).toHaveCount(1);
    await expect(sheet(page).locator('#exercise-names option[value="Pec deck"]')).toHaveCount(0); // already in the workout
    await sheet(page).getByLabel('Exercise name').fill('Cable fly');
    await sheet(page).getByRole('button', { name: 'Add', exact: true }).click();
    expect((await names(page)).at(-1)).toBe('Cable fly');
    await expect(exercise(page, 'Cable fly').locator('li.set')).toHaveCount(2);
    await expect(setRow(page, 'Cable fly', 1).getByLabel('Set 1 weight, kg')).toHaveValue('15');
    await expect(setRow(page, 'Cable fly', 1).getByLabel('Set 1 reps')).toHaveValue('12');
    await expect(setRow(page, 'Cable fly', 1).locator('.prev')).toHaveText('15 × 12');
    await expect(exercise(page, 'Cable fly').locator('.set-done[aria-pressed="true"]')).toHaveCount(0);
  });

  test('a new exercise starts with one empty set', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await addExercise(page, 'Face pull');
    await expect(exercise(page, 'Face pull').locator('li.set')).toHaveCount(1);
    await expect(setRow(page, 'Face pull', 1).getByLabel('Set 1 weight, kg')).toHaveValue('');
    await expect(setRow(page, 'Face pull', 1).getByLabel('Set 1 reps')).toHaveValue('');
  });

  test('adding a skipped exercise brings it back', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await (await option(page, 'JM press', 'Skip today')).click();
    await addExercise(page, 'jm press');
    await expect(sheet(page).locator('.exercise[data-name="JM press"]')).toHaveCount(1);
    await expect(exercise(page, 'JM press')).not.toHaveAttribute('data-skipped', 'true');
    await expect(exercise(page, 'JM press').locator('li.set')).toHaveCount(3);
  });

  test('a name with ; is refused with the reason', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await addExercise(page, 'Fly; cable');
    await expect(sheet(page).locator('.add-exercise [role="alert"]')).toHaveText('A name can’t contain “;”.');
    await expect(sheet(page).locator('.add-exercise [role="alert"]')).toBeInViewport();
    await expect(sheet(page).locator('.exercise')).toHaveCount(6);
  });

  test('an added exercise is logged and comes back on reopening', async ({ page }) => {
    const log = await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await addExercise(page, 'Face pull');
    await setRow(page, 'Face pull', 1).getByLabel('Set 1 weight, kg').fill('20');
    await setRow(page, 'Face pull', 1).getByLabel('Set 1 reps').fill('15'); // ticks itself
    await page.keyboard.press('Escape');
    await logSession(page);
    await expect(status(page)).toHaveText('✓ logged in Chest and triceps');
    const [put] = putsTo(log, CHEST_PATH);
    expect(put.text).toContain(`\n${LINE}; Face pull 20 kg × 15\n`);
    expect(put.text).not.toContain('| Face pull |');
    await openBlock(page, 'Gym – Chest and triceps');
    await expect(setRow(page, 'Face pull', 1).getByRole('button', { name: 'Set 1 done' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('an added exercise can be removed', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await addExercise(page, 'Face pull');
    await (await option(page, 'Face pull', 'Remove')).click();
    await expect(sheet(page).locator('.exercise[data-name="Face pull"]')).toHaveCount(0);
    await openSchedule(page);
    await openBlock(page, 'Gym – Chest and triceps');
    await expect(sheet(page).locator('.exercise[data-name="Face pull"]')).toHaveCount(0);
  });

  test('a draft day shows the workout read only', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openDay(page, '2026-12-08');
    await openBlock(page, 'Gym – Chest and triceps');
    await expect(sheet(page).locator('.exercise')).toHaveCount(6);
    await expect(sheet(page).locator('.sheet-body input')).toHaveCount(0);
    await expect(page.locator('#block-do')).toBeHidden();
    await expect(setRow(page, 'Incline DB press', 1).locator('.prev')).toHaveText('27.5 × 10');
    await expect(sheet(page).getByRole('button', { name: 'Finish workout' })).toHaveCount(0);
    await expect(sheet(page).getByRole('button', { name: /^Options for / })).toHaveCount(0);
    await expect(sheet(page).getByRole('button', { name: 'Add exercise' })).toHaveCount(0);
  });
});

test.describe('cardio', () => {
  const STRAVA_DAY = DAY_FILE.replace('## Notes', '## Recent cardio\n- 2026-12-05: Run 5 km · 27:40 · 5:32/km\n\n## Notes');
  const LOGGED = `${CARDIO.trimEnd()}\n\n## Log\n- 2026-12-02: Bike 18 km · 40:00 · 27.0 km/h · effort 6\n- 2026-12-05: Tempo run 5.2 km · 30:00 · 5:46/km · effort 7\n`;
  const files = (day = DAY_FILE, note = CARDIO) => ({ [DAY]: { text: day, sha: 'sha-d' }, [CARDIO_PATH]: { text: note, sha: 'sha-r' } });

  test('a bike block shows the bike target', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Stationary bike');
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
    await openBlock(page, 'Stationary bike');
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
    await openBlock(page, 'Stationary bike');
    const save = sheet(page).getByRole('button', { name: 'Save session' });
    await expect(save).toBeDisabled();
    await sheet(page).getByLabel('Distance, km').fill('5,2');
    await sheet(page).getByLabel('Time', { exact: true }).fill('30');
    await sheet(page).getByRole('button', { name: 'Effort 7 of 10' }).click();
    await expect(sheet(page).locator('#cardio-pace')).toHaveText('10.4 km/h');
    await save.click();
    await expect(status(page)).toHaveText('✓ logged in running-cardio');
    const puts = putsTo(log, CARDIO_PATH);
    expect(puts).toHaveLength(1);
    expect(puts[0].text.endsWith('## Log\n- 2026-12-07: Bike 5.2 km · 30:00 · 10.4 km/h · effort 7\n')).toBe(true);
    expect(puts[0].body.message).toBe('ingesture: cardio 2026-12-07');
    await expect(row(page, 'e4')).toHaveAttribute('data-state', 'done');
  });

  test('reopening shows the saved session', async ({ page }) => {
    await mockRepo(page, files());
    await openSchedule(page);
    await openBlock(page, 'Stationary bike');
    await sheet(page).getByLabel('Distance, km').fill('18');
    await sheet(page).getByLabel('Time', { exact: true }).fill('40:00');
    await sheet(page).getByRole('button', { name: 'Save session' }).click();
    await expect(status(page)).toHaveText('✓ logged in running-cardio');
    await openBlock(page, 'Stationary bike');
    await expect(sheet(page).getByLabel('Distance, km')).toHaveValue('18');
    await expect(sheet(page).getByLabel('Time', { exact: true })).toHaveValue('40:00');
    await expect(sheet(page).locator('.recent li').first()).toContainText('Bike 18 km · 40:00 · 27.0 km/h');
  });

  test('a draft cardio block shows the target read only', async ({ page }) => {
    const plan = PLAN.replace('- 18:30–19:00 Dinner %%routine:meal-prep%%', '- 18:30–19:00 Tempo run 30 min %%routine:running-cardio%%');
    await mockRepo(page, { ...files(), [PLAN_PATH]: { text: plan, sha: 'sha-p' } });
    await openSchedule(page);
    await openDay(page, '2026-12-08');
    await openBlock(page, 'Tempo run 30 min');
    await expect(sheet(page).locator('.target-pace')).toHaveText('5:40 /km');
    await expect(sheet(page).locator('.sheet-body input')).toHaveCount(0);
    await expect(page.locator('#block-do')).toBeHidden();
  });
});
