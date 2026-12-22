import { test, expect } from '@playwright/test';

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

async function ask(page, text) {
  await page.locator('#ask-text').fill(text);
  await page.locator('#ask-send').click();
}

const rowFor = (page, text) => page.locator('#question-list li', { hasText: text });

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.setFixedTime('2026-12-07T16:02:11Z'); // 18:02:11 in Tallinn
  await page.addInitScript((s) => localStorage.setItem('ingesture.settings', JSON.stringify(s)), SETTINGS);
});

test('with no questions yet, the tab says where answers come from', async ({ page }) => {
  await mockRepo(page, {});
  await page.goto('/?tab=ask');
  await expect(page.locator('#ask-empty')).toHaveText('Answers come from your notes only, a few minutes after you ask. Try: “What did Maltz say about self-image?”');
  await ask(page, 'What did Maltz say about self-image?');
  await expect(page.locator('#ask-empty')).toBeHidden();
  await expect(page.locator('#questions')).toBeVisible();
});

test('sending a question uploads a capture marked ask', async ({ page }) => {
  const log = await mockRepo(page, {});
  await page.goto('/?tab=ask');
  await expect(page.locator('#ask-text')).toHaveAttribute('placeholder', 'Ask your notes…');
  await ask(page, 'What did Maltz say about self-image?');
  await expect(page.locator('#ask-status')).toHaveText('✓ asked — the answer comes in a few minutes');
  const put = log.puts.find((p) => p.path === `inbox/${STEM}.md`);
  expect(put).toBeTruthy();
  expect(put.body.message).toBe(`ingesture: capture ${STEM}`);
  expect(put.text).toContain('source: ask');
  expect(put.text).toContain('What did Maltz say about self-image?');
  await expect(rowFor(page, 'What did Maltz say')).toContainText('waiting');
  await expect(page.locator('#ask-text')).toHaveValue('');
});

test('an answer that arrives is shown in the answer sheet', async ({ page }) => {
  const files = {};
  await mockRepo(page, files);
  await page.goto('/?tab=ask');
  await ask(page, 'What did Maltz say about self-image?');
  await expect(rowFor(page, 'What did Maltz say')).toContainText('waiting');
  files[ANSWER_PATH] = { text: ANSWER, sha: 'a1' };
  await page.getByRole('tab', { name: 'Ingest' }).click();
  await page.getByRole('tab', { name: 'Ask' }).click();
  const row = rowFor(page, 'What did Maltz say');
  await expect(row).toContainText('answered · 18:05');
  await row.getByRole('button').click();
  const sheet = page.locator('#answer-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('#answer-sheet-title')).toHaveText('What did Maltz say about self-image?');
  await expect(sheet).toContainText('Maltz says your self-image sets the limits');
  await expect(sheet.locator('strong')).toHaveText('self-image');
  await expect(sheet).toContainText('From your notes:');
  await expect(sheet.locator('.answer-sources li')).toHaveText(['Psycho-Cybernetics', 'Self-image']);
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toBeHidden();
});

test('answer markup is shown as text, never as HTML', async ({ page }) => {
  const files = {};
  await mockRepo(page, files);
  await page.goto('/?tab=ask');
  await ask(page, 'Trick question');
  files[ANSWER_PATH] = { text: ANSWER.replace(/Maltz says[^\n]*/, '<img src=x onerror="window.pwned=1"> hello'), sha: 'a1' };
  await page.getByRole('tab', { name: 'Ingest' }).click();
  await page.getByRole('tab', { name: 'Ask' }).click();
  await rowFor(page, 'Trick question').getByRole('button').click();
  const sheet = page.locator('#answer-sheet');
  await expect(sheet).toContainText('<img src=x onerror="window.pwned=1"> hello');
  await expect(sheet.locator('img')).toHaveCount(0);
  expect(await page.evaluate(() => window.pwned)).toBeUndefined();
});

test('an answered question still opens offline after a reload', async ({ page }) => {
  const files = {};
  await mockRepo(page, files);
  await page.goto('/?tab=ask');
  await ask(page, 'What did Maltz say about self-image?');
  files[ANSWER_PATH] = { text: ANSWER, sha: 'a1' };
  await page.getByRole('tab', { name: 'Ingest' }).click();
  await page.getByRole('tab', { name: 'Ask' }).click();
  await expect(rowFor(page, 'What did Maltz say')).toContainText('answered');
  await offline(page);
  await page.reload();
  await rowFor(page, 'What did Maltz say').getByRole('button').click();
  await expect(page.locator('#answer-sheet')).toContainText('Maltz says your self-image');
});

test('a question sent offline waits on the phone', async ({ page }) => {
  await offline(page);
  await page.goto('/?tab=ask');
  await ask(page, 'Is this kept?');
  const row = rowFor(page, 'Is this kept?');
  await expect(row).toContainText('waiting');
  await expect(row).toContainText('not sent yet');
});

test('an answer to a question another device sent is listed and opens', async ({ page }) => {
  const elsewhere = '2026-12-06-170405-ask';
  const files = { [`ask/2026/12/${elsewhere}.md`]: { text: ANSWER, sha: 'e1' } };
  const log = await mockRepo(page, files);
  await page.goto('/?tab=ask');
  const row = rowFor(page, 'What did Maltz say about self-image?');
  await expect(row).toContainText('answered · 18:05');
  await row.getByRole('button').click();
  await expect(page.locator('#answer-sheet')).toContainText('Maltz says your self-image');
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
    await page.goto('/?tab=ask'); // a ?tab= link is not remembered, so a plain reload would open Ingest
    await expect(page.locator('#review-list li').nth(0)).toContainText('sent');
    await expect(page.locator('#review-list li').nth(1)).toContainText('sent');
    await expect(page.locator('#review-send')).toBeHidden();
  });

  test('a file with nothing open shows no list', async ({ page }) => {
    await mockRepo(page, { 'schedule/weeks/2026-W50-review.md': { text: REVIEW_W50.replace(/- \[ \]/g, '- [x]'), sha: 'r' } });
    await page.goto('/?tab=ask');
    await expect(page.locator('#ask-text')).toBeVisible();
    await expect(page.locator('#review')).toBeHidden();
  });
});
