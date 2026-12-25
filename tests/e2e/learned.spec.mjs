import { test, expect } from '@playwright/test';
import { openChat, openGoals, openWeek, status } from './ui.mjs';

const SETTINGS = { owner: 'martenmaekivirrg', repo: 'm6nsa-vault', branch: 'main', token: 'test-token' };
const CONTENTS = '/repos/martenmaekivirrg/m6nsa-vault/contents/';
const DAY = 'schedule/2026/11-Nov/2026-11-28.md';
const DAY_FILE = '---\ndate: 2026-11-28\nrevision: 1\n---\n- [ ] 17:00–18:00 Essay writing %%id:e1 goal:"Cambridge test"%%\n';
const PREFS_PATH = 'schedule/preferences.md';
const QUESTIONS_PATH = 'schedule/questions.md';
const PREFS = [
  '# Preferences',
  '- 2026-12-08: Dinner right after school. Why: cannot run full. %% id:p1 %%',
  '- 2026-12-08: <img src=x onerror=alert(1)> never. %% id:p2 %%',
  '- 2026-11-01: Old rule. Why: gone. %% id:p3 removed:2026-11-20 %%',
  '',
].join('\n');
const QUESTIONS = [
  '# Questions',
  '- [ ] removed "Stretching" on Sat 28.11 15:00 %% id:q1 asked:2026-11-28 %%',
  '- [ ] moved "Reading" from Sat 28.11 20:00 to 21:00 %% id:q2 asked:2026-11-28 %%',
  '',
].join('\n');

const SUGGESTIONS_PATH = 'schedule/suggestions.md';
const PATTERN = '- [ ] skipped "Reading" 7 of 12 times since 16.11 %% id:q6 asked:2026-11-28 kind:pattern routine:reading %%';
const MOVE = 'Move reading to 21:30, after journaling, and make it 20 minutes';
const suggestionsFile = (...lines) => ['# Suggestions', '', '%% Written by the schedule routine. %%', ...lines, ''].join('\n');
const SUGGESTIONS = suggestionsFile(
  '- [x] Old idea %% id:s0 asked:2026-11-20 decision:yes %%',
  `- [ ] ${MOVE} %% id:s1 asked:2026-11-28 from:q6 target:"routines/reading/reading.md" %%`,
);

const files = () => ({ [DAY]: DAY_FILE, [PREFS_PATH]: PREFS, [QUESTIONS_PATH]: QUESTIONS });

// offline: every PUT fails as if the phone had no network, so a request stays queued on the phone.
async function mockRepo(page, store, { offline = false } = {}) {
  const puts = [];
  await page.route('https://api.github.com/**', async (route) => {
    const req = route.request();
    const path = decodeURIComponent(new URL(req.url()).pathname.slice(CONTENTS.length));
    if (req.method() === 'PUT' && offline) { await route.abort('internetdisconnected'); return; }
    if (req.method() === 'PUT') {
      const body = JSON.parse(req.postData() || '{}');
      puts.push({ path, text: Buffer.from(body.content, 'base64').toString('utf8') });
      await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ content: { path } }) });
      return;
    }
    const text = store[path];
    if (text === undefined) { await route.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' }); return; }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ path, sha: 's', encoding: 'base64', content: Buffer.from(text, 'utf8').toString('base64') }) });
  });
  return puts;
}

// What the planner asks stands in the chat.
async function openAsks(page) {
  await page.goto('/');
  await expect(page.locator('#schedule-items li[data-id]')).toHaveCount(1);
  await openChat(page);
}

test.beforeEach(async ({ page, context }) => {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.clock.setFixedTime('2026-11-28T10:00:00Z');
  await page.addInitScript((s) => localStorage.setItem('ingesture.settings', JSON.stringify(s)), SETTINGS);
});

test.describe('why prompt', () => {
  test('asks about the oldest open question, and the answer goes as a request', async ({ page }) => {
    const puts = await mockRepo(page, files());
    await openAsks(page);
    await expect(page.locator('#why-heading')).toHaveText('Why did you remove this?');
    await expect(page.locator('#why-text')).toHaveText('removed "Stretching" on Sat 28.11 15:00');
    await expect(page.locator('#why-send')).toBeDisabled();
    await page.fill('#why-answer', 'my back hurts');
    await page.click('#why-send');
    await expect(page.locator('#why-heading')).toHaveText('Why did you move this?');
    await expect(page.locator('#why-answer')).toHaveValue('');
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].path).toMatch(/^schedule\/inbox\//);
    expect(puts[0].text).toContain('why q1 (removed "Stretching" on Sat 28.11 15:00): my back hurts');
  });

  test('Not now hides the question on this phone, also after a reload', async ({ page }) => {
    const puts = await mockRepo(page, files());
    await openAsks(page);
    await page.click('#why-later');
    await expect(page.locator('#why-text')).toContainText('Reading');
    await page.click('#why-later');
    await expect(page.locator('#why')).toBeHidden();
    await openAsks(page);
    await expect(page.locator('#why')).toBeHidden();
    expect(puts).toEqual([]);
  });

  test('the footer says that a question waits, on every view', async ({ page }) => {
    await mockRepo(page, files());
    await page.goto('/');
    const box = page.locator('#nav-chat');
    await expect(box).toHaveText('1 question for you');
    await openWeek(page);
    await expect(box).toHaveText('1 question for you');
    await box.click();
    await expect(page.locator('#why')).toBeVisible();
    await expect(page.locator('#text')).not.toBeFocused(); // no keyboard over what he came to read
    await page.click('#why-later');
    await page.click('#why-later');
    await page.keyboard.press('Escape');
    await expect(box).toHaveText('Write anything…');
  });

  test('no files means no prompt, no rules and no error', async ({ page }) => {
    await mockRepo(page, { [DAY]: DAY_FILE });
    await openAsks(page);
    await expect(page.locator('#why')).toBeHidden();
    await expect(page.locator('#suggestion')).toBeHidden();
    await page.keyboard.press('Escape');
    await openGoals(page);
    await expect(page.locator('#rules')).toBeHidden();
    await expect(status(page)).toHaveText('');
  });

  test('shows the pattern heading', async ({ page }) => {
    await mockRepo(page, { [DAY]: DAY_FILE, [QUESTIONS_PATH]: `# Questions\n${PATTERN}\n` });
    await openAsks(page);
    await expect(page.locator('#why-heading')).toHaveText('You keep skipping this. Why?');
    await expect(page.locator('#why-text')).toHaveText('skipped "Reading" 7 of 12 times since 16.11');
  });
});

test.describe('suggestion cards', () => {
  const withSuggestions = (text = SUGGESTIONS) => ({ ...files(), [SUGGESTIONS_PATH]: text });

  test('Apply sends the suggestion request', async ({ page }) => {
    const puts = await mockRepo(page, withSuggestions());
    await openAsks(page);
    await expect(page.locator('#suggestion')).toBeVisible();
    await expect(page.locator('#suggestion-label')).toHaveText('Suggestion');
    await expect(page.locator('#suggestion-text')).toHaveText(MOVE);
    await expect(page.locator('#suggestion-form')).toBeHidden();
    await page.click('#suggestion-yes');
    await expect(page.locator('#suggestion')).toBeHidden();
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].path).toMatch(/^schedule\/inbox\//);
    expect(puts[0].text).toContain(`suggestion s1 yes (${MOVE})`);
    await expect(page.locator('#chat')).toBeHidden(); // Apply closes the chat
  });

  test('Edit sends the edited text', async ({ page }) => {
    const puts = await mockRepo(page, withSuggestions());
    await openAsks(page);
    await page.click('#suggestion-edit');
    await expect(page.locator('#suggestion-form')).toBeVisible();
    await expect(page.locator('#suggestion-answer')).toHaveValue(MOVE);
    await page.fill('#suggestion-answer', 'Move reading to 21:45 and make it 15 minutes');
    await page.click('#suggestion-send');
    await expect(page.locator('#suggestion')).toBeHidden();
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].text).toContain('suggestion s1 yes, with: Move reading to 21:45 and make it 15 minutes');
  });

  test('a decided card stays gone after reload', async ({ page }) => {
    const puts = await mockRepo(page, withSuggestions(suggestionsFile(
      `- [ ] ${MOVE} %% id:s1 asked:2026-11-28 %%`,
      '- [ ] Drop the Sunday run %% id:s2 asked:2026-11-28 %%',
    )), { offline: true });
    await openAsks(page);
    await page.click('#suggestion-no');
    await expect(page.locator('#suggestion-text')).toHaveText('Drop the Sunday run');
    await openAsks(page);
    await expect(page.locator('#suggestion-text')).toHaveText('Drop the Sunday run');
    await page.click('#suggestion-yes');
    await expect(page.locator('#suggestion')).toBeHidden();
    await openAsks(page);
    await expect(page.locator('#why')).toBeVisible();
    await expect(page.locator('#suggestion')).toBeHidden();
    expect(puts).toEqual([]);
  });

  test('shows suggestion text as text', async ({ page }) => {
    await mockRepo(page, withSuggestions(suggestionsFile(
      '- [ ] %% id:s3 asked:2026-11-28 %%',
      '- [ ] Try <b>bold</b> & more %% id:s4 asked:2026-11-28 %%',
    )));
    await openAsks(page);
    await expect(page.locator('#suggestion-text')).toHaveText('Try <b>bold</b> & more');
    await expect(page.locator('#suggestion b')).toHaveCount(0);
  });
});

test.describe('a change to a note, and questions about times', () => {
  const CHANGE = [`- [ ] Later gym %% id:s4 asked:2026-11-28 target:"routines/gym/gym.md" %%`, '  old: "preferred_times: 17:00 <b>x</b>"', '  new: "preferred_times: 18:00"'];

  test('shows the note, the old and the new text; Edit starts from the new one and Apply closes the chat', async ({ page }) => {
    const puts = await mockRepo(page, { ...files(), [SUGGESTIONS_PATH]: suggestionsFile(...CHANGE) });
    await openAsks(page);
    await expect(page.locator('#suggestion-note')).toHaveText('gym');
    await expect(page.locator('#suggestion-old')).toHaveText('preferred_times: 17:00 <b>x</b>');
    await expect(page.locator('#suggestion-new')).toHaveText('preferred_times: 18:00');
    await expect(page.locator('#suggestion .two button')).toHaveText(['Apply', 'Edit', 'Not now']);
    await page.click('#suggestion-edit');
    await expect(page.locator('#suggestion-answer')).toHaveValue('preferred_times: 18:00');
    await page.click('#suggestion-edit');
    await page.click('#suggestion-yes');
    await expect(page.locator('#chat')).toBeHidden();
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].text).toContain('suggestion s4 yes (Later gym)');
  });

  for (const [kind, text, heading] of [
    ['times', 'Gym Legs has taken 1 h 45 min, planned 1 h 30. Why?', 'A question about your times'],
    ['free-time', 'skipped blocks for free time 7 times since 30.11', 'You often take the time off. Why?'],
  ]) {
    test(`a ${kind} question is asked and answered`, async ({ page }) => {
      const puts = await mockRepo(page, { ...files(), [QUESTIONS_PATH]: `# Questions\n- [ ] ${text} %% id:q7 asked:2026-11-28 kind:${kind} %%\n` });
      await openAsks(page);
      await expect(page.locator('#why-heading')).toHaveText(heading);
      await expect(page.locator('#why-text')).toHaveText(text);
      await page.fill('#why-answer', 'the gym was full');
      await page.click('#why-send');
      await expect.poll(() => puts.length).toBe(1);
      expect(puts[0].text).toContain(`why q7 (${text}): the gym was full`);
    });
  }
});

test.describe('a removal', () => {
  test('shows New as removed, and Edit starts from the old text without its comment', async ({ page }) => {
    await mockRepo(page, { ...files(), [SUGGESTIONS_PATH]: suggestionsFile('- [ ] Drop the dinner rule %% id:s5 target:"schedule/preferences.md" %%', '  old: "- Dinner right after school. %% id:p1 %%"', '  new: ""') });
    await openAsks(page);
    await expect(page.locator('#suggestion-new')).toHaveText('(removed)');
    await expect(page.locator('#suggestion-old')).toHaveText('- Dinner right after school.');
    await page.click('#suggestion-edit');
    await expect(page.locator('#suggestion-answer')).toHaveValue('- Dinner right after school.');
  });
});

test.describe('learned rules', () => {
  test('lists the rules that still count, as text', async ({ page }) => {
    await mockRepo(page, files());
    await page.goto('/');
    await openGoals(page);
    await expect(page.locator('#rules summary')).toHaveText('How I plan (2)');
    await page.click('#rules summary');
    await expect(page.locator('#rule-list li')).toHaveCount(2);
    await expect(page.locator('#rule-list')).toContainText('Dinner right after school.');
    await expect(page.locator('#rule-list')).toContainText('<img src=x onerror=alert(1)> never.');
    await expect(page.locator('#rule-list img')).toHaveCount(0);
    await expect(page.locator('#rule-list')).not.toContainText('Old rule');
  });

  test('Remove needs two taps and sends one request', async ({ page }) => {
    const puts = await mockRepo(page, files());
    await page.goto('/');
    await openGoals(page);
    await page.click('#rules summary');
    const remove = page.locator('#rule-list li[data-id="p1"] button');
    await expect(remove).toHaveText('Remove');
    await remove.click();
    await expect(remove).toHaveText('Tap again to remove');
    expect(puts).toEqual([]);
    await remove.click();
    await expect(page.locator('#rule-list li[data-id="p1"]')).toContainText('Removal requested');
    await expect(page.locator('#rule-list li[data-id="p1"] button')).toHaveCount(0);
    await expect.poll(() => puts.length).toBe(1);
    expect(puts[0].text).toContain('remove preference p1: Dinner right after school. Why: cannot run full.');
  });
});
