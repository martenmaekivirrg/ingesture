import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileExt, originalExt, tooLarge, isImage } from '../lib/fileupload.mjs';

test('fileExt', () => {
  assert.equal(fileExt('Küpsuseksam.pptx'), 'pptx');
  assert.equal(fileExt('Plan.PDF'), 'pdf');
  assert.equal(fileExt('my plan (final).docx'), 'docx');
  assert.equal(fileExt('README'), 'bin');
  assert.equal(fileExt('.env'), 'bin');
});

test('originalExt keeps a Markdown original apart from its capture', () => {
  assert.equal(originalExt('plan.md'), 'markdown');
  assert.equal(originalExt('Notes.MD'), 'markdown');
  assert.equal(originalExt('x.pdf'), 'pdf');
  assert.equal(originalExt('README'), 'bin');
});

test('tooLarge at 25 MB', () => {
  assert.equal(tooLarge(25 * 1024 * 1024), false);
  assert.equal(tooLarge(25 * 1024 * 1024 + 1), true);
});

test('isImage', () => {
  assert.equal(isImage('image/png'), true);
  assert.equal(isImage('application/pdf'), false);
  assert.equal(isImage(''), false);
});
