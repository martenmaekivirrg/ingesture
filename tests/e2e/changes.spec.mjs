// Skip and Move: the screen changes at once, and one request follows a minute after the last tap.
import { createHash } from 'node:crypto';
import { test, expect } from '@playwright/test';
import { row, openBlock, moveTo, status } from './ui.mjs';

const SETTINGS = { owner: 'martenmaekivirrg', repo: 'm6nsa-vault', branch: 'main', token: 'test-token' };
const CONTENTS = '/repos/martenmaekivirrg/m6nsa-vault/contents/';
const DAY = 'schedule/2026/11-Nov/2026-11-28.md';
const FILE = [
  '---', 'date: 2026-11-28', 'revision: 2', '---',
  '- [ ] 09:00–09:30 Breakfast %%id:e1 routine:meal-prep%%',
  '- [ ] 17:00–18:00 Essay writing %%id:e2 goal:"Cambridge test"%%',
  '- [ ] 20:00–20:30 Reading %%id:e3 routine:reading%%',
  '',
].join('\n');

// Git's id for a file's content, as GitHub reports it in `sha`.
const blobSha = (text) => {
  const bytes = Buffer.from(text, 'utf8');
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
};

// Answers like GitHub's contents API. `puts` holds the files written, not every attempt: an upload
// repeated after a lost answer is refused (422) and then recognised by the app as already there.
// loseAnswer(path): true keeps that upload but never answers it, as when the app closes mid-upload;
// a promise of false makes the answer wait for it.
async function mockRepo(page, files, loseAnswer = () => false) {
  const puts = [];
  await page.route('https://api.github.com/**', async (route) => {
    const req = route.request();
    const path = decodeURIComponent(new URL(req.url()).pathname.slice(CONTENTS.length));
    if (req.method() === 'PUT') {
      const body = JSON.parse(req.postData());
      // Without the sha of the file it replaces, a PUT can only create a file.
      if (files[path] !== undefined && !body.sha) {
        await route.fulfill({ status: 422, contentType: 'application/json', body: '{"message":"Invalid request. \\"sha\\" wasn\'t supplied."}' });
        return;
      }
      const text = Buffer.from(body.content, 'base64').toString('utf8');
      puts.push({ path, text });
      files[path] = text;
      if (await loseAnswer(path)) return;
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ content: { path } }) });
      return;
    }
    if (files[path] === undefined) {
      // A folder answers with its files; one with none does not exist (git keeps no empty folders).
      const inFolder = Object.keys(files).filter((f) => f.startsWith(`${path}/`) && !f.slice(path.length + 1).includes('/'));
      if (!inFolder.length) { await route.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' }); return; }
      const entries = inFolder.map((f) => ({ name: f.split('/').pop(), path: f, type: 'file', sha: blobSha(files[f]) }));
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(entries) });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ path, sha: blobSha(files[path]), encoding: 'base64', content: Buffer.from(files[path], 'utf8').toString('base64') }) });
  });
  return puts;
}

const requestsIn = (puts) => puts.filter((p) => p.path.startsWith('schedule/inbox/'));
const queued = (page) => page.evaluate(() => new Promise((resolve) => {
  const req = indexedDB.open('ingesture', 1);
  req.onsuccess = () => {
    const count = req.result.transaction('queue').objectStore('queue').count();
    count.onsuccess = () => { req.result.close(); resolve(count.result); };
  };
}));

async function open(page) {
  await page.goto('/');
  await expect(page.locator('#schedule-items li[data-id]')).toHaveCount(3);
}

async function move(page, title, to) {
  await openBlock(page, title);
  await moveTo(page, '2026-11-28', to);
}

async function skip(page, title) {
  await openBlock(page, title);
  await page.click('#block-skip');
}

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.install({ time: new Date('2026-11-28T10:00:00Z') }); // 12:00 in Tallinn
  await page.addInitScript((s) => localStorage.setItem('ingesture.settings', JSON.stringify(s)), SETTINGS);
});

test('a skip of a block still ahead sends one request a minute later', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await skip(page, 'Essay writing');
  await page.fill('#skip-reason', 'headache');
  await page.clock.runFor(30000);
  expect(requestsIn(puts)).toEqual([]);
  await page.clock.runFor(31000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  expect(requestsIn(puts)[0].text).toContain('changed in the app today: skipped "Essay writing" (17:00), reason: headache. Rebuild the rest of today.');
  // The day file had the skip before the routine was asked.
  expect(puts[0].path).toBe(DAY);
  await page.clock.runFor(120000);
  expect(requestsIn(puts)).toHaveLength(1);
});

test('taking the skip back within the minute sends nothing', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await skip(page, 'Essay writing');
  await page.clock.runFor(10000);
  await page.getByRole('button', { name: 'Put it back' }).click();
  await expect(row(page, 'e2')).toHaveAttribute('data-state', 'open');
  await page.clock.runFor(120000);
  expect(requestsIn(puts)).toEqual([]);
});

test('a skip of a block that has ended only records it', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await skip(page, 'Breakfast');
  await page.clock.runFor(120000);
  expect(requestsIn(puts)).toEqual([]);
});

test('Move shows the new time at once and goes with the skip in one request', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await move(page, 'Essay writing', '18:30');
  await expect(row(page, 'e2')).toContainText('18:30–19:30');
  await expect(row(page, 'e2')).toContainText('Moved from 17:00');
  expect(requestsIn(puts)).toEqual([]);
  await skip(page, 'Reading');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  expect(requestsIn(puts)[0].text).toContain('moved "Essay writing" from 17:00 to 18:30; skipped "Reading" (20:00).');
  await expect(row(page, 'e2').locator('.time')).toHaveText('18:30'); // until the routine has rewritten the day
});

test('a move that would pass midnight is refused', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await move(page, 'Essay writing', '23:30');
  await expect(page.locator('#move-error')).toHaveText('That does not fit before midnight.');
  // Red means "wrong" and nothing else (DESIGN.md).
  const colors = await page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--bad)';
    document.body.append(probe);
    const alert = getComputedStyle(probe).color;
    probe.remove();
    return { error: getComputedStyle(document.querySelector('#move-error')).color, alert };
  });
  expect(colors.error).toBe(colors.alert);
  await expect(page.locator('#move-form')).toBeVisible();
  await page.clock.runFor(120000);
  expect(requestsIn(puts)).toEqual([]);
});

test('Undo takes a skip and a move back, and nothing is sent', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await skip(page, 'Essay writing');
  await expect(status(page)).toHaveText('Essay writing skipped');
  await page.click('#undo');
  await expect(row(page, 'e2')).toHaveAttribute('data-state', 'open');
  await move(page, 'Reading', '21:30');
  await expect(status(page)).toHaveText('Reading moved to 21:30');
  await page.click('#undo');
  await expect(row(page, 'e3').locator('.time')).toHaveText('20:00');
  await expect(page.locator('#undo')).toBeHidden();
  await page.clock.runFor(120000);
  expect(puts).toEqual([]);
});

test('Undo also takes back a skip that is in the day file already', async ({ page }) => {
  const files = { [DAY]: FILE };
  const puts = await mockRepo(page, files);
  await open(page);
  await skip(page, 'Essay writing');
  await page.clock.runFor(3000);
  await expect.poll(() => puts.length).toBe(1);
  await expect(status(page)).toHaveText('Essay writing skipped'); // "saved" does not take the Undo away
  await page.click('#undo');
  await page.clock.runFor(3000);
  await expect.poll(() => files[DAY]).toBe(FILE);
  await page.clock.runFor(120000);
  expect(requestsIn(puts)).toEqual([]);
});

test('Undo goes once the request leaves the phone', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await skip(page, 'Essay writing');
  await expect(page.locator('#undo')).toBeVisible();
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  await expect(page.locator('#undo')).toBeHidden();
});

test('putting the app away sends at once', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await skip(page, 'Essay writing');
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => requestsIn(puts).length).toBe(1);
});

test('a change not sent before a reload is sent after it', async ({ page }) => {
  const puts = await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await skip(page, 'Essay writing');
  await page.clock.runFor(5000);
  await open(page);
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
});

test('a request whose answer was lost is filed once', async ({ page }) => {
  // The request reaches GitHub, but the app closes before the answer comes back.
  let lost = false;
  const loseFirstRequest = (path) => {
    if (lost || !path.startsWith('schedule/inbox/')) return false;
    lost = true;
    return true;
  };
  const puts = await mockRepo(page, { [DAY]: FILE }, loseFirstRequest);
  await open(page);
  await skip(page, 'Essay writing');
  await page.clock.runFor(61000);
  await expect.poll(() => requestsIn(puts).length).toBe(1);
  await page.reload();
  // Still queued on the phone, so it is uploaded again on start; GitHub already has it.
  await expect.poll(() => queued(page)).toBe(0);
  expect(requestsIn(puts)).toHaveLength(1);
});

// A save takes a second or more on a phone, and he can change his mind in the middle of it.
for (const [how, takeBack] of [
  ['Undo', (page) => page.click('#undo')],
  ['Put it back', (page) => page.getByRole('button', { name: 'Put it back' }).click()],
]) {
  test(`${how} while the skip is being saved still counts`, async ({ page }) => {
    let answer;
    const slow = new Promise((resolve) => { answer = () => resolve(false); });
    const files = { [DAY]: FILE };
    const puts = await mockRepo(page, files, (path) => path === DAY && slow);
    await open(page);
    await skip(page, 'Essay writing');
    await page.clock.runFor(1500);
    await expect.poll(() => puts.length).toBe(1); // on its way, not answered yet
    await takeBack(page);
    answer();
    await expect.poll(async () => { await page.clock.runFor(1500); return files[DAY]; }).toBe(FILE);
    await expect(row(page, 'e2')).toHaveAttribute('data-state', 'open');
    await page.clock.runFor(120000);
    expect(requestsIn(puts)).toEqual([]);
  });
}

test('Undo stays while offline, and the line says that the change is kept', async ({ page }) => {
  await mockRepo(page, { [DAY]: FILE });
  await open(page);
  await page.unroute('https://api.github.com/**');
  await page.route('https://api.github.com/**', (r) => r.abort('internetdisconnected'));
  await skip(page, 'Essay writing');
  await page.clock.runFor(3000);
  await expect(status(page)).toHaveText('Essay writing skipped. Offline: kept on this phone.');
  await page.click('#undo');
  await expect(row(page, 'e2')).toHaveAttribute('data-state', 'open');
});

// What he did wins over what he had planned to do with the block.
const GYM = 'routines/gym/Legs.md';
const GYM_DAY = FILE.replace('Essay writing %%id:e2 goal:"Cambridge test"%%', 'Gym – Legs %%id:e2 routine:gym split:Legs%%');
const GYM_NOTE = ['---', 'type: routine-day', 'routine: gym', '---', '', '## Exercises',
  '| Exercise | Sets × reps | Last weight | Last reps | Last done |', '|---|---|---|---|---|',
  '| Squat | 1 × 8 | 60 kg | 8 | 2026-11-20 |', '', '## Changes', '', '## Log', ''].join('\n');

async function logGym(page) {
  await page.getByRole('button', { name: 'Set 1 done' }).click();
  await page.getByRole('button', { name: 'Finish workout' }).click();
  await expect(status(page)).toHaveText('✓ logged in Legs');
}

test('a workout logged after Skip is done, and the planner hears of no skip', async ({ page }) => {
  const files = { [DAY]: GYM_DAY, [GYM]: GYM_NOTE };
  const puts = await mockRepo(page, files);
  await open(page);
  await skip(page, 'Gym – Legs');
  await logGym(page);
  await expect(row(page, 'e2')).toHaveAttribute('data-state', 'done');
  await page.clock.runFor(120000);
  await expect.poll(() => files[DAY]).toContain('- [x] 17:00–18:00 Gym – Legs');
  expect(requestsIn(puts)).toEqual([]);
});

test('a workout that is begun does not go to tomorrow without its sets', async ({ page }) => {
  const files = { [DAY]: GYM_DAY, [GYM]: GYM_NOTE };
  const puts = await mockRepo(page, files);
  await open(page);
  await openBlock(page, 'Gym – Legs');
  await page.getByRole('button', { name: 'Set 1 done' }).click();
  await page.click('#quick-tomorrow');
  await expect(status(page)).toHaveText('Finish or clear the session first.');
  await page.clock.runFor(120000);
  expect(requestsIn(puts)).toEqual([]);
});

test('a workout logged after Tomorrow stays today, and the planner hears of no move', async ({ page }) => {
  const files = { [DAY]: GYM_DAY, [GYM]: GYM_NOTE };
  const puts = await mockRepo(page, files);
  await open(page);
  await openBlock(page, 'Gym – Legs');
  await page.click('#quick-tomorrow');
  await page.locator('#day-more > summary').click();
  await openBlock(page, 'Gym – Legs');
  await logGym(page);
  await expect(page.locator('#schedule-items li[data-id="e2"]')).toHaveAttribute('data-state', 'done');
  await page.clock.runFor(120000);
  await expect.poll(() => files[DAY]).toContain('- [x] 17:00–18:00 Gym – Legs');
  expect(requestsIn(puts)).toEqual([]);
});
