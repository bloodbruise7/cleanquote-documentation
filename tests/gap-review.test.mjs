import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import {
  findPrivateContent,
  findPrivateContentInRefs,
  formatGapError,
} from '../lib/gap-sanitize.ts';
import {
  registerTicketHooks,
  TEST_DOCS_ORIGIN,
  TEST_DOCS_SUPABASE_URL,
  withTestEnv,
} from './fixtures/ticket-hooks.mjs';

const customerUser = {
  userId: '11111111-1111-4111-8111-111111111111',
  tenantId: 'biz_alpha_cleaning',
  email: 'customer@alpha.example.invalid',
};
const agentUser = {
  userId: '44444444-4444-4444-8444-444444444444',
  tenantId: 'biz_internal',
  email: 'agent@support.example.invalid',
};
const coOwnerUser = {
  userId: '55555555-5555-4555-8555-555555555551',
  tenantId: 'biz_internal',
  email: 'co-owner@support.example.invalid',
};
const boundOwnerUser = {
  userId: '55555555-5555-4555-8555-555555555555',
  tenantId: 'biz_internal',
  email: 'brandon@thecleanquote.com',
};

const gapId = 'ffffffff-ffff-4fff-8fff-fffffffffff1';
const relatedGapId = 'ffffffff-ffff-4fff-8fff-fffffffffff2';
const conversationId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const ticketId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const pinnedRef = '0123456789abcdef0123456789abcdef01234567:src/billing/export.ts';

// Built dynamically so safety-scan does not flag synthetic secret literals.
const fakeJwt =
  'eyJ' +
  'hbGciOiJIUzI1NiJ9.' +
  'eyJzdWIiOiJmaXh0dXJlIn0.' +
  'abcdefghijklmnop123456';

function formRequest(
  fields,
  {
    origin = TEST_DOCS_ORIGIN,
    urlOrigin = TEST_DOCS_ORIGIN,
    contentType = 'application/x-www-form-urlencoded',
    rawBody = undefined,
  } = {},
) {
  const headers = new Headers();
  if (origin !== null) headers.set('origin', origin);
  if (contentType !== null) headers.set('content-type', contentType);
  const body =
    rawBody !== undefined
      ? rawBody
      : fields === null
        ? null
        : new URLSearchParams(fields).toString();
  return new Request(urlOrigin + '/api/tickets/gaps', {
    method: 'POST',
    headers,
    body,
  });
}

let hooks;
let authStub;
let gapsRoute;
let priorFetch;
let restoreEnv;

before(async () => {
  hooks = registerTicketHooks();
  authStub = await import('./fixtures/auth-stub.mjs');
  gapsRoute = await import('../app/api/tickets/gaps/route.ts');
});

after(() => {
  delete globalThis.__ticketTestDocPages;
  delete globalThis.__ticketTestDocPagesError;
  hooks?.deregister();
});

beforeEach(() => {
  priorFetch = globalThis.fetch;
  restoreEnv = withTestEnv();
  authStub.setIdentity(null);
  globalThis.__ticketTestDocPages = new Set(['/docs/billing/invoices']);
  delete globalThis.__ticketTestDocPagesError;
});

afterEach(() => {
  globalThis.fetch = priorFetch;
  restoreEnv?.();
  authStub.setIdentity(null);
});

test('findPrivateContent detects every private-content category and allows clean product questions', () => {
  assert.ok(
    findPrivateContent('Contact alice@alpha.example.invalid for billing help').includes('email'),
  );
  assert.ok(findPrivateContent('Mention @owner in the note').includes('email'));

  assert.ok(
    findPrivateContent('Open https://portal.example.invalid/settings now').includes('url'),
  );
  assert.ok(
    findPrivateContent('Check acme-cleaning.example.invalid for schedules').includes('url'),
  );
  assert.ok(
    findPrivateContent('Check app.thecleanquote.com for invoices').includes('url'),
  );

  assert.ok(
    findPrivateContent(
      'Missing record 11111111-1111-4111-8111-111111111111 in export',
    ).includes('uuid'),
  );

  assert.ok(
    findPrivateContent('Call (555) 234-5678 for scheduling support').includes('phone'),
  );
  assert.ok(
    findPrivateContent('Call +1 555-234-5678 for help').includes('phone'),
  );

  assert.ok(
    findPrivateContent('Cannot download invoice 104233 from billing').includes('digits'),
  );

  assert.ok(
    findPrivateContent('Service location 742 Evergreen Terrace failed').includes('address'),
  );
  assert.ok(
    findPrivateContent('Mail check to 123 Oak Street Suite 4').includes('address'),
  );
  assert.ok(findPrivateContent('Send invoice to P.O. Box 42').includes('address'));

  assert.ok(findPrivateContent(`Token ${fakeJwt} failed`).includes('token'));
  assert.ok(
    findPrivateContent('Header Bearer abcdefghijklmnopqrstuvwxyz1234 failed').includes('token'),
  );
  assert.ok(
    findPrivateContent('Hash 0123456789abcdef0123456789abcdef leaked').includes('token'),
  );

  // Verbatim overlap: 6 consecutive normalized words from private source blocked, 5 words allowed.
  const privateSources = [
    'When we click export on recurring Tuesday appointments the page freezes immediately.',
  ];
  assert.ok(
    findPrivateContent(
      'Why does click export on recurring Tuesday appointments freeze?',
      privateSources,
    ).includes('verbatim'),
  );
  assert.deepEqual(
    findPrivateContent(
      'How do recurring Tuesday appointments export to a monthly calendar?',
      privateSources,
    ),
    [],
  );

  // Business / customer identifier match.
  assert.ok(
    findPrivateContent('Why is biz_alpha_cleaning missing ACH options?', [], [
      'biz_alpha_cleaning',
    ]).includes('identifier'),
  );

  // Clean general product question with decimals and small counts passes.
  assert.deepEqual(
    findPrivateContent(
      'How do I configure a 1.5% processing fee and allow 5 active quotes per customer?',
      privateSources,
      ['biz_alpha_cleaning'],
    ),
    [],
  );
});

test('findPrivateContent sees through Unicode obfuscation and spelled-out addresses', () => {
  // Each of these returned [] before scan canonicalization (NFKD, invisible-character
  // removal, dash folding, look-alike letters) and spelled-out address handling.
  const positives = [
    ['email', 'Contact jane\uFF20alpha about reminders'],
    ['email', 'Contact jane\uFE6Balpha about reminders'],
    ['email', 'Write to jane at alpha dot com about reminders'],
    ['email', 'Write to jane (at) alpha [dot] com about reminders'],
    ['email', 'Write jane[at]alpha[dot]com about reminders'],
    ['url', 'Open acme-cleaning\u200B.com settings'],
    ['url', 'Open https\u200B://portal settings'],
    ['url', 'Open \uFF48\uFF54\uFF54\uFF50\uFF53://portal settings'],
    ['url', 'Open acme\uFF0Ecom settings'],
    ['url', 'Open acme\u3002com settings'],
    ['url', 'Open acme.\u0441om settings'],
    ['url', 'Open acme-cleaning.de settings'],
    ['phone', 'Call 555\u200B-234-5678 for help'],
    ['phone', 'Call 555\u2013234\u20135678 for help'],
    ['phone', 'Call 555\u2011234\u20115678 for help'],
    ['phone', 'Call \uFF15\uFF15\uFF15-\uFF12\uFF13\uFF14-\uFF15\uFF16\uFF17\uFF18 now'],
    ['phone', 'Call 555/234/5678 for help'],
    ['digits', 'Invoice \uFF11\uFF10\uFF14\uFF12\uFF13\uFF13 failed'],
    ['digits', 'Invoice 104\u200B233 failed'],
    ['digits', 'Invoice 104\u00AD233 failed'],
    ['address', 'Visit \uFF17\uFF14\uFF12 Evergreen Terrace now'],
    ['uuid', 'Record 11111111\uFF0D1111-4111-8111-111111111111 vanished'],
  ];
  for (const [category, text] of positives) {
    assert.ok(
      findPrivateContent(text).includes(category),
      `expected ${category} for ${JSON.stringify(text)}`,
    );
  }

  const source = ['When we click export on recurring Tuesday appointments the page freezes immediately.'];
  for (const text of [
    'Why does click export on recurring Tuesday\u200B appointments freeze?',
    'Why does click export on recurring Tu\u0435sday appointments freeze?',
    'Why does \uFF43lick export on recurring Tuesday appointments freeze?',
    'Why does CLICK-EXPORT on recurring, Tuesday appointments freeze?',
  ]) {
    assert.ok(findPrivateContent(text, source).includes('verbatim'), JSON.stringify(text));
  }
  assert.ok(
    findPrivateContent('Why does click export on recurring Tuesday appointments freeze?', [
      'When we click \u00E9xport on recurring Tuesday appointments the page freezes',
    ]).includes('verbatim'),
  );

  const ids = ['biz_alpha_cleaning', 'jane.doe', 'alpha-maids.example'];
  for (const text of [
    'Why is biz alpha cleaning missing ACH?',
    'Why is Biz-Alpha-Cleaning missing ACH?',
    'Why is bizalphacleaning missing ACH?',
    'Why is biz_alpha\u200B_cleaning missing ACH?',
    'Why is \uFF42iz_alpha_cleaning missing ACH?',
    'Why is biz_\u0430lpha_cleaning missing ACH?',
    'Why did Jane Doe lose reminders?',
    'Seen on alpha-maids dot example accounts',
  ]) {
    assert.ok(findPrivateContent(text, [], ids).includes('identifier'), JSON.stringify(text));
  }

  // Negative controls: ordinary product questions stay clean.
  for (const text of [
    'How do I export an XLSX \u2014 not CSV \u2014 report?',
    'What does the green dot at the top of the calendar mean?',
    'Why does the dot com email template look different?',
    'Where do I look at invoices in the app?',
    'Can staff clock in at a job site?',
    'How do I set up Node.js webhooks from README.md?',
    'C\u00F3mo exporto facturas mensuales?',
    'How do I bill alpha customers separately?',
  ]) {
    assert.deepEqual(findPrivateContent(text, source, ids), [], JSON.stringify(text));
  }
});

test('findPrivateContentInRefs rejects identifiers and email-shaped paths but allows normal source paths', () => {
  const sha = '0123456789abcdef0123456789abcdef01234567';
  assert.deepEqual(
    findPrivateContentInRefs(
      [`${sha}:src/@modal/page.tsx`, `${sha}:supabase/migrations/20261207195526_brain.sql`],
      ['biz_alpha_cleaning'],
    ),
    [],
  );
  assert.deepEqual(
    findPrivateContentInRefs([`${sha}:src/biz_alpha_cleaning/config.ts`], ['biz_alpha_cleaning']),
    ['identifier'],
  );
  assert.deepEqual(findPrivateContentInRefs([`${sha}:notes/jane@alpha.com`]), ['email']);
});

test('POST /api/tickets/gaps enforces origin, staff auth, content-type, 20 KB cap, and bound-owner-only approval', async () => {
  let staffRows = [];
  let bindingRows = [];
  const rpcCalls = [];

  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_DOCS_SUPABASE_URL);
    if (url.pathname === '/rest/v1/support_staff') {
      return Response.json(staffRows);
    }
    if (url.pathname === '/rest/v1/support_owner_binding') {
      return Response.json(bindingRows);
    }
    if (url.pathname === '/rest/v1/rpc/support_review_gap') {
      rpcCalls.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    throw new Error('Unexpected fetch: ' + url.href);
  };

  // Cross-origin -> 403
  authStub.setIdentity(boundOwnerUser);
  assert.equal(
    (
      await gapsRoute.POST(
        formRequest(
          { gap: gapId, action: 'ignore' },
          { origin: 'https://evil.example' },
        ),
      )
    ).status,
    403,
  );

  // Non-staff -> 403
  authStub.setIdentity(customerUser);
  staffRows = [];
  assert.equal(
    (await gapsRoute.POST(formRequest({ gap: gapId, action: 'ignore' }))).status,
    403,
  );

  // Wrong content-type -> 415; body over 20 KB -> 413
  authStub.setIdentity(agentUser);
  staffRows = [
    {
      user_id: agentUser.userId,
      email: agentUser.email,
      role: 'agent',
      receive_ticket_emails: true,
    },
  ];
  assert.equal(
    (
      await gapsRoute.POST(
        formRequest(
          { gap: gapId, action: 'ignore' },
          { contentType: 'application/json' },
        ),
      )
    ).status,
    415,
  );
  assert.equal(
    (
      await gapsRoute.POST(
        formRequest(null, { rawBody: 'a=' + 'x'.repeat(20001) }),
      )
    ).status,
    413,
  );

  // Staff agent cannot approve, revoke, or reopen -> 303 error=forbidden, no RPC call.
  for (const action of ['approve', 'revoke', 'reopen']) {
    const res = await gapsRoute.POST(
      formRequest({
        gap: gapId,
        action,
        reviewed: 'on',
        confirmed: 'on',
        question: 'How do I export a monthly invoice summary?',
        refs: pinnedRef,
      }),
    );
    assert.equal(res.status, 303);
    assert.equal(
      res.headers.get('location'),
      `${TEST_DOCS_ORIGIN}/admin/doc-gaps?gap=${gapId}&error=forbidden`,
    );
  }

  // Non-bound owner role also cannot approve -> 303 error=forbidden, no RPC call.
  authStub.setIdentity(coOwnerUser);
  staffRows = [
    {
      user_id: coOwnerUser.userId,
      email: coOwnerUser.email,
      role: 'owner',
      receive_ticket_emails: true,
    },
  ];
  bindingRows = [];
  const nonBoundApprove = await gapsRoute.POST(
    formRequest({
      gap: gapId,
      action: 'approve',
      reviewed: 'on',
      question: 'How do I export a monthly invoice summary?',
      refs: pinnedRef,
    }),
  );
  assert.equal(nonBoundApprove.status, 303);
  assert.equal(
    nonBoundApprove.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/doc-gaps?gap=${gapId}&error=forbidden`,
  );
  assert.equal(rpcCalls.length, 0);

  // Staff agent CAN add private triage notes.
  authStub.setIdentity(agentUser);
  staffRows = [
    {
      user_id: agentUser.userId,
      email: agentUser.email,
      role: 'agent',
      receive_ticket_emails: true,
    },
  ];
  const noteRes = await gapsRoute.POST(
    formRequest({
      gap: gapId,
      action: 'note',
      triage_notes: 'Internal note for owner review.',
    }),
  );
  assert.equal(noteRes.status, 303);
  assert.equal(
    noteRes.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/doc-gaps?gap=${gapId}`,
  );
  assert.deepEqual(rpcCalls[0], {
    p_agent: agentUser.userId,
    p_gap: gapId,
    p_action: 'note',
    p_question: null,
    p_refs: null,
    p_article: null,
    p_notes: 'Internal note for owner review.',
  });
});

test('POST /api/tickets/gaps blocks every PII category and verbatim overlap, and approves clean input with exact RPC args', async () => {
  authStub.setIdentity(boundOwnerUser);
  const rpcCalls = [];

  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_DOCS_SUPABASE_URL);
    if (url.pathname === '/rest/v1/support_staff') {
      return Response.json([
        {
          user_id: boundOwnerUser.userId,
          email: boundOwnerUser.email,
          role: 'owner',
          receive_ticket_emails: true,
        },
      ]);
    }
    if (url.pathname === '/rest/v1/support_owner_binding') {
      return Response.json([{ user_id: boundOwnerUser.userId }]);
    }
    if (url.pathname === '/rest/v1/doc_gaps') {
      if (url.searchParams.get('id') === `neq.${gapId}`) {
        return Response.json([{ id: relatedGapId }]);
      }
      return Response.json([
        { id: gapId, conversation_id: conversationId, ticket_id: ticketId },
      ]);
    }
    if (url.pathname === '/rest/v1/docs_conversations') {
      return Response.json([
        {
          tenant_id: 'biz_sparkle_co',
          messages: [
            {
              role: 'user',
              content:
                'My dispatcher cannot archive old recurring commercial cleaning routes on Fridays.',
            },
            {
              role: 'assistant',
              content: 'I could not find a documented answer.',
            },
          ],
        },
      ]);
    }
    if (url.pathname === '/rest/v1/support_tickets') {
      return Response.json([
        {
          subject: 'Unable to reconcile weekly commercial billing batches',
          tenant_id: 'biz_sparkle_co',
          customer_email: 'billing@sparkle.example.invalid',
          transcript: [],
        },
      ]);
    }
    if (url.pathname === '/rest/v1/support_replies') {
      return Response.json([
        {
          body: 'We exported the spreadsheet and saw missing line items for recurring jobs.',
        },
      ]);
    }
    if (url.pathname === '/rest/v1/rpc/support_review_gap') {
      rpcCalls.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    throw new Error('Unexpected fetch: ' + url.href);
  };

  const blockedCases = [
    ['email', 'Why did billing@sparkle.example.invalid fail to receive invoices?', ''],
    ['url', 'Why does portal.sparkle.example.invalid block exports?', ''],
    ['uuid', 'Why did record 11111111-1111-4111-8111-111111111111 disappear?', ''],
    ['phone', 'Customer called (555) 456-7890 about invoice exports.', ''],
    ['digits', 'Why did invoice 104233 fail to download as PDF?', ''],
    ['address', 'Why is 742 Evergreen Terrace outside our service area?', ''],
    ['token', `Why does ${fakeJwt} expire early?`, ''],
    ['verbatim', 'Why can a user not archive old recurring commercial cleaning routes?', ''],
    ['verbatim', 'Why are there missing line items for recurring jobs in exports?', ''],
    ['identifier', 'Why does biz_sparkle_co not see the export button?', ''],
    // Also blocked when private content appears in sanitized notes!
    ['email', 'How do I export a monthly invoice summary?', 'Follow up with alice@alpha.example.invalid'],
  ];

  for (const [expectedCategory, question, notes] of blockedCases) {
    const res = await gapsRoute.POST(
      formRequest({
        gap: gapId,
        action: 'approve',
        reviewed: 'on',
        question,
        notes,
        refs: pinnedRef,
      }),
    );
    assert.equal(res.status, 303, `Expected 303 for ${expectedCategory}`);
    const loc = new URL(res.headers.get('location'));
    assert.equal(loc.pathname, '/admin/doc-gaps');
    assert.equal(loc.searchParams.get('gap'), gapId);
    assert.equal(loc.searchParams.get('error'), 'private_content');
    const cat = loc.searchParams.get('category');
    assert.equal(cat, expectedCategory);
    const rendered = formatGapError('private_content', cat);
    assert.ok(rendered && rendered.length > 10);
    // Error text must never reflect matched customer input.
    assert.equal(rendered.includes('sparkle'), false);
    assert.equal(rendered.includes('104233'), false);
    assert.equal(rendered.includes('Evergreen'), false);
  }
  assert.equal(rpcCalls.length, 0);

  // Clean question + clean notes + valid pinned refs -> calls support_review_gap with exact p_* args.
  const okApprove = await gapsRoute.POST(
    formRequest({
      gap: gapId,
      action: 'approve',
      reviewed: 'on',
      question: 'How do I archive recurring schedules and export invoice summaries?',
      notes: 'Cover both CSV export and PDF summary downloads.',
      refs: `${pinnedRef}\n${pinnedRef}`,
    }),
  );
  assert.equal(okApprove.status, 303);
  assert.equal(
    okApprove.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/doc-gaps`,
  );
  assert.deepEqual(rpcCalls[0], {
    p_agent: boundOwnerUser.userId,
    p_gap: gapId,
    p_action: 'approve',
    p_question: 'How do I archive recurring schedules and export invoice summaries?',
    p_refs: [pinnedRef],
    p_article: null,
    p_notes: 'Cover both CSV export and PDF summary downloads.',
  });

  // Unknown article on 'published' -> error=invalid, no new RPC call.
  const unknownArticle = await gapsRoute.POST(
    formRequest({
      gap: gapId,
      action: 'published',
      confirmed: 'on',
      article: '/docs/nonexistent/article',
    }),
  );
  assert.equal(unknownArticle.status, 303);
  assert.equal(
    unknownArticle.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/doc-gaps?gap=${gapId}&error=invalid`,
  );
  assert.equal(rpcCalls.length, 1);

  // Missing/unreadable published guide list asset -> error=unavailable, fail closed.
  globalThis.__ticketTestDocPagesError = new Error('Published guide list is temporarily unavailable.');
  const unavailableArticle = await gapsRoute.POST(
    formRequest({
      gap: gapId,
      action: 'published',
      confirmed: 'on',
      article: '/docs/billing/invoices',
    }),
  );
  delete globalThis.__ticketTestDocPagesError;
  assert.equal(unavailableArticle.status, 303);
  assert.equal(
    unavailableArticle.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/doc-gaps?gap=${gapId}&error=unavailable`,
  );
  assert.equal(rpcCalls.length, 1);

  // Revoke, reopen (requires confirmed=on), and ignore_related.
  const revokeRes = await gapsRoute.POST(
    formRequest({ gap: gapId, action: 'revoke' }),
  );
  assert.equal(revokeRes.status, 303);
  assert.equal(rpcCalls[1].p_action, 'revoke');

  const unconfirmedReopen = await gapsRoute.POST(
    formRequest({ gap: gapId, action: 'reopen' }),
  );
  assert.equal(unconfirmedReopen.status, 303);
  assert.equal(
    unconfirmedReopen.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/doc-gaps?gap=${gapId}&error=invalid`,
  );
  assert.equal(rpcCalls.length, 2);

  const confirmedReopen = await gapsRoute.POST(
    formRequest({ gap: gapId, action: 'reopen', confirmed: 'on' }),
  );
  assert.equal(confirmedReopen.status, 303);
  assert.equal(rpcCalls[2].p_action, 'reopen');

  const dismissRelated = await gapsRoute.POST(
    formRequest({ gap: gapId, action: 'ignore_related' }),
  );
  assert.equal(dismissRelated.status, 303);
  assert.equal(rpcCalls[3].p_action, 'ignore');
  assert.equal(rpcCalls[3].p_gap, relatedGapId);
});

test('POST /api/tickets/gaps compares approvals against staff replies, triage notes, customer name, and ref paths', async () => {
  authStub.setIdentity(boundOwnerUser);
  const rpcCalls = [];
  const replyFilters = [];

  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_DOCS_SUPABASE_URL);
    if (url.pathname === '/rest/v1/support_staff') {
      return Response.json([
        { user_id: boundOwnerUser.userId, email: boundOwnerUser.email, role: 'owner', receive_ticket_emails: true },
      ]);
    }
    if (url.pathname === '/rest/v1/support_owner_binding') {
      return Response.json([{ user_id: boundOwnerUser.userId }]);
    }
    if (url.pathname === '/rest/v1/doc_gaps') {
      return Response.json([
        {
          id: gapId,
          conversation_id: null,
          ticket_id: ticketId,
          triage_notes: 'Owner of the Hillcrest franchise keeps hitting this every Monday morning.',
        },
      ]);
    }
    if (url.pathname === '/rest/v1/support_tickets') {
      return Response.json([
        {
          subject: 'Reminder emails',
          tenant_id: 'biz_sparkle_co',
          customer_email: 'jane.doe@sparkle-maids.example',
          transcript: [],
        },
      ]);
    }
    if (url.pathname === '/rest/v1/support_replies') {
      // Emulate the PostgREST author_role filter.
      const filter = url.searchParams.get('author_role') ?? '';
      replyFilters.push(filter);
      const all = [
        { author_role: 'customer', body: 'Reminders stopped.' },
        {
          author_role: 'staff',
          body: 'I reset the reminder schedule on your Sparkle account and resent invoice reminders manually.',
        },
      ];
      const roles = filter.startsWith('eq.')
        ? [filter.slice(3)]
        : filter.replace(/^in\.\(|\)$/g, '').split(',');
      return Response.json(all.filter((r) => roles.includes(r.author_role)).map(({ body }) => ({ body })));
    }
    if (url.pathname === '/rest/v1/rpc/support_review_gap') {
      rpcCalls.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    throw new Error('Unexpected fetch: ' + url.href);
  };

  const blocked = [
    ['verbatim', { notes: 'Explain how to reset the reminder schedule on your Sparkle account.' }],
    ['verbatim', { notes: 'The owner of the Hillcrest franchise keeps hitting this every Monday morning.' }],
    ['identifier', { question: 'Why did Jane Doe stop receiving invoice reminders?' }],
    ['identifier', { refs: '0123456789abcdef0123456789abcdef01234567:src/biz_sparkle_co/reminders.ts' }],
  ];
  for (const [category, fields] of blocked) {
    const res = await gapsRoute.POST(
      formRequest({
        gap: gapId,
        action: 'approve',
        reviewed: 'on',
        question: 'How do I resend invoice reminders to customers?',
        notes: '',
        refs: pinnedRef,
        ...fields,
      }),
    );
    assert.equal(res.status, 303);
    const loc = new URL(res.headers.get('location'));
    assert.equal(loc.searchParams.get('error'), 'private_content', JSON.stringify(fields));
    assert.equal(loc.searchParams.get('category'), category, JSON.stringify(fields));
  }
  assert.equal(rpcCalls.length, 0);
  assert.ok(replyFilters.every((f) => f === 'in.(customer,staff)'));

  const ok = await gapsRoute.POST(
    formRequest({
      gap: gapId,
      action: 'approve',
      reviewed: 'on',
      question: 'How do I resend invoice reminders to customers?',
      notes: 'Cover manual resend and the automatic reminder schedule.',
      refs: pinnedRef,
    }),
  );
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get('location'), `${TEST_DOCS_ORIGIN}/admin/doc-gaps`);
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].p_action, 'approve');
});
