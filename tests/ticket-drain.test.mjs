import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import {
  CUSTOMER_RECEIPT_INTRO,
  CUSTOMER_REPLY_EXPECTATION,
  CUSTOMER_REPLY_NOTICE,
  escapeHtml,
  MAX_CUSTOMER_RECEIPT_CHARS,
  MAX_STAFF_MESSAGE_CHARS,
  renderNotification,
  STAFF_FOOTER,
} from '../lib/ticket-email.ts';
import {
  registerTicketHooks,
  TEST_DOCS_ORIGIN,
  TEST_DOCS_SUPABASE_URL,
  withTestEnv,
} from './fixtures/ticket-hooks.mjs';

const ticketId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const jobId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const claimId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const replyId = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';

function makeJob(overrides = {}) {
  return {
    id: jobId,
    claim: claimId,
    attempts: 1,
    ticket_id: ticketId,
    ticket_number: 42,
    message_count: 4,
    recipient: 'staff@support.example.invalid',
    audience: 'staff',
    event_key: `created:${ticketId}`,
    event_type: 'created',
    coalesced_count: 1,
    ...overrides,
  };
}

let hooks;
let drainRoute;
let priorFetch;
let restoreEnv;

before(async () => {
  hooks = registerTicketHooks();
  drainRoute = await import('../app/api/tickets/drain/route.ts');
});

after(() => {
  hooks?.deregister();
});

beforeEach(() => {
  priorFetch = globalThis.fetch;
  restoreEnv = withTestEnv({
    CRON_SECRET: 'cron-secret-fixture',
    SENDGRID_API_KEY: 'sg-key-fixture',
    SUPPORT_FROM_EMAIL: 'support@sending.thecleanquote.com',
    SUPPORT_REPLY_TO_EMAIL: 'brandon@thecleanquote.com',
  });
});

afterEach(() => {
  globalThis.fetch = priorFetch;
  restoreEnv?.();
});

test('escapeHtml escapes all HTML special characters', () => {
  assert.equal(
    escapeHtml(`<script>alert("x" & 'y')</script>`),
    '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;',
  );
});

test('renderNotification produces distinct subject and first line for every event type and handles coalesced_count', () => {
  const events = [
    { event_type: 'created', event_key: `created:${ticketId}` },
    { event_type: 'received', event_key: `received:${ticketId}` },
    { event_type: 'reply', event_key: `reply:${replyId}` },
    { event_type: 'status', event_key: `status:${replyId}`, ticketStatus: 'resolved' },
    { event_type: 'status', event_key: `status:${replyId}`, ticketStatus: 'open' },
    { event_type: 'assigned', event_key: `assigned:${replyId}` },
    { event_type: 'closed', event_key: `close:${replyId}` },
    { event_type: 'reopened', event_key: `reopen:${replyId}` },
    { event_type: 'update', event_key: `other:${replyId}` },
  ];

  for (const audience of ['customer', 'staff']) {
    const subjects = new Set();
    const firstLines = new Set();
    for (const item of events) {
      const rendered = renderNotification(
        makeJob({
          audience,
          event_type: item.event_type,
          event_key: item.event_key,
          recipient:
            audience === 'customer'
              ? 'customer@alpha.example.invalid'
              : 'staff@support.example.invalid',
        }),
        { ticketStatus: item.ticketStatus ?? null },
        TEST_DOCS_ORIGIN,
      );
      subjects.add(rendered.subject);
      firstLines.add(rendered.text.split('\n')[0]);
    }
    assert.equal(
      subjects.size,
      audience === 'customer' ? events.length : events.length - 1,
      `Expected distinct subjects for ${audience}`,
    );
    assert.equal(
      firstLines.size,
      audience === 'customer' ? events.length : events.length - 1,
      `Expected distinct opening lines for ${audience}`,
    );
  }

  // Fallback to event_key prefix when event_type is omitted (including legacy close/reopen prefixes).
  const fromPrefix = renderNotification(
    makeJob({
      audience: 'customer',
      event_type: undefined,
      event_key: `close:${replyId}`,
    }),
    {},
    TEST_DOCS_ORIGIN,
  );
  assert.match(fromPrefix.subject, /was closed/);

  // Coalesced count > 1 renders "<n> new updates".
  const coalescedCustomer = renderNotification(
    makeJob({
      audience: 'customer',
      event_type: 'reply',
      coalesced_count: 3,
    }),
    {},
    TEST_DOCS_ORIGIN,
  );
  assert.match(coalescedCustomer.subject, /3 new updates/);
  assert.match(coalescedCustomer.text, /3 new updates/);
  assert.match(coalescedCustomer.html, /3 new updates/);

  const coalescedStaff = renderNotification(
    makeJob({
      audience: 'staff',
      event_type: 'reply',
      coalesced_count: 3,
    }),
    { subject: 'Billing sync', tenantId: 'biz_alpha', messageText: 'Follow up' },
    TEST_DOCS_ORIGIN,
  );
  assert.match(coalescedStaff.subject, /3 new updates/);
  assert.match(coalescedStaff.text, /3 new updates/);
  assert.match(coalescedStaff.html, /3 new updates/);
});

test('every email, staff and customer, for every event type, uses the branded HTML template', () => {
  const eventTypes = ['created', 'received', 'reply', 'status', 'assigned', 'closed', 'reopened', 'update'];
  for (const audience of ['customer', 'staff']) {
    for (const eventType of eventTypes) {
      for (const coalesced_count of [1, 3]) {
        const rendered = renderNotification(
          makeJob({
            audience,
            event_type: eventType,
            event_key: `${eventType}:${replyId}`,
            coalesced_count,
            recipient:
              audience === 'customer' ? 'customer@alpha.example.invalid' : 'staff@support.example.invalid',
          }),
          audience === 'staff'
            ? { subject: 'Billing sync', tenantId: 'biz_alpha', messageText: 'Follow up', area: 'billing', intent: 'troubleshoot' }
            : {},
          TEST_DOCS_ORIGIN,
        );
        const label = `${audience} ${eventType} x${coalesced_count}`;
        assert.match(rendered.html, /^<!doctype html><html lang="en">/, label);
        assert.match(rendered.html, /<\/body><\/html>$/, label);
        assert.ok(rendered.html.includes('<title>' + escapeHtml(rendered.subject) + '</title>'), label);
        assert.ok(rendered.html.includes('background:#003366;border-bottom:4px solid #FF8C00'), `${label} header`);
        assert.ok(rendered.html.includes('Clean<span style="color:#FF8C00;">Quote</span>'), `${label} wordmark`);
        assert.ok(rendered.html.includes(`bgcolor="#FF8C00"`), `${label} button`);
        assert.ok(rendered.html.includes(`href="${escapeHtml(rendered.href)}"`), `${label} link`);
        const footer = audience === 'staff' ? STAFF_FOOTER : [CUSTOMER_REPLY_NOTICE];
        for (const line of footer) assert.ok(rendered.html.includes(escapeHtml(line)), `${label} footer`);
        if (audience === 'staff') assert.equal(rendered.html.includes(escapeHtml(CUSTOMER_REPLY_NOTICE)), false, label);
      }
    }
  }
});

test('customer email privacy: subject, message body, transcript, tenant ID, and taxonomy sentinels never appear', () => {
  const sentinels = [
    'SENTINEL_SUBJECT_PRIVATE_001',
    'SENTINEL_MESSAGE_BODY_002',
    'SENTINEL_BIZ_TENANT_003',
    'sentinel-area',
    'sentinel-intent',
  ];

  for (const eventType of [
    'received',
    'reply',
    'status',
    'closed',
    'reopened',
    'created',
    'assigned',
    'update',
  ]) {
    const rendered = renderNotification(
      makeJob({
        audience: 'customer',
        recipient: 'customer@alpha.example.invalid',
        event_type: eventType,
        event_key: `${eventType}:${ticketId}`,
      }),
      {
        subject: sentinels[0],
        messageText: sentinels[1],
        tenantId: sentinels[2],
        area: sentinels[3],
        intent: sentinels[4],
        ticketStatus: 'resolved',
      },
      TEST_DOCS_ORIGIN,
    );

    const combined = `${rendered.subject}\n${rendered.text}\n${rendered.html}`;
    for (const sentinel of sentinels) {
      assert.equal(
        combined.includes(sentinel),
        false,
        `Customer ${eventType} email leaked sentinel "${sentinel}"`,
      );
    }
    assert.equal(
      rendered.href,
      `${TEST_DOCS_ORIGIN}/support?ticket=${ticketId}`,
    );
    assert.ok(rendered.text.includes(rendered.href));
    assert.ok(rendered.html.includes(escapeHtml(rendered.href)));
    assert.ok(
      rendered.text.includes(CUSTOMER_REPLY_NOTICE),
      `Customer ${eventType} plain text must include reply-by-email notice`,
    );
    assert.ok(
      rendered.html.includes(escapeHtml(CUSTOMER_REPLY_NOTICE)),
      `Customer ${eventType} HTML must include reply-by-email notice`,
    );
  }
});

test('customer "received" receipt shows the customer their own subject and message, escaped, and nothing staff-only', () => {
  const longMessage =
    'Line one <img src=x onerror=alert(1)>\nLine two & "quotes"\n' +
    'B'.repeat(MAX_CUSTOMER_RECEIPT_CHARS + 300);
  const rendered = renderNotification(
    makeJob({
      audience: 'customer',
      recipient: 'customer@alpha.example.invalid',
      event_type: 'received',
      event_key: `received:${ticketId}`,
      ticket_number: 42,
    }),
    {
      // Staff-only fields must stay out even when present.
      subject: 'SENTINEL_STAFF_SUBJECT',
      tenantId: 'SENTINEL_BIZ_TENANT',
      messageText: 'SENTINEL_STAFF_MESSAGE',
      area: 'sentinel-area',
      intent: 'sentinel-intent',
      receipt: {
        subject: 'Invoice <script>alert("xss")</script> & PDF',
        messageText: longMessage,
        submittedAt: '2026-12-07T21:15:00.000Z',
        status: 'open',
      },
    },
    TEST_DOCS_ORIGIN,
  );

  const combined = `${rendered.subject}\n${rendered.text}\n${rendered.html}`;
  for (const sentinel of [
    'SENTINEL_STAFF_SUBJECT',
    'SENTINEL_BIZ_TENANT',
    'SENTINEL_STAFF_MESSAGE',
    'sentinel-area',
    'sentinel-intent',
  ])
    assert.equal(combined.includes(sentinel), false, `receipt leaked ${sentinel}`);

  assert.equal(
    rendered.subject,
    'We received your CleanQuote ticket #42: Invoice <script>alert("xss")</script> & PDF',
  );
  assert.equal(rendered.text.split('\n')[0], 'We received your ticket #42.');
  assert.ok(rendered.text.includes(CUSTOMER_RECEIPT_INTRO));
  assert.ok(rendered.text.includes('Ticket: #42'));
  assert.ok(rendered.text.includes('Subject: Invoice <script>alert("xss")</script> & PDF'));
  assert.ok(rendered.text.includes('Status: Open'));
  assert.ok(rendered.text.includes('Submitted: December 7, 2026\n'));
  assert.equal(rendered.text.includes('UTC'), false, 'the receipt shows a date, not a UTC time');
  assert.ok(rendered.text.includes(CUSTOMER_REPLY_EXPECTATION));
  assert.ok(rendered.text.includes('Your message:\nLine one <img src=x onerror=alert(1)>\nLine two & "quotes"'));
  assert.ok(rendered.text.includes('…'));
  assert.equal(rendered.text.includes('B'.repeat(MAX_CUSTOMER_RECEIPT_CHARS)), false);
  assert.ok(rendered.text.includes(rendered.href));
  assert.ok(rendered.text.includes(CUSTOMER_REPLY_NOTICE));

  // HTML: branded, escaped, with the link and the reply notice.
  assert.equal(rendered.html.includes('<script>'), false);
  assert.equal(rendered.html.includes('<img '), false);
  assert.ok(rendered.html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; PDF'));
  assert.ok(rendered.html.includes('Line one &lt;img src=x onerror=alert(1)&gt;\nLine two &amp; &quot;quotes&quot;'));
  assert.ok(rendered.html.includes(escapeHtml(CUSTOMER_RECEIPT_INTRO)));
  assert.ok(rendered.html.includes('>December 7, 2026</td>'));
  assert.equal(rendered.html.includes(' UTC'), false);
  assert.ok(rendered.html.includes(escapeHtml(CUSTOMER_REPLY_EXPECTATION)));
  assert.ok(rendered.html.includes(`href="${escapeHtml(rendered.href)}"`));
  assert.ok(rendered.html.includes(escapeHtml(CUSTOMER_REPLY_NOTICE)));
  assert.ok(rendered.html.includes('#003366'), 'brand navy header');
  assert.ok(rendered.html.includes('#FF8C00'), 'brand orange accent');
  assert.match(rendered.html, /^<!doctype html>/);

  // An unknown status is dropped rather than shown raw.
  const oddStatus = renderNotification(
    makeJob({ audience: 'customer', event_type: 'received' }),
    { receipt: { subject: 'Hello', messageText: 'Body', status: 'SENTINEL_STATUS' } },
    TEST_DOCS_ORIGIN,
  );
  assert.equal(oddStatus.html.includes('SENTINEL_STATUS'), false);
  assert.equal(oddStatus.text.includes('Status:'), false);

  // A receipt never leaks into any other customer event.
  for (const eventType of ['reply', 'status', 'closed', 'reopened', 'created', 'assigned', 'update']) {
    const other = renderNotification(
      makeJob({ audience: 'customer', event_type: eventType, event_key: `${eventType}:${replyId}` }),
      { receipt: { subject: 'SENTINEL_RECEIPT_SUBJECT', messageText: 'SENTINEL_RECEIPT_BODY' } },
      TEST_DOCS_ORIGIN,
    );
    const all = `${other.subject}\n${other.text}\n${other.html}`;
    assert.equal(all.includes('SENTINEL_RECEIPT'), false, `${eventType} leaked the receipt`);
    assert.ok(other.html.includes('#003366'), `${eventType} uses the branded layout`);
    assert.equal(
      `${other.text}\n${other.html}`.includes(CUSTOMER_REPLY_EXPECTATION),
      false,
      `${eventType} does not repeat the reply-time promise`,
    );
  }
});

test('receipt date is the US Eastern calendar day, not the UTC one', () => {
  const dateFor = (submittedAt) =>
    renderNotification(
      makeJob({ audience: 'customer', event_type: 'received' }),
      { receipt: { subject: 'Hello', messageText: 'Body', submittedAt } },
      TEST_DOCS_ORIGIN,
    )
      .text.split('\n')
      .find((line) => line.startsWith('Submitted: '));

  // 10:30 PM Eastern on December 7 is already December 8 in UTC.
  assert.equal(dateFor('2026-12-08T03:30:00.000Z'), 'Submitted: December 7, 2026');
  // Just after midnight Eastern is the new day.
  assert.equal(dateFor('2026-12-08T05:05:00.000Z'), 'Submitted: December 8, 2026');
  // Summer time (EDT, UTC-4) is handled too.
  assert.equal(dateFor('2026-07-04T03:30:00.000Z'), 'Submitted: July 3, 2026');
  // A bad timestamp drops the row instead of printing "Invalid Date".
  assert.equal(dateFor('not-a-date'), undefined);
});

test('content-free received email still states the reply time', () => {
  const rendered = renderNotification(
    makeJob({ audience: 'customer', event_type: 'received' }),
    {},
    TEST_DOCS_ORIGIN,
  );
  assert.ok(rendered.text.includes(CUSTOMER_REPLY_EXPECTATION));
  assert.ok(rendered.html.includes(escapeHtml(CUSTOMER_REPLY_EXPECTATION)));
});

test('every email has an Outlook-only fixed-width wrapper around the card', () => {
  for (const [audience, eventType] of [
    ['customer', 'received'],
    ['customer', 'reply'],
    ['staff', 'created'],
  ]) {
    const { html } = renderNotification(
      makeJob({ audience, event_type: eventType }),
      {},
      TEST_DOCS_ORIGIN,
    );
    const open = html.indexOf('<!--[if mso]><table role="presentation" width="600"');
    const card = html.indexOf('max-width:600px');
    const close = html.indexOf('<!--[if mso]></td></tr></table><![endif]-->');
    assert.ok(open > -1 && card > open && close > card, `${audience}/${eventType} wraps the card for Outlook`);
    assert.equal(html.split('<!--[if mso]>').length - 1, 2, 'one opening and one closing conditional');
    assert.ok(html.includes('mso-padding-alt:13px 26px'), 'the button keeps its padding in Outlook');
  }
});

test('drain sends the receipt only when the ticket belongs to the recipient', async () => {
  const sentPayloads = [];
  const dbPaths = [];
  let ticketEmail;

  const customerJob = makeJob({
    id: '55555555-5555-4555-8555-555555555555',
    claim: '66666666-6666-4666-8666-666666666666',
    audience: 'customer',
    recipient: 'customer@alpha.example.invalid',
    event_key: `received:${ticketId}`,
    event_type: 'received',
  });

  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.origin === TEST_DOCS_SUPABASE_URL) {
      dbPaths.push(`${init.method ?? 'GET'} ${url.pathname}${url.search}`);
      if (url.pathname === '/rest/v1/rpc/support_claim') return Response.json([customerJob]);
      if (url.pathname === '/rest/v1/support_tickets') {
        return Response.json([
          {
            subject: 'Receipt <b>subject</b>',
            status: 'open',
            created_at: '2026-12-07T21:15:00.000Z',
            customer_email: ticketEmail,
            tenant_id: 'biz_private_alpha',
          },
        ]);
      }
      if (url.pathname === '/rest/v1/support_replies') {
        return Response.json([{ body: 'My own message <script>bad()</script>' }]);
      }
      if (url.pathname === '/rest/v1/support_notifications' && init.method === 'PATCH') {
        return Response.json([{ id: url.searchParams.get('id').slice(3) }]);
      }
      throw new Error('Unexpected docsDb request: ' + url.href);
    }
    if (url.href === 'https://api.sendgrid.com/v3/mail/send') {
      sentPayloads.push(JSON.parse(init.body));
      return new Response(null, { status: 202, headers: { 'x-message-id': 'sg-receipt' } });
    }
    throw new Error('Unexpected fetch: ' + url.href);
  };

  const drain = () =>
    drainRoute.POST(
      new Request(`${TEST_DOCS_ORIGIN}/api/tickets/drain`, {
        method: 'POST',
        headers: { authorization: 'Bearer cron-secret-fixture' },
      }),
    );

  // Same address (case and whitespace differ): the receipt is included.
  ticketEmail = '  Customer@Alpha.Example.Invalid ';
  assert.equal((await drain()).status, 200);
  const mail = sentPayloads.pop();
  assert.equal(mail.subject, 'We received your CleanQuote ticket #42: Receipt <b>subject</b>');
  assert.ok(mail.content[0].value.includes('Subject: Receipt <b>subject</b>'));
  assert.ok(mail.content[0].value.includes('My own message <script>bad()</script>'));
  assert.ok(mail.content[0].value.includes('Status: Open'));
  assert.ok(mail.content[1].value.includes('Receipt &lt;b&gt;subject&lt;/b&gt;'));
  assert.ok(mail.content[1].value.includes('My own message &lt;script&gt;bad()&lt;/script&gt;'));
  assert.equal(mail.content[1].value.includes('<script>'), false);
  assert.equal(JSON.stringify(mail).includes('biz_private_alpha'), false);
  assert.ok(
    dbPaths.some(
      (p) =>
        p.startsWith('GET /rest/v1/support_replies?') &&
        p.includes('author_role=eq.customer') &&
        p.includes('order=created_at.asc%2Cid.asc'),
    ),
    'the receipt reads the customer\'s first message',
  );
  assert.ok(
    dbPaths.some(
      (p) => p.startsWith('GET /rest/v1/support_tickets?') && p.includes('select=subject%2Cstatus%2Ccreated_at%2Ccustomer_email'),
    ),
  );

  // Different or missing address: the content-free email goes out instead.
  for (const other of ['someone-else@alpha.example.invalid', undefined]) {
    ticketEmail = other;
    assert.equal((await drain()).status, 200);
    const fallback = sentPayloads.pop();
    const serialized = JSON.stringify(fallback);
    assert.equal(serialized.includes('Receipt'), false);
    assert.equal(serialized.includes('My own message'), false);
    assert.equal(fallback.subject, 'We received your CleanQuote ticket #42');
    assert.ok(fallback.content[0].value.startsWith('We received your ticket #42.'));
  }
});

test('staff alert email includes ticket number, escaped subject, escaped truncated message, business ID, validated taxonomy, and /admin?ticket= link', () => {
  const longMessage = '<img src=x onerror=alert(1)> ' + 'A'.repeat(MAX_STAFF_MESSAGE_CHARS + 250);
  const rendered = renderNotification(
    makeJob({
      audience: 'staff',
      event_type: 'created',
      ticket_number: 77,
      message_count: 5,
    }),
    {
      subject: 'Invoice <script>alert("xss")</script> & PDF',
      tenantId: 'biz_<alpha>&1',
      messageText: longMessage,
      area: 'billing-invoices',
      intent: 'troubleshoot',
    },
    TEST_DOCS_ORIGIN,
  );

  assert.equal(rendered.href, `${TEST_DOCS_ORIGIN}/admin?ticket=${ticketId}`);
  assert.match(rendered.subject, /#77/);
  assert.ok(rendered.text.includes('Subject: Invoice <script>alert("xss")</script> & PDF'));
  assert.ok(rendered.text.includes('Business ID: biz_<alpha>&1'));
  assert.ok(rendered.text.includes('Documentation area: billing-invoices. Customer goal: troubleshoot.'));
  assert.ok(rendered.text.includes('The assistant conversation contains 5 messages.'));
  assert.ok(rendered.text.includes('…'));
  assert.ok(rendered.text.length < longMessage.length + 500);

  // HTML must escape all untrusted characters.
  assert.equal(rendered.html.includes('<script>'), false);
  assert.equal(rendered.html.includes('<img '), false);
  assert.ok(rendered.html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt; &amp; PDF'));
  assert.ok(rendered.html.includes('biz_&lt;alpha&gt;&amp;1'));
  assert.ok(rendered.html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(rendered.html.includes(`href="${escapeHtml(rendered.href)}"`));

  // Area/intent outside ^[a-z-]{1,30}$ is dropped.
  const badTaxonomy = renderNotification(
    makeJob({ audience: 'staff', event_type: 'created' }),
    {
      area: 'INVALID AREA WITH SPACES!',
      intent: 'troubleshoot',
    },
    TEST_DOCS_ORIGIN,
  );
  assert.equal(badTaxonomy.text.includes('INVALID AREA'), false);
  assert.equal(badTaxonomy.text.includes('Documentation area:'), false);
  assert.equal(badTaxonomy.html.includes('INVALID AREA'), false);
});

test('drain rejects wrong/missing bearer with 403 and invalid provider config with 503 before claiming', async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error('fetch should not run when auth or config fails');
  };

  for (const method of ['GET', 'POST']) {
    for (const authHeader of [null, '', 'Bearer wrong', 'Bearer cron-secret-fixturX']) {
      const res = await drainRoute[method](
        new Request(`${TEST_DOCS_ORIGIN}/api/tickets/drain`, {
          method,
          headers: authHeader !== null ? { authorization: authHeader } : {},
        }),
      );
      assert.equal(res.status, 403);
      assert.equal(res.headers.get('cache-control'), 'private, no-store');
    }
  }

  for (const brokenEnv of [
    { SENDGRID_API_KEY: undefined },
    { SUPPORT_FROM_EMAIL: undefined },
    { SUPPORT_FROM_EMAIL: 'not-an-email' },
    { SUPPORT_REPLY_TO_EMAIL: 'bad reply address' },
  ]) {
    const restore = withTestEnv({
      CRON_SECRET: 'cron-secret-fixture',
      SENDGRID_API_KEY: 'sg-key-fixture',
      SUPPORT_FROM_EMAIL: 'support@sending.thecleanquote.com',
      SUPPORT_REPLY_TO_EMAIL: 'brandon@thecleanquote.com',
      ...brokenEnv,
    });
    try {
      const res = await drainRoute.POST(
        new Request(`${TEST_DOCS_ORIGIN}/api/tickets/drain`, {
          method: 'POST',
          headers: { authorization: 'Bearer cron-secret-fixture' },
        }),
      );
      assert.equal(res.status, 503);
    } finally {
      restore();
    }
  }

  assert.equal(calls, 0);
});

test('drain sends expected SendGrid payload for staff alerts and customer emails without leaking private customer text', async () => {
  const sentPayloads = [];
  const patches = [];
  const dbPaths = [];

  const staffJob = makeJob({
    id: '11111111-1111-4111-8111-111111111111',
    claim: '22222222-2222-4222-8222-222222222222',
    audience: 'staff',
    recipient: 'owner@support.example.invalid',
    event_key: `reply:${replyId}`,
    event_type: 'reply',
    coalesced_count: 2,
  });
  const customerJob = makeJob({
    id: '33333333-3333-4333-8333-333333333333',
    claim: '44444444-4444-4444-8444-444444444444',
    audience: 'customer',
    recipient: 'customer@alpha.example.invalid',
    event_key: `received:${ticketId}`,
    event_type: 'received',
    coalesced_count: 1,
  });

  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.origin === TEST_DOCS_SUPABASE_URL) {
      dbPaths.push(`${init.method ?? 'GET'} ${url.pathname}${url.search}`);
      if (url.pathname === '/rest/v1/rpc/support_claim') {
        return Response.json([staffJob, customerJob]);
      }
      if (url.pathname === '/rest/v1/support_tickets') {
        return Response.json([
          {
            subject: 'PRIVATE_SUBJECT_<b>SENTINEL</b>',
            tenant_id: 'biz_private_alpha',
            status: 'open',
          },
        ]);
      }
      if (url.pathname === '/rest/v1/support_replies') {
        return Response.json([
          { body: 'PRIVATE_BODY_SENTINEL <script>bad()</script>' },
        ]);
      }
      if (url.pathname === '/rest/v1/doc_gaps') {
        return Response.json([
          { area: 'NOT VALID AREA!', intent: 'troubleshoot' },
        ]);
      }
      if (url.pathname === '/rest/v1/support_notifications' && init.method === 'PATCH') {
        patches.push({ url, body: JSON.parse(init.body) });
        return Response.json([{ id: url.searchParams.get('id').slice(3) }]);
      }
      throw new Error('Unexpected docsDb request: ' + url.href);
    }
    if (url.href === 'https://api.sendgrid.com/v3/mail/send') {
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.Authorization, 'Bearer sg-key-fixture');
      sentPayloads.push(JSON.parse(init.body));
      return new Response(null, {
        status: 202,
        headers: { 'x-message-id': 'sg-msg-' + sentPayloads.length },
      });
    }
    throw new Error('Unexpected fetch: ' + url.href);
  };

  const res = await drainRoute.POST(
    new Request(`${TEST_DOCS_ORIGIN}/api/tickets/drain`, {
      method: 'POST',
      headers: { authorization: 'Bearer cron-secret-fixture' },
    }),
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { claimed: 2, needsReview: 0 });
  assert.equal(sentPayloads.length, 2);

  const staffMail = sentPayloads.find(
    (p) => p.personalizations[0].custom_args.support_delivery === staffJob.id,
  );
  const customerMail = sentPayloads.find(
    (p) => p.personalizations[0].custom_args.support_delivery === customerJob.id,
  );
  assert.ok(staffMail);
  assert.ok(customerMail);

  // Sender and Reply-To on both
  for (const mail of [staffMail, customerMail]) {
    assert.deepEqual(mail.from, {
      email: 'support@sending.thecleanquote.com',
      name: 'CleanQuote Support',
    });
    assert.deepEqual(mail.reply_to, { email: 'brandon@thecleanquote.com' });
    assert.equal(mail.content.length, 2);
    assert.equal(mail.content[0].type, 'text/plain');
    assert.equal(mail.content[1].type, 'text/html');
  }

  // Staff email contains subject, escaped message text, business ID, coalesced count, and /admin?ticket= link,
  // while invalid doc_gaps area is dropped.
  assert.ok(staffMail.content[0].value.includes('PRIVATE_SUBJECT_<b>SENTINEL</b>'));
  assert.ok(staffMail.content[0].value.includes('PRIVATE_BODY_SENTINEL'));
  assert.ok(staffMail.content[0].value.includes('biz_private_alpha'));
  assert.ok(staffMail.content[0].value.includes('2 new updates'));
  assert.ok(staffMail.content[0].value.includes(`${TEST_DOCS_ORIGIN}/admin?ticket=${ticketId}`));
  assert.equal(staffMail.content[0].value.includes('NOT VALID AREA'), false);
  assert.equal(staffMail.content[1].value.includes('<script>'), false);
  assert.ok(staffMail.content[1].value.includes('&lt;script&gt;bad()&lt;/script&gt;'));

  // Customer email NEVER contains subject, body, or business ID, includes /support?ticket= link & reply guidance.
  const serializedCustomer = JSON.stringify(customerMail);
  assert.equal(serializedCustomer.includes('PRIVATE_SUBJECT'), false);
  assert.equal(serializedCustomer.includes('PRIVATE_BODY'), false);
  assert.equal(serializedCustomer.includes('biz_private_alpha'), false);
  assert.ok(customerMail.content[0].value.includes('We received your ticket #42.'));
  assert.ok(customerMail.content[0].value.includes(`${TEST_DOCS_ORIGIN}/support?ticket=${ticketId}`));
  assert.ok(customerMail.content[0].value.includes(CUSTOMER_REPLY_NOTICE));

  // Verify receipt PATCH filters and accepted payloads
  assert.equal(patches.length, 2);
  for (const patch of patches) {
    assert.equal(patch.url.searchParams.get('state'), 'eq.sending');
    assert.equal(patch.url.searchParams.get('select'), 'id');
    assert.ok(patch.url.searchParams.get('id')?.startsWith('eq.'));
    assert.ok(patch.url.searchParams.get('claim')?.startsWith('eq.'));
    assert.equal(patch.body.state, 'accepted');
    assert.equal(patch.body.claim, null);
    assert.equal(patch.body.last_error, null);
    assert.match(patch.body.provider_message_id, /^sg-msg-\d+$/);
  }
});

test('drain receipt state machine: 429 retry-after, 5xx retry, 8th attempt failure, 400 permanent failure, thrown fetch unknown, and PATCH count mismatch', async () => {
  async function runScenario({
    jobOverrides = {},
    sendgridHandler,
    patchResponse = (id) => Response.json([{ id }]),
  }) {
    const job = makeJob({
      audience: 'customer',
      recipient: 'customer@alpha.example.invalid',
      event_key: `received:${ticketId}`,
      event_type: 'received',
      ...jobOverrides,
    });
    const patches = [];
    const beforeMs = Date.now();
    globalThis.fetch = async (input, init = {}) => {
      const url = new URL(input);
      if (url.pathname === '/rest/v1/rpc/support_claim') {
        return Response.json([job]);
      }
      if (url.pathname === '/rest/v1/support_notifications' && init.method === 'PATCH') {
        patches.push({ url, body: JSON.parse(init.body) });
        return patchResponse(job.id);
      }
      if (url.href === 'https://api.sendgrid.com/v3/mail/send') {
        return sendgridHandler();
      }
      throw new Error('Unexpected fetch: ' + url.href);
    };

    const res = await drainRoute.POST(
      new Request(`${TEST_DOCS_ORIGIN}/api/tickets/drain`, {
        method: 'POST',
        headers: { authorization: 'Bearer cron-secret-fixture' },
      }),
    );
    return { res, json: await res.json(), patches, beforeMs, job };
  }

  // 1. 429 with Retry-After: 600 -> pending with next_attempt >= 600s ahead.
  {
    const { res, json, patches, beforeMs, job } = await runScenario({
      jobOverrides: { attempts: 1 },
      sendgridHandler: () =>
        new Response('rate limited', {
          status: 429,
          headers: { 'retry-after': '600' },
        }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(json, { claimed: 1, needsReview: 0 });
    assert.equal(patches.length, 1);
    assert.equal(patches[0].url.searchParams.get('id'), 'eq.' + job.id);
    assert.equal(patches[0].url.searchParams.get('claim'), 'eq.' + job.claim);
    assert.equal(patches[0].url.searchParams.get('state'), 'eq.sending');
    assert.equal(patches[0].body.state, 'pending');
    assert.equal(patches[0].body.last_error, 'SendGrid HTTP 429');
    const nextMs = Date.parse(patches[0].body.next_attempt);
    assert.ok(
      nextMs >= beforeMs + 599_000,
      `Expected next_attempt >= 600s ahead, delta=${nextMs - beforeMs}ms`,
    );
  }

  // 1b. A retry that collides with a newer pending notification for the same
  // ticket/recipient (unique pending-coalesce index -> PostgREST 409) is
  // retired as 'cancelled' instead of leaving the row stuck in 'sending'.
  {
    let calls = 0;
    const { res, json, patches } = await runScenario({
      jobOverrides: { attempts: 1 },
      sendgridHandler: () => new Response('rate limited', { status: 429 }),
      patchResponse: (id) =>
        ++calls === 1
          ? Response.json(
              { code: '23505', message: 'duplicate key value' },
              { status: 409 },
            )
          : Response.json([{ id }]),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(json, { claimed: 1, needsReview: 0 });
    assert.equal(patches.length, 2);
    assert.equal(patches[0].body.state, 'pending');
    assert.equal(patches[1].body.state, 'cancelled');
    assert.equal(patches[1].url.searchParams.get('state'), 'eq.sending');
    assert.match(patches[1].body.last_error, /superseded by newer pending notification/);
  }

  // 2. 500 on attempts < 8 -> pending; on attempts = 8 -> failed (503).
  {
    const retryable = await runScenario({
      jobOverrides: { attempts: 3 },
      sendgridHandler: () => new Response('server error', { status: 500 }),
    });
    assert.equal(retryable.res.status, 200);
    assert.equal(retryable.patches[0].body.state, 'pending');
    assert.equal(retryable.patches[0].body.last_error, 'SendGrid HTTP 500');

    const exhausted = await runScenario({
      jobOverrides: { attempts: 8 },
      sendgridHandler: () => new Response('server error', { status: 503 }),
    });
    assert.equal(exhausted.res.status, 503);
    assert.deepEqual(exhausted.json, { claimed: 1, needsReview: 1 });
    assert.equal(exhausted.patches[0].body.state, 'failed');
  }

  // 3. 400 permanent error -> failed (503).
  {
    const badReq = await runScenario({
      jobOverrides: { attempts: 1 },
      sendgridHandler: () => new Response('bad request', { status: 400 }),
    });
    assert.equal(badReq.res.status, 503);
    assert.deepEqual(badReq.json, { claimed: 1, needsReview: 1 });
    assert.equal(badReq.patches[0].body.state, 'failed');
    assert.equal(badReq.patches[0].body.last_error, 'SendGrid HTTP 400');
  }

  // 4. Thrown fetch -> unknown (503).
  {
    const thrown = await runScenario({
      sendgridHandler: () => {
        throw new TypeError('network reset');
      },
    });
    assert.equal(thrown.res.status, 503);
    assert.deepEqual(thrown.json, { claimed: 1, needsReview: 1 });
    assert.equal(thrown.patches[0].body.state, 'unknown');
    assert.equal(thrown.patches[0].body.last_error, 'Provider receipt unavailable');
  }

  // 5. Non-matching PATCH count (0 rows updated) -> needsReview=1 and 503.
  {
    const mismatch = await runScenario({
      sendgridHandler: () =>
        new Response(null, { status: 202, headers: { 'x-message-id': 'sg-lost' } }),
      patchResponse: () => Response.json([]),
    });
    assert.equal(mismatch.res.status, 503);
    assert.deepEqual(mismatch.json, { claimed: 1, needsReview: 1 });
  }
});
