import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerPath, parseAnswer, askState, renderAnswer, rememberQuestion, ASK_LATE_MS, ASK_KEEP, answerFolders, unknownAnswers, mergeElsewhere } from '../lib/ask.mjs';

// The answer file the filing routine writes (design 1b).
const ANSWER = `---
type: answer
asked: 2026-12-07T18:02:11+02:00
answered: 2026-12-07T18:05:40+02:00
question: "What did Maltz say about self-image?"
---
Maltz says your self-image sets the limits of what you achieve.

- **Change it through imagination:** rehearse the new picture.

## Allikad
- [[Psycho-Cybernetics]]: chapter 2, the self-image as a thermostat
- [[Self-image]]
`;

test('answerPath puts the answer in ask/YYYY/MM', () => {
  assert.equal(answerPath('2026-12-07-180211-ask'), 'ask/2026/12/2026-12-07-180211-ask.md');
  assert.equal(answerPath('2026-12-07-180211-ask-2'), 'ask/2026/12/2026-12-07-180211-ask-2.md');
});

test('parseAnswer reads question, times, body and sources', () => {
  for (const text of [ANSWER, ANSWER.replace(/\n/g, '\r\n')]) {
    const a = parseAnswer(text);
    assert.equal(a.question, 'What did Maltz say about self-image?');
    assert.equal(a.asked, '2026-12-07T18:02:11+02:00');
    assert.equal(a.answered, '2026-12-07T18:05:40+02:00');
    assert.deepEqual(a.sources, ['Psycho-Cybernetics', 'Self-image']);
    assert.match(a.body, /^Maltz says/);
    assert.doesNotMatch(a.body, /Allikad|\r/);
  }
});

test('parseAnswer unescapes a quoted question', () => {
  const a = parseAnswer(ANSWER.replace('"What did Maltz say about self-image?"', '"What is \\"flow\\"?"'));
  assert.equal(a.question, 'What is "flow"?');
});

test('parseAnswer returns null for a file that is not an answer', () => {
  assert.equal(parseAnswer('Just text'), null);
  assert.equal(parseAnswer(ANSWER.replace('type: answer', 'type: concept')), null);
});

test('parseAnswer reads "- none" as no sources', () => {
  const a = parseAnswer(ANSWER.replace(/## Allikad[\s\S]*$/, '## Allikad\n- none\n'));
  assert.deepEqual(a.sources, []);
});

test('askState: unsent, waiting, late and answered', () => {
  const asked = '2026-12-07T18:00:00+02:00';
  const t0 = Date.parse(asked);
  assert.equal(askState({ asked }, t0), 'unsent');
  assert.equal(askState({ asked, sent: true }, t0 + 29 * 60000), 'waiting');
  assert.equal(askState({ asked, sent: true }, t0 + 31 * 60000), 'late');
  assert.equal(askState({ asked, sent: true, answer: {} }, t0 + 2 * 3600000), 'answered');
  assert.equal(ASK_LATE_MS, 30 * 60 * 1000);
});

test('askState: a question sent late counts its 30 minutes from when it was sent', () => {
  const asked = '2026-12-07T18:00:00+02:00';
  const t0 = Date.parse(asked);
  const sentAt = new Date(t0 + 40 * 60000).toISOString(); // queued offline, uploaded 40 minutes later
  assert.equal(askState({ asked, sent: true, sentAt }, t0 + 45 * 60000), 'waiting');
  assert.equal(askState({ asked, sent: true, sentAt }, t0 + 71 * 60000), 'late');
});

test('renderAnswer splits paragraphs and bullets and finds bold and links', () => {
  assert.deepEqual(renderAnswer('Maltz says **self-image** rules.\n\n- See [[Self-image|the note]]'), [
    { type: 'p', runs: [{ text: 'Maltz says ' }, { text: 'self-image', bold: true }, { text: ' rules.' }] },
    { type: 'li', runs: [{ text: 'See ' }, { text: 'the note', link: true }] },
  ]);
  assert.deepEqual(renderAnswer('[[Self-image]]'), [{ type: 'p', runs: [{ text: 'Self-image', link: true }] }]);
});

test('renderAnswer joins the lines of one paragraph', () => {
  assert.deepEqual(renderAnswer('one\ntwo'), [{ type: 'p', runs: [{ text: 'one two' }] }]);
});

test('renderAnswer keeps markup as text', () => {
  assert.deepEqual(renderAnswer('<script>x</script> <b>y</b>'), [
    { type: 'p', runs: [{ text: '<script>x</script> <b>y</b>' }] },
  ]);
});

test('rememberQuestion keeps the newest 10 and replaces by id', () => {
  let list = [];
  for (let i = 1; i <= 12; i++) list = rememberQuestion(list, { id: `q${i}`, text: `${i}` });
  assert.equal(list.length, ASK_KEEP);
  assert.equal(list[0].id, 'q12');
  assert.equal(list.at(-1).id, 'q3');
  list = rememberQuestion(list, { id: 'q5', text: 'five', sent: true });
  assert.equal(list.length, ASK_KEEP);
  assert.deepEqual(list.find((e) => e.id === 'q5'), { id: 'q5', text: 'five', sent: true });
  assert.equal(list.indexOf(list.find((e) => e.id === 'q5')), 7, 'a replaced entry keeps its place');
});

// ---------- answers to questions another device sent (the widget) ----------

test('answerFolders: this month and last month in Tallinn time', () => {
  // 2026-12-31T22:30Z is 2027-01-01 00:30 in Tallinn.
  assert.deepEqual(answerFolders(Date.parse('2026-12-31T22:30:00Z')), ['ask/2027/01', 'ask/2026/12']);
  assert.deepEqual(answerFolders(Date.parse('2026-12-16T10:00:00Z')), ['ask/2026/12', 'ask/2026/11']);
});

const file = (stem, ext = 'md') => ({ name: `${stem}.${ext}`, path: `ask/x/${stem}.${ext}`, type: 'file' });
const NOW = Date.parse('2026-12-16T10:00:00Z');

test('unknownAnswers skips known stems, non-.md files and old answers', () => {
  const list = [{ id: 'a', stem: '2026-12-16-090000-ask' }];
  const entries = [
    file('2026-12-16-090000-ask'),        // known
    file('2026-12-15-120000-ask', 'txt'), // not markdown
    file('2026-12-01-120000-ask'),        // older than 7 days
    file('2026-12-12-120000-ask'),
    file('2026-12-16-100000-ask'),
    { name: 'sub', path: 'ask/x/sub', type: 'dir' },
  ];
  assert.deepEqual(unknownAnswers(list, entries, NOW, { days: 7 }), [
    'ask/x/2026-12-16-100000-ask.md',
    'ask/x/2026-12-12-120000-ask.md',
  ]);
});

test('unknownAnswers: the 7 days count in Tallinn dates, inclusive of the 7th day back', () => {
  const entries = [file('2026-12-09-000100-ask'), file('2026-12-08-235959-ask')];
  assert.deepEqual(unknownAnswers([], entries, NOW), ['ask/x/2026-12-09-000100-ask.md']);
});

test('unknownAnswers keeps the newest ASK_KEEP', () => {
  const entries = Array.from({ length: 14 }, (_, i) => file(`2026-12-15-${String(100000 + i)}-ask`));
  const out = unknownAnswers([], entries, NOW);
  assert.equal(out.length, ASK_KEEP);
  assert.equal(out[0], 'ask/x/2026-12-15-100013-ask.md');
});

// Stems are dated like the real ones: own0 is the phone's newest question, own9 its oldest, and
// every elsewhere entry is newer than every own one (the list is sorted newest first by stem).
const own = (n, extra = {}) => ({ id: `own${n}`, stem: `2026-12-15-23${String(59 - n).padStart(2, '0')}00-ask`, text: `q${n}`, sent: true, ...extra });
const elsewhere = (n) => ({ id: `el${n}`, stem: `2026-12-16-12000${n}-ask`, text: `e${n}`, sent: true, answer: { question: `e${n}` }, from: 'elsewhere' });

test('mergeElsewhere keeps an own waiting entry in a full list', () => {
  const list = [...Array.from({ length: 9 }, (_, i) => own(i, { answer: {} })), own(9)]; // oldest is waiting
  const out = mergeElsewhere(list, [elsewhere(1), elsewhere(2)]);
  assert.equal(out.length, ASK_KEEP);
  assert.ok(out.some((e) => e.id === 'own9'));
  assert.deepEqual(out.slice(0, 2).map((e) => e.id), ['el2', 'el1']);
});

test('mergeElsewhere keeps an own unsent entry and drops answered ones, oldest first', () => {
  const list = [own(0, { sent: false }), ...Array.from({ length: 9 }, (_, i) => own(i + 1, { answer: {} }))];
  const out = mergeElsewhere(list, [elsewhere(1)]);
  assert.deepEqual(out.map((e) => e.id), ['el1', 'own0', 'own1', 'own2', 'own3', 'own4', 'own5', 'own6', 'own7', 'own8']);
});

test('mergeElsewhere adds nothing that does not fit when every own entry is unanswered', () => {
  const list = Array.from({ length: 10 }, (_, i) => own(i));
  assert.deepEqual(mergeElsewhere(list, [elsewhere(1)]), list);
});

test('mergeElsewhere skips known ids and keeps newest-first order', () => {
  const out = mergeElsewhere([own(0, { answer: {} })], [elsewhere(2), elsewhere(1), own(0)]);
  assert.deepEqual(out.map((e) => e.id), ['el2', 'el1', 'own0']);
});

// ---------- the reviewer's scenario: a busy Ask day must not make the list churn ----------

const dayStem = (i) => `2026-12-16-09${String(i).padStart(2, '0')}00-ask`;

test('15 answered questions in one day: the newest 10 are kept and nothing is fetched back', () => {
  let list = [];
  for (let i = 3; i <= 17; i++) {
    list = rememberQuestion(list, { id: dayStem(i), stem: dayStem(i), text: `q${i}`, sent: true, answer: {} });
  }
  assert.deepEqual(list.map((e) => e.stem), Array.from({ length: 10 }, (_, k) => dayStem(17 - k)));
  const entries = Array.from({ length: 15 }, (_, k) => file(dayStem(3 + k)));
  // The 5 evicted answers are still in the vault, but older than the whole full list.
  assert.deepEqual(unknownAnswers(list, entries, NOW), []);
  for (let show = 0; show < 3; show++) {
    const again = mergeElsewhere(list, []);
    assert.deepEqual(again.map((e) => e.stem), list.map((e) => e.stem));
  }
});

test('rememberQuestion evicts the oldest stem, not the tail of whatever order the list had', () => {
  const full = Array.from({ length: ASK_KEEP }, (_, k) => ({ id: `e${k}`, stem: dayStem(20 + k) })); // 20 is the oldest, listed first
  const out = rememberQuestion(full, { id: 'new', stem: dayStem(50) });
  assert.equal(out[0].id, 'new');
  assert.equal(out.length, ASK_KEEP);
  assert.ok(!out.some((e) => e.id === 'e0'), 'the oldest one went');
});

test('mergeElsewhere sorts newest first before trimming, so an older incoming answer is the one dropped', () => {
  const list = Array.from({ length: ASK_KEEP }, (_, i) => own(i, { answer: {} }));
  const old = { id: 'old', stem: '2026-12-10-100000-ask', text: 'o', sent: true, answer: {}, from: 'elsewhere' };
  assert.deepEqual(mergeElsewhere(list, [old]).map((e) => e.id), list.map((e) => e.id));
});

test('unknownAnswers still fetches older answers while the list has room', () => {
  const list = [{ id: 'a', stem: dayStem(17) }];
  assert.deepEqual(unknownAnswers(list, [file(dayStem(3))], NOW), [`ask/x/${dayStem(3)}.md`]);
});
