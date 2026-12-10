// Upload one file to a GitHub repo via the "Create or update file contents" endpoint.
// Docs: https://docs.github.com/en/rest/repos/contents (checked 2026-11-28 via Context7).
// GET returns base64 `content` + `sha`; PUT on an existing file requires that `sha`; 409/422 = conflict.
// Results never contain the token.

import { utf8ToBase64 } from './capture.mjs';

const API = 'https://api.github.com';
const MAX_SUFFIX = 3;

export function commitMessage(stem, kind = 'capture') {
  return `ingesture: ${kind} ${stem}`;
}

function encodePath(path) {
  return path.split('/').map(encodeURIComponent).join('/');
}

export async function putFile(fetchFn, { owner, repo, branch, token, path, contentB64, message, sha }) {
  let res;
  try {
    res = await fetchFn(`${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(path)}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ message, content: contentB64, branch, ...(sha ? { sha } : {}) }),
    });
  } catch {
    return { ok: false, kind: 'network' };
  }
  if (res.ok) return { ok: true, path };
  const { status } = res;
  // 404: a fine-grained token without access to the repo sees it as "not found".
  if (status === 401 || status === 403 || status === 404) return { ok: false, kind: 'auth', status };
  // 422: file already exists (create without sha); 409: stale sha on update. Both mean "re-read, then retry".
  if (status === 409 || status === 422) return { ok: false, kind: 'conflict', status };
  return { ok: false, kind: 'other', status };
}

function withSuffix(path, n) {
  const dot = path.lastIndexOf('.');
  return dot > path.lastIndexOf('/') ? `${path.slice(0, dot)}-${n}${path.slice(dot)}` : `${path}-${n}`;
}

// Git's id for file content: sha1("blob <length>\0" + bytes), hex.
export async function gitBlobSha(contentB64) {
  const bin = atob(contentB64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const header = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(header.length + bytes.length);
  all.set(header);
  all.set(bytes, header.length);
  const digest = await crypto.subtle.digest('SHA-1', all);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Base64 (GitHub wraps it in newlines) to UTF-8 text; atob alone would garble ä, õ, ✓.
function decodeB64Utf8(b64) {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

// Read one file: its text and blob sha (the sha is needed to update it later).
// cache: 'no-store' — GitHub answers with Cache-Control: private, max-age=60, so the default mode
// could hand back a copy from before our own PUT (stale sha → 409 again; old ticks after a save).
// MDN RequestInit.cache, checked 2026-11-29: no-store skips the HTTP cache and does not fill it.
async function contentsGet(fetchFn, { owner, repo, branch, token, path }) {
  try {
    return await fetchFn(
      `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodePath(path)}?ref=${encodeURIComponent(branch)}`,
      {
        cache: 'no-store',
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      },
    );
  } catch {
    return null;
  }
}

// List a folder: the same endpoint answers a folder with an array of its entries.
// A missing folder (404) is empty: git keeps no empty folders.
export async function listDir(fetchFn, args) {
  const res = await contentsGet(fetchFn, args);
  if (!res) return { ok: false, kind: 'network' };
  if (!res.ok) {
    const { status } = res;
    if (status === 404) return { ok: true, entries: [] };
    if (status === 401 || status === 403) return { ok: false, kind: 'auth', status };
    return { ok: false, kind: 'other', status };
  }
  try {
    const body = await res.json();
    if (!Array.isArray(body)) return { ok: false, kind: 'other', status: res.status };
    return { ok: true, entries: body.map(({ name, path, type, sha }) => ({ name, path, type, sha })) };
  } catch {
    return { ok: false, kind: 'other', status: res.status };
  }
}

export async function getFile(fetchFn, args) {
  const res = await contentsGet(fetchFn, args);
  if (!res) return { ok: false, kind: 'network' };
  if (!res.ok) {
    const { status } = res;
    // 404 also covers a token without access to the repo; the Ingest send surfaces auth problems.
    if (status === 404) return { ok: false, kind: 'missing', status };
    if (status === 401 || status === 403) return { ok: false, kind: 'auth', status };
    return { ok: false, kind: 'other', status };
  }
  try {
    const body = await res.json();
    return { ok: true, text: decodeB64Utf8(body.content ?? ''), sha: body.sha ?? null };
  } catch {
    return { ok: false, kind: 'other', status: res.status };
  }
}

// Read-modify-write one file: transform(oldText | null) -> newText. On a conflict (someone else
// committed in between) re-read and retry once. Read errors other than "missing" are returned as is.
export async function upsertFile(fetchFn, { owner, repo, branch, token, path, message }, transform) {
  const where = { owner, repo, branch, token, path };
  let result;
  for (let attempt = 0; attempt < 2; attempt++) {
    const cur = await getFile(fetchFn, where);
    if (!cur.ok && cur.kind !== 'missing') return cur;
    const text = transform(cur.ok ? cur.text : null);
    result = await putFile(fetchFn, { ...where, message, contentB64: utf8ToBase64(text), sha: cur.ok ? cur.sha : undefined });
    if (result.ok || result.kind !== 'conflict') return result;
  }
  return result;
}

// The blob sha of the file at args.path, read from its folder's listing. A listing carries every
// entry's sha at any size, while a GET of the file itself gives no usable answer for files over
// 1 MB (GitHub supports only the raw and object media types for 1 to 100 MB; checked 2026-12-10).
// If the listing fails we return null, so putUnique treats the name as taken by someone else and
// moves on to -2: that costs at worst a duplicate upload, never a lost or overwritten file.
async function existingSha(fetchFn, args) {
  const slash = args.path.lastIndexOf('/');
  // No slash means the file sits in the repo root, whose listing path is ''.
  const dir = await listDir(fetchFn, { ...args, path: slash === -1 ? '' : args.path.slice(0, slash) });
  if (!dir.ok) return null;
  return dir.entries.find((e) => e.path === args.path)?.sha ?? null;
}

// "Already exists" (422) usually means our own earlier upload landed but the reply was lost.
// If the file there is byte-identical, that is success; otherwise try -2, -3.
export async function putUnique(fetchFn, args) {
  let path = args.path;
  let result = await putFile(fetchFn, args);
  // Only 422 means "already exists"; a 409 (e.g. a branch race) is not, so it stays a retryable error.
  for (let n = 2; result.status === 422; n++) {
    if ((await existingSha(fetchFn, { ...args, path })) === (await gitBlobSha(args.contentB64))) {
      return { ok: true, path };
    }
    if (n > MAX_SUFFIX) break;
    path = withSuffix(args.path, n);
    result = await putFile(fetchFn, { ...args, path });
  }
  return result.status === 409 ? { ok: false, kind: 'other', status: 409 } : result;
}
