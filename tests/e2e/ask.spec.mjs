import { test, expect } from '@playwright/test';
import { openChat, say, message, status } from './ui.mjs';

const SETTINGS = { owner: 'martenmaekivirrg', repo: 'm6nsa-vault', branch: 'main', token: 'test-token' };
const CONTENTS = '/repos/martenmaekivirrg/m6nsa-vault/contents/';
const STEM = '2026-12-07-180211-ask'; // the fixed clock below, in Tallinn time
const ANSWER_PATH = `ask/2026/12/${STEM}.md`;
const ANSWER = `---
type: answer
asked: 2026-12-07T18:02:11+02:00
answered: 2026-12-07T18:05:40+02:00
question: "What did Maltz say about self-image?"
---
Maltz says your **self-image** sets the limits of what you achieve.

- Change it through imagination: see [[Psycho-Cybernetics|the book]].

## Allikad
- [[Psycho-Cybernetics]]: chapter 2
- [[Self-image]]
`;

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
const unb64 = (s) => Buffer.from(s || '', 'base64').toString('utf8');

// GitHub Contents: GETs answered from `files` (404 when absent), PUTs recorded and stored.
async function mockRepo(page, files) {
  const log = { gets: [], puts: [] };
  await page.route('https://api.github.com/**', async (route) => {
    const req = route.request();
    const path = decodeURIComponent(new URL(req.url()).pathname.slice(CONTENTS.length));
    if (req.method() === 'GET') {
      log.gets.push(path);
      const f = files[path];
      const kids = Object.keys(files).filter((k) => k.startsWith(`${path}/`) && !k.slice(path.length + 1).includes('/'));
      if (!f && kids.length) {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(kids.map((k) => ({ name: k.split('/').pop(), path: k, type: 'file', sha: files[k].sha }))) });
        return;
      }
      if (!f) { await route.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' }); return; }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ path, sha: f.sha, encoding: 'base64', content: b64(f.text) }) });
      return;
    }
    const body = JSON.parse(req.postData() || '{}');
    log.puts.push({ path, body, text: unb64(body.content) });
    files[path] = { text: unb64(body.content), sha: `sha-${log.puts.length}` };
    await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ content: { path } }) });
  });
  return log;
}

async function offline(page) {
  await page.unroute('https://api.github.com/**');
  await page.route('https://api.github.com/**', (r) => r.abort('internetdisconnected'));
}

const QUESTION = 'What did Maltz say about self-image?';

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.setFixedTime('2026-12-07T16:02:11Z'); // 18:02:11 in Tallinn
  await page.addInitScript((s) => localStorage.setItem('ingesture.settings', JSON.stringify(s)), SETTINGS);
});

test('an empty chat says what can be written in it', async ({ page }) => {
  await mockRepo(page, {});
  await page.goto('/');
  await openChat(page);
  await expect(page.locator('#talk-empty')).toHaveText('Tell the planner what changes, or ask your notes something. Turn on Ingest to put a thought into your vault.');
  await say(page, QUESTION);
  await expect(page.locator('#talk-empty')).toBeHidden();
});

test('a question uploads a capture marked ask, and says that it went to the notes', async ({ page }) => {
  const log = await mockRepo(page, {});
  await page.goto('/');
  await say(page, QUESTION);
  await expect(status(page)).toHaveText('✓ asked — the answer comes in a few minutes');
  const put = log.puts.find((p) => p.path === `inbox/${STEM}.md`);
  expect(put).toBeTruthy();
  expect(put.body.message).toBe(`ingesture: capture ${STEM}`);
  expect(put.text).toContain('source: ask');
  expect(put.text).toContain(QUESTION);
  await expect(message(page, QUESTION)).toContainText('Asked your notes. The answer comes in a few minutes.');
  await expect(page.locator('#text')).toHaveValue('');
});

test('a message that went to the wrong place goes to the other with one tap', async ({ page }) => {
  const log = await mockRepo(page, {});
  await page.goto('/');
  await say(page, 'Bike or run, what is better after legs');
  await expect(message(page, 'Bike or run')).toContainText('Sent to your planner.');
  await page.clock.setFixedTime('2026-12-07T16:02:20Z');
  await page.getByRole('button', { name: 'Ask my notes instead' }).click();
  await expect(message(page, 'Bike or run').last()).toContainText('Asked your notes.');
  await expect.poll(() => log.puts.length).toBe(2);
  expect(log.puts[1].text).toContain('source: ask');
});

test('an answer that arrives is counted in the footer and shown under its question', async ({ page }) => {
  const files = {};
  await mockRepo(page, files);
  await page.goto('/');
  // The app looks once right after sending. An answer it finds then, with the chat open, is not new.
  const looked = page.waitForResponse((r) => decodeURIComponent(r.url()).includes(ANSWER_PATH));
  await say(page, QUESTION);
  await expect(message(page, QUESTION)).toContainText('Asked your notes.');
  await (await looked).finished();
  files[ANSWER_PATH] = { text: ANSWER, sha: 'a1' };
  await page.reload();
  await expect(page.locator('#nav-chat')).toHaveText('1 new answer');
  await openChat(page);
  const answer = message(page, QUESTION).locator('.theirs');
  await expect(answer).toContainText('Maltz says your self-image sets the limits');
  await expect(answer.locator('strong')).toHaveText('self-image');
  await expect(answer.locator('.src')).toHaveText('From your notes: Psycho-Cybernetics, Self-image');
  await page.keyboard.press('Escape');
  await expect(page.locator('#nav-chat')).toHaveText('Write anything…'); // seen
});

test('answer markup is shown as text, never as HTML', async ({ page }) => {
  const files = {};
  await mockRepo(page, files);
  await page.goto('/');
  await say(page, 'What is <b>grit</b>?');
  await expect(message(page, 'What is <b>grit</b>?')).toContainText('Asked your notes.');
  files[ANSWER_PATH] = { text: ANSWER.replace(/Maltz says[^\n]*/, '<img src=x onerror="window.pwned=1"> hello'), sha: 'a1' };
  await page.reload();
  await openChat(page);
  await expect(page.locator('#talk')).toContainText('<img src=x onerror="window.pwned=1"> hello');
  await expect(page.locator('#talk img, #talk b')).toHaveCount(0);
  expect(await page.evaluate(() => window.pwned)).toBeUndefined();
});

test('an answered question is still there offline after a reload', async ({ page }) => {
  const files = {};
  await mockRepo(page, files);
  await page.goto('/');
  // The app looks once right after sending. An answer it finds then, with the chat open, is not new.
  const looked = page.waitForResponse((r) => decodeURIComponent(r.url()).includes(ANSWER_PATH));
  await say(page, QUESTION);
  await expect(message(page, QUESTION)).toContainText('Asked your notes.');
  await (await looked).finished();
  files[ANSWER_PATH] = { text: ANSWER, sha: 'a1' };
  await page.reload();
  await expect(page.locator('#nav-chat')).toHaveText('1 new answer');
  await offline(page);
  await page.reload();
  await openChat(page);
  await expect(message(page, QUESTION)).toContainText('Maltz says your self-image');
});

test('a question sent offline waits on the phone', async ({ page }) => {
  await offline(page);
  await page.goto('/');
  await say(page, 'Is this kept?');
  await expect(message(page, 'Is this kept?')).toContainText('Kept on this phone until you are online.');
});

test('a question that went out just before the app was closed is not called unsent', async ({ page }) => {
  await mockRepo(page, { [ANSWER_PATH]: { text: ANSWER, sha: 'a1' } });
  await page.addInitScript((q) => localStorage.setItem('ingesture.ask', JSON.stringify([q])), { id: 'x1', stem: STEM, text: QUESTION, asked: '2026-12-07T16:02:11Z', sent: false });
  await page.goto('/');
  await openChat(page);
  await expect(message(page, QUESTION)).toContainText('Maltz says your self-image');
});

test('an answer to a question another device sent is listed', async ({ page }) => {
  const elsewhere = '2026-12-06-170405-ask';
  const files = { [`ask/2026/12/${elsewhere}.md`]: { text: ANSWER, sha: 'e1' } };
  const log = await mockRepo(page, files);
  await page.goto('/');
  await openChat(page);
  await expect(message(page, QUESTION)).toContainText('Sun 6.12, 17:04');
  await expect(message(page, QUESTION)).toContainText('Maltz says your self-image');
  expect(log.puts).toHaveLength(0); // listing answers never sends anything
});

// ---------- Review list (weekly vault check-up) ----------

const REVIEW_W50 = `---
week: 2026-W50
generated: 2026-12-13T06:32:10+02:00
---
- [ ] Broken link \`[[Desireable difficulties]]\` in concepts/Failure as feedback.md → link to [[Desirable difficulties]] %%id:r1 kind:broken path:"concepts/Failure as feedback.md"%%
- [ ] #review in books/The Daily Laws.md: "Law 3" → keep it, it belongs in chapter 3 %%id:r2 kind:review path:"books/The Daily Laws.md"%%
- [x] Orphan concepts/Density of opportunity.md → link it from [[Standing out through smart effort]] %%id:r3 kind:orphan path:"concepts/Density of opportunity.md" decision:fix%%
`;

test.describe('Review list', () => {
  test.beforeEach(async ({ page }) => {
    await page.clock.setFixedTime('2026-12-13T10:00:00Z'); // Sun 13.12, 12:00 in Tallinn
  });

  test('the newest review file shows its open items', async ({ page }) => {
    await mockRepo(page, { 'schedule/weeks/2026-W50-review.md': { text: REVIEW_W50, sha: 'r' } });
    await page.goto('/?tab=ask');
    await expect(page.locator('#review-heading')).toHaveText('2 notes to check');
    await page.locator('#review-heading').click();
    const items = page.locator('#review-list li');
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText('Broken link');
    await expect(items.nth(0)).toContainText('Failure as feedback');
    await expect(items.nth(0)).toContainText('link to [[Desirable difficulties]]');
    await expect(items.nth(1)).toContainText('Review');
    for (const i of [0, 1]) {
      await expect(items.nth(i).getByRole('button', { name: 'Keep' })).toBeVisible();
      await expect(items.nth(i).getByRole('button', { name: 'Fix' })).toBeVisible();
    }
  });

  test("last week's file shows when this week has none", async ({ page }) => {
    await mockRepo(page, { 'schedule/weeks/2026-W49-review.md': { text: REVIEW_W50.replace('2026-W50', '2026-W49'), sha: 'r' } });
    await page.goto('/?tab=ask');
    await expect(page.locator('#review-list li')).toHaveCount(2);
  });

  test('decisions are sent as one Schedule request', async ({ page }) => {
    const log = await mockRepo(page, { 'schedule/weeks/2026-W50-review.md': { text: REVIEW_W50, sha: 'r' } });
    await page.goto('/?tab=ask');
    await page.locator('#review-heading').click();
    const items = page.locator('#review-list li');
    await items.nth(0).getByRole('button', { name: 'Fix' }).click();
    const fix = items.nth(0).locator('input');
    await expect(fix).toHaveValue('link to [[Desirable difficulties]]');
    await fix.fill('link to [[Desirable difficulties]] and fix the spelling');
    await items.nth(1).getByRole('button', { name: 'Keep' }).click();
    const send = page.locator('#review-send');
    await expect(send).toHaveText('Send 2 decisions');
    await send.click();
    await expect(items.nth(0)).toContainText('sent');
    const puts = log.puts.filter((p) => p.path.startsWith('schedule/inbox/'));
    expect(puts).toHaveLength(1);
    expect(puts[0].path).toBe('schedule/inbox/2026-12-13-120000-schedule.md');
    expect(puts[0].body.message).toBe('ingesture: schedule 2026-12-13-120000-schedule');
    expect(puts[0].text.endsWith('Vault review 2026-W50:\nr1 fix: link to [[Desirable difficulties]] and fix the spelling\nr2 keep\n')).toBe(true);
    await page.goto('/?tab=ask');
    await expect(page.locator('#review-list li').nth(0)).toContainText('sent');
    await expect(page.locator('#review-list li').nth(1)).toContainText('sent');
    await expect(page.locator('#review-send')).toBeHidden();
  });

  test('a file with nothing open shows no list', async ({ page }) => {
    await mockRepo(page, { 'schedule/weeks/2026-W50-review.md': { text: REVIEW_W50.replace(/- \[ \]/g, '- [x]'), sha: 'r' } });
    await page.goto('/?tab=ask');
    await expect(page.locator('#text')).toBeVisible();
    await expect(page.locator('#review')).toBeHidden();
  });
});

test('replies from before this phone had the app are not called new', async ({ page }) => {
  await mockRepo(page, { [ANSWER_PATH]: { text: ANSWER, sha: 'a1' } });
  await page.addInitScript(() => localStorage.setItem('ingesture.requestsSeen', '[]')); // from the old app
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => (localStorage.getItem('ingesture.ask') ?? '').includes('Maltz'))).toBe(true);
  await expect(page.locator('#nav-chat')).toHaveText('Write anything…');
  await openChat(page);
  await expect(message(page, QUESTION)).toBeVisible();
});

test('a thought sent without Ingest can still go into the vault', async ({ page }) => {
  const log = await mockRepo(page, {});
  await page.goto('/');
  await say(page, 'Discipline is remembering what you want');
  await expect(message(page, 'Discipline')).toContainText('Sent to your planner.');
  await page.clock.setFixedTime('2026-12-07T16:02:20Z');
  await page.getByRole('button', { name: 'Also put it in my vault' }).click();
  await expect(message(page, 'Discipline').last()).toContainText('In your vault.');
  expect(log.puts.at(-1).path).toMatch(/^inbox\/.*-text\.md$/);
  expect(log.puts.at(-1).text).toContain('Discipline is remembering what you want');
});
