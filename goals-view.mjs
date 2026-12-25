// The Goals page: this week's steps, ticked here, and every goal of the vault, read only. What it
// shows is read by schedule-tab.mjs, which also keeps the ticks.

import { planUri, sortGoals } from './lib/goals.mjs';
import { splitItem } from './day-files.mjs';

/** `2026-12-13` → `13.12`; a date in another year than `today` keeps its year. */
function dueDate(day, today) {
  const [y, m, d] = day.split('-').map(Number);
  return y === Number(today.slice(0, 4)) ? `${d}.${m}` : `${d}.${m}.${y}`;
}

/**
 * @param {{ el: object, h: Function, onTick(item: object, state: string): void }} deps
 *   draw() takes the steps from today's file with their ticks, and the goal notes (null: not loaded yet).
 */
export function createGoalsView({ el, h, onTick }) {
  const openGoals = new Set(); // goals unfolded on screen, kept across redraws

  // This week's steps from today's file, ticked here, then every goal from the vault.
  function draw({ steps, ticks, goals, today }) {
    el.goals.replaceChildren();
    drawGoals(steps, ticks);
    el.goalsHeading.hidden = !el.goals.children.length;
    drawGoalList(goals, today);
  }

  // Every goal from the vault: read only here, the schedule routine is the one that changes them.
  function drawGoalList(goalNotes, today) {
    const { active, done } = sortGoals(goalNotes ?? []);
    el.allHeading.hidden = !active.length;
    el.allGoals.replaceChildren(...active.map((g) => goalCard(g, today)));
    el.goalsNone.hidden = goalNotes === null || goalNotes.length > 0;
    el.doneGoals.hidden = !done.length;
    el.doneGoals.querySelector('summary').textContent = `Finished (${done.length})`;
    el.doneList.replaceChildren(...done.map((g) => goalCard(g, today)));
  }

  function goalCard(goal, today) {
    const span = (className, text) => {
      const s = document.createElement('span');
      s.className = className;
      s.textContent = text;
      return s;
    };
    const details = document.createElement('details');
    details.className = 'goal';
    details.dataset.goal = goal.name;
    details.open = openGoals.has(goal.name);
    details.addEventListener('toggle', () => { if (details.open) openGoals.add(goal.name); else openGoals.delete(goal.name); });

    const summary = document.createElement('summary');
    const count = goal.milestones.length ? `${goal.milestones.filter((m) => m.done).length}/${goal.milestones.length}` : '';
    const meta = [goal.priority && `priority ${goal.priority}`, goal.deadline && `due ${dueDate(goal.deadline, today)}`].filter(Boolean).join(' · ');
    summary.append(span('goal-name', goal.name), span('goal-count', count), span('goal-meta', meta));

    const list = document.createElement('ul');
    list.className = 'milestones';
    for (const m of goal.milestones) {
      const li = document.createElement('li');
      li.dataset.done = String(m.done);
      li.textContent = m.text.replace(/\bdue (\d{4}-\d{2}-\d{2})\b/, (_, d) => `due ${dueDate(d, today)}`);
      list.append(li);
    }
    details.append(summary, list);
    if (goal.plan) {
      // A plain link: the plan note lives in Obsidian and the app never reads it, so a renamed note only breaks the link.
      const open = document.createElement('a');
      open.className = 'text-btn';
      open.href = planUri(goal.plan);
      open.textContent = 'Open plan →';
      details.append(open);
    }
    const item = document.createElement('li');
    item.append(details);
    return item;
  }

  // A goal with milestones due reads as one thing: its name, then the milestones under it.
  // A goal's own line (its title is the goal's name) needs no heading above it.
  function drawGoals(goals, ticks) {
    const groups = new Map();
    for (const item of goals) {
      const key = item.goal ?? `\u0000${item.id}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    for (const [name, list] of groups) {
      const headed = list.some((i) => splitItem(i).title.replace(/ · due .*$/, '') !== name);
      if (headed && !name.startsWith('\u0000')) {
        el.goals.append(h('li', 'goal-group', name));
      }
      for (const item of list) el.goals.append(goalRow(item, ticks[item.id]));
    }
  }

  // A goal's step is a task: a tap on its line ticks it.
  function goalRow(item, tick) {
    const state = tick?.state ?? item.state;
    const li = h('li', 'step');
    Object.assign(li.dataset, { id: item.id, state, unsaved: String(!!tick) });
    const label = h('label', 'tick');
    const box = h('input');
    box.type = 'checkbox';
    box.checked = state === 'done';
    box.addEventListener('change', () => onTick(item, box.checked ? 'done' : 'open'));
    label.append(box, h('span', 'title', splitItem(item).title));
    li.append(label);
    return li;
  }

  return { draw };
}
