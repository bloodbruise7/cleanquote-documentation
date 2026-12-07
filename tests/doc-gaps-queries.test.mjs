import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildGapHref,
  buildGapListQuery,
  buildStageCountQuery,
  buildStageFilter,
  firstUserMessagePreview,
  formatClaimAge,
  parseContentRangeCount,
  parseDeclineKind,
  parseReason,
  parseStage,
} from '../lib/doc-gaps.ts';

test('parseStage defaults to needs_review and accepts all six lifecycle stages', () => {
  assert.equal(parseStage(undefined), 'needs_review');
  assert.equal(parseStage('bogus'), 'needs_review');
  for (const stage of [
    'needs_review',
    'approved',
    'claimed',
    'pr_opened',
    'published',
    'ignored',
  ]) {
    assert.equal(parseStage(stage), stage);
  }
});

test('buildStageFilter produces exact PostgREST filters for each stage tab', () => {
  assert.deepEqual(buildStageFilter('needs_review'), {
    status: 'eq.open',
    reviewed_at: 'is.null',
  });
  assert.deepEqual(buildStageFilter('approved'), {
    status: 'eq.open',
    reviewed_at: 'not.is.null',
  });
  assert.deepEqual(buildStageFilter('claimed'), { status: 'eq.claimed' });
  assert.deepEqual(buildStageFilter('pr_opened'), { status: 'eq.pr_opened' });
  assert.deepEqual(buildStageFilter('published'), { status: 'eq.published' });
  assert.deepEqual(buildStageFilter('ignored'), { status: 'eq.ignored' });
});

test('buildGapListQuery enforces stable pagination (order created_at.desc,id.desc, limit 26) and optional filters', () => {
  const defaultQuery = buildGapListQuery();
  assert.equal(defaultQuery.status, 'eq.open');
  assert.equal(defaultQuery.reviewed_at, 'is.null');
  assert.equal(defaultQuery.order, 'created_at.desc,id.desc');
  assert.equal(defaultQuery.limit, '26');
  assert.equal(defaultQuery.offset, '0');
  assert.equal(defaultQuery.reason, undefined);
  assert.equal(defaultQuery.decline_kind, undefined);
  assert.match(defaultQuery.select, /\btop_score\b/);
  assert.match(defaultQuery.select, /\bdecline_kind\b/);
  assert.match(defaultQuery.select, /\breviewed_notes\b/);
  assert.match(defaultQuery.select, /\btriage_notes\b/);

  const pageTwo = buildGapListQuery({
    stage: 'approved',
    page: 2,
    reason: 'low_confidence',
    declineKind: 'model_declined',
  });
  assert.equal(pageTwo.status, 'eq.open');
  assert.equal(pageTwo.reviewed_at, 'not.is.null');
  assert.equal(pageTwo.reason, 'eq.low_confidence');
  assert.equal(pageTwo.decline_kind, 'eq.model_declined');
  assert.equal(pageTwo.order, 'created_at.desc,id.desc');
  assert.equal(pageTwo.offset, '50');
  assert.equal(pageTwo.limit, '26');

  assert.equal(parseReason('thumbs_down'), 'thumbs_down');
  assert.equal(parseReason('unknown'), '');
  assert.equal(parseDeclineKind('no_match'), 'no_match');
  assert.equal(parseDeclineKind('unknown'), '');
});

test('buildStageCountQuery and parseContentRangeCount handle PostgREST exact counts', () => {
  assert.deepEqual(buildStageCountQuery('needs_review'), {
    select: 'id',
    status: 'eq.open',
    reviewed_at: 'is.null',
    limit: '1',
  });
  assert.equal(parseContentRangeCount('0-0/42'), 42);
  assert.equal(parseContentRangeCount('*/0'), 0);
  assert.equal(parseContentRangeCount(null), 0);
  assert.equal(parseContentRangeCount('invalid'), 0);
});

test('firstUserMessagePreview returns at most 140 chars of the first user message', () => {
  assert.equal(firstUserMessagePreview([]), null);
  assert.equal(
    firstUserMessagePreview([{ role: 'assistant', content: 'Hello!' }]),
    null,
  );
  assert.equal(
    firstUserMessagePreview([
      { role: 'user', content: '  How do I\n  set   up ACH?  ' },
      { role: 'user', content: 'Second message' },
    ]),
    'How do I set up ACH?',
  );
  const longText = 'word '.repeat(50);
  const truncated = firstUserMessagePreview([{ role: 'user', content: longText }], 140);
  assert.ok(truncated && truncated.length <= 140);
  assert.ok(truncated.endsWith('\u2026'));
});

test('formatClaimAge formats active and expired leases and buildGapHref preserves active filters', () => {
  const now = Date.parse('2026-12-08T12:00:00Z');
  assert.equal(formatClaimAge('2026-12-08T11:45:00Z', now), '15m ago');
  assert.equal(
    formatClaimAge('2026-12-08T09:30:00Z', now),
    '2h 30m ago (lease expired)',
  );
  assert.equal(formatClaimAge(null, now), null);

  assert.equal(buildGapHref({ stage: 'needs_review' }), '/admin/doc-gaps');
  assert.equal(
    buildGapHref({
      stage: 'pr_opened',
      page: 1,
      reason: 'low_confidence',
      declineKind: 'no_match',
    }),
    '/admin/doc-gaps?stage=pr_opened&reason=low_confidence&decline_kind=no_match&page=1',
  );
});
