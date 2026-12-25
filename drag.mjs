// Holding a block and giving it another time or another day, by finger, mouse or keyboard. While a
// block is held the day's list opens: its free time is as high as it is long, so that every quarter
// hour can be reached. Which time that is comes from lib/drag.mjs.
// A phone ends a touch when the touched element leaves the page. So the touched row stays where it
// is, only hidden, the opened list is a new one beside it, and the app must not draw while `holding`.

import { bone, boneHeight } from './lib/bone.mjs';
import { clock, duration, minutes, shortTitle } from './lib/day.mjs';
import { FIRST, QUARTER_PX, lying, moveTo, resizeTo, segments, timeAt, yOf } from './lib/drag.mjs';
import { shortDay } from './day-files.mjs';

const HOLD_MS = 320;
const FAR = 8; // px: a finger that goes further before the block is lifted wants to scroll
const STILL = QUARTER_PX / 2; // px: this near to where it was lifted, nothing has changed
const EDGE = 30; // px from the edge of the list where it goes on by itself
const EDGE_SPEED = 4 / (1000 / 60); // px for each ms: 4 px a frame at 60 Hz, and as fast on a quicker screen
const EDGE_WAIT = 100; // ms: after a longer pause between two frames the list does not leap
const AFTER_MS = 350; // a click this soon after letting go comes from the finger that let go
const STEPS = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }; // down the list is later

function h(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** The shape is fixed text and numbers (lib/bone.mjs), never words from the vault. */
function shape(entry, high) {
  const box = document.createElement('template');
  box.innerHTML = bone(entry, high);
  return box.content.firstChild;
}

const nameOf = (e) => shortTitle(e.title) || '(no title)';
const hasTime = (e) => !!e.start && !!e.end && !e.allDay;
const same = (a, b) => a.start === b.start && a.end === b.end;

// A row of the list as it stands in the day, without anything to press. `named`: with its name.
function rowOf(entry, high, named = true) {
  const row = h('div', 'row');
  row.append(h('span', 'time', entry.start ?? ''), shape(entry, high));
  if (!named) return row;
  const what = h('span', 'what');
  what.append(h('b', 'title', nameOf(entry)));
  row.append(what);
  return row;
}

/**
 * An entry is { id, title, start, end, state, kind, allDay, before, after }, times HH:MM.
 *
 * @param {{ place: HTMLElement, day(): string, entriesOf(): object[], entryOf(id: string): object,
 *   modeOf(entry: object): 'time'|'day'|null, canResize(entry: object): boolean,
 *   refuses?(entry: object, day: string): string, header(text: object|null): void,
 *   onDrop(entry: object, to: { day: string, start: string|null, end: string|null }): void,
 *   onCancel(entry: object, why: string): void }} deps
 *   place: what holds the lists; it stands in `.app`, after `.top`. entriesOf: the entries of day().
 *   modeOf: what a hold changes, or null for a block that cannot be lifted.
 *   refuses: why a day does not take this block, or ''.
 *   header: { lead, right, big, title, sub } while something is held, then null: the ordinary one.
 *   onDrop: `end` is null for a block that goes on past midnight: its length is known only outside.
 *   onCancel: nothing has changed. One of the two comes at the end of every hold, and the app draws.
 */
export function createDrag({ place, day, entriesOf, entryOf, modeOf, canResize, refuses = () => '', header, onDrop, onCancel }) {
  const app = place.closest('.app');
  const top = app.querySelector('.top');

  let press = null; // a finger on a row, before the row is lifted
  let held = null;  // what is lifted
  let keys = null;  // what the arrow keys are changing
  let ours = false; // this touch has lifted a block: it scrolls nothing and clicks nothing
  let left = null;  // changed with the keys and left without Enter: the app is not told yet
  const down = new Set(); // every finger or mouse button on the page now

  // One that began the day before has its start there, so here it has no time to change.
  const slides = (entry) => hasTime(entry) && !entry.before;
  const modeFor = (entry) => { const mode = modeOf(entry); return mode === 'time' && !slides(entry) ? null : mode; };

  // ---------- the header ----------

  // It keeps one height while something is held, or the list would jump under the finger.
  function openHeader(tell) {
    const high = () => top.getBoundingClientRect().height;
    const was = high();
    app.classList.add('dragging');
    tell();
    top.style.height = `${Math.max(was, high())}px`;
  }
  function closeHeader() {
    app.classList.remove('dragging');
    top.style.height = '';
    header(null);
  }

  const sayOn = (on) => (on.length ? `on top of ${on.map(nameOf).join(' and ')}` : '');
  function tellTime(kind, entry, now) {
    const on = lying(entriesOf(), entry.id, now);
    const was = same(entry, now) ? 'where it is now' : `was ${entry.after ? entry.start : `${entry.start}–${entry.end}`}`;
    const until = entry.after ? 'past midnight' : `until ${now.end}`;
    header({
      lead: kind === 'end' ? `${nameOf(entry)}, until` : nameOf(entry),
      right: on.length ? '' : 'free',
      big: kind === 'end' ? now.end : now.start,
      title: kind === 'end' ? duration(minutes(now.end) - minutes(now.start)) : until,
      sub: sayOn(on) || was,
    });
  }

  function tellDay(entry, from, to, no) {
    const time = !hasTime(entry) ? 'all day' : entry.after ? `from ${entry.start}` : `${entry.start}–${entry.end}`;
    header({
      lead: '', right: '', big: String(Number(to.slice(8))),
      title: to === from ? nameOf(entry) : `${shortDay(to).slice(0, 3)}, ${nameOf(entry)}`,
      sub: no || (to === from ? 'Take it to another day' : `${time}, was ${shortDay(from)}`),
    });
  }

  // ---------- lifting ----------

  function dropPress() {
    clearTimeout(press?.timer);
    press = null;
  }

  function lift() {
    const at = press;
    dropPress();
    const entry = entryOf(at.id);
    // Meanwhile the day can have been drawn again, or the block is not his to move any more.
    if (!entry || !at.li.isConnected || modeFor(entry) !== at.mode) return;
    if (at.kind === 'end' && !at.li.querySelector('.stretch')) return;
    if (keys) closeKeys();
    left = null; // the end of this hold tells the app to draw
    ours = true;
    try {
      open(at, entry);
    } catch (error) {
      if (held) putBack(); // or the app would wait for ever with drawing
      throw error;
    }
  }

  function open({ li, kind, pointer, mouse, x, y }, entry) {
    // A touch belongs to its element by itself; a mouse that leaves the window would be lost.
    if (mouse) place.setPointerCapture(pointer);
    const box = li.querySelector('.top-row').getBoundingClientRect();
    const bar = li.querySelector('.stretch')?.getBoundingClientRect();
    const roll = li.closest('.roll');
    held = { entry, kind, pointer, li, roll, x, y, y0: y, day: day(), to: day(), no: '', rest: 0, now: { start: entry.start, end: entry.end }, scrolled: roll.scrollTop };
    held.ghost = h('div', `ghost ${kind}`);
    held.ghost.setAttribute('aria-hidden', 'true');
    place.append(held.ghost);
    if (kind === 'day') {
      li.classList.add('away');
      held.ghost.append(shape({ ...entry, state: 'open' }, 26));
      openHeader(() => tellDay(entry, held.day, held.day, ''));
    } else {
      openHeader(() => tellTime(kind, entry, held.now));
      openList();
      fillGhost();
      // The ghost's row can be lower than the row in focus, and stays under the finger all the same.
      held.grab = Math.min(y - box.top, held.ghost.offsetHeight - STILL);
      if (kind === 'end') align(minutes(entry.end), bar.top + bar.height / 2 - 8);
      else align(minutes(entry.start), y - held.grab + held.low);
    }
    follow();
    held.frame = requestAnimationFrame(onFrame);
  }

  // The same list, with its free time opened. Skipped blocks and whole days take no time, so they are not in it.
  function openList() {
    const { entry, li } = held;
    const others = entriesOf().filter((e) => e.id !== entry.id && hasTime(e) && e.state !== 'skipped');
    const rows = new Map(others.map((e) => {
      const row = h('li', 'item');
      Object.assign(row.dataset, { state: e.state, kind: e.kind ?? '' });
      row.append(rowOf(e, boneHeight(e)));
      return [e.id, row];
    }));
    const list = held.list = h('ol', 'items opened');
    list.setAttribute('aria-hidden', 'true');
    list.append(...rows.values());
    held.old = li.closest('ol');
    held.old.hidden = true;
    held.old.after(list);
    const heights = new Map([...rows].map(([id, row]) => [id, row.getBoundingClientRect().height]));
    // The list begins at 07:00 or at its first block, and the held one can be earlier than both.
    const early = minutes(entry.start) < FIRST ? [{ id: entry.id, start: entry.start, end: entry.start, state: 'open' }] : [];
    const parts = segments([...others, ...early], heights);
    list.replaceChildren(...parts.filter((p) => p.id !== entry.id).map((p) => (p.id === null ? air(p) : rows.get(p.id))));
    Object.assign(held, { rows, parts });
  }

  function air({ from, to, high }) {
    const li = h('li', 'air');
    li.style.height = `${high}px`;
    li.style.setProperty('--hour', `${(((60 - (from % 60)) % 60) / 15) * QUARTER_PX}px`); // to its first full hour
    if (high >= 2 * QUARTER_PX) li.append(h('span', 'time', clock(from)));
    return li;
  }

  // Brings `time` in the opened list to `y` on the screen: what he holds stays under his finger. Near
  // the ends of the day the list gets the room it needs for that.
  function align(time, y) {
    const { roll, list, parts } = held;
    const to = roll.scrollTop + list.getBoundingClientRect().top + yOf(parts, time) - y;
    const most = roll.scrollHeight - roll.clientHeight;
    list.style.paddingTop = `${Math.max(0, -to)}px`;
    list.style.paddingBottom = `${Math.max(0, to - most)}px`;
    roll.scrollTop = Math.max(0, to);
    held.scroll0 = held.seen = roll.scrollTop;
  }

  // ---------- moving ----------

  // The block as it is held: its bone begins at its start, and with the bar it also ends at its end. Its
  // name is in the header, so that the name of the row it lies on can be read beside it.
  function fillGhost() {
    const { ghost, kind, entry, now, parts } = held;
    const high = kind === 'end' ? Math.max(14, Math.round(yOf(parts, minutes(now.end)) - yOf(parts, minutes(now.start)))) : boneHeight(entry);
    ghost.replaceChildren(rowOf({ ...entry, ...now, state: 'open' }, high, false));
    const shapeBox = ghost.querySelector('.bone').getBoundingClientRect();
    held.low = shapeBox.top - ghost.getBoundingClientRect().top; // how far below its top the bone begins
    ghost.style.setProperty('--end', `${held.low + shapeBox.height}px`);
  }

  function follow() {
    if (held.kind === 'day') followDay(); else followTime();
  }

  function followTime() {
    const { kind, entry, roll, parts, list, ghost, y } = held;
    held.seen = roll.scrollTop;
    const by = y - held.y0 + roll.scrollTop - held.scroll0;
    const at = kind === 'end' ? entry.end : entry.start;
    const change = kind === 'end' ? resizeTo : moveTo;
    // Compared by the finger, not by the time: 17:50 is on no quarter, and would become 17:45 by itself.
    const now = Math.abs(by) <= STILL ? { start: entry.start, end: entry.end } : change(entry, timeAt(parts, yOf(parts, minutes(at)) + by), held.day);
    if (!same(now, held.now)) {
      held.now = now;
      fillGhost();
      tellTime(kind, entry, now);
    }
    const on = new Set(lying(entriesOf(), entry.id, now).map((e) => e.id));
    for (const [id, row] of held.rows) row.classList.toggle('under', on.has(id));
    const home = place.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    const start = box.top + parseFloat(list.style.paddingTop) + yOf(parts, minutes(now.start));
    ghost.style.left = `${box.left - home.left}px`;
    ghost.style.top = `${(kind === 'end' ? start - held.low : y - held.grab) - home.top}px`;
  }

  // Only the bone follows the finger, above it: the days stay visible.
  function followDay() {
    const { entry, ghost, roll, x, y } = held;
    held.seen = roll.scrollTop;
    const half = ghost.offsetWidth / 2 + 2; // with its outline
    ghost.style.left = `${Math.max(half, Math.min(document.documentElement.clientWidth - half, x))}px`;
    ghost.style.top = `${y}px`;
    const target = document.elementsFromPoint(x, y).map((n) => n.closest('[data-drop]')).find((n) => n && place.contains(n));
    const to = target?.dataset.drop ?? held.day;
    const no = to === held.day ? '' : refuses(entry, to);
    const over = no ? null : target;
    if (held.over !== over) {
      held.over?.classList.remove('over');
      over?.classList.add('over');
      held.over = over;
    }
    if (to === held.to) return;
    Object.assign(held, { to, no });
    tellDay(entry, held.day, to, no);
  }

  // Held near the edge, the list goes on. A block that stood there when he lifted it stays until the
  // finger has gone further, or has been away from the edge.
  function edgeWay() {
    const { roll, kind, y, y0 } = held;
    const box = roll.getBoundingClientRect();
    // The week's strips and the month's grid stand still at the top; the list goes on below them.
    const fixed = [...roll.children].find((n) => getComputedStyle(n).position === 'sticky');
    const from = fixed ? fixed.getBoundingClientRect().bottom : box.top;
    const up = y < from + EDGE && !(kind === 'day' && y < from); // on a strip he is choosing a day
    const low = y > box.bottom - EDGE;
    if (!up && !low) { held.free = true; return 0; }
    if (up) return held.free || y < y0 - STILL ? -1 : 0;
    return held.free || y > y0 + STILL ? 1 : 0;
  }
  function onFrame(now) {
    if (!held) return;
    const way = edgeWay();
    // In whole px, because a browser may round what is less; the rest waits for the next frame.
    const by = way ? held.rest + way * EDGE_SPEED * Math.min(EDGE_WAIT, now - (held.at ?? now)) : 0;
    held.at = now;
    held.rest = by - Math.trunc(by);
    if (Math.trunc(by)) held.roll.scrollTop += Math.trunc(by);
    if (held.roll.scrollTop !== held.seen) follow();
    held.frame = requestAnimationFrame(onFrame);
  }

  // ---------- letting go ----------

  // The page as it was before the hold. Returns what was held.
  function close() {
    const was = held;
    held = null;
    cancelAnimationFrame(was.frame);
    was.ghostTop = was.ghost?.getBoundingClientRect().top;
    was.ghost?.remove();
    was.over?.classList.remove('over');
    was.li.classList.remove('away');
    was.list?.remove();
    if (was.old) was.old.hidden = false;
    closeHeader();
    was.roll.scrollTop = was.scrolled;
    return was;
  }

  function putBack(why = '') {
    onCancel(close().entry, why);
  }

  function letGo() {
    const { kind, entry, day: from, to, no, now } = held;
    if (kind === 'day') {
      if (to === from || no) { putBack(no); return; }
      close();
      onDrop(entry, { day: to, start: hasTime(entry) ? entry.start : null, end: hasTime(entry) && !entry.after ? entry.end : null });
      return;
    }
    if (same(now, entry)) { putBack(); return; }
    const was = close();
    onDrop(entry, { day: from, start: now.start, end: entry.after ? null : now.end });
    keepAt(was);
  }

  // The list is lower again, so the block would be somewhere else than where he let go of it.
  // Counted with offsets, because the rows may be gliding.
  function keepAt({ entry, roll, ghostTop }) {
    const li = roll.querySelector(`li[data-id="${CSS.escape(entry.id)}"]`);
    if (!li) return;
    let inRoll = 0;
    for (let n = li; n && n !== roll && roll.contains(n); n = n.offsetParent) inRoll += n.offsetTop;
    if (getComputedStyle(roll).position === 'static') inRoll -= roll.offsetTop;
    const room = roll.clientHeight - li.offsetHeight;
    roll.scrollTop = inRoll - Math.max(0, Math.min(room, ghostTop - roll.getBoundingClientRect().top));
  }

  // ---------- finger and mouse ----------

  place.addEventListener('pointerdown', (e) => {
    const li = e.target.closest('.top-row')?.closest('li[data-id]');
    if (!li || e.button || !e.isPrimary || held) return;
    const entry = entryOf(li.dataset.id);
    const mode = entry && modeFor(entry);
    if (!mode) return;
    const bar = e.target.closest('.stretch');
    press = {
      li, id: entry.id, mode, pointer: e.pointerId, mouse: e.pointerType === 'mouse', x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY,
      kind: bar ? 'end' : mode === 'day' ? 'day' : 'start',
      // To another day he has to hold it: a swipe over its bone scrolls the list, as anywhere else.
      atOnce: !!bar || (mode === 'time' && !!e.target.closest('.grab')), timer: setTimeout(lift, HOLD_MS),
    };
  });
  // Before the listener above: a new touch, or a second finger on the glass.
  addEventListener('pointerdown', (e) => {
    down.add(e.pointerId);
    dropPress();
    if (held) putBack(); else if (e.isPrimary) ours = false;
  }, true);
  addEventListener('pointermove', (e) => {
    const at = held ?? press;
    if (!at || e.pointerId !== at.pointer) return;
    at.x = e.clientX;
    at.y = e.clientY;
    if (held) { follow(); return; }
    if (Math.hypot(press.x - press.x0, press.y - press.y0) <= FAR) return;
    if (!press.atOnce) { dropPress(); return; }
    // Taken by its bone or its bar: it has moved as far as the finger already has.
    const { x, y } = press;
    Object.assign(press, { x: press.x0, y: press.y0 });
    lift();
    if (held) { Object.assign(held, { x, y }); follow(); }
  });
  const onEnd = (e) => {
    down.delete(e.pointerId);
    if (e.pointerId === press?.pointer) dropPress();
    if (e.pointerId === held?.pointer) { if (e.type === 'pointerup') letGo(); else putBack(); }
    if (ours && e.isPrimary) setTimeout(() => { if (!held) ours = false; }, AFTER_MS);
    if (left) tellLeft();
  };
  addEventListener('pointerup', onEnd);
  addEventListener('pointercancel', onEnd);
  // The list went on under the finger: it stopped a scroll, or the day was read again.
  place.addEventListener('scroll', dropPress, true);
  // Nothing is lifted, held or half changed while nobody looks: the app would wait with drawing.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    dropPress();
    down.clear();
    if (held) putBack();
    if (keys) onCancel(closeKeys().entry, '');
    if (left) tellLeft();
  });

  // The page may not scroll under a held block, and a long touch opens no menu.
  place.addEventListener('touchmove', (e) => { if (ours && e.cancelable) e.preventDefault(); }, { passive: false });
  addEventListener('contextmenu', (e) => { if (ours || press) e.preventDefault(); });
  addEventListener('click', (e) => {
    if (!ours) return;
    ours = false;
    e.preventDefault();
    e.stopPropagation();
  }, true);
  // The handle lies over the row's own button: a tap on it is a tap on the row.
  place.addEventListener('click', (e) => { e.target.closest('.grab')?.closest('.top-row').querySelector('.row').click(); });

  // ---------- the keyboard ----------

  function setSlider(node, time, on = '') {
    node.setAttribute('aria-valuenow', String(minutes(time)));
    node.setAttribute('aria-valuetext', [time, on].filter(Boolean).join(', '));
  }

  function step(node, by) {
    if (!keys) {
      const entry = entryOf(node.closest('li[data-id]').dataset.id);
      if (!entry || !modeFor(entry)) return;
      keys = { node, entry, kind: node.classList.contains('stretch') ? 'end' : 'start', now: { start: entry.start, end: entry.end }, day: day() };
      openHeader(() => tellTime(keys.kind, entry, keys.now));
    }
    const { kind, entry } = keys;
    const from = minutes(keys.now[kind]);
    // The next quarter on the clock: 17:50 goes to 18:00 or to 17:45.
    const to = (by > 0 ? Math.floor(from / 15) + 1 : Math.ceil(from / 15) - 1) * 15;
    const next = (kind === 'end' ? resizeTo : moveTo)(entry, to, keys.day, from);
    // As far as a finger can bring it: the list has a first time, and at a limit the clock's quarter can
    // lie the other way, where this key may not lead.
    const first = segments(entriesOf(), new Map())[0].from;
    const further = (minutes(next[kind]) - from) * by > 0;
    if (further && (by > 0 || minutes(next.start) >= first || kind === 'end')) keys.now = next;
    setSlider(node, keys.now[kind], sayOn(lying(entriesOf(), entry.id, keys.now)));
    tellTime(kind, entry, keys.now);
  }

  function closeKeys() {
    const was = keys;
    keys = null;
    setSlider(was.node, was.entry[was.kind]);
    closeHeader();
    return was;
  }

  place.addEventListener('keydown', (e) => {
    const node = e.target.closest('.grab[role="slider"], .stretch');
    if (!node || held || e.ctrlKey || e.altKey || e.metaKey) return;
    if (STEPS[e.key]) { e.preventDefault(); step(node, STEPS[e.key]); return; }
    if (e.key !== 'Enter' || !keys) return;
    e.preventDefault();
    const { entry, now, day: on } = closeKeys();
    if (same(now, entry)) onCancel(entry, '');
    else onDrop(entry, { day: on, start: now.start, end: entry.after ? null : now.end });
  });
  // First of all: the shell's Escape would close the block in focus.
  addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || (!held && !keys)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (held) putBack(); else onCancel(closeKeys().entry, '');
  }, true);
  // He went elsewhere without Enter. The app draws only after the click that took him there, or the
  // row he clicks on would be gone before the click arrives.
  place.addEventListener('focusout', () => {
    if (!keys) return;
    const { entry, now } = closeKeys();
    left = { entry, why: same(now, entry) ? '' : 'Not moved. Press Enter to save.' };
    if (!down.size) tellLeft();
  });
  function tellLeft() {
    setTimeout(() => {
      if (!left) return; // told already, or a hold or cancel() came first
      const { entry, why } = left;
      left = null;
      onCancel(entry, why);
    });
  }

  // ---------- the handles ----------

  function handle(row, name, wanted) {
    const node = row.querySelector(`.${name}`);
    if (!wanted) { node?.remove(); return null; }
    if (node) return node;
    const made = h('span', name);
    row.append(made);
    return made;
  }
  function makeSlider(node, label, time) {
    for (const [k, v] of Object.entries({ role: 'slider', tabindex: 0, 'aria-label': label, 'aria-orientation': 'vertical', 'aria-valuemin': 0, 'aria-valuemax': 1440 })) node.setAttribute(k, v);
    setSlider(node, time);
  }

  /** The row in focus gets its handles: one over the bone, and the bar under it. Called again at every draw. */
  function dress(li, entry) {
    const row = li.querySelector('.top-row');
    const mode = modeFor(entry);
    const slider = !!mode && slides(entry);
    if (!slider) handle(row, 'grab', false); // it was a slider while the event had a time
    const grab = handle(row, 'grab', !!mode);
    // A bar between the two holes of a short event reads as ÷.
    if (grab) grab.dataset.plain = String(entry.kind === 'event' && Number(row.querySelector('.bone').getAttribute('height')) < 56);
    const bar = handle(row, 'stretch', slider && !entry.after && canResize(entry));
    if (slider) makeSlider(grab, 'Start time', entry.start);
    if (bar) makeSlider(bar, 'End time', entry.end);
  }

  return {
    dress,
    /** True while a block is held or the arrow keys are changing it: the app waits with drawing. */
    get holding() { return !!held || !!keys; },
    /** The view closes, or the phone's Back was pressed: puts the page back. Neither onDrop nor onCancel comes. */
    cancel() {
      left = null;
      dropPress();
      if (held) close();
      if (keys) closeKeys();
    },
  };
}
