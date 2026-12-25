import { test } from 'node:test';
import assert from 'node:assert/strict';
import { beganOf, nextStart, stillGoing, toEnd } from '../lib/done.mjs';

/** 'Dinner 19:30–20:00 done@20:25'; an event of his own ends in '!'. */
const day = (...list) => list.map((line, i) => {
  const [, title, start, end, mark = 'open', , ended] = /^(\S+) (\d\d:\d\d)–(\d\d:\d\d)(?: (\w+)(@(\d\d:\d\d))?)?/.exec(line);
  return { id: `e${i}`, title, start, end, mark, state: mark, kind: line.endsWith('!') ? 'event' : '', item: line.endsWith('!') ? null : { id: `e${i}`, ended } };
});
const names = (list, now) => toEnd(day(...list), now)?.title ?? null;

test('the button names the earliest block that has begun and has no Done', () => {
  const list = ['Gym 16:00–17:30', 'Dinner 19:30–20:00', 'Math 20:15–21:15'];
  assert.equal(names(list, '15:59'), null);
  assert.equal(names(list, '16:30'), 'Gym');
  assert.equal(names(list, '19:00'), 'Gym'); // over, and the one after it is not
  assert.equal(names(list, '19:59'), 'Gym');
  assert.equal(names(list, '20:00'), 'Dinner'); // now the end of the block after it has passed too
  assert.equal(names(list, '20:25'), 'Dinner');
  assert.equal(names(list, '21:15'), 'Math');
  assert.equal(names(list, '23:30'), 'Math');
  assert.equal(names([], '12:00'), null);
  assert.equal(names(['Dinner 19:30–20:00', 'Reading 21:00–21:30 done'], '19:50'), 'Dinner'); // ticked early, at 14:00
});

test('after a Done it goes to the next one that has begun; never to an event, a skip or what came before a Done', () => {
  assert.equal(names(['Gym 16:00–17:30 done@17:20', 'Dinner 19:30–20:00'], '18:00'), null);
  assert.equal(names(['Gym 16:00–17:30 done@17:20', 'Dinner 19:30–20:00'], '19:40'), 'Dinner');
  assert.equal(names(['Film 18:00–20:00!', 'Gym 16:00–17:30 skipped'], '18:30'), null);
  assert.equal(names(['Gym 16:00–17:30', 'Dinner 17:30–18:00 done@17:50', 'Math 18:30–19:30'], '17:55'), null);
});

test('two Dones in a row tell when he got to the second', () => {
  const began = (...list) => { const entries = day(...list); return beganOf(entries, entries.find((e) => e.title === 'Dinner')); };
  assert.equal(began('Gym 18:00–19:00 done@19:10', 'Dinner 19:30–20:00'), '19:10');
  assert.equal(began('Gym 18:00–19:00 done@19:35', 'Dinner 19:30–20:00'), '19:35');
  assert.equal(began('Gym 18:00–19:00 done@18:50', 'Dinner 19:30–20:00'), null); // 40 minutes free
  assert.equal(began('Gym 18:00–19:00 done@19:00', 'Reading 19:00–19:30', 'Dinner 19:30–20:00'), null);
  assert.equal(began('Gym 18:00–19:00 done@19:00', 'Lesson 19:00–19:25!', 'Dinner 19:30–20:00'), null);
  assert.equal(began('Lesson 17:00–19:25!', 'Gym 18:00–19:00 done@19:00', 'Dinner 19:30–20:00'), null);
  assert.equal(began('Gym 18:00–19:00 done', 'Dinner 19:30–20:00'), null); // only a tick: it has no time
  assert.equal(began('Dinner 19:30–20:00'), null);
});

test('the next block may start at the next five minutes', () => {
  assert.deepEqual(['20:25', '20:26', '19:58', '23:58'].map(nextStart), ['20:25', '20:30', '20:00', '00:00']);
});

const at = (time) => Date.parse(`2026-12-23T${time}:00+02:00`);
const ticked = (time, more) => ({ sets: { Squat: [{ done: true, at: at(time) }, { done: false }] }, finished: false, ...more });
const going = (start, end, tick, now, more) => stillGoing({ entry: { day: '2026-12-23', start, end }, draft: ticked(tick, more), now: at(now), today: '2026-12-23' });

test('a workout with a set ticked lately goes on for 30 minutes at a time', () => {
  assert.equal(going('17:45', '19:15', '19:00', '19:14'), null); // its end has not passed
  assert.equal(going('17:45', '19:15', '19:00', '19:15'), '19:45');
  assert.equal(going('17:45', '19:15', '19:45', '20:20'), '20:45'); // again and again, until it is past now
  assert.equal(going('17:45', '19:15', '19:00', '19:45'), '20:15'); // 45 minutes ago still counts
  assert.equal(going('17:45', '19:15', '19:00', '19:46'), null);
});

test('at most three hours after the start, and never past midnight', () => {
  assert.equal(going('17:45', '20:15', '20:30', '20:40'), '20:45');
  assert.equal(going('17:45', '20:45', '20:40', '20:50'), null);
  assert.equal(going('22:00', '23:30', '23:30', '23:40'), '23:55');
  assert.equal(going('22:00', '23:55', '23:50', '23:58'), null);
});

test('not for a finished one, one he took back, another day or one with no tick', () => {
  assert.equal(going('17:45', '19:15', '19:00', '19:20', { finished: true }), null);
  assert.equal(going('17:45', '19:15', '19:00', '19:20', { undone: true }), null);
  const entry = { day: '2026-12-22', start: '17:45', end: '19:15' };
  assert.equal(stillGoing({ entry, draft: ticked('19:00'), now: at('19:20'), today: '2026-12-23' }), null);
  assert.equal(stillGoing({ entry: { ...entry, day: '2026-12-23' }, draft: null, now: at('19:20'), today: '2026-12-23' }), null);
});
