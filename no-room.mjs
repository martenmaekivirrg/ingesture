// The card for a block that lost its place when something else moved: "No room for Essay today."
// It stands in the chat with the other cards until he answers. One at a time, the first of the day first.

import { shortTitle } from './lib/day.mjs';

const CHOICES = { 'no-room-day': 'day', 'no-room-leave': 'leave', 'no-room-skip': 'skip' };

/** `onChoose(entry, choice)`: 'day' (another day), 'leave' (left out for this day) or 'skip'. */
export function createNoRoom({ root, onChoose }) {
  const card = root.querySelector('#no-room');
  const text = root.querySelector('#no-room-text');
  let shown = null;
  for (const [id, choice] of Object.entries(CHOICES)) {
    root.querySelector(`#${id}`).addEventListener('click', () => { if (shown) onChoose(shown, choice); });
  }
  function clear() {
    shown = null;
    card.hidden = true;
  }
  return {
    /** `entries`: as the day has them, each with `title` and `when`, its day in words. */
    show(entries) {
      if (!entries.length) { clear(); return; }
      [shown] = entries;
      const says = `No room for ${shortTitle(shown.title)} ${shown.when}.`;
      if (text.textContent !== says) text.textContent = says; // written again, it would be read out again
      card.hidden = false;
    },
    clear,
  };
}
