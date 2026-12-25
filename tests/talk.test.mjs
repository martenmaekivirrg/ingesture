import test from 'node:test';
import assert from 'node:assert/strict';
import { isReorganize, routeOf, mergeTalk, whenOf, boxLabel } from '../lib/talk.mjs';

test('a question about his notes goes to the notes', () => {
  for (const t of ['What did Maltz say about self-image?', 'how many sets do I do on legs day?', 'Mida Holiday egost ütles?', 'Which book talks about habits', 'Kuidas ma keskendun?']) assert.equal(routeOf(t), 'ask', t);
});

test('anything about the plan goes to the planner', () => {
  for (const t of ['Friends 19:30-20:30, move the rest', 'party tomorrow evening', 'Can you move the gym to Friday?', 'Do I have time for a run today?', 'When is my next gym?', 'Kas ma jõuan homme trenni?', 'I am tired', 'What should I do now?']) assert.equal(routeOf(t), 'schedule', t);
});

test('the day of a message is said only when it is not today', () => {
  assert.equal(whenOf('2026-12-07-180211-ask', '2026-12-07'), '18:02');
  assert.equal(whenOf('2026-12-05-090000-text-2', '2026-12-07'), 'Sat 5.12, 09:00');
  assert.equal(whenOf('odd', '2026-12-07'), '');
});

const NOW = Date.parse('2026-12-07T16:05:00Z');

test('requests, questions and notes stand in one conversation, oldest first', () => {
  const talk = mergeTalk({
    requests: [{ stem: '2026-12-07-170000-schedule', state: 'handled', text: 'Friends 19:30', changed: 'Dinner moved' }, { stem: '2026-12-07-180400-schedule', state: 'waiting', text: 'Re-plan' }],
    questions: [{ id: 'q', stem: '2026-12-07-180211-ask', text: 'What?', sent: true, asked: '2026-12-07T16:02:11Z' }],
    captures: [{ id: 'c', stem: '2026-12-06-100000-text', text: 'Idea', sent: true }],
    outbox: [],
  }, NOW);
  assert.deepEqual(talk.map((m) => [m.kind, m.state, m.text]), [
    ['ingest', 'sent', 'Idea'], ['schedule', 'handled', 'Friends 19:30'], ['ask', 'waiting', 'What?'], ['schedule', 'waiting', 'Re-plan'],
  ]);
  assert.equal(talk[1].reply, 'Dinner moved');
});

test('a request just sent shows at once, and not twice when GitHub lists it', () => {
  const outbox = [{ id: 'a', stem: '2026-12-07-180400-schedule', text: 'Re-plan', sent: true }, { id: 'b', stem: '2026-12-07-180430-schedule', text: 'Later', sent: false }];
  const talk = mergeTalk({ requests: [{ stem: '2026-12-07-180400-schedule', state: 'handled', text: 'Re-plan', changed: '' }], questions: [], captures: [], outbox }, NOW);
  assert.deepEqual(talk.map((m) => m.state), ['handled', 'unsent']);
});

test('the footer box: his draft first, then what waits for him', () => {
  assert.equal(boxLabel({ draft: ' Buy milk ', questions: 2, answers: 1 }), 'Buy milk');
  assert.equal(boxLabel({ draft: '', questions: 1, answers: 1 }), '1 question for you');
  assert.equal(boxLabel({ draft: '', questions: 3, answers: 0 }), '3 questions for you');
  assert.equal(boxLabel({ draft: '', questions: 0, answers: 2 }), '2 new answers');
  assert.equal(boxLabel({ draft: '', questions: 0, answers: 0 }), 'Write anything…');
});

test('what the app or the calendar check sent is not something he typed', () => {
  const requests = ['Calendar changed (1 moved)', 'Skipped "Gym" (16:30)', 're-plan from my calendar', 'Friends 19:30'].map((text, i) => ({ stem: `2026-12-07-17000${i}-schedule`, state: 'handled', text, changed: '' }));
  const talk = mergeTalk({ requests, questions: [], captures: [], outbox: [] }, NOW);
  assert.deepEqual(talk.map((m) => [m.auto, m.typed]), [[true, false], [false, false], [false, false], [false, true]]);
});

test('asking to reorganize the day, with nothing else in the message', () => {
  for (const t of ['reorganize my day', 'Reorganise the day.', 'replan', 'Re-plan my day!', 'reorganize today', 'reorganize my day today', 'replan today', 'plan my day again', 'korralda päev ümber', 'Korralda mu päev ümber']) assert.equal(isReorganize(t), true, t);
  for (const t of ['reorganize, gym at 6', 'plan my day', 're-plan from my calendar', 'do not replan', '']) assert.equal(isReorganize(t), false, t);
});

test('a reorganize that ran on the phone stands in the conversation with what came of it', () => {
  const [m] = mergeTalk({ requests: [], questions: [], captures: [], outbox: [], reorganized: [{ id: 'r', stem: '2026-12-07-180000', text: 'replan', reply: 'The day fits as it is.' }] }, NOW);
  assert.deepEqual([m.kind, m.state, m.text, m.reply, m.typed], ['schedule', 'handled', 'replan', 'The day fits as it is.', false]);
});
