import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewPath, reviewWeeks, parseReview, decisionsText } from '../lib/review.mjs';

// The review file the Sunday schedule run writes (design 2b.6).
const REVIEW = `---
week: 2026-W50
generated: 2026-12-13T06:32:10+02:00
---
- [ ] Broken link \`[[Desireable difficulties]]\` in concepts/Failure as feedback.md → link to [[Desirable difficulties]] %%id:r1 kind:broken path:"concepts/Failure as feedback.md"%%
- [ ] #review in books/The Daily Laws.md: "Law 3" → keep it, it belongs in chapter 3 %%id:r2 kind:review path:"books/The Daily Laws.md"%%
- [x] Orphan concepts/Density of opportunity.md → link it from [[Standing out through smart effort]] %%id:r3 kind:orphan path:"concepts/Density of opportunity.md" decision:keep%%
- [-] Orphan concepts/B.md → link it from [[A]] %%id:r4 kind:orphan path:"concepts/B.md" skip:"carried to 2026-W51"%%
- a line without an id
`;

test('reviewPath names the week file in schedule/weeks', () => {
  assert.equal(reviewPath('2026-W50'), 'schedule/weeks/2026-W50-review.md');
});

test('reviewWeeks gives this week, then last week', () => {
  assert.deepEqual(reviewWeeks('2026-12-13'), ['2026-W50', '2026-W49']);
  assert.deepEqual(reviewWeeks('2026-12-14'), ['2026-W51', '2026-W50']);
  assert.deepEqual(reviewWeeks('2027-01-01'), ['2026-W53', '2026-W52']);
});

test('parseReview reads each item: kind, path, text, suggestion, state', () => {
  for (const text of [REVIEW, REVIEW.replace(/\n/g, '\r\n')]) {
    const r = parseReview(text);
    assert.equal(r.week, '2026-W50');
    assert.equal(r.items.length, 4);
    const [r1, r2, r3, r4] = r.items;
    assert.deepEqual(r1, {
      id: 'r1', state: 'open', kind: 'broken', path: 'concepts/Failure as feedback.md',
      text: 'Broken link `[[Desireable difficulties]]` in concepts/Failure as feedback.md',
      suggestion: 'link to [[Desirable difficulties]]',
    });
    assert.equal(r2.kind, 'review');
    assert.equal(r2.text, '#review in books/The Daily Laws.md: "Law 3"');
    assert.equal(r2.suggestion, 'keep it, it belongs in chapter 3');
    assert.equal(r3.state, 'done');
    assert.equal(r3.decision, 'keep');
    assert.equal(r4.state, 'skipped');
  }
});

test('parseReview of a file without frontmatter has no week', () => {
  assert.equal(parseReview('- [ ] x → y %%id:r1 kind:orphan path:"a.md"%%').week, null);
});

test('decisionsText lists the decisions in id order', () => {
  assert.equal(
    decisionsText('2026-W50', [
      { id: 'r10', action: 'keep' },
      { id: 'r2', action: 'keep' },
      { id: 'r1', action: 'fix', text: 'link to [[Desirable difficulties]]' },
    ]),
    'Vault review 2026-W50:\nr1 fix: link to [[Desirable difficulties]]\nr2 keep\nr10 keep',
  );
});

test('decisionsText flattens a fix with line breaks to one line', () => {
  assert.equal(
    decisionsText('2026-W50', [{ id: 'r1', action: 'fix', text: 'link to\n  [[A]]\r\n' }]),
    'Vault review 2026-W50:\nr1 fix: link to [[A]]',
  );
});
