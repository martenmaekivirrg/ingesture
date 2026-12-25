import { test } from 'node:test';
import assert from 'node:assert/strict';
import { utf8ToBase64 } from '../lib/capture.mjs';
import { dayPath } from '../lib/schedule.mjs';

const kept = new Map();
globalThis.localStorage = {
  get length() { return kept.size; }, key: (n) => [...kept.keys()][n] ?? null,
  getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, String(v)); }, removeItem: (k) => { kept.delete(k); },
};
const { createDayFiles } = await import('../day-files.mjs');

const DAY = '2026-12-24';
const NEXT = '2026-12-25';
const fileOf = (day) => ['---', `date: ${day}`, '---', '- [ ] 09:00–09:30 Walk %%id:e1 routine:walk%%', '- [ ] 10:00–11:00 Essay %%id:e2 routine:essay%%', ''].join('\n');
const settle = async () => { for (let n = 0; n < 10; n++) await new Promise((done) => { setImmediate(done); }); };

/** The day files over a pretend GitHub. `hold()`: from now on a save hangs until `letGo()`. */
function setup() {
  kept.clear();
  const texts = new Map([DAY, NEXT].map((d) => [dayPath(d), fileOf(d)]));
  const held = [];
  const g = { texts, puts: 0, down: false, isHeld: false, hold: () => { g.isHeld = true; }, letGo: () => { g.isHeld = false; for (const go of held.splice(0)) go(); } };
  const fetchFn = async (url, init = {}) => {
    const path = decodeURIComponent(new URL(url).pathname).split('/contents/')[1];
    if (g.down) throw new TypeError('network');
    if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ path, sha: String(g.puts), encoding: 'base64', content: utf8ToBase64(texts.get(path)) }));
    if (g.isHeld) await new Promise((go) => { held.push(go); });
    g.puts += 1;
    texts.set(path, Buffer.from(JSON.parse(init.body).content, 'base64').toString('utf8'));
    return new Response(JSON.stringify({ content: { path } }), { status: 201 });
  };
  g.files = createDayFiles({ getSettings: () => ({ owner: 'o', repo: 'r', branch: 'main', token: 't' }), fetchFn, setStatus() {}, onChange() {} });
  g.tick = (day, id) => g.files.storeTick(day, { id, state: 'open' }, 'done');
  g.isDone = (day, id) => new RegExp(`- \\[x\\][^\\n]*id:${id} `).test(texts.get(dayPath(day)));
  return g;
}

test('who asks for a save during another one waits until his own change is in the file', async () => {
  const g = setup();
  g.tick(DAY, 'e1');
  g.hold();
  const first = g.files.save(DAY);
  await settle();
  g.tick(DAY, 'e2');
  g.tick(NEXT, 'e1');
  const ended = [];
  const others = [DAY, NEXT, DAY].map((d, i) => g.files.save(d).then(() => ended.push([i, g.isDone(DAY, 'e2'), g.isDone(NEXT, 'e1')])));
  await settle();
  assert.deepEqual(ended, []);
  g.letGo();
  await Promise.all([first, ...others]);
  assert.ok(ended.filter(([i]) => i !== 1).every(([, same]) => same));
  assert.ok(ended.find(([i]) => i === 1)[2]);
  assert.equal(g.puts, 3); // two asked for the same day at the same time: one save has both
});

test('a save that cannot get through holds up nobody', async () => {
  const g = setup();
  g.tick(DAY, 'e1');
  g.down = true;
  const [one, two] = [g.files.save(DAY), g.files.save(NEXT)];
  await Promise.all([one, two]);
  g.down = false;
  await g.files.save(DAY);
  assert.ok(g.isDone(DAY, 'e1'));
});
