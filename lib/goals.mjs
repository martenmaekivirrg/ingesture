// Goal notes (goals/*.md) for the Goals page, and the request that asks for a new one.
// The app only reads these notes: the schedule routine is the one that writes them. Pure functions.

const FRONT_RE = /^---\n([\s\S]*?)\n---/;
const MILESTONE_RE = /^\s*- \[( |x|X|-)\] (.*)$/;
const PRIORITY_WORDS = { high: 5, normal: 3, low: 1 };

/** `{ name, status, deadline, priority, milestones: [{ done, text }] }` from a goal note's text. */
export function parseGoal(name, text) {
  const clean = String(text ?? '').replace(/\r\n/g, '\n');
  const front = clean.match(FRONT_RE)?.[1] ?? '';
  const field = (key) => front.match(new RegExp(`^${key}:[ \\t]*(.*)$`, 'm'))?.[1].trim() ?? '';
  const deadline = field('deadline');

  const milestones = [];
  let inSection = false;
  for (const line of clean.split('\n')) {
    if (/^##\s/.test(line)) { inSection = /^##\s+milestones\s*$/i.test(line); continue; }
    if (!inSection) continue;
    const m = line.match(MILESTONE_RE);
    if (!m) continue;
    const label = m[2].replace(/%%.*?%%/g, '').trim();
    if (label) milestones.push({ done: m[1].toLowerCase() === 'x', text: label });
  }

  return {
    name,
    status: field('status') === 'done' ? 'done' : 'active',
    deadline: /^\d{4}-\d{2}-\d{2}$/.test(deadline) ? deadline : null,
    priority: field('priority'),
    milestones,
  };
}

// Priorities are words today (high, normal, low) and become numbers 1 to 5; both sort together.
function rank(priority) {
  const n = Number.parseFloat(priority);
  if (Number.isFinite(n)) return n;
  return PRIORITY_WORDS[priority] ?? 3;
}

function compare(a, b) {
  return rank(b.priority) - rank(a.priority)
    || (a.deadline ?? '9999-99-99').localeCompare(b.deadline ?? '9999-99-99')
    || a.name.localeCompare(b.name);
}

/** `{ active, done }`, each most important first. */
export function sortGoals(goals) {
  return {
    active: goals.filter((g) => g.status !== 'done').sort(compare),
    done: goals.filter((g) => g.status === 'done').sort(compare),
  };
}

/** The schedule request for a new goal: one line the routine can read. */
export function goalRequest({ name, deadline, priority }) {
  const clean = String(name ?? '').replace(/"/g, "'").replace(/\s+/g, ' ').trim();
  return `add a goal: ${clean}; deadline ${deadline || 'none'}; priority ${priority} of 5`;
}
