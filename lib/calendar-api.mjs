// The app's way to Google Calendar: the calendar service, asked with his login. The service does
// each action once however often it is sent, so an action without an answer is sent again as it was.

import { PROJECT } from './calendar-login.mjs';

const SERVICE = `${PROJECT}/functions/v1/ingesture-calendar`;
const WAIT_MS = 20000;

export const newId = () => crypto.randomUUID();

// The phone knows that it has no connection. The other way round it can be wrong: then nobody knows.
const isOffline = () => globalThis.navigator?.onLine === false;

/**
 * Every call gives the service's answer, `{ ok: true, event, … }` or `{ ok: false, kind, … }`. Two kinds
 * are the app's own: 'signedOut', and 'network' when no answer came (it may still have been done). With
 * `unsent: true` the service has certainly not seen it.
 */
export function createCalendar({ fetchFn = (...a) => fetch(...a), login }) {
  async function ask(path, action, not) {
    const held = await login.token(not ? { not } : undefined);
    if (!held.ok) return { ...held, unsent: true };
    const wasOffline = isOffline();
    let res;
    try {
      res = await fetchFn(`${SERVICE}/${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${held.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(action),
        signal: AbortSignal.timeout(WAIT_MS),
      });
    } catch { return { ok: false, kind: 'network', ...(wasOffline && isOffline() ? { unsent: true } : {}) }; }
    if (res.status === 401) return not ? { ok: false, kind: 'signedOut', unsent: true } : ask(path, action, held.token);
    const answer = await res.json().catch(() => null);
    return typeof answer?.ok === 'boolean' ? answer : { ok: false, kind: 'service' };
  }
  return {
    change: (action) => ask('change', action),
    undo: (action) => ask('undo', action),
    /** `{ from, to, sync }`: his calendars for these days; with the last `sync`, only what changed. */
    read: (range) => ask('read', range),
    tasks: () => ask('tasks', {}),
    task: (task) => ask('task', task),
  };
}
