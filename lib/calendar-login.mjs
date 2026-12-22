// His login for the calendar service: signed in once with email and password, then kept on this
// phone and renewed by itself. The password is never kept.
//
// Supabase Auth, checked 2026-12-22: https://supabase.com/docs/guides/auth/sessions
//   POST /auth/v1/token?grant_type=password | refresh_token, POST /auth/v1/logout?scope=local
//   A login is good for about an hour; the key that renews it works once and gives a new one.

export const PROJECT = 'https://zsyiccfbawwxebnysvzt.supabase.co';
// Made to be public: it says which project, and gives no access by itself.
const PUBLISHABLE_KEY = 'sb_publishable_K5KavkCHbvb91O9L4oQmOw_fYXWvB44';
const KEY = 'ingesture.calendar';
const EARLY_MS = 60000;
const WAIT_MS = 20000;

export function createLogin({ fetchFn = (...a) => fetch(...a), storage, now = () => Date.now() }) {
  let renewing = null;

  const read = () => { try { return JSON.parse(storage.getItem(KEY)); } catch { return null; } };
  const drop = () => { try { storage.removeItem(KEY); } catch { /* nothing was kept */ } };
  // The end is counted from when it came, on this phone's clock: the server's may differ.
  const keep = (d, email) => storage.setItem(KEY, JSON.stringify({
    access: d.access_token, refresh: d.refresh_token, email: d.user?.email ?? email, got: now(), until: now() + d.expires_in * 1000,
  }));
  const fresh = (s) => now() >= s.got && s.until - now() > EARLY_MS;

  const auth = (path, body, headers = {}) => fetchFn(`${PROJECT}/auth/v1/${path}`, {
    method: 'POST',
    headers: { apikey: PUBLISHABLE_KEY, 'Content-Type': 'application/json', ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(WAIT_MS),
  });

  async function renew(old) {
    let res;
    let data;
    try {
      res = await auth('token?grant_type=refresh_token', { refresh_token: old.refresh });
      data = await res.json();
    } catch { return { ok: false, kind: 'network' }; }
    const s = read();
    if (!s) return { ok: false, kind: 'signedOut' }; // he signed out meanwhile
    // Another tab renewed it first, or he signed in again: that login is the one that works.
    if (s.refresh !== old.refresh) return { ok: true, token: s.access };
    if (res.ok) {
      try { keep(data, old.email); } catch { /* the phone is full; it is good for now */ }
      return { ok: true, token: data.access_token };
    }
    if (res.status === 429 || res.status >= 500) return { ok: false, kind: 'network' }; // worth trying later
    drop();
    return { ok: false, kind: 'signedOut' };
  }

  return {
    async signIn(email, password) {
      try {
        const res = await auth('token?grant_type=password', { email: email.trim(), password });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, kind: data.error_code === 'invalid_credentials' ? 'wrong' : 'other' };
        try { keep(data, email.trim()); } catch { return { ok: false, kind: 'other' }; }
        return { ok: true };
      } catch { return { ok: false, kind: 'network' }; }
    },

    async signOut() {
      const s = read();
      drop();
      // Ends it at Supabase too; without a connection the phone has at least forgotten it.
      if (s) await auth('logout?scope=local', null, { Authorization: `Bearer ${s.access}` }).catch(() => {});
    },

    /** `{ ok, token }`, or why there is none. `not`: a token the service has just refused. */
    async token({ not } = {}) {
      const s = read();
      if (!s) return { ok: false, kind: 'signedOut' };
      if (fresh(s) && s.access !== not) return { ok: true, token: s.access };
      renewing ??= renew(s).finally(() => { renewing = null; });
      return renewing;
    },

    /** The email he is signed in with, or null. */
    who: () => read()?.email ?? null,
  };
}
