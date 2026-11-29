import test from 'node:test';
import assert from 'node:assert/strict';
import { answerToHtml } from './insertText.js';

test('splits paragraphs, keeps single newlines as br, escapes html', () => {
  assert.equal(answerToHtml('a <b>\nc\n\nd & e'), '<p>a &lt;b&gt;<br>c</p><p>d &amp; e</p>');
});
test('strips emphasis and heading markers, keeps citations', () => {
  assert.equal(
    answerToHtml('## Title\n\n**Bold** and *it* and __u__ [Doc, p. 3]'),
    '<p>Title</p><p>Bold and it and u [Doc, p. 3]</p>'
  );
});
test('empty input gives empty string', () => {
  assert.equal(answerToHtml('  \n '), '');
});
