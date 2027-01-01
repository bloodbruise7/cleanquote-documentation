import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  handleAppSupportGet,
  handleAppSupportPost,
} from '../lib/app-support.ts';
import { renderNotification } from '../lib/ticket-email.ts';

const errorText = {
  active_limit: 'Your company already has five active tickets.',
  rate_limited: 'Too many messages.',
  unavailable: 'Support is temporarily unavailable. Please try again.',
};

const MEMBER = {
  userId: '11111111-1111-4111-8111-111111111111',
  tenantId: 'biz_alpha',
  email: 'owner@alpha.example.invalid',
  accountType: 'customer_admin',
};
const NOW = Date.UTC(2026, 11, 31, 15, 0, 0);
const token = (claims) =>
  [
    'fake-header',
    Buffer.from(JSON.stringify(claims)).toString('base64url'),
    'fake-signature',
  ].join('.');
const TOKEN = token({ role: 'authenticated', exp: NOW / 1000 + 600 });
const REQ_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const TICKET_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';

function makeDeps(overrides = {}) {
  const calls = [];
  const logs = [];
  const deps = {
    verifyMember: async (token) => (token === TOKEN ? MEMBER : null),
    listTickets: async () => [
      {
        id: TICKET_ID,
        ticket_number: 42,
        subject: 'Invoice page stays empty',
        status: 'waiting',
        created_at: '2026-12-31T10:00:00Z',
        updated_at: '2026-12-31T10:32:00Z',
      },
    ],
    readThread: async (_member, id) =>
      id === TICKET_ID
        ? {
            ticket: {
              id: TICKET_ID,
              ticket_number: 42,
              subject: 'Invoice page stays empty',
              status: 'waiting',
              created_at: '2026-12-31T10:00:00Z',
              updated_at: '2026-12-31T10:32:00Z',
            },
            replies: [
              {
                id: 'r1',
                author_role: 'customer',
                body: 'Only a white page opens.',
                created_at: '2026-12-31T10:00:00Z',
              },
              {
                id: 'r2',
                author_role: 'staff',
                body: 'Fixed now, please reload.',
                created_at: '2026-12-31T10:32:00Z',
              },
            ],
          }
        : null,
    rpc: async (fn, args) => {
      calls.push({ fn, args });
      if (fn === 'support_create') return TICKET_ID;
      return true;
    },
    storedToday: async () => 0,
    errorText,
    now: () => Date.UTC(2026, 11, 31, 15, 0, 0),
    log: (entry) => logs.push(entry),
    ...overrides,
  };
  return { deps, calls, logs };
}

test('app-support refuses missing or invalid bearer tokens with 401 and private headers', async () => {
  const { deps } = makeDeps();
  const res = await handleAppSupportGet(
    new Request('https://documentation.thecleanquote.com/api/app-support'),
    deps,
  );
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('cache-control'), 'private, no-store');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
});

test('app-support refuses non-member tokens with 403 and auth outages with 503', async () => {
  const denied = makeDeps({ verifyMember: async () => null });
  const r403 = await handleAppSupportGet(
    new Request('https://documentation.thecleanquote.com/api/app-support', {
      headers: { Authorization: 'Bearer ' + TOKEN },
    }),
    denied.deps,
  );
  assert.equal(r403.status, 403);

  const down = makeDeps({
    verifyMember: async () => {
      throw new Error('Identity service unavailable.');
    },
  });
  const r503 = await handleAppSupportGet(
    new Request('https://documentation.thecleanquote.com/api/app-support', {
      headers: { Authorization: 'Bearer ' + TOKEN },
    }),
    down.deps,
  );
  assert.equal(r503.status, 503);
});

test('GET lists member tickets and reads a single ticket thread', async () => {
  const { deps } = makeDeps();
  const listRes = await handleAppSupportGet(
    new Request(
      'https://documentation.thecleanquote.com/api/app-support?status=active',
      { headers: { Authorization: 'Bearer ' + TOKEN } },
    ),
    deps,
  );
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.tickets.length, 1);
  assert.equal(listJson.tickets[0].id, TICKET_ID);

  const readRes = await handleAppSupportGet(
    new Request(
      'https://documentation.thecleanquote.com/api/app-support?ticket=' +
        TICKET_ID,
      { headers: { Authorization: 'Bearer ' + TOKEN } },
    ),
    deps,
  );
  assert.equal(readRes.status, 200);
  const readJson = await readRes.json();
  assert.equal(readJson.ticket.replies.length, 2);
  assert.equal(readJson.ticket.replies[1].authorRole, 'staff');
});

test('POST create prepares conversation via docs_save_turn and creates ticket via support_create without DB migration', async () => {
  const { deps, calls, logs } = makeDeps();
  const res = await handleAppSupportPost(
    new Request('https://documentation.thecleanquote.com/api/app-support', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'create',
        requestId: REQ_ID,
        subject: 'Invoice page stays empty',
        body: 'Opening an invoice shows only a white screen.',
        page: 'InvoicePreview',
        errorText: 'TypeError: blank render',
      }),
    }),
    deps,
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ticketId, TICKET_ID);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].fn, 'docs_save_turn');
  assert.equal(calls[0].args.cid, REQ_ID);
  assert.equal(calls[0].args.answer.supported, false);
  assert.equal(calls[0].args.answer.reason, 'app_escalation');
  assert.equal(calls[1].fn, 'support_create');
  assert.equal(calls[1].args.p_tenant, MEMBER.tenantId);
  assert.equal(calls[1].args.p_user, MEMBER.userId);
  assert.equal(calls[1].args.p_email, MEMBER.email);
  assert.equal(calls[1].args.p_conversation, REQ_ID);
  assert.equal(calls[1].args.p_request, REQ_ID);
  assert.match(calls[1].args.p_body, /Page: InvoicePreview/);
  assert.equal(JSON.stringify(logs).includes('white screen'), false);
});

test('POST reply and close call support_update as non-staff customer', async () => {
  const { deps, calls } = makeDeps();
  const replyRes = await handleAppSupportPost(
    new Request('https://documentation.thecleanquote.com/api/app-support', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'reply',
        ticketId: TICKET_ID,
        requestId: REQ_ID,
        body: 'Still seeing it on mobile.',
      }),
    }),
    deps,
  );
  assert.equal(replyRes.status, 200);
  assert.equal(calls[0].fn, 'support_update');
  assert.equal(calls[0].args.p_staff, false);
  assert.equal(calls[0].args.p_action, 'reply');

  const closeRes = await handleAppSupportPost(
    new Request('https://documentation.thecleanquote.com/api/app-support', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'close',
        ticketId: TICKET_ID,
        requestId: REQ_ID,
      }),
    }),
    deps,
  );
  assert.equal(closeRes.status, 200);
  assert.equal(calls[1].args.p_action, 'close');
});

test('POST gap records unanswered questions via docs_save_turn and rejects personal data', async () => {
  const { deps, calls } = makeDeps();
  const piiRes = await handleAppSupportPost(
    new Request('https://documentation.thecleanquote.com/api/app-support', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'gap',
        question: 'How do I email jane@example.invalid about invoice 12345?',
        declineKind: 'no_match',
      }),
    }),
    deps,
  );
  assert.equal(piiRes.status, 400);
  assert.equal(calls.length, 0);

  const okRes = await handleAppSupportPost(
    new Request('https://documentation.thecleanquote.com/api/app-support', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'gap',
        question: 'How do I customize holiday surcharge rates for recurring cleanings?',
        declineKind: 'no_match',
        topScore: 0.31,
      }),
    }),
    deps,
  );
  assert.equal(okRes.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].fn, 'docs_save_turn');
  assert.equal(calls[0].args.answer.reason, 'low_confidence');
  assert.equal(calls[0].args.answer.decline_kind, 'no_match');
});

test('POST create surfaces active_limit as 409 and rate_limited as 429', async () => {
  const over = makeDeps({
    rpc: async (fn) => {
      if (fn === 'support_create') throw Object.assign(new Error('active_limit'), { code: 'active_limit' });
      return true;
    },
  });
  const r409 = await handleAppSupportPost(
    new Request('https://documentation.thecleanquote.com/api/app-support', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + TOKEN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'create',
        requestId: REQ_ID,
        subject: 'Help',
        body: 'Details here.',
      }),
    }),
    over.deps,
  );
  assert.equal(r409.status, 409);
  assert.equal((await r409.json()).code, 'active_limit');
});

const post = (body, bearer = TOKEN) =>
  new Request('https://docs.example.invalid/api/app-support', {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + bearer,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
const GAP = {
  action: 'gap',
  question: 'How do I print a route sheet?',
  declineKind: 'no_match',
};
const CREATE = {
  action: 'create',
  requestId: REQ_ID,
  subject: 'Invoice page',
  body: 'It stays empty.',
};

test('a token that is over or is nobody\'s session is refused without asking the sign-in service', async () => {
  let asked = 0;
  const { deps } = makeDeps({
    verifyMember: async () => {
      asked += 1;
      return MEMBER;
    },
  });
  for (const bad of [
    token({ role: 'authenticated', exp: NOW / 1000 - 1 }),
    token({ role: 'anon', exp: NOW / 1000 + 600 }),
    token({ role: 'authenticated' }),
    'a.b.c',
  ])
    assert.equal((await handleAppSupportPost(post(GAP, bad), deps)).status, 401);
  assert.equal(asked, 0);
  assert.equal((await handleAppSupportPost(post(GAP), deps)).status, 200);
  assert.equal(asked, 1);
});

test('one person cannot fill the database: questions stop at 40 a day, messages to us at 60', async () => {
  let stored = 39;
  const { deps, calls } = makeDeps({
    storedToday: async (member, most) => {
      assert.equal(member, MEMBER);
      return Math.min(stored, most);
    },
  });
  assert.equal((await handleAppSupportPost(post(GAP), deps)).status, 200);
  stored = 40;
  calls.length = 0;
  const gap = await handleAppSupportPost(post(GAP), deps);
  assert.equal(gap.status, 429);
  assert.equal((await gap.json()).code, 'rate_limited');
  assert.equal(calls.length, 0);
  // Whoever asked a lot can still write to us.
  assert.equal((await handleAppSupportPost(post(CREATE), deps)).status, 200);
  stored = 60;
  calls.length = 0;
  assert.equal((await handleAppSupportPost(post(CREATE), deps)).status, 429);
  assert.equal(calls.length, 0);
});

test('what somebody typed stays words: one line as the subject, nothing unseen, no HTML in the email', async () => {
  const { deps, calls } = makeDeps();
  const made = await handleAppSupportPost(
    post({
      ...CREATE,
      subject: 'Hi\r\nBcc: x@example.invalid\u202e <b>now</b>',
      body: 'One\u0000\nTwo \u2066<img src=x onerror=alert(1)>',
    }),
    deps,
  );
  assert.equal(made.status, 200);
  const { args } = calls.find((c) => c.fn === 'support_create');
  assert.equal(args.p_subject, 'Hi Bcc: x@example.invalid <b>now</b>');
  assert.equal(args.p_body, 'One\nTwo <img src=x onerror=alert(1)>');
  for (const audience of ['staff', 'customer']) {
    const mail = renderNotification(
      {
        id: REQ_ID,
        claim: REQ_ID,
        attempts: 0,
        ticket_id: TICKET_ID,
        ticket_number: 42,
        message_count: 1,
        recipient: MEMBER.email,
        audience,
        event_type: audience === 'staff' ? 'created' : 'received',
      },
      {
        subject: args.p_subject,
        messageText: args.p_body,
        receipt: { subject: args.p_subject, messageText: args.p_body },
      },
      'https://docs.example.invalid',
    );
    assert.doesNotMatch(mail.html, /<img src=x|<b>now/);
    assert.match(mail.html, /&lt;img src=x/);
    assert.doesNotMatch(mail.subject, /[\r\n]/);
  }
});

// One message of a person, one ticket: the ticket carries the id the app gave
// the message (support_create stores p_request as the ticket id).
const SAVED = {
  ticket: {
    id: REQ_ID,
    ticket_number: 43,
    subject: 'Invoice page',
    status: 'open',
    created_at: '2026-12-31T14:59:00Z',
    updated_at: '2026-12-31T14:59:00Z',
  },
  replies: [],
};

test('a message sent again gives the ticket that is already there, also when the day or the company is full', async () => {
  const { deps, calls } = makeDeps({
    readThread: async (member, id) => {
      assert.equal(member, MEMBER);
      return id === REQ_ID ? SAVED : null;
    },
    storedToday: async () => 60,
    rpc: async () => {
      throw Object.assign(new Error('active_limit'), { code: 'active_limit' });
    },
  });
  const again = await handleAppSupportPost(post(CREATE), deps);
  assert.equal(again.status, 200);
  const body = await again.json();
  assert.equal(body.ticketId, REQ_ID);
  assert.equal(body.ticket.ticketNumber, 43);
  assert.equal(calls.length, 0);
});

test('a refusal says "made: false" only when it is certain that no ticket was made', async () => {
  const code = (value) => ({
    rpc: async (fn) => {
      if (fn !== 'support_create') return true;
      throw Object.assign(new Error(value), { code: value });
    },
  });
  const ask = async (overrides, body = CREATE, bearer = TOKEN) =>
    (await handleAppSupportPost(post(body, bearer), makeDeps(overrides).deps)).json();
  for (const [name, answer] of Object.entries({
    'no sign-in': await ask({}, CREATE, 'a.b.c'),
    'no member': await ask({ verifyMember: async () => null }),
    'sign-in service down': await ask({
      verifyMember: async () => {
        throw new Error('down');
      },
    }),
    'bad form': await ask({}, { ...CREATE, body: '' }),
    'day full': await ask({ storedToday: async () => 60 }),
    'company full': await ask(code('active_limit')),
    'hour full': await ask(code('rate_limited')),
  }))
    assert.equal(answer.made, false, name);
  // The answer of the database can get lost after it stored the ticket.
  for (const [name, answer] of Object.entries({
    'answer lost': await ask(code('unavailable')),
    'connection lost': await ask(code('ECONNRESET')),
    'no code': await ask({
      rpc: async () => {
        throw new Error('fetch failed');
      },
    }),
    'looking it up failed': await ask({
      readThread: async () => {
        throw new Error('down');
      },
    }),
  }))
    assert.equal('made' in answer, false, name);
});
