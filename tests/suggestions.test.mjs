import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editStart, parseSuggestions, shownText, suggestionRequest } from '../lib/suggestions.mjs';

const FILE = `# Suggestions

%% One suggestion per line. %%
- [ ] Move reading to 21:30, after journaling %% id:s1 asked:2026-12-15 from:q6 target:"routines/reading/reading.md" %%
- [x] Drop stretching on Sundays %% id:s2 asked:2026-12-10 decision:yes %%
- [-] Run at 06:00 %% id:s3 asked:2026-12-10 decision:no %%
- [ ] A line without an id %% asked:2026-12-15 %%
- [ ] Gym only on Mon and Thu %% id:s4 asked:2026-12-15 from:q7 %%
`;

test('parseSuggestions returns only open lines with ids', () => {
  assert.deepEqual(parseSuggestions(FILE), [
    { id: 's1', text: 'Move reading to 21:30, after journaling' },
    { id: 's4', text: 'Gym only on Mon and Thu' },
  ]);
});

test('suggestionRequest builds yes, no and his own text', () => {
  const s = { id: 's1', text: 'Move reading to 21:30' };
  assert.equal(suggestionRequest(s, 'yes'), 'suggestion s1 yes (Move reading to 21:30)');
  assert.equal(suggestionRequest(s, 'no'), 'suggestion s1 no');
  assert.equal(suggestionRequest(s, { edit: 'Move it to 21:00' }), 'suggestion s1 yes, with: Move it to 21:00');
  assert.equal(suggestionRequest(s, { edit: 'Move it\n to  21:00 ' }), 'suggestion s1 yes, with: Move it to 21:00');
});

test('the old and the new text stand under a change to a note', () => {
  const file = [
    '- [ ] Later gym %% id:s4 asked:2026-12-15 target:"routines/gym/gym.md" section:"## When" %%',
    '  old: "- 17:00 %% earliest %% \\"after school\\""',
    '  new: "- 18:00\\n- 19:00"',
    '- [ ] Something new %% id:s5 target:"goals/Test.md" %%',
    '  old: ""',
    '  new: "- [ ] Mock exam"',
    '- [ ] Only words %% id:s6 %%',
    '',
  ].join('\r\n');
  assert.deepEqual(parseSuggestions(file), [
    { id: 's4', text: 'Later gym', target: 'routines/gym/gym.md', old: '- 17:00 %% earliest %% "after school"', new: '- 18:00\n- 19:00' },
    { id: 's5', text: 'Something new', target: 'goals/Test.md', old: '', new: '- [ ] Mock exam' },
    { id: 's6', text: 'Only words' },
  ]);
});

test('the comment of a preference is not shown, and goes back with his own text', () => {
  const s = { id: 's7', text: 'Eat later', old: '- Dinner at 19:00. %% id:p2 %%', new: '- Dinner at 19:30. %% id:p2 %%' };
  assert.equal(shownText(s.new), '- Dinner at 19:30.');
  assert.equal(editStart(s), '- Dinner at 19:30.');
  assert.equal(suggestionRequest(s, { edit: '- Dinner at 20:00.' }), 'suggestion s7 yes, with: - Dinner at 20:00. %% id:p2 %%');
});

test('Edit of a removal starts from the old text', () => {
  assert.equal(editStart({ text: 'Drop it', old: '- Old line %% id:p3 %%', new: '' }), '- Old line');
  assert.equal(editStart({ text: 'Only words' }), 'Only words');
});
