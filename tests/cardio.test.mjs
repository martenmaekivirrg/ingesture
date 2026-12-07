import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  KINDS, kindOf, parseCardioNote, parseDuration, formatDuration, pace, cardioLine, parseCardioLine, logCardio, recentCardio,
} from '../lib/cardio.mjs';

const NOTE = readFileSync(new URL('../fixtures/routines/running-cardio/running-cardio.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('KINDS labels', () => {
  assert.deepEqual(KINDS, { easy: 'Easy run', tempo: 'Tempo run', long: 'Long run', bike: 'Bike' });
});

test('kindOf reads the block title', () => {
  assert.equal(kindOf('Stationary bike (40 min)'), 'bike');
  assert.equal(kindOf('Bike ride 30 km'), 'bike');
  assert.equal(kindOf('Tempo run 30 min'), 'tempo');
  assert.equal(kindOf('Long run 45–60 min'), 'long');
  assert.equal(kindOf('Easy run 6 km'), 'easy');
  assert.equal(kindOf('Run'), 'easy');
});

test('parseCardioNote: targets from the week table and the bike note', () => {
  const { targets, log } = parseCardioNote(NOTE);
  assert.equal(targets.tempo.pace, '5:40/km');
  assert.match(targets.tempo.text, /^Tempo run 30 min: warm-up/);
  assert.equal(targets.easy.pace, '6:45/km');
  assert.equal(targets.easy.text, 'Easy run 30 min (~6:45/km)');
  assert.equal(targets.long.text, 'Long run 45–60 min at easy pace');
  assert.equal(targets.long.pace, '6:45/km');
  assert.match(targets.bike.text, /^stationary bike at the gym, ~40 min/);
  assert.equal(targets.bike.pace, null);
  assert.deepEqual(log, []);
});

test('parseDuration and formatDuration', () => {
  assert.equal(parseDuration('30'), 1800);
  assert.equal(parseDuration('27.5'), 1650);
  assert.equal(parseDuration('27:40'), 1660);
  assert.equal(parseDuration('1:02:03'), 3723);
  assert.equal(parseDuration(''), null);
  assert.equal(parseDuration('abc'), null);
  assert.equal(parseDuration('27:70'), null);
  assert.equal(formatDuration(1660), '27:40');
  assert.equal(formatDuration(1800), '30:00');
  assert.equal(formatDuration(3723), '1:02:03');
});

test('pace: min/km for runs, km/h for the bike', () => {
  assert.equal(pace('tempo', 5.2, 1800), '5:46/km');
  assert.equal(pace('easy', 5, 1660), '5:32/km');
  assert.equal(pace('bike', 18, 2400), '27.0 km/h');
  assert.equal(pace('easy', null, 1800), '');
  assert.equal(pace('easy', 5, null), '');
});

test('cardioLine', () => {
  assert.equal(cardioLine({ date: '2026-12-07', kind: 'tempo', km: 5.2, sec: 1800, effort: 7 }), '- 2026-12-07: Tempo run 5.2 km · 30:00 · 5:46/km · effort 7');
  assert.equal(cardioLine({ date: '2026-12-07', kind: 'tempo', km: null, sec: 1800, effort: 7 }), '- 2026-12-07: Tempo run 30:00 · effort 7');
  assert.equal(cardioLine({ date: '2026-12-07', kind: 'bike', km: 18, sec: 2400, effort: null }), '- 2026-12-07: Bike 18 km · 40:00 · 27.0 km/h');
});

test('parseCardioLine reads logged and Strava lines', () => {
  const line = '- 2026-12-07: Tempo run 5.2 km · 30:00 · 5:46/km · effort 7';
  assert.deepEqual(parseCardioLine(line), {
    date: '2026-12-07', kind: 'tempo', label: 'Tempo run', sport: 'run', km: 5.2, sec: 1800, effort: 7, line,
  });
  const strava = parseCardioLine('2026-12-05: Run 5 km · 27:40 · 5:32/km');
  assert.equal(strava.sport, 'run');
  assert.equal(strava.label, 'Run');
  assert.equal(strava.kind, undefined);
  assert.equal(strava.km, 5);
  assert.equal(strava.sec, 1660);
  assert.equal(strava.effort, null);
  assert.equal(parseCardioLine('- 2026-12-02: Bike 18.4 km · 40:00 · 27.6 km/h').sport, 'bike');
  assert.equal(parseCardioLine('- 2026-12-07: Tempo run 30:00 · effort 7').km, null);
  assert.equal(parseCardioLine('just text'), null);
});

test('logCardio appends, replaces the same date and kind, keeps another kind', () => {
  const one = logCardio(NOTE, { date: '2026-12-07', kind: 'tempo', km: 5, sec: 1800, effort: 6 });
  assert.ok(one.endsWith('## Log\n- 2026-12-07: Tempo run 5 km · 30:00 · 6:00/km · effort 6\n'), JSON.stringify(one.slice(-90)));
  assert.ok(one.indexOf('## Changes') < one.indexOf('## Log'));
  const two = logCardio(one, { date: '2026-12-07', kind: 'tempo', km: 5.2, sec: 1800, effort: 7 });
  const three = logCardio(two, { date: '2026-12-07', kind: 'bike', km: 18, sec: 2400, effort: 7 });
  assert.deepEqual(parseCardioNote(three).log.map((e) => e.line), [
    '- 2026-12-07: Tempo run 5.2 km · 30:00 · 5:46/km · effort 7',
    '- 2026-12-07: Bike 18 km · 40:00 · 27.0 km/h · effort 7',
  ]);
});

test('recentCardio: newest first, Strava wins on the same date and sport', () => {
  const logged = [
    '- 2026-12-02: Bike 18 km · 40:00 · 27.0 km/h · effort 6',
    '- 2026-12-05: Tempo run 5.2 km · 30:00 · 5:46/km · effort 7',
    '- 2026-12-05: Bike 15 km · 30:00 · 30.0 km/h · effort 5',
  ].map(parseCardioLine);
  const list = recentCardio({ strava: ['2026-12-05: Run 5 km · 27:40 · 5:32/km'], logged });
  assert.deepEqual(list.map((e) => [e.date, e.label, e.source]), [
    ['2026-12-05', 'Run', 'strava'],
    ['2026-12-05', 'Bike', 'logged'],
    ['2026-12-02', 'Bike', 'logged'],
  ]);
  const many = Array.from({ length: 8 }, (_, i) => parseCardioLine(`- 2026-11-0${i + 1}: Easy run 30:00`));
  assert.equal(recentCardio({ strava: [], logged: many }).length, 5);
  assert.equal(recentCardio({ strava: [], logged: many })[0].date, '2026-11-08');
});
