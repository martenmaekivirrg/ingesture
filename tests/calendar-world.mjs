// A pretend Google Calendar, a pretend table and real signed logins, shared by the calendar tests.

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
 */
export function world({ events = {}, loseReply = () => false, fail = () => null } = {}) {
  const google = new Map(Object.entries(events).map(([k, e]) => [k, { status: 'confirmed', etag: '"1"', ...e }]));
  const rows = new Map();
  const calls = [];
  let version = 1;
  const stamp = (e) => ({ ...e, start: asGoogle(e.start), end: asGoogle(e.end), etag: `"${++version}"` });

  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const body = typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : init.body;
    const call = { url: u, method, headers, body, to: u.hostname.split('.')[0] };
    calls.push(call);
    const status = fail(call);
    if (status) return answer(status, { error: { message: 'upstream words fake-client-secret' } });
    const res = u.hostname === 'oauth2.googleapis.com' ? answer(200, { access_token: `access-${calls.length}`, expires_in: 3599 })
      : u.hostname === 'www.googleapis.com' ? calendar(call)
        : u.hostname === 'project.example.test' ? table(call) : null;
    if (!res) throw new Error(`unexpected fetch ${method} ${url}`);
    if (loseReply(call)) throw new TypeError('network');
    return res;
  };

  function calendar({ url, method, headers, body }) {
    const m = url.pathname.match(/^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/);
    const cal = decodeURIComponent(m[1]);
    const key = `${cal}/${decodeURIComponent(m[2] ?? body?.id ?? '')}`;
    const old = google.get(key);
    if (method === 'POST') {
      if (old) return answer(409, {});
      google.set(key, stamp({ status: 'confirmed', ...body }));
      return answer(200, google.get(key));
    }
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
    if (method === 'GET') return answer(200, rows.has(id) ? [rows.get(id)] : []);
    if (method === 'POST') {
      if (rows.has(body.id)) return answer(409, { code: '23505' });
      rows.set(body.id, { before: null, after: null, state: 'started', undone_by: null, ...body });
      return answer(201, {});
    }
    rows.set(id, { ...rows.get(id), ...body });
    return answer(204);
  }

  return {
    fetchFn, calls, rows, google,
    writes: () => calls.filter((c) => c.to === 'www' && c.method !== 'GET'),
    event: (id, cal = SCHEDULE) => google.get(`${cal}/${id}`),
  };
}
