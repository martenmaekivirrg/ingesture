import { test, expect } from '@playwright/test';
import { openChat } from './ui.mjs';

const SETTINGS = { owner: 'martenmaekivirrg', repo: 'm6nsa-vault', branch: 'main', token: 'test-token' };
const CONTENTS = 'https://api.github.com/repos/martenmaekivirrg/m6nsa-vault/contents/inbox/';

async function withToken(page) {
  await page.addInitScript((s) => localStorage.setItem('ingesture.settings', JSON.stringify(s)), SETTINGS);
}

async function noFonts(context) {
  await context.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
}

// Records every PUT to GitHub and answers with the given status.
async function mockGitHub(page, status = 201) {
  const puts = [];
  await page.route('https://api.github.com/**', async (route) => {
    const req = route.request();
    if (req.method() === 'GET') { await route.fulfill({ status: 404, contentType: 'application/json', body: '{"message":"Not Found"}' }); return; }
    const body = JSON.parse(req.postData() || '{}');
    puts.push({ url: req.url(), auth: req.headers().authorization, body, text: Buffer.from(body.content || '', 'base64').toString('utf8') });
    await route.fulfill({ status, contentType: 'application/json', body: '{}' });
  });
  return puts;
}

async function queuedItems(page) {
  return page.evaluate(() => new Promise((resolve) => {
    const req = indexedDB.open('ingesture', 1);
    req.onsuccess = () => {
      const all = req.result.transaction('queue').objectStore('queue').getAll();
      all.onsuccess = () => resolve(all.result);
    };
  }));
}

const expectQueued = (page, n) => expect.poll(async () => (await queuedItems(page)).length).toBe(n);

test.beforeEach(async ({ context }) => { await noFonts(context); });

test('sending text PUTs one inbox file with the capture format', async ({ page }) => {
  await withToken(page);
  const puts = await mockGitHub(page, 201);
  await page.goto('/?tab=ingest');
  await page.fill('#text', 'I picture myself as someone who trains daily.');
  await page.fill('#hint', 'for Psycho-Cybernetics');
  await page.click('#send');
  await expect(page.locator('#status')).toHaveText('✓ in inbox');
  expect(puts).toHaveLength(1);
  expect(puts[0].url).toMatch(new RegExp(`^${CONTENTS}\\d{4}-\\d{2}-\\d{2}-\\d{6}-text\\.md$`));
  expect(puts[0].auth).toBe('Bearer test-token');
  expect(puts[0].body.branch).toBe('main');
  expect(puts[0].text).toContain('source: text\nhint: "for Psycho-Cybernetics"\n---\n\nI picture myself as someone who trains daily.\n');
  await expect(page.locator('#text')).toHaveValue('');
  await expectQueued(page, 0);
});

test('send is disabled until there is text or a photo', async ({ page }) => {
  await withToken(page);
  await mockGitHub(page);
  await page.goto('/?tab=ingest');
  await expect(page.locator('#send')).toBeDisabled();
  await page.fill('#text', '   ');
  await expect(page.locator('#send')).toBeDisabled();
  await page.fill('#text', 'x');
  await expect(page.locator('#send')).toBeEnabled();
});

test('offline capture is queued and sent after reconnecting', async ({ page, context }) => {
  await withToken(page);
  const puts = await mockGitHub(page, 201);
  await page.goto('/?tab=ingest');
  await context.setOffline(true);
  await page.route('https://api.github.com/**', (r) => r.abort('internetdisconnected'));
  await page.fill('#text', 'Thought on the tram');
  await page.click('#send');
  await expectQueued(page, 1);
  await expect(page.locator('#status')).toHaveText('Saved on this phone. It will send when you are online.');
  await page.unroute('https://api.github.com/**');
  const after = await mockGitHub(page, 201);
  await context.setOffline(false); // fires 'online' → the app resends by itself
  await expect(page.locator('#status')).toHaveText('Everything is in the vault.');
  await expectQueued(page, 0);
  expect(puts).toHaveLength(0);
  expect(after).toHaveLength(1);
  expect(after[0].text).toContain('Thought on the tram');
});

test('two captures kept offline both go once back online', async ({ page, context }) => {
  await withToken(page);
  await mockGitHub(page, 201);
  await page.goto('/?tab=ingest');
  await context.setOffline(true);
  await page.route('https://api.github.com/**', (r) => r.abort('internetdisconnected'));
  await page.fill('#text', 'First thought');
  await page.click('#send');
  await expectQueued(page, 1);
  await page.fill('#text', 'Second thought');
  await page.click('#send');
  await expectQueued(page, 2);
  await page.unroute('https://api.github.com/**');
  const after = await mockGitHub(page, 201);
  await context.setOffline(false);
  await expect(page.locator('#status')).toHaveText('Everything is in the vault.');
  await expectQueued(page, 0);
  expect(after.filter((p) => p.url.endsWith('.md'))).toHaveLength(2);
});

test('a rejected token keeps the capture and opens Settings', async ({ page }) => {
  await withToken(page);
  await mockGitHub(page, 401);
  await page.goto('/?tab=ingest');
  await page.fill('#text', 'Keep me');
  await page.click('#send');
  await expect(page.locator('#status')).toHaveText('Token rejected – open Settings');
  await expect(page.locator('#settings')).toHaveAttribute('open', '');
  await expectQueued(page, 1);
});

test('a photo is sent as jpg first, then the md that names it', async ({ page }) => {
  await withToken(page);
  const puts = await mockGitHub(page, 201);
  await page.goto('/?tab=ingest');
  // 2400x1200 PNG made in the page, so the resize path runs for real.
  const png = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 2400; c.height = 1200;
    const g = c.getContext('2d'); g.fillStyle = '#2447D8'; g.fillRect(0, 0, 2400, 1200);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  await page.setInputFiles('#photo', { name: 'slide.png', mimeType: 'image/png', buffer: Buffer.from(png) });
  await page.getByRole('radio', { name: 'Summarize' }).check();
  await page.click('#send');
  await expect(page.locator('#status')).toHaveText('✓ in inbox');
  expect(puts.map((p) => p.url.split('/').pop())).toEqual([
    expect.stringMatching(/-photo\.jpg$/), expect.stringMatching(/-photo\.md$/),
  ]);
  const jpg = Buffer.from(puts[0].body.content, 'base64');
  expect(jpg.subarray(0, 3).toString('hex')).toBe('ffd8ff'); // JPEG magic number
  const stem = puts[0].url.split('/').pop().replace('.jpg', '');
  expect(puts[1].text).toContain(`source: photo\nimage: "${stem}.jpg"\nphoto_use: summarize\n`);
});

const PDF = { name: 'plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\nweek plan\n') };
const PPTX = {
  name: 'Lecture 3.pptx',
  mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  buffer: Buffer.from('PK slides'),
};
const putNames = (puts) => puts.map((p) => p.url.split('/').pop());

test('a PDF is uploaded as the original plus a file capture', async ({ page }) => {
  await withToken(page);
  const puts = await mockGitHub(page, 201);
  await page.goto('/?tab=ingest');
  await page.setInputFiles('#file', PDF);
  await expect(page.locator('#file-panel')).toBeVisible();
  await expect(page.locator('#file-list')).toContainText('plan.pdf');
  await page.fill('#hint', 'training plan');
  await page.click('#send');
  await expect(page.locator('#status')).toHaveText('✓ in inbox');
  expect(putNames(puts)).toEqual([expect.stringMatching(/-file\.pdf$/), expect.stringMatching(/-file\.md$/)]);
  expect(Buffer.from(puts[0].body.content, 'base64').toString('utf8')).toBe('%PDF-1.4\nweek plan\n');
  const stem = putNames(puts)[0].replace('.pdf', '');
  expect(puts[1].text).toContain(`source: file\nhint: "training plan"\nfile: "${stem}.pdf"\nfile_name: "plan.pdf"\n`);
  await expect(page.locator('#file-panel')).toBeHidden();
});

test('a Markdown file is uploaded as .markdown next to its capture', async ({ page }) => {
  await withToken(page);
  const puts = await mockGitHub(page, 201);
  await page.goto('/?tab=ingest');
  await page.setInputFiles('#file', { name: 'plan.md', mimeType: 'text/markdown', buffer: Buffer.from('# Week plan\n') });
  await expect(page.locator('#file-list')).toContainText('plan.md');
  await page.click('#send');
  await expect(page.locator('#status')).toHaveText('✓ in inbox');
  expect(putNames(puts)).toEqual([expect.stringMatching(/-file\.markdown$/), expect.stringMatching(/-file\.md$/)]);
  const stem = putNames(puts)[0].replace('.markdown', '');
  expect(puts[1].text).toContain(`file: "${stem}.markdown"\nfile_name: "plan.md"\n`);
});

test('two files become two captures', async ({ page }) => {
  await withToken(page);
  const puts = await mockGitHub(page, 201);
  await page.goto('/?tab=ingest');
  await page.setInputFiles('#file', [PDF, PPTX]);
  await expect(page.locator('#file-list li')).toHaveCount(2);
  await page.fill('#text', 'Read both before Monday');
  await page.click('#send');
  await expect(page.locator('#status')).toHaveText('✓ in inbox');
  const names = putNames(puts);
  expect(names).toEqual([
    expect.stringMatching(/-file\.pdf$/), expect.stringMatching(/-file\.md$/),
    expect.stringMatching(/-file\.pptx$/), expect.stringMatching(/-file\.md$/),
  ]);
  expect(names[1]).not.toBe(names[3]); // a second apart, so each has its own stem
  expect(puts[1].text).toContain('file_name: "plan.pdf"');
  expect(puts[1].text).toContain('Read both before Monday');
  expect(puts[3].text).toContain('file_name: "Lecture 3.pptx"');
  expect(puts[3].text).not.toContain('Read both before Monday');
});

test('a file over 25 MB is refused with a message and Send stays disabled', async ({ page }) => {
  await withToken(page);
  const puts = await mockGitHub(page, 201);
  await page.goto('/?tab=ingest');
  await page.setInputFiles('#file', { name: 'huge.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(25 * 1024 * 1024 + 1) });
  await expect(page.locator('#status')).toHaveText('"huge.pdf" is over 25 MB and was not added.');
  await expect(page.locator('#file-panel')).toBeHidden();
  await expect(page.locator('#send')).toBeDisabled();
  expect(puts).toHaveLength(0);
});

test('an image chosen with the file button uses the photo panel', async ({ page }) => {
  await withToken(page);
  const puts = await mockGitHub(page, 201);
  await page.goto('/?tab=ingest');
  const png = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 40; c.height = 20;
    c.getContext('2d').fillRect(0, 0, 40, 20);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  await page.setInputFiles('#file', { name: 'board.png', mimeType: 'image/png', buffer: Buffer.from(png) });
  await expect(page.locator('#photo-panel')).toBeVisible();
  await expect(page.locator('#file-panel')).toBeHidden();
  await page.click('#send');
  await expect(page.locator('#status')).toHaveText('✓ in inbox');
  expect(putNames(puts)).toEqual([expect.stringMatching(/-photo\.jpg$/), expect.stringMatching(/-photo\.md$/)]);
});

// Dictation is gone: Wispr Flow types into whichever box has the cursor.
test('?focus=1 opens Ingest with the cursor in the text box', async ({ page }) => {
  await withToken(page);
  await mockGitHub(page, 201);
  await page.goto('/?tab=ingest&focus=1');
  await expect(page.locator('#text')).toBeFocused();
  await expect(page).toHaveURL(/\/$/); // a reload must not jump again
});

// Link contract for the "My Day" widget: ?tab=…&focus=1#text=<transcript> fills the box, never sends.
test('a #text= link for Schedule fills the box, for the planner, and does not send it', async ({ page }) => {
  await withToken(page);
  const puts = await mockGitHub(page);
  await page.goto('/?tab=schedule&focus=1#text=what%20is%20grit%3F');
  await expect(page.locator('#text')).toHaveValue('what is grit?');
  await expect(page.locator('#text')).toBeFocused();
  await expect(page.locator('#ingest')).toHaveAttribute('aria-checked', 'false');
  await expect(page).toHaveURL(/\/$/); // query and fragment both cleared
  expect(puts).toEqual([]);
  await page.click('#send'); // sounds like a question for his notes, but the link said Schedule
  await expect.poll(() => puts.length).toBe(1);
  expect(puts[0].url).toMatch(/schedule\/inbox\/[\d-]+-schedule\.md$/);
});

test('reloading after a #text= link keeps the text as a draft and does not add it again', async ({ page }) => {
  await withToken(page);
  await mockGitHub(page);
  await page.goto('/?tab=schedule&focus=1#text=hello%20world');
  await expect(page.locator('#text')).toHaveValue('hello world');
  await page.reload();
  await expect(page.locator('#chat')).toBeHidden();
  await expect(page.locator('#nav-chat')).toHaveText('hello world');
  await expect(page.locator('#text')).toHaveValue('hello world');
});

for (const [what, url] of [['no tab', '/#text=just%20a%20thought'], ['an unknown tab', '/?tab=bogus#text=just%20a%20thought']]) {
  test(`a #text= link with ${what} opens the chat with the text`, async ({ page }) => {
    await withToken(page);
    await mockGitHub(page);
    await page.goto(url);
    await expect(page.locator('#text')).toHaveValue('just a thought');
    await expect(page.locator('#send')).toBeEnabled();
    await expect(page).toHaveURL(/\/$/);
  });
}

test('?text= also works, goes to the notes with ?tab=ask, and the address is cleared', async ({ page }) => {
  await withToken(page);
  const puts = await mockGitHub(page);
  await page.goto('/?tab=ask&text=from%20query');
  await expect(page.locator('#text')).toHaveValue('from query');
  await expect(page).toHaveURL(/\/$/);
  await page.click('#send');
  await expect.poll(() => puts.length).toBe(1);
  expect(puts[0].text).toContain('source: ask');
});

// An app that is already open is not reloaded when only the fragment changes.
test('a #text= link while the app is open goes below the draft', async ({ page }) => {
  await withToken(page);
  await mockGitHub(page);
  await page.goto('/');
  await openChat(page);
  await page.fill('#text', 'my draft');
  await page.evaluate(() => { location.hash = 'text=second%20thought'; });
  await expect(page.locator('#text')).toHaveValue('my draft\nsecond thought');
  await expect(page).toHaveURL(/\/$/);
});

test('a #text= link longer than 2,000 characters is cut, and the status line says so', async ({ page }) => {
  await withToken(page);
  await mockGitHub(page);
  await page.goto(`/?tab=ask#text=${'a'.repeat(2500)}`);
  await expect(page.locator('#text')).toHaveValue('a'.repeat(2000));
  await expect(page.locator('#status')).toHaveText('Text cut to 2,000 characters.');
  await expect(page.locator('#send')).toBeEnabled();
});

test('there is no microphone, language switch or Journal chip any more', async ({ page }) => {
  await withToken(page);
  await page.goto('/');
  await expect(page.locator('#mic, #mic-note, #dictation-lang, #schedule-mic, #journal')).toHaveCount(0);
  await expect(page.getByRole('radio', { name: 'Journal' })).toHaveCount(0);
});

test.describe('with the service worker', () => {
  test.use({ serviceWorkers: 'allow' });

  test('an Android share opens the app prefilled and keeps the url', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); // now controlled by the worker
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    const finalUrl = await page.evaluate(async () => {
      const fd = new FormData();
      fd.append('title', 'First Principles');
      fd.append('text', 'Worth reading https://fs.blog/first-principles/');
      fd.append('url', '');
      const res = await fetch('./share', { method: 'POST', body: fd });
      return res.url;
    });
    expect(finalUrl).toMatch(/\/\?shared=1$/);
    await page.goto('/?shared=1');
    await expect(page.locator('#text')).toHaveValue('First Principles\nWorth reading https://fs.blog/first-principles/');
    await page.locator('#close-settings').click(); // no token in this test
    await page.click('#send');
    await expectQueued(page, 1);
    const [item] = await queuedItems(page);
    expect(item.stem).toMatch(/-share$/);
    expect(item.md).toContain('source: share\nurl: "https://fs.blog/first-principles/"\n');
  });

  test('a share wins over #text= link text', async ({ page }) => {
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); // now controlled by the worker
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await page.evaluate(async () => {
      const fd = new FormData();
      fd.append('text', 'Shared words');
      await fetch('./share', { method: 'POST', body: fd });
    });
    await page.goto('/?shared=1#text=link%20words');
    await expect(page.locator('#text')).toHaveValue('Shared words');
  });

  async function controlled(page) {
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  }

  // Read the stored share before the app opens it (takeShared deletes it).
  const storedShare = (page) => page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open('ingesture', 1);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const get = req.result.transaction('shared').objectStore('shared').get('latest');
      get.onsuccess = () => resolve(get.result
        ? { images: (get.result.images || []).map((b) => ({ type: b.type, size: b.size })) }
        : null);
      get.onerror = () => reject(get.error);
    };
  }));

  test('a share with two images keeps both', async ({ page }) => {
    await controlled(page);
    await page.evaluate(async () => {
      const png = (color) => new Promise((resolve) => {
        const c = document.createElement('canvas');
        c.width = 40; c.height = 40;
        const x = c.getContext('2d');
        x.fillStyle = color; x.fillRect(0, 0, 40, 40);
        c.toBlob(resolve, 'image/png');
      });
      const fd = new FormData();
      fd.append('image', await png('red'), 'a.png');
      fd.append('image', await png('blue'), 'b.png');
      await fetch('./share', { method: 'POST', body: fd });
    });
    const stored = await storedShare(page);
    expect(stored.images).toHaveLength(2);
    expect(stored.images.map((i) => i.type)).toEqual(['image/png', 'image/png']);
  });

  test('a share with two images sends them as two captures', async ({ page }) => {
    await controlled(page);
    await page.evaluate(async () => {
      const png = (color) => new Promise((resolve) => {
        const c = document.createElement('canvas');
        c.width = 40; c.height = 40;
        const x = c.getContext('2d');
        x.fillStyle = color; x.fillRect(0, 0, 40, 40);
        c.toBlob(resolve, 'image/png');
      });
      const fd = new FormData();
      fd.append('text', 'two slides');
      fd.append('image', await png('red'), 'a.png');
      fd.append('image', await png('blue'), 'b.png');
      await fetch('./share', { method: 'POST', body: fd });
    });
    await page.goto('/?shared=1');
    await page.locator('#close-settings').click(); // no token in this test
    await expect(page.locator('#photo-more')).toHaveText('+1 more photo');
    await page.getByRole('radio', { name: 'Notes' }).check();
    await page.click('#send');
    await expectQueued(page, 2);
    const items = await queuedItems(page);
    expect(items).toHaveLength(2);
    expect(new Set(items.map((i) => i.stem)).size).toBe(2);
    for (const i of items) {
      expect(i.md).toContain('photo_use: notes');
      expect(i.jpgB64).toBeTruthy();
    }
    expect(items[0].md).toContain('two slides');
    expect(items[1].md).not.toContain('two slides');
  });

  test('empty or non-image files in a share are dropped', async ({ page }) => {
    await controlled(page);
    await page.evaluate(async () => {
      const fd = new FormData();
      fd.append('text', 'just words');
      fd.append('image', new Blob([], { type: 'image/png' }), 'empty.png');
      fd.append('image', new Blob(['hello'], { type: 'text/plain' }), 'note.txt');
      await fetch('./share', { method: 'POST', body: fd });
    });
    expect((await storedShare(page)).images).toHaveLength(0);
    await page.goto('/?shared=1');
    await expect(page.locator('#text')).toHaveValue('just words');
  });

  test('a newly published version of the app code reaches an installed phone', async ({ page, context }) => {
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    // "Publish" a new app.js: the worker's own network request now gets the new file.
    await context.route('**/app.js', async (route) => {
      if (route.request().serviceWorker()) {
        await route.fulfill({ status: 200, contentType: 'text/javascript', body: '// version 2\n' });
      } else {
        await route.continue();
      }
    });
    const served = await page.evaluate(async () => (await fetch('app.js')).text());
    expect(served).toBe('// version 2\n');
  });

  test('the app shell loads offline once installed', async ({ page, context }) => {
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('#nav-chat')).toBeVisible();
  });

  test('opening the privacy page does not replace the offline app', async ({ page, context }) => {
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await page.goto('/privacy.html');
    await expect(page.locator('h1')).toHaveText('Privacy');
    await page.waitForTimeout(300); // the worker stores its copy after answering
    await context.setOffline(true);
    await page.goto('/');
    await expect(page.locator('#nav-chat')).toBeVisible();
    await page.goto('/privacy.html');
    await expect(page.locator('h1')).toHaveText('Privacy');
  });
});

test('a file chosen for the vault stays when a message goes to the planner first', async ({ page }) => {
  await withToken(page);
  const puts = await mockGitHub(page);
  await page.goto('/?tab=ingest');
  await page.setInputFiles('#file', PDF);
  await page.click('#ingest'); // off
  await expect(page.locator('#file-panel')).toBeHidden();
  await page.fill('#text', 'friends at 19:30');
  await page.click('#send');
  await expect.poll(() => putNames(puts)).toEqual([expect.stringMatching(/-schedule\.md$/)]);
  await page.click('#ingest');
  await expect(page.locator('#file-list')).toContainText('plan.pdf');
});

// A tap on the icon loads the app again (launch_handler), as page.goto('/') does here.
test('a chosen file and photo are still there after the icon was tapped', async ({ page }) => {
  await withToken(page);
  const puts = await mockGitHub(page);
  await page.goto('/?tab=ingest');
  const png = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 40; c.height = 20;
    c.getContext('2d').fillRect(0, 0, 40, 20);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    return Array.from(new Uint8Array(await blob.arrayBuffer()));
  });
  await page.setInputFiles('#photo', { name: 'board.png', mimeType: 'image/png', buffer: Buffer.from(png) });
  await page.setInputFiles('#file', PDF);
  await expect(page.locator('#file-list')).toContainText('plan.pdf');
  await page.goto('/');
  await expect(page.locator('#nav-chat')).toHaveText('2 files to send');
  await openChat(page);
  await expect(page.locator('#ingest')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#photo-panel')).toBeVisible();
  await expect(page.locator('#file-list')).toContainText('plan.pdf');
  await page.click('#send');
  await expect.poll(() => putNames(puts).length).toBe(4);
  await page.goto('/'); // sent: nothing comes back
  await openChat(page);
  await expect(page.locator('#ingest')).toHaveAttribute('aria-checked', 'false');
  await page.click('#ingest');
  await expect(page.locator('#photo-panel')).toBeHidden();
  await expect(page.locator('#file-panel')).toBeHidden();
});

test('a link for another place does not mix with the draft, which comes back afterwards', async ({ page }) => {
  await withToken(page);
  const puts = await mockGitHub(page);
  await page.goto('/?tab=ingest');
  await page.fill('#text', 'a thought for the vault');
  await page.goto('/?tab=ask#text=what%20is%20grit');
  await expect(page.locator('#text')).toHaveValue('what is grit');
  await expect(page.locator('#ingest')).toHaveAttribute('aria-checked', 'false');
  await page.click('#send');
  await expect.poll(() => puts.length).toBe(1);
  expect(puts[0].text).toContain('source: ask');
  expect(puts[0].text).not.toContain('a thought for the vault');
  await expect(page.locator('#text')).toHaveValue('a thought for the vault');
  await expect(page.locator('#ingest')).toHaveAttribute('aria-checked', 'true');
});
