import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  returnPath,
  readPendingQuestion,
  readTicketDraft,
  serializeTicketDraft,
  TICKET_DRAFT_MAX_CHARS,
  TICKET_DRAFT_TTL_MS,
} from '../lib/auth-navigation.ts';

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

test('ticket drafts enforce 8000-char limit, 2-hour expiry, and optional UUID requestId', () => {
  const now = Date.now();
  const reqId = 'e0504c69-95e2-4226-a774-73fe78887079';

  const serialized = serializeTicketDraft('Need help with invoice PDF', now, 8000, reqId);
  const parsed = readTicketDraft(serialized, now);
  assert.deepEqual(parsed, {
    value: 'Need help with invoice PDF',
    expiresAt: now + TICKET_DRAFT_TTL_MS,
    requestId: reqId,
  });

  // Enforces custom maxLength (e.g. 180 for subject) and 8000 cap.
  const longSubject = serializeTicketDraft('s'.repeat(250), now, 180);
  assert.equal(readTicketDraft(longSubject, now, 180)?.value.length, 180);
  const overMax = serializeTicketDraft('b'.repeat(9000), now, 12000);
  assert.equal(readTicketDraft(overMax, now, 12000)?.value.length, TICKET_DRAFT_MAX_CHARS);

  // Non-UUID requestId is dropped while valid text stays.
  const badReq = JSON.stringify({
    value: 'Saved text',
    expiresAt: now + 60_000,
    requestId: 'not-a-uuid',
  });
  assert.deepEqual(readTicketDraft(badReq, now), {
    value: 'Saved text',
    expiresAt: now + 60_000,
  });

  // Expired, over-TTL, malformed, or oversized payloads return null.
  for (const raw of [
    null,
    'not-json',
    JSON.stringify({ value: 'expired', expiresAt: now }),
    JSON.stringify({ value: 'past', expiresAt: now - 1 }),
    JSON.stringify({ value: 'too-far', expiresAt: now + TICKET_DRAFT_TTL_MS + 1 }),
    JSON.stringify({ value: 42, expiresAt: now + 1000 }),
    'x'.repeat(TICKET_DRAFT_MAX_CHARS * 2 + 600),
  ]) {
    assert.equal(readTicketDraft(raw, now), null);
  }
});

test('clearTicketDrafts removes every ticket draft (and nothing else) and never throws', async () => {
  const { clearTicketDrafts, TICKET_DRAFT_PREFIX } = await import(
    '../lib/auth-navigation.ts'
  );
  assert.equal(TICKET_DRAFT_PREFIX, 'cq-draft:');
  const data = new Map([
    ['cq-draft:customer:ticket:t1:reply', 'a'],
    ['cq-draft:customer:create:c1:body', 'b'],
    ['cq-draft:staff:u1:ticket:t1:resolution', 'c'],
    ['cq-ask-pending', 'keep'],
    ['theme', 'dark'],
  ]);
  const storage = {
    get length() {
      return data.size;
    },
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => data.delete(k),
  };
  clearTicketDrafts(storage);
  assert.deepEqual([...data.keys()], ['cq-ask-pending', 'theme']);

  clearTicketDrafts(null);
  clearTicketDrafts(undefined);
  clearTicketDrafts({
    get length() {
      throw new Error('SecurityError');
    },
  });
});
