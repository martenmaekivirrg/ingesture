import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkText, appendText, MAX_LINK_TEXT } from '../lib/linktext.mjs';

test('linkText reads #text= from the fragment', () => {
  assert.deepEqual(linkText('?tab=schedule&focus=1', '#text=hello%20world'), { text: 'hello world', cut: false });
});

test('linkText prefers the fragment over ?text=', () => {
  assert.deepEqual(linkText('?text=query', '#text=fragment'), { text: 'fragment', cut: false });
});

test('linkText falls back to ?text= when the fragment has none', () => {
  assert.deepEqual(linkText('?tab=ask&text=from%20query', ''), { text: 'from query', cut: false });
});

test('linkText trims the text', () => {
  assert.deepEqual(linkText('', '#text=%0A%20%20hi%20there%20%0A'), { text: 'hi there', cut: false });
});

test('linkText keeps line breaks inside the text', () => {
  assert.deepEqual(linkText('', '#text=one%0Atwo'), { text: 'one\ntwo', cut: false });
});

test('linkText ignores text that is empty after trimming', () => {
  assert.equal(linkText('', '#text=%20%0A%20'), null);
  assert.equal(linkText('?text=', ''), null);
});

test('linkText gives null when there is no text at all', () => {
  assert.equal(linkText('?tab=schedule&focus=1', ''), null);
  assert.equal(linkText('', '#foo'), null);
});

test('linkText ignores an empty fragment text and uses ?text= instead', () => {
  assert.deepEqual(linkText('?text=backup', '#text=%20'), { text: 'backup', cut: false });
});

test('linkText caps the text at 2,000 characters and says it cut', () => {
  assert.equal(MAX_LINK_TEXT, 2000);
  const r = linkText('', `#text=${'a'.repeat(2500)}`);
  assert.equal(r.text.length, 2000);
  assert.equal(r.cut, true);
});

test('linkText keeps exactly 2,000 characters uncut', () => {
  const r = linkText('', `#text=${'a'.repeat(2000)}`);
  assert.equal(r.cut, false);
  assert.equal(r.text.length, 2000);
});

test('linkText counts an emoji as one character and never splits it', () => {
  const r = linkText('', `#text=${encodeURIComponent('a'.repeat(1999) + '😀😀')}`);
  assert.equal(r.cut, true);
  assert.equal(r.text, 'a'.repeat(1999) + '😀');
});

test('appendText gives the text alone when there is no draft', () => {
  assert.equal(appendText('', 'new'), 'new');
  assert.equal(appendText('  \n', 'new'), 'new');
});

test('appendText adds the text on a new line below a draft', () => {
  assert.equal(appendText('my draft', 'new'), 'my draft\nnew');
});

test('appendText adds no blank line when the draft already ends in a newline', () => {
  assert.equal(appendText('my draft\n', 'new'), 'my draft\nnew');
});
