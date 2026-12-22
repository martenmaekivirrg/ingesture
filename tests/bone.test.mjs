import test from 'node:test';
import assert from 'node:assert/strict';
import { bone, boneHeight } from '../lib/bone.mjs';

test('a longer block is taller, within limits', () => {
  assert.equal(boneHeight({ start: '19:00', end: '20:00' }), 48);
  assert.equal(boneHeight({ start: '22:30', end: '22:40' }), 14);
  assert.equal(boneHeight({ start: '08:00', end: '16:00' }), 96);
  assert.equal(boneHeight({}), 24);
});

test('every state and an event look different', () => {
  const shapes = ['open', 'done', 'skipped', 'moved', 'unplaced'].map((state) => bone({ state }, 40));
  assert.equal(new Set([...shapes, bone({ kind: 'event' }, 40)]).size, 6);
});

test('a skipped event shows that it is not in the day', () => {
  assert.match(bone({ kind: 'event', state: 'moved' }, 40), /translate/);
});

test('it has no style attribute, which the page would refuse', () => {
  for (const state of ['open', 'done', 'skipped', 'moved', 'unplaced']) assert.doesNotMatch(bone({ state }, 40), /style=/);
});
