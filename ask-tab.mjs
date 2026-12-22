// The Ask tab: a question about the vault goes out as a capture with `source: ask`; the filing
// routine writes the answer to ask/YYYY/MM/<stem>.md and this tab picks it up. The phone keeps
// its last 10 questions (and their answers, for reading offline) in localStorage.

import { getFile, listDir } from './lib/github.mjs';
import { answerPath, parseAnswer, askState, renderAnswer, rememberQuestion, askCheckMs, answerFolders, unknownAnswers, mergeElsewhere } from './lib/ask.mjs';
import { reviewPath, reviewWeeks, parseReview, decisionsText } from './lib/review.mjs';
import { todayTallinn } from './lib/schedule.mjs';

const ASK_KEY = 'ingesture.ask';

export const ASK_COPY = {
  sent: '✓ asked — the answer comes in a few minutes',
  waiting: 'waiting',
  unsent: 'not sent yet',
  late: 'no answer yet',
  empty: 'Answers come from your notes only, a few minutes after you ask. Try: “What did Maltz say about self-image?”',
  sources: 'From your notes:',
  noSources: 'none',
  kinds: { broken: 'Broken link', review: 'Review', orphan: 'Orphan' },
  keep: 'Keep',
  fix: 'Fix',
  sentDecision: 'sent',
  toCheck: (n) => `${n} note${n === 1 ? '' : 's'} to check`,
  sendDecisions: (n) => `Send ${n} decision${n === 1 ? '' : 's'}`,
};

const reviewKey = (week) => `ingesture.review.${week}`;
function readReview(week) {
  try { return { decisions: {}, sent: [], ...JSON.parse(localStorage.getItem(reviewKey(week)) || '{}') }; } catch { return { decisions: {}, sent: [] }; }
}
function writeReview(week, value) {
  try { localStorage.setItem(reviewKey(week), JSON.stringify(value)); } catch { /* private mode: this session only */ }
}
const noteName = (path) => path.split('/').pop().replace(/\.md$/, '');

function readList() {
  try { return JSON.parse(localStorage.getItem(ASK_KEY) || '[]'); } catch { return []; }
}
function writeList(list) {
  try { localStorage.setItem(ASK_KEY, JSON.stringify(list)); } catch { /* private mode: this session only */ }
}

// `2026-12-07T18:05:40+02:00` is already Tallinn wall time: its clock part is what he saw.
const clock = (iso) => String(iso ?? '').slice(11, 16);

function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  node.append(...children.filter(Boolean));
  return node;
}

/** One block of the answer as elements; every piece of text goes in through textContent. */
function blockNode(block) {
  const runs = block.runs.map((r) => {
    if (r.bold) return h('strong', { text: r.text });
    if (r.link) return h('span', { class: 'answer-link', text: r.text });
    return document.createTextNode(r.text);
  });
  return h(block.type === 'li' ? 'li' : 'p', {}, ...runs);
}

/**
 * @param {{ root: HTMLElement, sheet: HTMLDialogElement, getSettings(): object, fetchFn: Function,
 *   setStatus(text: string, kind?: string): void,
 *   enqueueQuestion(text: string): Promise<{ id: string, stem: string }>, sendQueued(): Promise<void>,
 *   enqueueRequest(text: string): Promise<void> }} deps
 */
export function createAskTab({ root, sheet, getSettings, fetchFn, setStatus, enqueueQuestion, sendQueued, enqueueRequest }) {
  const q = (sel) => root.querySelector(sel);
  const el = {
    text: q('#ask-text'), send: q('#ask-send'),
    box: q('#questions'), list: q('#question-list'), empty: q('#ask-empty'),
    review: q('#review'), reviewHeading: q('#review-heading'), reviewList: q('#review-list'), reviewSend: q('#review-send'),
  };
  el.empty.textContent = ASK_COPY.empty;
  const sh = {
    title: sheet.querySelector('#answer-sheet-title'), time: sheet.querySelector('.sheet-time'),
    body: sheet.querySelector('.sheet-body'), close: sheet.querySelector('.sheet-close'),
  };
  let timer = null;
  let checking = false;
  // Set by show(): the folder scan for questions sent from elsewhere runs once per tab show,
  // never on the 5 s fast loop (it costs a listing per folder).
  let scanElsewhere = false;

  // ---------- the list ----------

  function draw() {
    const list = readList();
    const now = Date.now();
    el.list.replaceChildren(...list.map((entry) => {
      const state = askState(entry, now);
      const when = state === 'answered' ? `answered · ${clock(entry.answer.answered)}`
        : state === 'late' ? ASK_COPY.late : ASK_COPY.waiting;
      const li = h('li', { 'data-state': state });
      const text = h('span', { class: 'req-text', text: entry.text });
      const whenNode = h('span', { class: 'req-when', text: when });
      if (state === 'answered') {
        li.append(h('button', { class: 'question-open', type: 'button', onclick: () => openAnswer(entry) }, text, whenNode));
      } else {
        li.append(text, whenNode);
        if (state === 'unsent') li.append(h('span', { class: 'req-changed', text: ASK_COPY.unsent }));
      }
      return li;
    }));
    el.box.hidden = !list.length;
    el.empty.hidden = !!list.length;
  }

  function update(id, change) {
    const list = readList();
    const entry = list.find((e) => e.id === id);
    if (!entry) return;
    writeList(rememberQuestion(list, { ...entry, ...change }));
  }

  // ---------- answers ----------

  // Sent and not answered yet (a late one too: its run may still come).
  const waitingEntries = () => readList().filter((e) => ['waiting', 'late'].includes(askState(e, Date.now())));

  async function check() {
    clearTimeout(timer);
    timer = null;
    const s = getSettings();
    if (!s.token || checking) return;
    checking = true;
    try {
      for (const entry of waitingEntries()) {
        const r = await getFile(fetchFn, { ...s, path: answerPath(entry.stem) });
        if (!r.ok) continue; // missing: still waiting; offline or another error: try again later
        const answer = parseAnswer(r.text);
        if (answer) update(entry.id, { answer });
      }
      if (scanElsewhere) {
        scanElsewhere = false;
        await addElsewhere(s);
      }
    } finally {
      checking = false;
      draw();
      const waiting = waitingEntries();
      if (waiting.length) timer = setTimeout(() => { if (visible()) check(); }, askCheckMs(waiting, Date.now()));
    }
  }

  // Questions sent from the widget never entered this phone's list: list the recent answer files
  // it does not know and add them as already answered. Nothing here sends or queues anything.
  async function addElsewhere(s) {
    const now = Date.now();
    const entries = [];
    for (const folder of answerFolders(now)) {
      const r = await listDir(fetchFn, { ...s, path: folder });
      if (r.ok) entries.push(...r.entries);
    }
    // Newest first; the whole batch is merged and written once, and never pushes out this
    // phone's own unanswered questions (see mergeElsewhere).
    const found = [];
    for (const path of unknownAnswers(readList(), entries, now)) {
      const r = await getFile(fetchFn, { ...s, path });
      if (!r.ok) continue;
      const answer = parseAnswer(r.text);
      if (!answer) continue;
      const stem = path.split('/').pop().replace(/\.md$/, '');
      found.push({ id: stem, stem, text: answer.question, sent: true, sentAt: answer.asked, asked: answer.asked, answer, from: 'elsewhere' });
    }
    // Read the list again: a question may have been sent or answered while the files loaded.
    if (found.length) writeList(mergeElsewhere(readList(), found));
  }

  const visible = () => document.visibilityState === 'visible' && !root.hidden;
  document.addEventListener('visibilitychange', () => { if (visible()) check(); });

  // ---------- the answer sheet ----------

  // Back on the phone closes the sheet (as the block sheet does): opening adds a history entry.
  let steppingBack = false;
  window.addEventListener('popstate', () => {
    if (steppingBack) { steppingBack = false; return; }
    if (sheet.open) sheet.close();
  });
  sheet.addEventListener('close', () => {
    if (history.state?.answer) { steppingBack = true; history.back(); }
  });
  sh.close.addEventListener('click', () => sheet.close());
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });

  function openAnswer(entry) {
    const a = entry.answer;
    sh.title.textContent = a.question || entry.text;
    sh.time.textContent = `answered · ${clock(a.answered)}`;
    const blocks = [];
    let ul = null;
    for (const b of renderAnswer(a.body)) {
      if (b.type === 'li') {
        if (!ul) { ul = h('ul', { class: 'answer-list' }); blocks.push(ul); }
        ul.append(blockNode(b));
      } else {
        ul = null;
        blocks.push(blockNode(b));
      }
    }
    const sources = h('div', { class: 'answer-sources' },
      h('p', { class: 'answer-sources-heading', text: ASK_COPY.sources }),
      a.sources.length ? h('ul', {}, ...a.sources.map((name) => h('li', { text: name })))
        : h('p', { text: ASK_COPY.noSources }));
    sh.body.replaceChildren(h('div', { class: 'answer-text' }, ...blocks), sources);
    sh.body.scrollTop = 0;
    if (!sheet.open) {
      sheet.showModal();
      history.pushState({ answer: true }, '');
    }
  }

  // ---------- the Review list ----------
  // The newest review file's open items. Keep and Fix are collected on the phone and sent as one
  // Schedule request; the schedule routine applies them and ticks the items in the file.

  let review = null; // { week, items } of the file on screen

  async function loadReview() {
    const s = getSettings();
    if (!s.token) return;
    for (const week of reviewWeeks(todayTallinn(new Date()))) {
      const r = await getFile(fetchFn, { ...s, path: reviewPath(week) });
      if (r.ok) {
        review = { week, items: parseReview(r.text).items.filter((i) => i.state === 'open') };
        // An item the file no longer lists as open was handled: forget that it was sent.
        const saved = readReview(week);
        const open = new Set(review.items.map((i) => i.id));
        writeReview(week, { decisions: saved.decisions, sent: saved.sent.filter((id) => open.has(id)) });
        break;
      }
      if (r.kind !== 'missing') return; // offline or another error: keep what is on screen
      review = null;
    }
    drawReview();
  }

  function setDecision(id, decision) {
    const saved = readReview(review.week);
    if (decision) saved.decisions[id] = decision;
    else delete saved.decisions[id];
    writeReview(review.week, saved);
  }

  function drawReview() {
    if (!review || !review.items.length) { el.review.hidden = true; return; }
    const saved = readReview(review.week);
    el.reviewList.replaceChildren(...review.items.map((item) => {
      const decision = saved.decisions[item.id];
      const li = h('li', { 'data-id': item.id, 'data-kind': item.kind },
        h('p', { class: 'review-what' },
          h('span', { class: 'review-kind', text: ASK_COPY.kinds[item.kind] ?? item.kind }),
          h('span', { class: 'review-note', text: noteName(item.path) })),
        h('p', { class: 'review-suggestion', text: item.suggestion || item.text }));
      if (saved.sent.includes(item.id)) {
        li.append(h('p', { class: 'review-sent', text: ASK_COPY.sentDecision }));
        return li;
      }
      const choose = (action) => () => {
        const now = readReview(review.week).decisions[item.id];
        setDecision(item.id, now?.action === action ? null : { action, text: action === 'fix' ? item.suggestion : undefined });
        drawReview();
        if (action === 'fix') el.reviewList.querySelector(`li[data-id="${item.id}"] input`)?.focus();
      };
      li.append(h('div', { class: 'review-actions' },
        h('button', { type: 'button', class: 'review-btn', 'aria-pressed': String(decision?.action === 'keep'), onclick: choose('keep') }, ASK_COPY.keep),
        h('button', { type: 'button', class: 'review-btn', 'aria-pressed': String(decision?.action === 'fix'), onclick: choose('fix') }, ASK_COPY.fix)));
      if (decision?.action === 'fix') {
        const input = h('input', { class: 'reason review-fix', type: 'text', autocomplete: 'off', 'aria-label': `How to fix ${noteName(item.path)}` });
        input.value = decision.text ?? '';
        input.addEventListener('input', () => setDecision(item.id, { action: 'fix', text: input.value }));
        li.append(input);
      }
      return li;
    }));
    const pending = review.items.filter((i) => saved.decisions[i.id] && !saved.sent.includes(i.id));
    el.reviewSend.hidden = !pending.length;
    el.reviewSend.textContent = ASK_COPY.sendDecisions(pending.length);
    // Folded to one line by default, so even 10 items never push the question box off the screen.
    el.reviewHeading.textContent = ASK_COPY.toCheck(review.items.filter((i) => !saved.sent.includes(i.id)).length || review.items.length);
    el.review.hidden = false;
  }

  async function sendDecisions() {
    if (!review) return;
    const { week } = review;
    const saved = readReview(week);
    const ids = review.items.map((i) => i.id).filter((id) => saved.decisions[id] && !saved.sent.includes(id));
    if (!ids.length) return;
    const decisions = ids.map((id) => ({ id, ...saved.decisions[id] }));
    el.reviewSend.disabled = true;
    try {
      await enqueueRequest(decisionsText(week, decisions));
      const after = readReview(week);
      for (const id of ids) delete after.decisions[id];
      after.sent = [...new Set([...after.sent, ...ids])];
      writeReview(week, after);
    } catch (err) {
      setStatus(`Could not save the decisions: ${err.message}`, 'error');
    } finally {
      el.reviewSend.disabled = false;
      drawReview();
    }
  }

  el.reviewSend.addEventListener('click', sendDecisions);

  // ---------- asking ----------

  const updateSend = () => { el.send.disabled = !el.text.value.trim(); };

  async function send() {
    const text = el.text.value.trim();
    if (!text) return;
    el.text.value = '';
    updateSend();
    let item;
    try {
      item = await enqueueQuestion(text);
    } catch (err) {
      el.text.value = text;
      updateSend();
      setStatus(`Could not save the question: ${err.message}`, 'error');
      return;
    }
    writeList(rememberQuestion(readList(), { id: item.id, stem: item.stem, text, asked: new Date().toISOString(), sent: false }));
    draw();
    await sendQueued(); // reports back through uploaded(), which marks it sent
  }

  el.text.addEventListener('input', updateSend);
  el.send.addEventListener('click', send);

  return {
    async show() {
      draw();
      drawReview();
      scanElsewhere = true;
      await Promise.all([check(), loadReview()]);
    },
    /** The queue uploaded these items: mark the questions among them sent, under their final stem. */
    uploaded(list = []) {
      let changed = false;
      for (const u of list) {
        if (u.kind !== 'ask') continue;
        update(u.id, { sent: true, stem: u.stem, sentAt: new Date().toISOString() });
        changed = true;
      }
      if (changed) { draw(); check(); }
    },
  };
}
