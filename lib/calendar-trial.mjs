// The trial of the calendar service (stage 3): how long does a change take on this phone? One test
// event in the Schedule calendar is moved and put back again and again, then deleted. It carries no
// label, so the planner does not see it. This file goes when the trial is over.

import { newId } from './calendar-api.mjs';
import { tallinnIso } from './capture.mjs';

const TITLE = 'Ingesture test';
// After these nothing was changed; after any other failure the change may have been made.
const NOT_DONE = ['signedOut', 'refused', 'bad', 'login'];
const same = (a, b) => ['title', 'start', 'end', 'description'].every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));

export async function runTrial({ calendar, now, clock = () => performance.now(), rounds = 20, onStep = () => {} }) {
  const day = tallinnIso(new Date(now.getTime() + 30 * 86400000)).slice(0, 10);
  const result = { day, first: null, times: [], same: true, restored: null, left: false, stopped: null };
  let event = null; // as it is now, as far as we know
  let last = null;

  async function send(path, action) {
    last = { path, action: { id: newId(), ...action } };
    const began = clock();
    const r = await calendar[path](last.action);
    if (!r.ok) throw Object.assign(new Error(r.kind), { kind: r.kind });
    event = r.event;
    return { ms: clock() - began, took: r.took ?? 0, id: last.action.id };
  }
  const change = (kind, more) => send('change', { by: 'him', kind, calendar: 'schedule', ...(event ? { event: event.id, etag: event.etag } : {}), ...more });

  try {
    result.first = (await change('create', { title: TITLE, start: `${day}T03:00`, end: `${day}T03:15` })).ms;
    const made = event;
    for (let n = 1; n <= rounds; n += 1) {
      onStep(n, rounds);
      const moved = await change('move', { start: `${day}T04:00`, end: `${day}T04:15` });
      result.times.push({ ms: moved.ms, took: moved.took });
      const back = await send('undo', { of: moved.id });
      result.times.push({ ms: back.ms, took: back.took });
      result.same &&= same(event, made);
    }
    result.restored = false;
    const gone = await change('delete');
    await send('undo', { of: gone.id });
    result.restored = same(event, made);
  } catch (e) {
    if (!e.kind) throw e;
    result.stopped = e.kind;
    // Its answer did not come: the same number again tells how the event is now, and changes nothing twice.
    if (!NOT_DONE.includes(e.kind)) {
      const r = await calendar[last.path](last.action);
      if (r.ok) event = r.event;
      else if (!event) result.left = true;
    }
  }
  if (event && !event.gone) {
    const remove = (etag) => calendar.change({ id: newId(), by: 'him', kind: 'delete', calendar: 'schedule', event: event.id, etag });
    let r = await remove(event.etag);
    if (r.kind === 'changed' && !r.event.gone) r = await remove(r.event.etag);
    result.left = !r.ok && r.kind !== 'gone';
  }
  return result;
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
const within = (sorted, share) => seconds(sorted[Math.ceil(sorted.length * share) - 1]);

export function trialText({ day, first, times, same: exact, restored, left, stopped }) {
  const lines = [];
  if (stopped) lines.push(`Stopped after ${times.length} changes (${stopped}).`);
  if (times.length) {
    const all = times.map((t) => t.ms).sort((a, b) => a - b);
    const inside = times.map((t) => t.took).sort((a, b) => a - b);
    lines.push(`${all.length} changes: half within ${within(all, 0.5)}, 3 of 4 within ${within(all, 0.75)}, slowest ${seconds(all.at(-1))}.`);
    lines.push(`First call ${seconds(first)}. Inside the service, half within ${within(inside, 0.5)}.`);
    lines.push(exact ? 'Every undo gave the event back.' : 'An undo did not give the event back exactly.');
  }
  if (restored !== null) lines.push(restored ? 'The deleted event came back too.' : 'The deleted event did not come back.');
  if (left) {
    const date = new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
    lines.push(`Please delete the event “${TITLE}” yourself if it is there: ${date}, about 03:00, in the Schedule calendar.`);
  }
  return lines.join(' ');
}
