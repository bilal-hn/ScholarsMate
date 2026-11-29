import test from 'node:test';
import assert from 'node:assert/strict';
import { countPages } from './docLayout.js';

test('a one-line document is one page on Letter and A4', () => {
  assert.equal(countPages(300, 1056), 1);
  assert.equal(countPages(300, 1123), 1);
  assert.equal(countPages(0, 1056), 1);
});

test('content exactly one sheet tall is still one page, one pixel more is two', () => {
  assert.equal(countPages(1056, 1056), 1);
  assert.equal(countPages(1057, 1056), 2);
});

test('page breaks add pages even when the content is short', () => {
  assert.equal(countPages(300, 1056, 2), 3);
});

test('the larger of breaks and height wins', () => {
  assert.equal(countPages(3000, 1056, 1), 3);
});
