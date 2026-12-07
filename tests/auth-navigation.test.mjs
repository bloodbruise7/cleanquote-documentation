import assert from 'node:assert/strict';
import { test } from 'node:test';
import { returnPath, readPendingQuestion } from '../lib/auth-navigation.ts';

test('sign-in preserves only authorized portal destinations, safe guide paths, and recognized identifiers', () => {
  const id = 'e0504c69-95e2-4226-a774-73fe78887079';
  for (const [input, expected] of [
    ['/docs', '/docs'],
    ['/docs/connect-stripe', '/docs/connect-stripe'],
    ['/docs/connect-stripe/', '/docs/connect-stripe'],
    ['/docs/guides/connect-stripe', '/docs/guides/connect-stripe'],
    ['/docs/../admin', '/docs'],
    ['/docs/x?y=<script>', '/docs'],
    ['/docs/connect-stripe#fees', '/docs'],
    ['/ask?conversation=' + id, '/ask?conversation=' + id],
    ['/ask?conversation=' + id + '&q=private', '/ask?conversation=' + id],
    ['/ask?conversation=not-a-uuid', '/ask'],
    ['/ask?q=private', '/ask'],
    ['/support?ticket=' + id, '/support?ticket=' + id],
    ['/support?conversation=' + id, '/support?conversation=' + id],
    ['/admin?ticket=' + id, '/admin?ticket=' + id],
    ['/admin/tickets/' + id, '/admin?ticket=' + id],
    ['/admin/settings', '/admin/settings'],
    ['/admin/doc-gaps', '/admin/doc-gaps'],
    ['/support?ticket=invalid', '/support'],
    ['//other.example', '/docs'],
    ['/\\[', '/docs'],
    ['https://other.example', '/docs'],
  ])
    assert.equal(returnPath(input), expected, `returnPath(${input})`);
});

test('tab-local search drafts expire and are limited to the Ask input size', () => {
  const now = Date.now();
  const draft = (question, expiresAt) => JSON.stringify({ question, expiresAt });
  assert.equal(
    readPendingQuestion(
      draft('Question about recurring visits', now + 300000),
      now,
    ),
    'Question about recurring visits',
  );
  assert.equal(
    readPendingQuestion(draft('x'.repeat(260), now + 600), now).length,
    256,
  );
  assert.equal(
    readPendingQuestion(draft('y'.repeat(1850), now + 600), now, 1800).length,
    1800,
  );
  for (const value of [
    null,
    'unparsed',
    draft('private', now),
    draft('old', now - 1),
    draft('invalid', now + 400000),
  ]) {
    assert.equal(readPendingQuestion(value, now), '');
  }
});
