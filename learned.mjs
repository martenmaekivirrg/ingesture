// The planner's side of learning, asked in the chat: "Why did you move this?" for a change the routine could
// not explain (or "You keep skipping this. Why?" for a skip pattern), the changes it suggests
// after an answer, and the list of rules it follows. Reads three vault files; every answer,
// decision or removal goes back as a Schedule request, so the routine stays the only writer.

import { getFile } from './lib/github.mjs';
import { parsePreferences, parseQuestions, whyRequest, removeRequest } from './lib/preferences.mjs';
import { editStart, parseSuggestions, shownText, suggestionRequest } from './lib/suggestions.mjs';

const PREFERENCES_PATH = 'schedule/preferences.md';
const QUESTIONS_PATH = 'schedule/questions.md';
const SUGGESTIONS_PATH = 'schedule/suggestions.md';
// Questions answered or put aside, suggestions decided, and rules whose removal was asked for, on this phone.
const DONE_KEY = 'ingesture.answered';
const DONE_MAX = 200;

function doneIds() {
  try {
    const list = JSON.parse(localStorage.getItem(DONE_KEY));
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

const HEADINGS = { moved: 'Why did you move this?', removed: 'Why did you remove this?', skipped: 'You keep skipping this. Why?', times: 'A question about your times', 'free-time': 'You often take the time off. Why?' };

// A question keeps its text with its id, so a reused number is not taken for an old answer.
const keyOf = (id, text) => `${id} ${text}`;
const remember = (key) => localStorage.setItem(DONE_KEY, JSON.stringify([...doneIds().filter((k) => k !== key), key].slice(-DONE_MAX)));

export function createLearned({ root, getSettings, fetchFn, send, setStatus, onChange, onApply }) {
  const q = (s) => root.querySelector(s);
  const el = {
    why: q('#why'), heading: q('#why-heading'), text: q('#why-text'), form: q('#why-form'),
    answer: q('#why-answer'), send: q('#why-send'), later: q('#why-later'),
    rules: q('#rules'), summary: q('#rules summary'), list: q('#rule-list'),
    card: q('#suggestion'), cardText: q('#suggestion-text'), cardForm: q('#suggestion-form'),
    cardAnswer: q('#suggestion-answer'), cardSend: q('#suggestion-send'),
    cardNote: q('#suggestion-note'), cardChange: q('#suggestion-change'), cardOld: q('#suggestion-old'), cardNew: q('#suggestion-new'),
    cardNo: q('#suggestion-no'), cardEdit: q('#suggestion-edit'), cardYes: q('#suggestion-yes'),
  };
  let rules = [];
  let questions = [];
  let suggestions = [];
  let shown = null;     // the question on screen
  let card = null;      // the suggestion on screen
  let editKey = null;   // the suggestion whose Edit form is open; kept if a send fails, so his text comes back
  let sending = false;
  let armed = null;     // the rule whose Remove was tapped once

  const openQuestion = () => {
    const done = new Set(doneIds());
    return questions.find((x) => !done.has(keyOf(x.id, x.text))) ?? null;
  };

  // One card at a time, in file order. A line with no text has nothing to say yes to.
  const openSuggestion = () => {
    const done = new Set(doneIds());
    return suggestions.find((x) => x.text.trim() && !done.has(keyOf(x.id, x.text))) ?? null;
  };

  function render() {
    const question = openQuestion();
    el.why.hidden = !question;
    if (question) {
      if (shown?.id !== question.id) el.answer.value = '';
      el.heading.textContent = HEADINGS[question.kind] ?? HEADINGS.moved;
      el.text.textContent = question.text;
      el.send.disabled = sending || !el.answer.value.trim();
    }
    shown = question;
    drawCard(openSuggestion());
    drawRules();
    onChange();
  }

  function drawCard(suggestion) {
    card = suggestion;
    el.card.hidden = !suggestion;
    if (!suggestion) return;
    const editing = editKey === keyOf(suggestion.id, suggestion.text);
    el.cardText.textContent = suggestion.text;
    const { target = '', old = '', new: next } = suggestion;
    el.cardNote.textContent = target.split('/').pop().replace(/\.md$/, '');
    el.cardNote.hidden = !el.cardNote.textContent;
    el.cardOld.textContent = shownText(old);
    el.cardNew.textContent = next === '' ? '(removed)' : shownText(next);
    el.cardOld.parentElement.hidden = !old; // something new has nothing before it
    el.cardNew.parentElement.hidden = next === undefined;
    el.cardChange.hidden = !old && next === undefined;
    el.cardForm.hidden = !editing;
    el.cardYes.hidden = editing; // while editing, Send is the way to say yes
    el.cardEdit.setAttribute('aria-expanded', String(editing));
    el.cardNo.disabled = el.cardEdit.disabled = el.cardYes.disabled = sending;
    el.cardSend.disabled = sending || !el.cardAnswer.value.trim();
  }

  function decide(decision) {
    if (!card || sending) return;
    deliver(suggestionRequest(card, decision), keyOf(card.id, card.text));
  }

  function drawRules() {
    const active = rules.filter((r) => !r.removed);
    el.rules.hidden = !active.length;
    el.summary.textContent = `How I plan (${active.length})`;
    const done = new Set(doneIds());
    el.list.replaceChildren(...active.map((rule) => {
      const li = document.createElement('li');
      li.dataset.id = rule.id;
      const text = document.createElement('span');
      text.className = 'rule-text';
      text.textContent = rule.rule;
      li.append(text);
      if (done.has(keyOf(rule.id, rule.rule))) {
        const note = document.createElement('span');
        note.className = 'rule-note';
        note.textContent = 'Removal requested';
        li.append(note);
        return li;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'text-btn rule-remove';
      button.textContent = armed === rule.id ? 'Tap again to remove' : 'Remove';
      button.addEventListener('click', () => removeRule(rule));
      li.append(button);
      return li;
    }));
  }

  async function removeRule(rule) {
    if (armed !== rule.id) { armed = rule.id; drawRules(); return; }
    if (sending) return;
    armed = null;
    await deliver(removeRequest(rule), keyOf(rule.id, rule.rule));
  }

  // Marked as done as soon as it is queued: an answer sent offline is not asked for again.
  async function deliver(text, key) {
    sending = true;
    el.send.disabled = true;
    try {
      const sent = send(text);
      remember(key);
      render();
      await sent;
    } catch (err) {
      localStorage.setItem(DONE_KEY, JSON.stringify(doneIds().filter((k) => k !== key)));
      setStatus(`Could not save the request: ${err.message}`, 'error');
    } finally {
      sending = false;
      render();
    }
  }

  el.answer.addEventListener('input', () => { el.send.disabled = sending || !el.answer.value.trim(); });
  el.form.addEventListener('submit', (e) => {
    e.preventDefault();
    const answer = el.answer.value.trim();
    if (!answer || !shown || sending) return;
    deliver(whyRequest(shown, answer), keyOf(shown.id, shown.text));
  });
  el.cardNo.addEventListener('click', () => decide('no'));
  el.cardYes.addEventListener('click', () => {
    if (!card || sending) return;
    decide('yes');
    onApply();
  });
  el.cardEdit.addEventListener('click', () => {
    if (!card || sending) return;
    const key = keyOf(card.id, card.text);
    editKey = editKey === key ? null : key;
    if (editKey) el.cardAnswer.value = editStart(card);
    render();
    if (editKey) el.cardAnswer.focus();
  });
  el.cardAnswer.addEventListener('input', () => { el.cardSend.disabled = sending || !el.cardAnswer.value.trim(); });
  el.cardForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const edit = el.cardAnswer.value.trim();
    if (edit) decide({ edit });
  });
  el.later.addEventListener('click', () => {
    if (!shown) return;
    remember(keyOf(shown.id, shown.text));
    render();
  });

  return {
    // A missing file is normal (nothing learned or asked yet); an error keeps what was shown.
    async load() {
      const s = getSettings();
      if (!s.token) return;
      const [prefs, asked, proposed] = await Promise.all([PREFERENCES_PATH, QUESTIONS_PATH, SUGGESTIONS_PATH].map((path) => getFile(fetchFn, { ...s, path })));
      if (prefs.ok) rules = parsePreferences(prefs.text);
      else if (prefs.kind === 'missing') rules = [];
      if (asked.ok) questions = parseQuestions(asked.text);
      else if (asked.kind === 'missing') questions = [];
      if (proposed.ok) suggestions = parseSuggestions(proposed.text);
      else if (proposed.kind === 'missing') suggestions = [];
      render();
    },
    /** How many of its questions wait for him. */
    get waiting() { return Number(!!shown) + Number(!!card); },
    draw() {
      armed = null;
      render();
    },
  };
}
