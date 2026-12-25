// The one form for what an event says: a new one (its name and times), or his own to change (name, place
// and description). It stands where it is asked for, under a block or at the end of the day.

import { later } from './lib/day.mjs';
import { readJson, writeJson } from './day-files.mjs';

// { draft: what he has typed in it }, until it is saved or he cancels. `from`: what those fields said when he
// began; `of`: the refused change whose words they are.
const WORDS_KEY = 'ingesture.event-words';
const NAMES = { title: 'name', place: 'place', description: 'description' };

/** @param {{ setStatus: Function, onClose(): void }} deps  onClose: a form with the words of a refused change has closed. */
export function createEventForm({ setStatus, onClose }) {
  const $ = (id) => document.getElementById(id);
  const el = {
    form: $('event-form'), title: $('event-title'), start: $('event-start'), end: $('event-end'), place: $('event-place'),
    text: $('event-text'), send: $('event-send'), cancel: $('event-cancel'), error: $('event-error'),
  };
  const park = el.form.parentNode;
  let on = null; // the open form: { send, leave, long, follows, of, was, draft, base, given, from, mark }

  function clearError() {
    el.error.textContent = changedSince();
    for (const f of [el.title, el.start, el.end]) f.removeAttribute('aria-invalid');
  }

  /** What Google says otherwise since he began to write there: saving would replace it without a word. */
  function changedSince() {
    const typed = on && !on.long && changed();
    const list = Object.keys(typed ?? {}).filter((name) => (on.from[name] ?? on.was[name]) !== on.was[name]).map((name) => `the ${NAMES[name]}`);
    if (!list.length) return '';
    const [are, them] = list.length > 1 ? ['were', 'them'] : ['was', 'it'];
    const text = `${[list.slice(0, -1).join(', '), list.at(-1)].filter(Boolean).join(' and ')} ${are} changed in Google after you wrote this. Saving replaces ${them}.`;
    return text[0].toUpperCase() + text.slice(1);
  }

  function close() {
    if (!on) return;
    const { of } = on;
    on = null;
    park.append(el.form);
    el.form.hidden = true;
    if (of) onClose();
  }

  function keep(draft, typed) {
    const { [draft]: _, ...others } = readJson(WORDS_KEY) ?? {};
    const all = typed ? { ...others, [draft]: typed } : others;
    writeJson(WORDS_KEY, Object.keys(all).length ? all : null);
  }
  // The words of a refused change have a draft of their own, unless that of its event has the same: then he
  // wrote them there. What else he wrote for that event stays apart.
  function draftFor({ draft, of, given }) {
    if (!of) return draft;
    const kept = draft && readJson(WORDS_KEY)?.[draft];
    const isSame = kept && (kept.of === of || Object.keys(NAMES).every((name) => kept[name] === undefined || given[name] === kept[name]));
    return isSame ? draft : `refused ${of}`;
  }

  const words = () => ({ title: el.title.value, place: el.place.value, description: el.text.value });

  /** What he has changed of what the form showed first, or null. */
  function changed() {
    const list = Object.entries({ ...words(), start: el.start.value, end: el.end.value }).filter(([name, text]) => text !== on.was[name]);
    return list.length ? Object.fromEntries(list) : null;
  }

  el.form.addEventListener('input', clearError);
  el.start.addEventListener('input', () => { if (on.follows) el.end.value = later(el.start.value, on.long); });
  el.end.addEventListener('input', () => { on.follows = false; });
  // After the two above, which change the end and whether it follows.
  el.form.addEventListener('input', () => {
    const typed = changed() ?? {};
    // Of a refused change also what he puts back as it was: its own words would come again.
    const names = Object.keys(NAMES).filter((name) => name in typed || (on.of && on.given[name] !== undefined));
    const times = typed.start === undefined && typed.end === undefined ? {} : { start: el.start.value, end: el.end.value, follows: on.follows };
    if (!names.length && !Object.keys(times).length) { keep(on.draft, null); return; }
    const all = words();
    const those = (of) => Object.fromEntries(names.map((name) => [name, of(name)]));
    keep(on.draft, { ...those((name) => all[name]), ...times, from: those((name) => on.from[name] ?? on.was[name]), ...(on.mark ? { of: on.mark } : {}) });
  });
  el.cancel.addEventListener('click', () => { keep(on.draft, null); on.leave(); });
  // The keyboard has come up: the whole form in sight, or at least what he types in.
  addEventListener('resize', () => {
    if (!el.form.contains(document.activeElement)) return;
    for (const e of [el.form, document.activeElement]) e.scrollIntoView({ block: 'nearest' });
  });
  el.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const mine = on;
    clearError();
    const error = await mine.send({ ...words(), start: el.start.value, end: el.end.value, follows: mine.follows });
    if (error === undefined) for (const draft of [mine.draft, mine.base]) keep(draft, null);
    if (on !== mine) { if (error) setStatus(error, 'error'); return; }
    if (error === undefined) { mine.leave(); return; }
    if (!error) return; // he has not said which ones he means: his words stay
    el.error.textContent = error;
    const wrong = !el.title.value.trim() ? el.title : mine.long ? (el.start.value ? el.end : el.start) : el.title;
    wrong.setAttribute('aria-invalid', 'true');
    wrong.focus();
    el.form.scrollIntoView({ block: 'nearest' }); // the error has made it longer
  });

  return {
    close,
    get isOpen() { return !!on; },
    /** The refused change whose words are in the open form (its id), or undefined. */
    get of() { return on?.of; },
    /** What he has changed in the open form of an event, or null. */
    typed() {
      return on && !on.long ? changed() : null;
    },
    /** For signing out. */
    forget() { writeJson(WORDS_KEY, null); },
    /** He does not want the words of a refused change: `{ draft, of, given }` as open() gets them. */
    throwAway(refused) { keep(draftFor(refused), null); },
    /**
     * Opens it at the end of `home`. With `start` it is for a new event, `long` minutes long.
     * `send(values)` gives what is wrong; '' when nothing was sent and nothing is wrong; undefined when it
     * is done. `leave` runs after that and on Cancel: it calls close(). `given`: what he wrote before, in a
     * change that was refused: `of` is its id. It stands in the place of what the event says. `draft`: the name
     * under which the phone keeps what he types, for when the form closes or the app does.
     */
    open(home, { title = '', start = '', long = 0, place = '', text = '', name, button, send, leave, given = {}, of, draft }) {
      const own = draftFor({ draft, of, given });
      const kept = readJson(WORDS_KEY)?.[own];
      const typed = { ...given, ...kept };
      on = { send, leave, long, follows: kept?.follows ?? true, of, draft: own, base: draft, given, from: kept?.from ?? {}, mark: of ?? kept?.of };
      el.form.setAttribute('aria-label', name);
      el.form.dataset.kind = !start ? 'edit' : typed.place || typed.description ? 'all' : 'new';
      el.title.value = title;
      el.start.value = start;
      el.end.value = later(start, long);
      el.place.value = place;
      el.text.value = text;
      on.was = { ...words(), start: el.start.value, end: el.end.value }; // as the fields give them back
      el.title.value = typed.title ?? title;
      el.place.value = typed.place ?? el.place.value;
      el.text.value = typed.description ?? el.text.value;
      if (kept?.start !== undefined) [el.start.value, el.end.value] = [kept.start, kept.end];
      clearError();
      el.send.textContent = button;
      home.append(el.form);
      el.form.hidden = false;
      el.title.focus({ preventScroll: true });
      el.form.scrollIntoView({ block: 'nearest' });
    },
  };
}
