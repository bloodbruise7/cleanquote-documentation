import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  formatUtcTimestamp,
  isReopenExpired,
  normalizeSubject,
  parseQueueFilters,
  priorityLabel,
  queueHref,
  REOPEN_WINDOW_MS,
  statusLabel,
  subjectFromConversation,
} from '../lib/ticket-view.ts';

test('subjectFromConversation prefers first non-empty search query, falls back to first user message, collapses whitespace, and truncates to 180 chars', () => {
  assert.equal(
    subjectFromConversation(
      [{ query: '   ' }, { query: '  Recurring\n  invoice\tsettings  ' }],
      [{ role: 'user', content: 'Ignored because search exists' }],
    ),
    'Recurring invoice settings',
  );

  assert.equal(
    subjectFromConversation(
      [],
      [
        { role: 'assistant', content: 'Welcome message' },
        { role: 'user', content: '   ' },
        { role: 'user', content: 'How do I\nconnect\tStripe payouts?' },
      ],
    ),
    'How do I connect Stripe payouts?',
  );

  const longQuery = 'invoice '.repeat(40);
  const truncated = subjectFromConversation([{ query: longQuery }], []);
  assert.equal(truncated.length, 180);
  assert.equal(truncated, normalizeSubject(longQuery));

  assert.equal(subjectFromConversation(null, undefined), '');
  assert.equal(subjectFromConversation([{ query: 123 }], [{ role: 'user', content: null }]), '');
});

test('statusLabel returns human-readable customer and staff labels including customer-closed tickets', () => {
  assert.equal(statusLabel('open', 'customer'), 'Open');
  assert.equal(statusLabel('waiting', 'customer'), 'Waiting on you');
  assert.equal(statusLabel('resolved', 'customer'), 'Resolved');
  assert.equal(statusLabel('resolved', 'customer', 'staff'), 'Resolved');
  assert.equal(statusLabel('resolved', 'customer', 'customer'), 'Closed');

  assert.equal(statusLabel('open', 'staff'), 'Open');
  assert.equal(statusLabel('waiting', 'staff'), 'Waiting on customer');
  assert.equal(statusLabel('resolved', 'staff'), 'Resolved');
  assert.equal(statusLabel('resolved', 'staff', 'staff'), 'Resolved');
  assert.equal(statusLabel('resolved', 'staff', 'customer'), 'Closed');
});

test('priorityLabel maps all four priority values and defaults safely', () => {
  assert.equal(priorityLabel('urgent'), 'Urgent');
  assert.equal(priorityLabel('high'), 'High');
  assert.equal(priorityLabel('normal'), 'Normal');
  assert.equal(priorityLabel('low'), 'Low');
  assert.equal(priorityLabel(undefined), 'Normal');
  assert.equal(priorityLabel('unknown'), 'Normal');
});

test('parseQueueFilters defaults to active/any/empty and whitelists valid filter params', () => {
  assert.deepEqual(parseQueueFilters({}), {
    status: 'active',
    assignee: 'any',
    priority: '',
  });
  assert.deepEqual(
    parseQueueFilters({
      status: 'bogus',
      assignee: 'someone-else',
      priority: 'critical',
    }),
    {
      status: 'active',
      assignee: 'any',
      priority: '',
    },
  );
  assert.deepEqual(
    parseQueueFilters({
      status: 'resolved',
      assignee: 'me',
      priority: 'urgent',
    }),
    {
      status: 'resolved',
      assignee: 'me',
      priority: 'urgent',
    },
  );
  assert.deepEqual(
    parseQueueFilters({
      status: 'all',
      assignee: 'unassigned',
      priority: 'high',
    }),
    {
      status: 'all',
      assignee: 'unassigned',
      priority: 'high',
    },
  );
});

test('queueHref preserves all non-default filters across pagination', () => {
  assert.equal(queueHref({}, 0), '/admin');
  assert.equal(
    queueHref({ status: 'active', assignee: 'any', priority: '' }, 0),
    '/admin',
  );
  assert.equal(
    queueHref({ status: 'active', assignee: 'any', priority: '' }, 2),
    '/admin?page=2',
  );
  assert.equal(
    queueHref({ status: 'waiting', assignee: 'me', priority: 'urgent' }, 1),
    '/admin?status=waiting&assignee=me&priority=urgent&page=1',
  );
  assert.equal(
    queueHref({ status: 'all', assignee: 'unassigned', priority: 'low' }, 0),
    '/admin?status=all&assignee=unassigned&priority=low',
  );
});

test('formatUtcTimestamp appends UTC suffix and handles invalid inputs', () => {
  const formatted = formatUtcTimestamp('2026-06-15T14:30:00.000Z');
  assert.ok(formatted.endsWith(' UTC'), formatted);
  assert.match(formatted, /2026/);
  assert.equal(formatUtcTimestamp(''), '');
  assert.equal(formatUtcTimestamp('not-a-date'), '');
  assert.equal(formatUtcTimestamp(null), '');
});

test('isReopenExpired enforces the 30-day window from resolved_at or updated_at', () => {
  const now = Date.parse('2026-06-15T00:00:00.000Z');
  assert.equal(
    isReopenExpired(new Date(now - REOPEN_WINDOW_MS + 60_000).toISOString(), null, now),
    false,
  );
  assert.equal(
    isReopenExpired(new Date(now - REOPEN_WINDOW_MS - 60_000).toISOString(), null, now),
    true,
  );
  assert.equal(
    isReopenExpired(null, new Date(now - REOPEN_WINDOW_MS - 60_000).toISOString(), now),
    true,
  );
  assert.equal(isReopenExpired(null, null, now), false);
});

test('support and admin error boundaries never render error.message or error.stack', () => {
  for (const rel of ['../app/support/error.tsx', '../app/admin/error.tsx']) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.match(src, /^'use client';/);
    assert.match(src, /href="\/docs"/);
    assert.match(src, /reset\(\)/);
    assert.doesNotMatch(src, /error\.message|error\.stack|\.stack\b/);
  }
});

test('transcriptRoleLabel shows people-facing names instead of raw transcript roles', async () => {
  const { transcriptRoleLabel } = await import('../lib/ticket-view.ts');
  assert.equal(transcriptRoleLabel('user', 'customer'), 'You');
  assert.equal(transcriptRoleLabel('user', 'staff'), 'Customer');
  assert.equal(transcriptRoleLabel('assistant', 'customer'), 'Documentation assistant');
  assert.equal(transcriptRoleLabel('assistant', 'staff'), 'Documentation assistant');
  assert.equal(transcriptRoleLabel('system', 'customer'), 'Message');
  assert.equal(transcriptRoleLabel(undefined, 'staff'), 'Message');
});
