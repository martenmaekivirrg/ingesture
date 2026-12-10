import { test } from 'node:test';
import assert from 'node:assert/strict';
import { putFile, putUnique, getFile, listDir, upsertFile, commitMessage, gitBlobSha } from '../lib/github.mjs';

const ARGS = {
  owner: 'martenmaekivirrg', repo: 'm6nsa-vault', branch: 'main',
  token: 'github_pat_SECRET123', path: 'inbox/2026-11-24-180509-voice.md',
  contentB64: 'SGk=', message: 'ingesture: capture 2026-11-24-180509-voice',
};

// Each response is a status number, { status, body }, or an Error to throw.
function fakeFetch(...responses) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : undefined });
    const r = responses[Math.min(calls.length - 1, responses.length - 1)];
    if (r instanceof Error) throw r;
    const { status, body = {} } = typeof r === 'number' ? { status: r } : r;
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}

const puts = (f) => f.calls.filter((c) => c.method === 'PUT');

test('putFile sends PUT to the contents endpoint with GitHub headers and body', async () => {
  const f = fakeFetch(201);
  await putFile(f, ARGS);
  const { url, init, body } = f.calls[0];
  assert.equal(url, 'https://api.github.com/repos/martenmaekivirrg/m6nsa-vault/contents/inbox/2026-11-24-180509-voice.md');
  assert.equal(init.method, 'PUT');
  assert.equal(init.headers.Authorization, 'Bearer github_pat_SECRET123');
  assert.equal(init.headers.Accept, 'application/vnd.github+json');
  assert.equal(init.headers['X-GitHub-Api-Version'], '2022-11-28');
  assert.deepEqual(body, { message: ARGS.message, content: 'SGk=', branch: 'main' });
});

test('putFile returns ok with the path on 201', async () => {
  assert.deepEqual(await putFile(fakeFetch(201), ARGS), { ok: true, path: ARGS.path });
});

for (const status of [401, 403, 404]) {
  test(`putFile maps ${status} to an auth error`, async () => {
    assert.deepEqual(await putFile(fakeFetch(status), ARGS), { ok: false, kind: 'auth', status });
  });
}

test('putFile maps a thrown fetch (offline) to a network error', async () => {
  assert.deepEqual(await putFile(fakeFetch(new TypeError('Failed to fetch')), ARGS), { ok: false, kind: 'network' });
});

test('putFile maps 422 (file already exists) to a conflict', async () => {
  assert.deepEqual(await putFile(fakeFetch(422), ARGS), { ok: false, kind: 'conflict', status: 422 });
});

test('putFile maps 409 to conflict with its status', async () => {
  assert.deepEqual(await putFile(fakeFetch(409), ARGS), { ok: false, kind: 'conflict', status: 409 });
});

test('putUnique returns other on 409 without trying a suffix', async () => {
  const f = fakeFetch(409);
  assert.deepEqual(await putUnique(f, ARGS), { ok: false, kind: 'other', status: 409 });
  assert.equal(puts(f).length, 1);
  assert.equal(f.calls.length, 1);
});

test('putFile maps 500 to other (stays queued, retried later)', async () => {
  assert.deepEqual(await putFile(fakeFetch(500), ARGS), { ok: false, kind: 'other', status: 500 });
});

test('putFile encodes special characters in the path', async () => {
  const f = fakeFetch(201);
  await putFile(f, { ...ARGS, path: 'inbox/a b#õ.md' });
  assert.equal(f.calls[0].url, 'https://api.github.com/repos/martenmaekivirrg/m6nsa-vault/contents/inbox/a%20b%23%C3%B5.md');
});

test('gitBlobSha matches git hash-object', async () => {
  // `printf 'hello\n' | git hash-object --stdin`
  assert.equal(await gitBlobSha(Buffer.from('hello\n').toString('base64')), 'ce013625030ba8dba906f756967f9e9ca394464a');
});

test('putUnique retries with -2 before the extension when a different file has the name', async () => {
  const f = fakeFetch(422, { status: 200, body: [{ name: '2026-11-24-180509-voice.md', path: ARGS.path, type: 'file', sha: 'someone-elses-file' }] }, 201);
  const result = await putUnique(f, ARGS);
  assert.equal(puts(f)[1].url.endsWith('/contents/inbox/2026-11-24-180509-voice-2.md'), true);
  assert.deepEqual(result, { ok: true, path: 'inbox/2026-11-24-180509-voice-2.md' });
});

test('putUnique treats "already exists" as success when the file there is identical (lost reply)', async () => {
  const sha = await gitBlobSha(ARGS.contentB64);
  const f = fakeFetch(422, { status: 200, body: [{ name: '2026-11-24-180509-voice.md', path: ARGS.path, type: 'file', sha }] });
  const result = await putUnique(f, ARGS);
  assert.deepEqual(result, { ok: true, path: ARGS.path });
  assert.equal(puts(f).length, 1);
  const get = f.calls.find((c) => c.method === 'GET');
  assert.equal(get.url, 'https://api.github.com/repos/martenmaekivirrg/m6nsa-vault/contents/inbox?ref=main');
  assert.equal(get.init.headers.Authorization, 'Bearer github_pat_SECRET123');
});

// A fake that answers by URL: PUTs get the given statuses in turn, a GET of the file itself gets
// `fileGet`, a GET of the folder gets `dirGet`.
function routedFetch({ puts: putStatuses, fileGet, dirGet }) {
  const calls = [];
  let putIndex = 0;
  const fn = async (url, init = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ url, init, method });
    let r;
    if (method === 'PUT') r = putStatuses[Math.min(putIndex++, putStatuses.length - 1)];
    else r = /\/contents\/[^?]*\.[a-z]+\?/.test(url) ? fileGet : dirGet;
    const { status, body = {} } = typeof r === 'number' ? { status: r } : r;
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}

const PDF_ARGS = { ...ARGS, path: 'inbox/a.pdf' };

test('putUnique counts an identical file over 1 MB as already uploaded', async () => {
  // For files over 1 MB GitHub's file GET gives no content, and its sha is not what we compare with,
  // so only the folder listing can tell us the blob sha.
  const sha = await gitBlobSha(PDF_ARGS.contentB64);
  const f = routedFetch({
    puts: [422, 201],
    fileGet: { status: 200, body: { content: '', encoding: 'none', sha: '0'.repeat(40) } },
    dirGet: { status: 200, body: [{ name: 'a.pdf', path: 'inbox/a.pdf', type: 'file', sha }] },
  });
  assert.deepEqual(await putUnique(f, PDF_ARGS), { ok: true, path: 'inbox/a.pdf' });
  assert.equal(puts(f).length, 1);
});

test('putUnique recognises an earlier upload even when the file GET is refused as too large', async () => {
  const sha = await gitBlobSha(PDF_ARGS.contentB64);
  const f = routedFetch({
    puts: [422, 201],
    fileGet: 403,
    dirGet: { status: 200, body: [{ name: 'a.pdf', path: 'inbox/a.pdf', type: 'file', sha }] },
  });
  assert.deepEqual(await putUnique(f, PDF_ARGS), { ok: true, path: 'inbox/a.pdf' });
  assert.equal(puts(f).length, 1);
});

test('putUnique goes to -2 when the listing shows a different file under the name', async () => {
  const f = routedFetch({
    puts: [422, 201],
    fileGet: 403,
    dirGet: { status: 200, body: [{ name: 'a.pdf', path: 'inbox/a.pdf', type: 'file', sha: '1'.repeat(40) }] },
  });
  assert.deepEqual(await putUnique(f, PDF_ARGS), { ok: true, path: 'inbox/a-2.pdf' });
  assert.equal(puts(f).length, 2);
});

test('putUnique goes to -2 when the folder listing fails', async () => {
  const f = routedFetch({ puts: [422, 201], fileGet: 403, dirGet: 500 });
  assert.deepEqual(await putUnique(f, PDF_ARGS), { ok: true, path: 'inbox/a-2.pdf' });
});

test('putUnique lists the repo root for a path without a folder', async () => {
  const sha = await gitBlobSha(ARGS.contentB64);
  const f = routedFetch({
    puts: [422],
    fileGet: 403,
    dirGet: { status: 200, body: [{ name: 'a.pdf', path: 'a.pdf', type: 'file', sha }] },
  });
  assert.deepEqual(await putUnique(f, { ...ARGS, path: 'a.pdf' }), { ok: true, path: 'a.pdf' });
  const get = f.calls.find((c) => c.method === 'GET');
  assert.equal(get.url, 'https://api.github.com/repos/martenmaekivirrg/m6nsa-vault/contents/?ref=main');
});

test('putUnique gives up after -3 and reports the conflict', async () => {
  const f = fakeFetch(422, 404, 422, 404, 422, 404);
  const result = await putUnique(f, ARGS);
  assert.equal(puts(f).length, 3);
  assert.equal(result.kind, 'conflict');
});

test('putUnique passes non-conflict errors straight through', async () => {
  const f = fakeFetch(401);
  assert.equal((await putUnique(f, ARGS)).kind, 'auth');
  assert.equal(f.calls.length, 1);
});

test('the token never appears in a result', async () => {
  for (const r of [401, 422, 500, new TypeError('x')]) {
    const out = JSON.stringify(await putFile(fakeFetch(r), ARGS));
    assert.equal(out.includes('SECRET123'), false);
  }
});

test('commitMessage names the capture stem', () => {
  assert.equal(commitMessage('2026-11-24-180509-voice'), 'ingesture: capture 2026-11-24-180509-voice');
});

test('commitMessage defaults to capture and accepts a kind', () => {
  assert.equal(commitMessage('s'), 'ingesture: capture s');
  assert.equal(commitMessage('s', 'schedule'), 'ingesture: schedule s');
});

test('getFile decodes UTF-8 content and returns sha', async () => {
  const b64 = Buffer.from('Täna ✓\n').toString('base64');
  const body = { content: b64.replace(/(.{8})/g, '$1\n'), sha: 'abc', encoding: 'base64' };
  const f = fakeFetch({ status: 200, body });
  const r = await getFile(f, { ...ARGS, path: 'schedule/days/2026-11-28.md' });
  assert.deepEqual(r, { ok: true, text: 'Täna ✓\n', sha: 'abc' });
  assert.equal(f.calls[0].url, 'https://api.github.com/repos/martenmaekivirrg/m6nsa-vault/contents/schedule/days/2026-11-28.md?ref=main');
  assert.equal(f.calls[0].init.headers.Authorization, 'Bearer github_pat_SECRET123');
});

test('getFile bypasses the browser HTTP cache (GitHub sends max-age=60)', async () => {
  const f = fakeFetch({ status: 200, body: { content: '', sha: 'abc' } });
  await getFile(f, ARGS);
  assert.equal(f.calls[0].init.cache, 'no-store');
});

test('getFile maps 404 to missing', async () => {
  assert.deepEqual(await getFile(fakeFetch(404), ARGS), { ok: false, kind: 'missing', status: 404 });
});

test('getFile maps 401/403, offline and 500', async () => {
  assert.equal((await getFile(fakeFetch(401), ARGS)).kind, 'auth');
  assert.equal((await getFile(fakeFetch(403), ARGS)).kind, 'auth');
  assert.equal((await getFile(fakeFetch(new TypeError('x')), ARGS)).kind, 'network');
  assert.equal((await getFile(fakeFetch(500), ARGS)).kind, 'other');
});

test('putFile sends sha and maps 409 to conflict', async () => {
  const f = fakeFetch(409);
  const r = await putFile(f, { ...ARGS, sha: 'abc' });
  assert.equal(f.calls[0].body.sha, 'abc');
  assert.deepEqual(r, { ok: false, kind: 'conflict', status: 409 });
});

test('putFile omits sha when not given', async () => {
  const f = fakeFetch(201);
  await putFile(f, ARGS);
  assert.equal('sha' in f.calls[0].body, false);
});

// upsertFile: read, transform, write back (used to append to a daily journal note).
const UP = { owner: ARGS.owner, repo: ARGS.repo, branch: ARGS.branch, token: ARGS.token, path: 'journal/2026-12-01.md', message: 'ingesture: journal 2026-12-01' };
const b64 = (s) => Buffer.from(s).toString('base64');
const fromB64 = (s) => Buffer.from(s, 'base64').toString('utf8');
const gets = (f) => f.calls.filter((c) => c.method === 'GET');
const shout = (t) => (t === null ? 'NEW' : `${t}+more`);

test('upsertFile creates the file when it is missing', async () => {
  const f = fakeFetch(404, 201);
  const r = await upsertFile(f, UP, shout);
  assert.deepEqual(r, { ok: true, path: UP.path });
  assert.equal('sha' in puts(f)[0].body, false);
  assert.equal(fromB64(puts(f)[0].body.content), 'NEW');
});

test('upsertFile updates with the sha it read', async () => {
  const f = fakeFetch({ status: 200, body: { content: b64('old'), sha: 'abc' } }, 200);
  const r = await upsertFile(f, UP, shout);
  assert.equal(r.ok, true);
  assert.equal(puts(f)[0].body.sha, 'abc');
  assert.equal(fromB64(puts(f)[0].body.content), 'old+more');
});

test('upsertFile retries once after a conflict', async () => {
  const f = fakeFetch(
    { status: 200, body: { content: b64('v1'), sha: 's1' } }, 409,
    { status: 200, body: { content: b64('v2'), sha: 's2' } }, 200,
  );
  const r = await upsertFile(f, UP, shout);
  assert.equal(r.ok, true);
  assert.equal(gets(f).length, 2);
  assert.equal(puts(f).length, 2);
  assert.equal(puts(f)[1].body.sha, 's2');
  assert.equal(fromB64(puts(f)[1].body.content), 'v2+more');
});

test('upsertFile gives up after a second conflict', async () => {
  const g = { status: 200, body: { content: b64('v'), sha: 's' } };
  const f = fakeFetch(g, 409, g, 409);
  const r = await upsertFile(f, UP, shout);
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'conflict');
  assert.equal(puts(f).length, 2);
});

test('upsertFile reports auth and does not PUT', async () => {
  const f = fakeFetch(401);
  assert.equal((await upsertFile(f, UP, shout)).kind, 'auth');
  assert.equal(puts(f).length, 0);
});

test('upsertFile returns network/other read errors without a PUT', async () => {
  const f = fakeFetch(500);
  assert.equal((await upsertFile(f, UP, shout)).kind, 'other');
  assert.equal(puts(f).length, 0);
  const g = fakeFetch(new TypeError('x'));
  assert.equal((await upsertFile(g, UP, shout)).kind, 'network');
  assert.equal(puts(g).length, 0);
});

test('listDir returns the entries of a folder, read past the HTTP cache', async () => {
  const body = [
    { name: '.gitkeep', path: 'schedule/inbox/.gitkeep', type: 'file', sha: 'a', size: 0 },
    { name: '2026-11-28-113000-schedule.md', path: 'schedule/inbox/2026-11-28-113000-schedule.md', type: 'file', sha: 'b' },
  ];
  const f = fakeFetch({ status: 200, body });
  const r = await listDir(f, { ...ARGS, path: 'schedule/inbox' });
  assert.deepEqual(r, { ok: true, entries: [
    { name: '.gitkeep', path: 'schedule/inbox/.gitkeep', type: 'file', sha: 'a' },
    { name: '2026-11-28-113000-schedule.md', path: 'schedule/inbox/2026-11-28-113000-schedule.md', type: 'file', sha: 'b' },
  ] });
  assert.equal(f.calls[0].url, 'https://api.github.com/repos/martenmaekivirrg/m6nsa-vault/contents/schedule/inbox?ref=main');
  assert.equal(f.calls[0].init.cache, 'no-store');
  assert.equal(f.calls[0].init.headers.Authorization, 'Bearer github_pat_SECRET123');
});

test('listDir: a missing folder is empty', async () => {
  assert.deepEqual(await listDir(fakeFetch(404), { ...ARGS, path: 'schedule/inbox' }), { ok: true, entries: [] });
});

test('listDir maps 401, offline, and a file instead of a folder', async () => {
  assert.deepEqual(await listDir(fakeFetch(401), ARGS), { ok: false, kind: 'auth', status: 401 });
  assert.deepEqual(await listDir(fakeFetch(new TypeError('Failed to fetch')), ARGS), { ok: false, kind: 'network' });
  assert.deepEqual(await listDir(fakeFetch({ status: 200, body: { content: '', sha: 'x' } }), ARGS), { ok: false, kind: 'other', status: 200 });
});
