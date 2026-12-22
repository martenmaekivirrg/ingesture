import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isoWeek, weekDays, weekPlanPath, parseWeekPlan, daySource, weekRange } from '../lib/week.mjs';

const PLAN = readFileSync(new URL('../fixtures/schedule/2026-W50-plan.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('isoWeek: Monday first, week 1 holds the first Thursday', () => {
  assert.equal(isoWeek('2026-12-07'), '2026-W50');
  assert.equal(isoWeek('2026-12-13'), '2026-W50');
  assert.equal(isoWeek('2026-12-06'), '2026-W49');
  assert.equal(isoWeek('2027-01-01'), '2026-W53');
  assert.equal(isoWeek('2027-01-04'), '2027-W01');
});

test('weekDays gives Monday to Sunday, across a year end too', () => {
  assert.deepEqual(weekDays('2026-W50'), ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']);
  const w53 = weekDays('2026-W53');
  assert.equal(w53[0], '2026-12-28');
  assert.equal(w53[6], '2027-01-03');
  assert.equal(weekDays('2027-W01')[0], '2027-01-04');
});

test('weekPlanPath', () => {
  assert.equal(weekPlanPath('2026-W50'), 'schedule/weeks/2026-W50-plan.md');
});

test('parseWeekPlan reads the fixture', () => {
  const p = parseWeekPlan(PLAN);
  assert.equal(p.week, '2026-W50');
  assert.equal(p.revision, 1);
  assert.equal(p.focus, 'Cambridge reading feedback and the CS50 + linear algebra lectures are due 13.12.\nGym 5×: Legs, Chest and triceps, Back, Shoulders and biceps, Legs.');
  assert.deepEqual(Object.keys(p.days), ['2026-12-07', '2026-12-08', '2026-12-12', '2026-12-13']);
  const mon = p.days['2026-12-07'];
  assert.equal(mon.length, 3);
  assert.deepEqual(mon[0], { start: '07:15', end: '07:35', text: '07:15–07:35 Breakfast', routine: 'meal-prep' });
  assert.equal(mon[2].goal, 'Try CS50 and linear algebra');
  assert.deepEqual(p.days['2026-12-08'][0], { start: '18:00', end: '19:00', text: '18:00–19:00 Train to Tallinn and back' });
});

test('parseWeekPlan: CRLF parses the same', () => {
  assert.deepEqual(parseWeekPlan(PLAN.replace(/\n/g, '\r\n')), parseWeekPlan(PLAN));
});

test('parseWeekPlan ignores boxed lines, lines without times and notes', () => {
  const p = parseWeekPlan('---\nweek: 2026-W50\n---\n## Mon 2026-12-07\n- [ ] 10:00–11:00 X %%id:e1%%\n- no time here\n- 12:00–13:00 Lunch\n\n## Notes\n- 14:00–15:00 not a block\n');
  assert.deepEqual(p.days, { '2026-12-07': [{ start: '12:00', end: '13:00', text: '12:00–13:00 Lunch' }] });
  assert.equal(p.focus, '');
});

test('daySource: the day file whenever there is one, else the plan', () => {
  const today = '2026-12-09';
  assert.equal(daySource({ day: '2026-12-10', today, hasFile: true, hasPlan: true }), 'file');
  assert.equal(daySource({ day: '2026-12-10', today, hasFile: false, hasPlan: true }), 'plan');
  assert.equal(daySource({ day: today, today, hasFile: true, hasPlan: true }), 'file');
  assert.equal(daySource({ day: '2026-12-07', today, hasFile: false, hasPlan: true }), 'plan');
  assert.equal(daySource({ day: '2026-12-07', today, hasFile: false, hasPlan: false }), 'none');
});

test('parseWeekPlan keeps the gym split', () => {
  const p = parseWeekPlan(PLAN);
  assert.equal(p.days['2026-12-07'][1].split, 'Legs');
  assert.equal(p.days['2026-12-07'][0].split, undefined);
});

test('a week reads as its days, with both months when it has two', () => {
  assert.equal(weekRange('2026-W50'), '7–13 December');
  assert.equal(weekRange('2026-W49'), '30 November–6 December');
});
