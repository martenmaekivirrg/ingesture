// What lies on top of the day: the week, the goals, a block in focus (schedule-tab.mjs) and one
// sheet, the chat or the colours. The phone's Back closes them one at a time: every open thing has
// its own history entry, made when he taps, because a browser skips entries made without a tap.

const calm = matchMedia('(prefers-reduced-motion: reduce)');
export const EASE = { duration: 260, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' };
export const isCalm = () => calm.matches;

/**
 * @param {{ app: HTMLElement, view: { depth(): number, back(): void }, onSheet(name: string|null): void }} deps
 *   view: what the schedule has open, outermost first; `back` closes its innermost.
 */
export function createShell({ app, view, onSheet }) {
  const sheets = { chat: document.getElementById('chat'), look: document.getElementById('look') };
  const openers = { chat: document.getElementById('nav-chat'), look: document.getElementById('open-look') };
  const place = document.getElementById('place');
  const strip = document.getElementById('strip');
  const homes = { chat: document.getElementById('chat-strip'), page: document.getElementById('strip-home') };
  let open = null;

  // ---------- phone Back ----------

  let stepping = false; // our own way back through the history, not his
  const have = () => history.state?.depth ?? 0;
  const depth = () => view.depth() + (open ? 1 : 0);
  function sync() {
    if (stepping) return; // looked at again when that step has landed
    const want = depth();
    for (let d = have() + 1; d <= want; d++) history.pushState({ depth: d }, '');
    if (want < have()) { stepping = true; history.go(want - have()); }
  }
  function closeTop() {
    if (open) close(); else view.back();
  }
  window.addEventListener('popstate', () => {
    if (!stepping) {
      stepping = true; // the entries are gone already: closing must not step back again
      const want = have();
      for (let n = depth(); n > want; n--) closeTop();
    }
    stepping = false;
    sync();
  });
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !document.querySelector('dialog[open]') && depth()) closeTop();
  });

  // ---------- the sheet ----------

  function size(to) {
    sheets.chat.dataset.size = to;
    app.style.removeProperty('--sheet');
    place.inert = open === 'chat' && to === 'full';
    app.dataset.sheet = open ? (open === 'chat' ? to : 'half') : '';
    sheets.chat.querySelector('[data-resize]').setAttribute('aria-label', `Make the chat ${to === 'full' ? 'smaller' : 'larger'}`);
  }

  function show(name) {
    if (open === name) return;
    if (open) sheets[open].hidden = true;
    open = name;
    const el = sheets[name];
    for (const a of el.getAnimations()) a.cancel();
    el.classList.remove('leaving');
    el.inert = false;
    el.hidden = false;
    size('half');
    homes[name === 'chat' ? 'chat' : 'page'].append(strip);
    onSheet(name);
    sync();
    if (!calm.matches) el.animate([{ transform: 'translateY(100%)' }, { transform: 'none' }], EASE);
  }

  function close() {
    if (!open) return;
    const name = open;
    const el = sheets[name];
    const hadFocus = el.contains(document.activeElement);
    open = null;
    size('half');
    homes.page.append(strip);
    onSheet(null);
    if (hadFocus) openers[name].focus({ preventScroll: true });
    sync();
    if (calm.matches) { el.hidden = true; return; }
    // It slides away over the footer that is already back in its place.
    el.classList.add('leaving');
    el.inert = true;
    el.animate([{ transform: 'none' }, { transform: 'translateY(100%)' }], { ...EASE, duration: 200 }).finished
      .then(() => { el.classList.remove('leaving'); el.hidden = true; }, () => { /* opened again meanwhile */ });
  }

  // The grip follows the finger, then settles: full, half or closed. A tap on it does the same.
  let drag = null;
  for (const el of Object.values(sheets)) {
    const grip = el.querySelector('.grip');
    grip.addEventListener('pointerdown', (e) => { drag = { y: e.clientY, id: e.pointerId, high: el.offsetHeight }; });
    grip.addEventListener('pointermove', (e) => {
      if (drag && !e.buttons) drag = null; // a mouse let go outside the grip
      if (!drag || (!drag.to && Math.abs(e.clientY - drag.y) < 8)) return;
      if (!drag.to) grip.setPointerCapture(drag.id);
      drag.to = Math.max(56, Math.min(app.clientHeight - 72, drag.high + drag.y - e.clientY));
      el.dataset.size = 'drag';
      app.dataset.sheet = 'half';
      app.style.setProperty('--sheet', `${drag.to}px`);
    });
    const drop = () => {
      const { to, high } = drag ?? {};
      drag = null;
      if (!to) return;
      const part = to / app.clientHeight;
      if (el === sheets.look) { el.dataset.size = 'auto'; app.style.removeProperty('--sheet'); }
      // Pulled down by a third is enough to close it, from half open as well as from a small sheet.
      if (part < 0.36 && to < high * 0.67) close();
      else if (el === sheets.chat) size(part > 0.7 ? 'full' : 'half');
    };
    grip.addEventListener('pointerup', drop);
    grip.addEventListener('pointercancel', drop);
    el.querySelector('[data-close]').addEventListener('click', close);
  }
  sheets.chat.querySelector('[data-resize]').addEventListener('click', () => size(sheets.chat.dataset.size === 'full' ? 'half' : 'full'));
  openers.look.addEventListener('click', () => show('look'));

  return { show, close, sync, get open() { return open; } };
}
