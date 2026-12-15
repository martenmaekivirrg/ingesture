import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSuggestions, suggestionRequest } from '../lib/suggestions.mjs';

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

test('suggestionRequest builds yes, no and edit', () => {
  const s = { id: 's1', text: 'Move reading to 21:30' };
  assert.equal(suggestionRequest(s, 'yes'), 'suggestion s1 yes (Move reading to 21:30)');
  assert.equal(suggestionRequest(s, 'no'), 'suggestion s1 no (Move reading to 21:30)');
  assert.equal(suggestionRequest(s, { edit: 'Move it to 21:00' }), 'suggestion s1 edit (Move reading to 21:30): Move it to 21:00');
  assert.equal(suggestionRequest(s, { edit: 'Move it\n to  21:00 ' }), 'suggestion s1 edit (Move reading to 21:30): Move it to 21:00');
});
