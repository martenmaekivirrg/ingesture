// A pretend Google, a pretend table, a pretend vault and real signed logins, shared by the calendar tests.

import { dayPath } from '../lib/schedule.mjs';

export const APP = 'https://martenmaekivirrg.github.io';
export const USER = '11111111-1111-4111-8111-111111111111';
export const NOW = Date.parse('2026-12-23T10:00:00Z');
export const SCHEDULE = 'fakeschedule@group.calendar.google.com';

const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const part = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
const EC = { name: 'ECDSA', namedCurve: 'P-256' };

/** A key pair, its public list as Supabase gives it, and a function that signs a login with it. */
export async function makeKeys(kid = 'k1') {
  const pair = await crypto.subtle.generateKey(EC, true, ['sign', 'verify']);
  const pub = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const sign = async (claims = {}, header = {}) => {
    const body = `${part({ alg: 'ES256', kid, typ: 'JWT', ...header })}.${part({ sub: USER, role: 'authenticated', is_anonymous: false, exp: NOW / 1000 + 3600, ...claims })}`;
    const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, new TextEncoder().encode(body));
    return `${body}.${b64url(sig)}`;
  };
  return { sign, jwks: { keys: [{ ...pub, kid, alg: 'ES256', use: 'sig' }] } };
}

export const envWith = (jwks) => ({
  GOOGLE_CLIENT_ID: 'fake-client-id',
  GOOGLE_CLIENT_SECRET: 'fake-client-secret',
  GOOGLE_REFRESH_TOKEN: 'fake-refresh-token',
  SCHEDULE_CALENDAR_ID: SCHEDULE,
  CALENDAR_USER_ID: USER,
  GITHUB_TOKEN: 'fake-github-token',
  SUPABASE_URL: 'https://project.example.test',
  SUPABASE_SECRET_KEYS: JSON.stringify({ default: 'sb_secret_fake' }),
  SUPABASE_JWKS: JSON.stringify(jwks),
});

const answer = (status, body) => new Response(status === 204 ? null : JSON.stringify(body), { status });

// Google answers a time with its offset, whatever way it was sent.
const offset = (iso) => (/^\d{4}-(0[4-9]|10)/.test(iso) ? '+03:00' : '+02:00');
const asGoogle = (t) => (t?.dateTime && !/(Z|[+-]\d\d:\d\d)$/.test(t.dateTime) ? { ...t, dateTime: t.dateTime + offset(t.dateTime) } : t);

// PATCH as Google does it: null clears a field, objects are merged.
function merge(old, patch) {
  const out = { ...old };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else if (typeof v === 'object' && !Array.isArray(v)) out[k] = merge(out[k] ?? {}, v);
    else out[k] = v;
  }
  return out;
}

/**
 * One `fetch` for everything the service talks to. `events`: `{ '<calendar>/<id>': event }`.
 * `loseReply(call)`: true when the change happens but its answer never arrives.
 * `fail(call)`: a status to answer with instead of doing it.
 * `calendars`: his calendar list. `days`: `{ '2026-12-24': text }`, the day files in the vault.
 * `slow(call)`: milliseconds before this call is answered.
 * `stores(event)`: the event as Google keeps it, when that is not just what it was sent.
 * `unread(day)`: GitHub answers, but the file of this day is too long to come whole. `clock()`: for `at` of a new row.
 * `meanwhile(files, n)`: called before the nth commit, to change the vault under the service's hands.
 */
export function world({ events = {}, calendars = [], tasks = [], days = {}, loseReply = () => false, fail = () => null, meanwhile = () => false, slow = () => 0, stores = (e) => e, unread = () => false, clock = () => NOW } = {}) {
  const google = new Map(Object.entries(events).map(([k, e]) => [k, { status: 'confirmed', etag: '"1"', ...e }]));
  const rows = new Map();
  const calls = [];
  const files = new Map(Object.entries(days).map(([d, t]) => [dayPath(d), t]));
  const commits = [];
  let head = 1;
  const goals = new Map(tasks.map((t) => [t.id, { status: 'needsAction', ...t }]));
  let version = 1;
  const stamp = (e) => ({ ...stores(e), start: asGoogle(e.start), end: asGoogle(e.end), etag: `"${++version}"` });

  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const body = typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : init.body;
    const call = { url: u, method, headers, body, signal: init.signal, to: u.hostname.split('.')[0], events: u.pathname.startsWith('/calendar/') };
    calls.push(call);
    const wait = slow(call);
    if (wait) await new Promise((done) => { setTimeout(done, wait); });
    const status = fail(call);
    if (status) return answer(status, { error: { message: 'upstream words fake-client-secret' } });
    const res = u.hostname === 'oauth2.googleapis.com' ? answer(200, { access_token: `access-${calls.length}`, expires_in: 3599 })
      : u.hostname === 'www.googleapis.com' ? calendar(call)
        : u.hostname === 'tasks.googleapis.com' ? taskList(call)
        : u.href === 'https://api.github.com/graphql' ? github(call)
        : u.hostname === 'project.example.test' ? table(call) : null;
    if (!res) throw new Error(`unexpected fetch ${method} ${url}`);
    if (loseReply(call)) throw new TypeError('network');
    return res;
  };

  // The list of one calendar, as Google filters it. A sync token is 's<version>' of that moment.
  function list(cal, params) {
    const p = Object.fromEntries(params);
    if (p.syncToken && (p.timeMin || p.timeMax || p.privateExtendedProperty)) return answer(400, {});
    if (p.syncToken === 'lost') return answer(410, {});
    const at = (t) => Date.parse(t.dateTime ?? `${t.date}T00:00:00Z`);
    const items = [...google].filter(([k, e]) => k === `${cal}/${e.id}`).map(([, e]) => e).filter((e) => {
      if (p.syncToken) return Number(e.etag.slice(1, -1)) > Number(p.syncToken.slice(1)) && !(p.singleEvents === 'true' && e.recurrence);
      if (p.iCalUID) return e.iCalUID === p.iCalUID;
      if (e.status === 'cancelled' || (p.singleEvents === 'true' && e.recurrence)) return false;
      if (p.privateExtendedProperty && e.extendedProperties?.private?.ingesture !== '1') return false;
      return (!p.timeMax || at(e.start) < Date.parse(p.timeMax)) && (!p.timeMin || at(e.end) > Date.parse(p.timeMin));
    });
    // Two to a page, so that a reader who forgets the next page is found out.
    const from = Number(p.pageToken ?? 0);
    const more = from + 2 < items.length;
    return answer(200, { items: items.slice(from, from + 2), ...(more ? { nextPageToken: String(from + 2) } : { nextSyncToken: `s${version}` }) });
  }

  function taskList({ url, method, body }) {
    if (url.pathname === '/tasks/v1/users/@me/lists') return answer(200, { items: [{ id: 'other', title: 'Shopping' }, ...(tasks.length ? [{ id: 'goals', title: 'Goals' }] : [])] });
    const id = url.pathname.match(/^\/tasks\/v1\/lists\/goals\/tasks(?:\/([^/]+))?$/)?.[1];
    if (method === 'GET') return answer(200, { items: [...goals.values()] });
    if (!goals.has(id)) return answer(404, {});
    goals.set(id, { ...goals.get(id), ...body });
    return answer(200, goals.get(id));
  }

  // GitHub's GraphQL: reads files at the head of main, and commits several at once on that head only.
  function github({ headers, body: { query, variables } }) {
    if (headers.authorization !== 'Bearer fake-github-token') return answer(401, {});
    if (!query.startsWith('mutation')) {
      const found = Object.entries(variables).filter(([k]) => /^f\d+$/.test(k)).map(([k, path]) => {
        const text = files.get(path.replace(/^main:/, ''));
        return [k, text === undefined ? null : { text, isTruncated: unread(path.slice(-13, -3)) }];
      });
      return answer(200, { data: { repository: { ref: { target: { oid: `head${head}` } }, ...Object.fromEntries(found) } } });
    }
    const { input } = variables;
    if (meanwhile(files, commits.length + 1)) head += 1;
    if (input.expectedHeadOid !== `head${head}`) return answer(200, { data: { createCommitOnBranch: null }, errors: [{ type: 'STALE_DATA' }] });
    for (const { path, contents } of input.fileChanges.additions ?? []) files.set(path, new TextDecoder().decode(Uint8Array.from(atob(contents), (c) => c.charCodeAt(0))));
    for (const { path } of input.fileChanges.deletions ?? []) files.delete(path);
    commits.push(input);
    head += 1;
    return answer(200, { data: { createCommitOnBranch: { commit: { oid: `head${head}` } } } });
  }

  function calendar({ url, method, headers, body }) {
    if (url.pathname === '/calendar/v3/users/me/calendarList') return answer(200, { items: calendars });
    const m = url.pathname.match(/^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/);
    const cal = decodeURIComponent(m[1]);
    const key = `${cal}/${decodeURIComponent(m[2] ?? body?.id ?? '')}`;
    const old = google.get(key);
    if (method === 'POST') {
      if (old) return answer(409, {});
      google.set(key, stamp({ status: 'confirmed', ...body }));
      return answer(200, google.get(key));
    }
    if (method === 'GET' && !m[2]) return list(cal, url.searchParams);
    if (!old) return answer(404, {});
    if (method === 'GET') return answer(200, old);
    if (headers['if-match'] && headers['if-match'] !== old.etag) return answer(412, {});
    if (method === 'DELETE') {
      if (old.status === 'cancelled') return answer(410, {});
      google.set(key, stamp({ ...old, status: 'cancelled' }));
      return answer(204);
    }
    const next = merge(old, body);
    if (next.start?.date && next.start?.dateTime) return answer(400, {}); // Google refuses both
    google.set(key, stamp(next));
    return answer(200, google.get(key));
  }

  function table({ url, method, headers, body }) {
    if (headers.apikey !== 'sb_secret_fake') return answer(401, {});
    const id = url.searchParams.get('id')?.replace(/^eq\./, '');
    if (method === 'POST') {
      if (rows.has(body.id)) return answer(409, { code: '23505' });
      rows.set(body.id, { before: null, after: null, state: 'started', undone_by: null, at: new Date(clock()).toISOString(), ...body });
      return answer(201, {});
    }
    // Only when every filter holds, in one go, as the real table does it: `state=eq.done`, `after->claim->>owner=is.null`.
    const filters = [...url.searchParams].filter(([k]) => !['select', 'order', 'limit'].includes(k));
    const get = (path, row) => path.split(/->>?/).reduce((o, k) => o?.[k], row) ?? null;
    const isIn = (row) => filters.every(([path, want]) => {
      const is = get(path, row);
      if (want === 'is.null') return is === null;
      if (is !== null && want.startsWith('in.(')) return want.slice(4, -1).split(',').includes(String(is));
      return is !== null && (want.startsWith('lt.') ? String(is) < want.slice(3) : `eq.${is}` === want);
    });
    const order = url.searchParams.get('order')?.replace(/\.asc$/, '');
    if (method === 'GET') return answer(200, [...rows.values()].filter(isIn).sort((a, b) => (order ? String(get(order, a)).localeCompare(String(get(order, b))) : 0)).slice(0, Number(url.searchParams.get('limit') ?? 1000)));
    const row = rows.get(id);
    const changed = row && isIn(row) ? [{ ...row, ...body }] : [];
    if (changed.length) rows.set(id, JSON.parse(JSON.stringify(changed[0])));
    return headers.prefer?.includes('representation') ? answer(200, changed) : answer(204);
  }

  return {
    fetchFn, calls, rows, google, goals, commits,
    day: (d) => files.get(dayPath(d)),
    putDay: (d, text) => { files.set(dayPath(d), text); head += 1; },
    writes: () => calls.filter((c) => c.to === 'www' && c.method !== 'GET'),
    event: (id, cal = SCHEDULE) => google.get(`${cal}/${id}`),
  };
}
