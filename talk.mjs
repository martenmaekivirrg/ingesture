// Draws the one conversation (lib/talk.mjs): what he wrote, and what came of it under it.
// Every word goes in through textContent; the answers come as elements from ask-tab.mjs.

import { mergeTalk, whenOf } from './lib/talk.mjs';
import { todayTallinn } from './lib/schedule.mjs';

const SEEN_KEY = 'ingesture.repliesSeen';
const SEEN_KEPT = 60; // more than the conversation ever shows
const SAYS = {
  schedule: { unsent: 'Kept on this phone until you are online.', waiting: 'Sent to your planner. The day changes in a few minutes.', handled: 'Done.' },
  ask: { unsent: 'Kept on this phone until you are online.', waiting: 'Asked your notes. The answer comes in a few minutes.', late: 'No answer yet.' },
  ingest: { unsent: 'Kept on this phone until you are online.', sent: 'In your vault.' },
};
// Where else a message can go. The planner or his notes have it already, so the vault is "also".
const OTHER = {
  schedule: [['ask', 'Ask my notes instead'], ['ingest', 'Also put it in my vault']],
  ask: [['schedule', 'Send to my planner instead'], ['ingest', 'Also put it in my vault']],
};

function h(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

/**
 * @param {{ roll: HTMLElement, list: HTMLElement, empty: HTMLElement, answerNode(answer: object): Node,
 *   onOther(message: object, to: string): void }} deps  onOther: he wants this message to go there
 */
export function createTalk({ roll, list, empty, answerNode, onOther }) {
  let drawn = '';
  let messages = [];

  const seen = () => { try { const s = JSON.parse(localStorage.getItem(SEEN_KEY)); return Array.isArray(s) ? s : null; } catch { return null; } };
  const replied = () => messages.filter((m) => m.state === 'answered' || (m.state === 'handled' && m.typed !== false)).map((m) => m.stem);
  function markSeen() {
    // Added to what he saw before: offline, not every reply is here to count again.
    const all = [...new Set([...(seen() ?? []), ...replied()])].slice(-SEEN_KEPT);
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(all)); } catch { /* private mode: this session only */ }
  }

  function message(m, today, last) {
    const li = h('li');
    Object.assign(li.dataset, { kind: m.kind, state: m.state });
    const when = whenOf(m.stem, today);
    const at = h('span', 'at-time', [when, m.kind === 'ingest' && 'Ingest'].filter(Boolean).join(' · '));
    // The check of his calendar writes here too: that is not something he said.
    if (m.auto) li.append(h('p', 'theirs', at, [m.text, m.reply].filter(Boolean).join(': ')));
    else {
      li.append(h('p', 'mine', at, m.text));
      li.append(m.state === 'answered' ? h('div', 'theirs', answerNode(m.answer)) : h('p', 'theirs', m.reply || SAYS[m.kind][m.state]));
    }
    if (last && m.mine && OTHER[m.kind] && ['unsent', 'waiting', 'late'].includes(m.state)) {
      for (const [to, label] of OTHER[m.kind]) {
        const other = h('button', 'text-btn', label);
        other.type = 'button';
        other.addEventListener('click', () => onOther(m, to));
        li.append(other);
      }
    }
    return li;
  }

  return {
    /**
     * `data`: see mergeTalk; `mine`: the stem of the message he typed last. `open`: he can see it now.
     * `whole`: everything has been read from the vault, so on a new phone what is there now is old.
     */
    draw(data, { mine, open, whole }) {
      const now = Date.now();
      const today = todayTallinn(new Date(now));
      messages = mergeTalk(data, now).map((m) => ({ ...m, mine: m.stem === mine }));
      if (seen() ? open : whole) markSeen();
      const key = JSON.stringify([today, messages]);
      if (key === drawn) return;
      drawn = key;
      const atEnd = roll.scrollHeight - roll.scrollTop - roll.clientHeight < 40;
      list.replaceChildren(...messages.map((m, i) => message(m, today, i === messages.length - 1)));
      empty.hidden = messages.length > 0;
      if (atEnd) roll.scrollTop = roll.scrollHeight;
    },
    toEnd() { roll.scrollTop = roll.scrollHeight; },
    /** Replies that came since he last had the chat open. */
    get fresh() { const s = seen(); return s ? replied().filter((stem) => !s.includes(stem)).length : 0; },
  };
}
