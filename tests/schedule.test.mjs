import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { todayTallinn, addDays, dayPath, parseDay, setState, applyTicks } from '../lib/schedule.mjs';

const FIXTURE = readFileSync(new URL('../fixtures/schedule/2026-11-28.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('parseDay reads the fixture', () => {
  const d = parseDay(FIXTURE);
  assert.equal(d.date, '2026-11-28');
  assert.equal(d.revision, 2);
  assert.equal(d.items.length, 4);
  assert.deepEqual(d.items[0], {
    id: 'e1', state: 'open', text: '17:00–18:00 Essay writing (Cambridge) · 2×25',
    start: '17:00', end: '18:00', section: 'schedule',
  });
  const e3 = d.items.find((i) => i.id === 'e3');
  assert.equal(e3.state, 'skipped');
  assert.equal(e3.reason, 'town with friends');
  assert.equal(d.items.find((i) => i.id === 'e2').state, 'done');
  const t1 = d.items.find((i) => i.id === 't1');
  assert.equal(t1.section, 'goals');
  assert.equal(t1.start, undefined);
  assert.match(d.notes, /^Why the schedule looks like this today/);
});

test('parseDay defaults when front matter is missing', () => {
  const d = parseDay('- [ ] hello %%id:a1%%\n');
  assert.equal(d.date, null);
  assert.equal(d.revision, 0);
  assert.equal(d.items.length, 1);
});

test('todayTallinn uses Tallinn date across UTC midnight and DST', () => {
  assert.equal(todayTallinn(new Date('2026-11-27T22:30:00Z')), '2026-11-28');
  assert.equal(todayTallinn(new Date('2026-03-28T22:30:00Z')), '2026-03-29');
  assert.equal(todayTallinn(new Date('2026-10-24T21:30:00Z')), '2026-10-25');
});

test('addDays crosses month and year', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2026-03-01', -1), '2026-02-28');
});

test('dayPath', () => {
  assert.equal(dayPath('2026-11-28'), 'schedule/days/2026-11-28.md');
});

test('setState ticks one line and nothing else', () => {
  const out = setState(FIXTURE, 'e1', 'done');
  const a = FIXTURE.split('\n');
  const b = out.split('\n');
  assert.equal(a.length, b.length);
  const diff = a.map((l, i) => i).filter((i) => a[i] !== b[i]);
  assert.equal(diff.length, 1);
  assert.ok(b[diff[0]].startsWith('- [x] '));
  assert.ok(b[diff[0]].includes('id:e1'));
});

test('setState skipped writes the reason into meta; open removes it', () => {
  const skipped = setState(FIXTURE, 'e1', 'skipped', 'rain');
  const line = skipped.split('\n').find((l) => l.includes('id:e1'));
  assert.ok(line.startsWith('- [-] '));
  assert.ok(line.includes('skip:"rain"'));
  assert.equal(parseDay(skipped).items[0].reason, 'rain');
  const reopened = setState(skipped, 'e1', 'open');
  const line2 = reopened.split('\n').find((l) => l.includes('id:e1'));
  assert.ok(line2.startsWith('- [ ] '));
  assert.ok(!line2.includes('skip:'));
  assert.equal(reopened, FIXTURE);
  // existing reason is replaced, not duplicated
  const replaced = setState(FIXTURE, 'e3', 'skipped', 'ill');
  assert.equal(replaced.match(/skip:/g).length, 1);
  assert.ok(replaced.includes('skip:"ill"'));
});

test('setState keeps unknown lines and CRLF untouched', () => {
  const lines = FIXTURE.split('\n');
  lines.splice(5, 0, 'random user line', '- [ ] item without meta');
  const crlf = lines.join('\r\n');
  const out = setState(crlf, 'e2', 'open');
  const a = crlf.split('\r\n');
  const b = out.split('\r\n');
  assert.equal(a.length, b.length);
  const diff = a.map((l, i) => i).filter((i) => a[i] !== b[i]);
  assert.equal(diff.length, 1);
  assert.ok(b[diff[0]].startsWith('- [ ] 18:00'));
  assert.equal(out.replace(/\r\n/g, '').includes('\n'), false);
  assert.ok(b.includes('random user line'));
  assert.ok(b.includes('- [ ] item without meta'));
});

test('setState on an unknown id returns the text unchanged', () => {
  assert.equal(setState(FIXTURE, 'nope', 'done'), FIXTURE);
});

test('applyTicks reports ids missing from the newer revision', () => {
  const r = applyTicks(FIXTURE, { e1: { state: 'done' }, gone: { state: 'done' } });
  assert.deepEqual(r.missing, ['gone']);
  assert.equal(parseDay(r.text).items[0].state, 'done');
});

test('setState ignores an invalid state and leaves the text unchanged', () => {
  assert.equal(setState(FIXTURE, 'e1', 'bogus'), FIXTURE);
  assert.equal(setState(FIXTURE, 'e1', undefined), FIXTURE);
  assert.equal(setState('- [ ] a %%id:x1%%', 'x1', 'bogus'), '- [ ] a %%id:x1%%');
});

test('setState keeps each line ending in a mixed LF/CRLF file', () => {
  const lines = FIXTURE.split('\n');
  const mixed = lines.map((l, i) => (i === lines.length - 1 ? l : l + (i % 2 ? '\r\n' : '\n'))).join('');
  for (const id of ['e1', 'e2']) {
    const out = setState(mixed, id, 'skipped', 'x');
    assert.notEqual(out, mixed);
    assert.equal(parseDay(out).items.find((i) => i.id === id).state, 'skipped');
    const a = mixed.split(/(?<=\n)/);
    const b = out.split(/(?<=\n)/);
    assert.equal(a.length, b.length);
    const diff = a.map((l, i) => i).filter((i) => a[i] !== b[i]);
    assert.equal(diff.length, 1);
    assert.equal(a[diff[0]].endsWith('\r\n'), b[diff[0]].endsWith('\r\n'));
  }
});

test('setState never lets %% into the meta, however many percent signs', () => {
  const out = setState(FIXTURE, 'e1', 'skipped', '50%%% done');
  const line = out.split('\n').find((l) => l.includes('id:e1'));
  assert.equal(line.match(/%%/g).length, 2);
  const item = parseDay(out).items[0];
  assert.equal(item.state, 'skipped');
  assert.equal(item.reason, '50% done');
});
