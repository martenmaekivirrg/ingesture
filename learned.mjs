// The Schedule tab's side of learning: "Why did you move this?" for a change the routine could
// not explain, and the list of rules it follows. Reads two vault files; every answer or removal
// goes back as a Schedule request, so the routine stays the only writer.

import { getFile } from './lib/github.mjs';
import { parsePreferences, parseQuestions, whyRequest, removeRequest } from './lib/preferences.mjs';

const PREFERENCES_PATH = 'schedule/preferences.md';
const QUESTIONS_PATH = 'schedule/questions.md';
// Questions answered or put aside, and rules whose removal was asked for, on this phone.
const DONE_KEY = 'ingesture.answered';
const DONE_MAX = 200;

function doneIds() {
  try {
    const list = JSON.parse(localStorage.getItem(DONE_KEY));
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}

// A question keeps its text with its id, so a reused number is not taken for an old answer.
const keyOf = (id, text) => `${id} ${text}`;
const remember = (key) => localStorage.setItem(DONE_KEY, JSON.stringify([...doneIds().filter((k) => k !== key), key].slice(-DONE_MAX)));

export function createLearned({ root, getSettings, fetchFn, send, setStatus }) {
  const q = (s) => root.querySelector(s);
  const el = {
    why: q('#why'), heading: q('#why-heading'), text: q('#why-text'), form: q('#why-form'),
    answer: q('#why-answer'), send: q('#why-send'), later: q('#why-later'),
    rules: q('#rules'), summary: q('#rules summary'), list: q('#rule-list'),
  };
  let rules = [];
  let questions = [];
  let view = { mode: 'day', isToday: true };
  let shown = null;     // the question on screen
  let sending = false;
  let armed = null;     // the rule whose Remove was tapped once

  const openQuestion = () => {
    const done = new Set(doneIds());
    return questions.find((x) => !done.has(keyOf(x.id, x.text))) ?? null;
  };

  function render() {
    const question = view.mode === 'day' && view.isToday ? openQuestion() : null;
    el.why.hidden = !question;
    if (question) {
      if (shown?.id !== question.id) el.answer.value = '';
      el.heading.textContent = question.kind === 'removed' ? 'Why did you remove this?' : 'Why did you move this?';
      el.text.textContent = question.text;
      el.send.disabled = sending || !el.answer.value.trim();
    }
    shown = question;
    drawRules();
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
      const [prefs, asked] = await Promise.all([PREFERENCES_PATH, QUESTIONS_PATH].map((path) => getFile(fetchFn, { ...s, path })));
      if (prefs.ok) rules = parsePreferences(prefs.text);
      else if (prefs.kind === 'missing') rules = [];
      if (asked.ok) questions = parseQuestions(asked.text);
      else if (asked.kind === 'missing') questions = [];
      render();
    },
    draw(next) {
      view = next;
      armed = null;
      render();
    },
  };
}
