import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerPath, parseAnswer, askState, renderAnswer, rememberQuestion, ASK_LATE_MS, ASK_KEEP } from '../lib/ask.mjs';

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
