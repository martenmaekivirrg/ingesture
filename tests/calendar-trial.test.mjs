import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runTrial, trialText } from '../lib/calendar-trial.mjs';

// The service, as the app sees it: one event, a version that goes up, answers kept by number.
function service({ fail = () => null, ms = () => 500 } = {}) {
  let time = 0;
  let event = null;
  let version = 0;
  const done = new Map();
  const calls = [];
  const act = (path) => async (a) => {
    calls.push({ path, ...a });
    const n = calls.length;
    time += ms(n);
    const bad = fail(calls.at(-1), n);
    if (bad === 'lost') { apply(path, a); return { ok: false, kind: 'network' }; }
    if (bad) return { ok: false, kind: bad };
    return apply(path, a);
  };
  function apply(path, a) {
    if (done.has(a.id)) return { ok: true, event, again: true };
    const before = event;
    if (path === 'undo') event = done.get(a.of);
    else if (a.kind === 'create') event = { id: 'test', title: a.title, start: a.start, end: a.end, gone: false };
    else if (a.etag !== event.etag) return { ok: false, kind: 'changed', event };
    else if (a.kind === 'move') event = { ...event, start: a.start, end: a.end };
    else event = { id: 'test', gone: true };
    event = { ...event, etag: `"${++version}"` };
    done.set(a.id, before);
    return { ok: true, event, took: 200 };
  }
  return { calls, calendar: { change: act('change'), undo: act('undo') }, clock: () => time, event: () => event };
}
const run = (s, more) => runTrial({ calendar: s.calendar, clock: s.clock, now: new Date('2026-12-23T10:00:00Z'), ...more });

test('20 moves and 20 undos are timed, on a test event 30 days ahead at night, and nothing is left', async () => {
  const s = service();
  const r = await run(s);
  assert.equal(r.times.length, 40);
  assert.deepEqual({ same: r.same, restored: r.restored, left: r.left, stopped: r.stopped }, { same: true, restored: true, left: false, stopped: null });
  assert.equal(s.event().gone, true);
  assert.deepEqual([s.calls[0].calendar, s.calls[0].start, s.calls[0].by], ['schedule', '2027-01-22T03:00', 'him']);
  assert.ok(s.calls.filter((c) => c.kind).every((c) => c.calendar === 'schedule' && (c.kind === 'create' || c.event === 'test')));
  assert.equal(new Set(s.calls.map((c) => c.id)).size, s.calls.length);
});

test('it tells how far it is', async () => {
  const seen = [];
  await run(service(), { rounds: 3, onStep: (n, of) => seen.push(`${n}/${of}`) });
  assert.deepEqual(seen, ['1/3', '2/3', '3/3']);
});

test('it stops at the first change that fails, and still removes the event', async () => {
  const s = service({ fail: (_, n) => (n === 6 ? 'google' : null) });
  const r = await run(s);
  assert.equal(r.stopped, 'google');
  assert.equal(r.times.length, 4);
  assert.equal(r.left, false);
  assert.equal(s.event().gone, true);
});

test('when the answer to the first call was lost, the event it made is still removed', async () => {
  const s = service({ fail: (_, n) => (n === 1 ? 'lost' : null) });
  const r = await run(s);
  assert.equal(r.stopped, 'network');
  assert.equal(r.left, false);
  assert.equal(s.event().gone, true);
});

test('when the connection is gone for good, it says that the event may be left', async () => {
  const s = service({ fail: (_, n) => (n >= 4 ? 'network' : null) });
  const r = await run(s);
  assert.equal(r.left, true);
  assert.match(trialText(r), /delete.*“Ingesture test”.*22 January.*03:00/i);
});

test('when it was never made, there is nothing to delete', async () => {
  const r = await run(service({ fail: () => 'signedOut' }));
  assert.deepEqual([r.stopped, r.left, r.times.length], ['signedOut', false, 0]);
  assert.doesNotMatch(trialText(r), /delete/i);
});

test('an undo that gives back something else is reported', async () => {
  const s = service();
  const undo = s.calendar.undo;
  s.calendar.undo = async (a) => { const r = await undo(a); return { ...r, event: { ...r.event, title: 'Other' } }; };
  const r = await run(s, { rounds: 2 });
  assert.equal(r.same, false);
  assert.match(trialText(r), /not.*exactly/i);
});

test('the numbers: the middle one, three of four, the slowest', () => {
  const times = [400, 800, 1200, 2600].map((ms) => ({ ms, took: ms / 2 }));
  const text = trialText({ first: 3000, times, same: true, restored: true, left: false, stopped: null, day: '2027-01-22' });
  assert.match(text, /half within 0\.8 s/);
  assert.match(text, /3 of 4 within 1\.2 s/);
  assert.match(text, /slowest 2\.6 s/);
  assert.match(text, /first call 3\.0 s/i);
  assert.match(text, /inside the service.*0\.4 s/i);
});
