import assert from 'node:assert/strict';
import { test } from 'node:test';
import { returnPath, readPendingQuestion } from '../lib/auth-navigation.ts';

test('sign-in preserves only authorized portal destinations and recognized ticket identifiers', () => {
  const id = 'e0504c69-95e2-4226-a774-73fe78887079';
  for (const [input, expected] of [
    ['/support?ticket=' + id, '/support?ticket=' + id],
    ['/support?conversation=' + id, '/support?conversation=' + id],
    ['/admin?ticket=' + id, '/admin?ticket=' + id],
    ['/admin/tickets/' + id, '/admin?ticket=' + id],
    ['/admin/settings', '/admin/settings'], ['/admin/doc-gaps', '/admin/doc-gaps'],
    ['/support?ticket=invalid', '/support'], ['/ask?q=private', '/ask'],
    ['//other.example', '/docs'], ['/\\[', '/docs'], ['https://other.example', '/docs'],
  ]) assert.equal(returnPath(input), expected);
});

test('tab-local search drafts expire and are limited to the Ask input size', () => {
  const now = Date.now();
  const draft = (question, expiresAt) => JSON.stringify({ question, expiresAt });
  assert.equal(readPendingQuestion(draft('Question about recurring visits', now + 300000), now), 'Question about recurring visits');
  assert.equal(readPendingQuestion(draft('x'.repeat(260), now + 600), now).length, 256);
  for (const value of [null, 'unparsed', draft('private', now), draft('old', now - 1), draft('invalid', now + 400000)]) {
    assert.equal(readPendingQuestion(value, now), '');
  }
});
