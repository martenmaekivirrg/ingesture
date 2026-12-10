import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGoal, planUri, sortGoals, goalRequest } from '../lib/goals.mjs';

const NOTE = `---
type: goal
status: active
deadline: 2027-03-21
priority: high
google_task_id: abc
---

## Why
- [ ] this is under Why, not a milestone

## Milestones
- [x] Take a mock %% source: [[.raw/x]] %%
- [ ] Get the reading feedback · due 2026-12-13 %% source: [[.raw/y]] %%

## Notes
- [ ] not a milestone either
`;

test('parseGoal reads status, deadline, priority and the milestones only', () => {
  assert.deepEqual(parseGoal('Cambridge test', NOTE), {
    name: 'Cambridge test',
    status: 'active',
    deadline: '2027-03-21',
    priority: 'high',
    milestones: [
      { done: true, text: 'Take a mock' },
      { done: false, text: 'Get the reading feedback · due 2026-12-13' },
    ],
    plan: null,
  });
});

const PLAN_FILE = 'school/Ülikoolivalik TalTech või välismaa, ja milline eriala';
const PLAN_HEADING = 'Kahe nädala testiplaan (10.–23. detsember)';
const withPlan = (value) => parseGoal('G', `---
type: goal
plan: ${value}
---
`).plan;

test('parseGoal reads plan as a file and a heading, with or without quotes and brackets', () => {
  const want = { file: PLAN_FILE, heading: PLAN_HEADING };
  assert.deepEqual(withPlan(`"[[${PLAN_FILE}#${PLAN_HEADING}]]"`), want);
  assert.deepEqual(withPlan(`[[${PLAN_FILE}#${PLAN_HEADING}]]`), want);
  assert.deepEqual(withPlan(`${PLAN_FILE}#${PLAN_HEADING}`), want);
  assert.deepEqual(withPlan(`"[[${PLAN_FILE}#${PLAN_HEADING}|my plan]]"`), want);
});

test('parseGoal plan: no heading, .md suffix, empty and missing', () => {
  assert.deepEqual(withPlan('"[[school/Note]]"'), { file: 'school/Note', heading: null });
  assert.deepEqual(withPlan('"[[school/Note#]]"'), { file: 'school/Note', heading: null });
  assert.deepEqual(withPlan('"[[school/Note.md#H]]"'), { file: 'school/Note', heading: 'H' });
  assert.equal(withPlan(''), null);
  assert.equal(withPlan('""'), null);
  assert.equal(withPlan('"[[]]"'), null);
  assert.equal(parseGoal('G', 'no front matter').plan, null);
});

test('planUri opens the note in the m6nsa vault, without the heading', () => {
  assert.equal(
    planUri({ file: PLAN_FILE, heading: PLAN_HEADING }),
    'obsidian://open?vault=m6nsa&file=school%2F%C3%9Clikoolivalik%20TalTech%20v%C3%B5i%20v%C3%A4lismaa%2C%20ja%20milline%20eriala',
  );
  assert.equal(planUri({ file: 'a/b', heading: null }, 'my vault'), 'obsidian://open?vault=my%20vault&file=a%2Fb');
});

test('parseGoal works with Windows line endings', () => {
  const g = parseGoal('Cambridge test', NOTE.replace(/\n/g, '\r\n'));
  assert.equal(g.deadline, '2027-03-21');
  assert.equal(g.milestones.length, 2);
  assert.equal(g.milestones[0].text, 'Take a mock');
});

test('parseGoal copes with an empty deadline, no milestones and no front matter', () => {
  const g = parseGoal('Diet', '---\ntype: goal\nstatus: active\ndeadline:\npriority: 3.5\n---\n## Why\n- x\n');
  assert.equal(g.deadline, null);
  assert.equal(g.priority, '3.5');
  assert.deepEqual(g.milestones, []);
  const bare = parseGoal('Bare', 'just text');
  assert.equal(bare.status, 'active');
  assert.equal(bare.priority, '');
  assert.equal(bare.deadline, null);
});

test('sortGoals: priority, then soonest deadline (none last), then name; done apart', () => {
  const g = (name, priority, deadline = null, status = 'active') => ({ name, priority, deadline, status, milestones: [] });
  const { active, done } = sortGoals([
    g('low one', 'low'),
    g('normal b', 'normal'),
    g('normal a', 'normal'),
    g('three soon', '3', '2026-12-13'),
    g('high late', 'high', '2027-03-21'),
    g('five soon', '5', '2027-01-01'),
    g('finished', '5', '2026-01-01', 'done'),
  ]);
  assert.deepEqual(active.map((x) => x.name), ['five soon', 'high late', 'three soon', 'normal a', 'normal b', 'low one']);
  assert.deepEqual(done.map((x) => x.name), ['finished']);
});

test('goalRequest is one clean line', () => {
  assert.equal(
    goalRequest({ name: ' Run a\n "marathon" ', deadline: '2027-05-01', priority: '4.5' }),
    "add a goal: Run a 'marathon'; deadline 2027-05-01; priority 4.5 of 5",
  );
  assert.equal(goalRequest({ name: 'Swim', deadline: '', priority: '3' }), 'add a goal: Swim; deadline none; priority 3 of 5');
});
