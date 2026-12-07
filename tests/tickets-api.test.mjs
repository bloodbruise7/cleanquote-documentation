import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import {
  registerTicketHooks,
  TEST_DOCS_ORIGIN,
  TEST_DOCS_SUPABASE_URL,
  withTestEnv,
} from './fixtures/ticket-hooks.mjs';

const customerA1 = {
  userId: '11111111-1111-4111-8111-111111111111',
  tenantId: 'biz_alpha',
  email: 'customer-a1@alpha.example.invalid',
};
const customerA2 = {
  userId: '22222222-2222-4222-8222-222222222222',
  tenantId: 'biz_alpha',
  email: 'customer-a2@alpha.example.invalid',
};
const customerB1 = {
  userId: '33333333-3333-4333-8333-333333333333',
  tenantId: 'biz_beta',
  email: 'customer-b1@beta.example.invalid',
};
const agentUser = {
  userId: '44444444-4444-4444-8444-444444444444',
  tenantId: 'biz_internal',
  email: 'agent@support.example.invalid',
};
const ownerUser = {
  userId: '55555555-5555-4555-8555-555555555555',
  tenantId: 'biz_internal',
  email: 'owner@support.example.invalid',
};

const ticketA1Id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const ticketA2Id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const ticketB1Id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const conversationId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const requestId = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
const targetUserId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
const gapId = 'ffffffff-ffff-4fff-8fff-fffffffffff1';

function formRequest(
  path,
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
  return new Request(urlOrigin + path, {
    method: 'POST',
    headers,
    body,
  });
}

let hooks;
let authStub;
let ticketsRoute;
let gapsRoute;
let drainRoute;
let priorFetch;
let restoreEnv;

before(async () => {
  hooks = registerTicketHooks();
  authStub = await import('./fixtures/auth-stub.mjs');
  ticketsRoute = await import('../app/api/tickets/route.ts');
  gapsRoute = await import('../app/api/tickets/gaps/route.ts');
  drainRoute = await import('../app/api/tickets/drain/route.ts');
});

after(() => {
  delete globalThis.__ticketTestDocPages;
  hooks?.deregister();
});

beforeEach(() => {
  priorFetch = globalThis.fetch;
  restoreEnv = withTestEnv({
    TURNSTILE_SECRET_KEY: undefined,
    CRON_SECRET: undefined,
    SENDGRID_API_KEY: undefined,
    SUPPORT_FROM_EMAIL: undefined,
    SUPPORT_REPLY_TO_EMAIL: undefined,
  });
  authStub.setIdentity(null);
  globalThis.__ticketTestDocPages = new Set(['/docs/billing/invoices']);
});

afterEach(() => {
  globalThis.fetch = priorFetch;
  restoreEnv?.();
  authStub.setIdentity(null);
});

test('POST /api/tickets enforces origin (403), session redirect (303), content-type (415), missing body (400), and 110000-byte limit (413)', async () => {
  let fetches = 0;
  globalThis.fetch = async () => {
    fetches++;
    throw new Error('fetch should not be called when transport/auth guard rejects');
  };

  // Cross-origin, missing origin, and mismatched request URL origin -> 403
  authStub.setIdentity(customerA1);
  for (const req of [
    formRequest('/api/tickets', { action: 'reply' }, { origin: 'https://evil.example' }),
    formRequest('/api/tickets', { action: 'reply' }, { origin: null }),
    formRequest('/api/tickets', { action: 'reply' }, { urlOrigin: 'https://evil.example' }),
  ]) {
    const res = await ticketsRoute.POST(req);
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  }

  // No session -> 303 redirect to /auth/start with returnTo and session_expired marker
  authStub.setIdentity(null);
  const unauth = await ticketsRoute.POST(
    formRequest('/api/tickets', { action: 'reply' }),
  );
  assert.equal(unauth.status, 303);
  assert.equal(
    unauth.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/auth/start?returnTo=%2Fsupport&session_expired=1`,
  );
  assert.equal(unauth.headers.get('cache-control'), 'private, no-store');

  // Non-urlencoded content-type -> 415
  authStub.setIdentity(customerA1);
  for (const contentType of ['application/json', 'multipart/form-data', null]) {
    const res = await ticketsRoute.POST(
      formRequest('/api/tickets', { action: 'reply' }, { contentType }),
    );
    assert.equal(res.status, 415);
  }

  // Missing body -> 400
  const noBody = await ticketsRoute.POST(
    formRequest('/api/tickets', null),
  );
  assert.equal(noBody.status, 400);

  // Over 110000 bytes -> 413
  const tooLarge = await ticketsRoute.POST(
    formRequest('/api/tickets', null, {
      rawBody: 'a=' + 'x'.repeat(110000),
    }),
  );
  assert.equal(tooLarge.status, 413);
  assert.equal(fetches, 0);

  // Content-type with charset parameter passes the 415 guard (proceeds to form parsing -> 303 redirect).
  const withCharset = await ticketsRoute.POST(
    formRequest(
      '/api/tickets',
      { action: 'status', ticket: ticketA1Id },
      { contentType: 'application/x-www-form-urlencoded; charset=utf-8' },
    ),
  );
  assert.equal(withCharset.status, 303);
  assert.equal(
    withCharset.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/support?ticket=${ticketA1Id}&error=forbidden`,
  );
  assert.equal(fetches, 0);
});

test('non-staff POST with view=staff redirects 303 to /admin?error=forbidden with no rpc/* call for every action', async () => {
  authStub.setIdentity(customerA1);
  const rpcCalls = [];
  let staffLookups = 0;

  globalThis.fetch = async (input) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_DOCS_SUPABASE_URL);
    if (url.pathname === '/rest/v1/support_staff') {
      staffLookups++;
      return Response.json([]);
    }
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      rpcCalls.push(url.pathname);
    }
    throw new Error('Unexpected fetch during non-staff view=staff attempt: ' + url.href);
  };

  for (const action of [
    'create',
    'reply',
    'status',
    'assign',
    'flag',
    'notify',
    'member',
    'remove',
    'unknown',
    '',
  ]) {
    const res = await ticketsRoute.POST(
      formRequest('/api/tickets', {
        view: 'staff',
        action,
        ticket: ticketB1Id,
        request: requestId,
        body: 'Attempting staff elevation',
        value: 'resolved',
        user: targetUserId,
        email: 'new@support.example.invalid',
        role: 'owner',
      }),
    );
    assert.equal(res.status, 303, `Expected 303 for view=staff action=${action}`);
    assert.equal(
      res.headers.get('location'),
      `${TEST_DOCS_ORIGIN}/admin?error=forbidden`,
      `Expected /admin?error=forbidden for view=staff action=${action}`,
    );
  }
  assert.equal(staffLookups, 10);
  assert.deepEqual(rpcCalls, []);
});

test('staff row with mismatched email cannot elevate via view=staff and triggers no rpc/* call', async () => {
  authStub.setIdentity(agentUser);
  const rpcCalls = [];

  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === '/rest/v1/support_staff') {
      return Response.json([
        {
          user_id: agentUser.userId,
          email: 'different-email@support.example.invalid',
          role: 'owner',
          receive_ticket_emails: true,
        },
      ]);
    }
    rpcCalls.push(url.pathname);
    throw new Error('No rpc call allowed when staff email mismatches');
  };

  const res = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      view: 'staff',
      action: 'status',
      ticket: ticketB1Id,
      value: 'resolved',
      request: requestId,
    }),
  );
  assert.equal(res.status, 303);
  assert.equal(
    res.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin?error=forbidden`,
  );
  assert.deepEqual(rpcCalls, []);
});

test('customer POST with staff-only actions (status/assign/flag/notify/member/remove) gets error=forbidden and makes no RPC call', async () => {
  authStub.setIdentity(customerA1);
  const calls = [];
  globalThis.fetch = async (input) => {
    calls.push(String(input));
    throw new Error('No docsDb call should be made for customer staff-only actions');
  };

  for (const [action, extra] of [
    ['status', { value: 'resolved' }],
    ['assign', { value: agentUser.userId }],
    ['flag', {}],
  ]) {
    const res = await ticketsRoute.POST(
      formRequest('/api/tickets', {
        action,
        ticket: ticketA1Id,
        request: requestId,
        ...extra,
      }),
    );
    assert.equal(res.status, 303);
    assert.equal(
      res.headers.get('location'),
      `${TEST_DOCS_ORIGIN}/support?ticket=${ticketA1Id}&error=forbidden`,
    );
  }

  for (const action of ['notify', 'member', 'remove']) {
    const res = await ticketsRoute.POST(
      formRequest('/api/tickets', {
        action,
        user: targetUserId,
        email: 'evil@support.example.invalid',
        role: 'owner',
        enabled: 'on',
      }),
    );
    assert.equal(res.status, 303);
    assert.equal(
      res.headers.get('location'),
      `${TEST_DOCS_ORIGIN}/support?error=forbidden`,
    );
  }

  assert.deepEqual(calls, []);
});

test('customer reply always binds p_tenant/p_user/p_staff from session and cannot reply to another tenant or another user ticket', async () => {
  authStub.setIdentity(customerA1);
  const ownership = new Map([
    [ticketA1Id, { tenant_id: customerA1.tenantId, user_id: customerA1.userId }],
    [ticketA2Id, { tenant_id: customerA2.tenantId, user_id: customerA2.userId }],
    [ticketB1Id, { tenant_id: customerB1.tenantId, user_id: customerB1.userId }],
  ]);
  const payloads = [];

  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_DOCS_SUPABASE_URL);
    assert.equal(url.pathname, '/rest/v1/rpc/support_update');
    const body = JSON.parse(init.body);
    payloads.push(body);
    const owner = ownership.get(body.p_ticket);
    const allowed =
      owner &&
      (body.p_staff ||
        (owner.tenant_id === body.p_tenant && owner.user_id === body.p_user));
    if (!allowed) {
      return Response.json({ message: 'missing' }, { status: 400 });
    }
    return new Response(null, { status: 204 });
  };

  // Attempt to reply to business B's ticket with spoofed tenant/user/staff fields.
  const crossTenant = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      action: 'reply',
      ticket: ticketB1Id,
      body: 'Trying to inject reply into business B ticket',
      request: requestId,
      p_tenant: customerB1.tenantId,
      tenant: customerB1.tenantId,
      tenant_id: customerB1.tenantId,
      p_user: customerB1.userId,
      user: customerB1.userId,
      p_staff: 'true',
      staff: 'true',
    }),
  );
  assert.equal(crossTenant.status, 303);
  assert.equal(
    crossTenant.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/support?ticket=${ticketB1Id}&error=missing`,
  );
  assert.deepEqual(payloads[0], {
    p_ticket: ticketB1Id,
    p_tenant: customerA1.tenantId,
    p_user: customerA1.userId,
    p_staff: false,
    p_action: 'reply',
    p_value: 'Trying to inject reply into business B ticket',
    p_flag: false,
    p_resolution: null,
    p_request: requestId,
  });

  // Attempt to reply to another user's ticket within the same business A.
  const sameBusinessOtherUser = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      action: 'reply',
      ticket: ticketA2Id,
      body: 'Trying to reply to colleague ticket',
      request: requestId,
      p_user: customerA2.userId,
    }),
  );
  assert.equal(sameBusinessOtherUser.status, 303);
  assert.equal(
    sameBusinessOtherUser.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/support?ticket=${ticketA2Id}&error=missing`,
  );
  assert.equal(payloads[1].p_tenant, customerA1.tenantId);
  assert.equal(payloads[1].p_user, customerA1.userId);
  assert.equal(payloads[1].p_staff, false);

  // Own ticket succeeds.
  const ownReply = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      action: 'reply',
      ticket: ticketA1Id,
      body: 'Follow-up on my own ticket',
      request: requestId,
    }),
  );
  assert.equal(ownReply.status, 303);
  assert.equal(
    ownReply.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/support?ticket=${ticketA1Id}`,
  );
});

test('agent POST with member/remove/notify gets forbidden with no support_configure call, while ticket actions succeed', async () => {
  authStub.setIdentity(agentUser);
  const rpcCalls = [];

  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_DOCS_SUPABASE_URL);
    if (url.pathname === '/rest/v1/support_staff') {
      return Response.json([
        {
          user_id: agentUser.userId,
          email: agentUser.email.toUpperCase(),
          role: 'agent',
          receive_ticket_emails: true,
        },
      ]);
    }
    if (url.pathname.startsWith('/rest/v1/rpc/')) {
      rpcCalls.push({ fn: url.pathname.slice('/rest/v1/rpc/'.length), body: JSON.parse(init.body) });
      return new Response(null, { status: 204 });
    }
    throw new Error('Unexpected fetch: ' + url.href);
  };

  for (const action of ['member', 'remove', 'notify', 'create']) {
    const res = await ticketsRoute.POST(
      formRequest('/api/tickets', {
        view: 'staff',
        action,
        user: targetUserId,
        email: 'new-staff@support.example.invalid',
        role: 'owner',
        enabled: 'on',
        subject: 'Staff create attempt',
        body: 'Body',
        conversation: conversationId,
        request: requestId,
      }),
    );
    assert.equal(res.status, 303);
    assert.equal(
      res.headers.get('location'),
      `${TEST_DOCS_ORIGIN}/admin?error=forbidden`,
      `Agent must be forbidden from ${action}`,
    );
  }
  assert.deepEqual(rpcCalls, []);

  // Agent CAN run staff ticket actions (reply, status, assign, flag).
  const statusRes = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      view: 'staff',
      action: 'status',
      ticket: ticketB1Id,
      value: 'resolved',
      flag: 'on',
      resolution: 'Resolved after verifying billing settings.',
      request: requestId,
    }),
  );
  assert.equal(statusRes.status, 303);
  assert.equal(
    statusRes.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin?ticket=${ticketB1Id}`,
  );
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].fn, 'support_update');
  assert.deepEqual(rpcCalls[0].body, {
    p_ticket: ticketB1Id,
    p_tenant: agentUser.tenantId,
    p_user: agentUser.userId,
    p_staff: true,
    p_action: 'status',
    p_value: 'resolved',
    p_flag: true,
    p_resolution: 'Resolved after verifying billing settings.',
    p_request: requestId,
  });

  // Status != resolved drops resolution; invalid status rejects before RPC.
  const waitingRes = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      view: 'staff',
      action: 'status',
      ticket: ticketB1Id,
      value: 'waiting',
      resolution: 'Should not be forwarded',
      request: requestId,
    }),
  );
  assert.equal(waitingRes.status, 303);
  assert.equal(rpcCalls[1].body.p_value, 'waiting');
  assert.equal(rpcCalls[1].body.p_resolution, null);

  const badStatusRes = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      view: 'staff',
      action: 'status',
      ticket: ticketB1Id,
      value: 'archived',
      request: requestId,
    }),
  );
  assert.equal(badStatusRes.status, 303);
  assert.equal(
    badStatusRes.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin?ticket=${ticketB1Id}&error=invalid`,
  );
  assert.equal(rpcCalls.length, 2);

  // Assign supports both UUID and empty string (unassign), rejects non-UUID; flag succeeds.
  const assignRes = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      view: 'staff',
      action: 'assign',
      ticket: ticketB1Id,
      value: agentUser.userId,
      request: requestId,
    }),
  );
  assert.equal(assignRes.status, 303);
  assert.equal(rpcCalls[2].body.p_action, 'assign');
  assert.equal(rpcCalls[2].body.p_value, agentUser.userId);

  const unassignRes = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      view: 'staff',
      action: 'assign',
      ticket: ticketB1Id,
      value: '',
      request: requestId,
    }),
  );
  assert.equal(unassignRes.status, 303);
  assert.equal(rpcCalls[3].body.p_value, '');

  const badAssignRes = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      view: 'staff',
      action: 'assign',
      ticket: ticketB1Id,
      value: 'not-a-uuid',
      request: requestId,
    }),
  );
  assert.equal(badAssignRes.status, 303);
  assert.equal(
    badAssignRes.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin?ticket=${ticketB1Id}&error=invalid`,
  );
  assert.equal(rpcCalls.length, 4);

  const flagRes = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      view: 'staff',
      action: 'flag',
      ticket: ticketB1Id,
      request: requestId,
    }),
  );
  assert.equal(flagRes.status, 303);
  assert.equal(rpcCalls[4].body.p_action, 'flag');
  assert.equal(rpcCalls[4].body.p_staff, true);
});

test('owner POST with notify/member/remove calls support_configure with session p_actor and redirects to /admin/settings', async () => {
  authStub.setIdentity(ownerUser);
  const rpcCalls = [];

  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    if (url.pathname === '/rest/v1/support_staff') {
      if (url.searchParams.get('user_id') === 'eq.' + ownerUser.userId) {
        return Response.json([
          {
            user_id: ownerUser.userId,
            email: ownerUser.email,
            role: 'owner',
            receive_ticket_emails: true,
          },
        ]);
      }
      return Response.json([]);
    }
    if (url.pathname === '/rest/v1/portal_sessions') {
      return Response.json([
        { email: 'NewAgent@Support.Example.Invalid' },
      ]);
    }
    if (url.pathname === '/rest/v1/rpc/support_configure') {
      const body = JSON.parse(init.body);
      rpcCalls.push(body);
      if (body.p_action === 'remove' && body.p_user === body.p_actor) {
        return Response.json({ message: 'own_role' }, { status: 400 });
      }
      return new Response(null, { status: 204 });
    }
    throw new Error('Unexpected fetch: ' + url.href);
  };

  // Mismatched form email is ignored in favor of the email resolved from portal_sessions.
  const addMember = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      view: 'staff',
      action: 'member',
      user: targetUserId,
      email: 'ignored-form-email@support.example.invalid',
      role: 'agent',
      actor: targetUserId,
      p_actor: targetUserId,
    }),
  );
  assert.equal(addMember.status, 303);
  assert.equal(
    addMember.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/settings`,
  );
  assert.deepEqual(rpcCalls[0], {
    p_actor: ownerUser.userId,
    p_action: 'member',
    p_user: targetUserId,
    p_email: 'newagent@support.example.invalid',
    p_role: 'agent',
    p_notify: null,
  });

  const notifyRes = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      view: 'staff',
      action: 'notify',
      user: targetUserId,
      enabled: 'on',
    }),
  );
  assert.equal(notifyRes.status, 303);
  assert.equal(
    notifyRes.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/settings`,
  );
  assert.deepEqual(rpcCalls[1], {
    p_actor: ownerUser.userId,
    p_action: 'notify',
    p_user: targetUserId,
    p_email: null,
    p_role: null,
    p_notify: true,
  });

  // Unchecked notify sets p_notify: false.
  const notifyOff = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      view: 'staff',
      action: 'notify',
      user: targetUserId,
    }),
  );
  assert.equal(notifyOff.status, 303);
  assert.equal(rpcCalls[2].p_notify, false);

  // Invalid role or missing confirm on remove -> error=invalid without calling support_configure.
  const badRole = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      view: 'staff',
      action: 'member',
      user: targetUserId,
      role: 'super',
    }),
  );
  assert.equal(badRole.status, 303);
  assert.equal(
    badRole.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/settings?error=invalid`,
  );
  const unconfirmedRemove = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      view: 'staff',
      action: 'remove',
      user: targetUserId,
    }),
  );
  assert.equal(unconfirmedRemove.status, 303);
  assert.equal(
    unconfirmedRemove.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/settings?error=invalid`,
  );
  assert.equal(rpcCalls.length, 3);

  // Confirmed self-removal maps DB own_role error.
  const selfRemove = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      view: 'staff',
      action: 'remove',
      user: ownerUser.userId,
      confirm: 'on',
    }),
  );
  assert.equal(selfRemove.status, 303);
  assert.equal(
    selfRemove.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/settings?error=own_role`,
  );
});

test('create enforces Turnstile configuration and verification, and binds p_tenant/p_user/p_email from session despite spoofed form fields', async () => {
  authStub.setIdentity(customerA1);
  const createdTicketId = '99999999-9999-4999-8999-999999999999';
  const baseFields = {
    action: 'create',
    request: requestId,
    conversation: conversationId,
    subject: 'Cannot export invoice PDF',
    body: 'Clicking export shows a spinner indefinitely.',
    'cf-turnstile-response': 'valid-turnstile-token',
    // Spoofed identity fields that must be ignored:
    tenant: customerB1.tenantId,
    p_tenant: customerB1.tenantId,
    tenant_id: customerB1.tenantId,
    user: customerB1.userId,
    p_user: customerB1.userId,
    user_id: customerB1.userId,
    email: customerB1.email,
    p_email: customerB1.email,
    customer_email: customerB1.email,
  };

  let turnstileCalls = 0;
  let createCalls = [];
  let turnstileResponse = () =>
    Response.json({
      success: true,
      action: 'support_ticket',
      hostname: new URL(TEST_DOCS_ORIGIN).hostname,
    });

  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    if (url.href === 'https://challenges.cloudflare.com/turnstile/v0/siteverify') {
      turnstileCalls++;
      assert.equal(init.method, 'POST');
      const params = new URLSearchParams(init.body);
      assert.equal(params.get('secret'), 'turnstile-test-secret');
      assert.equal(params.get('response'), 'valid-turnstile-token');
      assert.equal(params.get('idempotency_key'), requestId);
      return turnstileResponse();
    }
    if (url.href === `${TEST_DOCS_SUPABASE_URL}/rest/v1/rpc/support_create`) {
      createCalls.push(JSON.parse(init.body));
      return Response.json(createdTicketId);
    }
    throw new Error('Unexpected fetch during create: ' + url.href);
  };

  // 1. Missing conversation -> error=ask_first, no external calls.
  const noConv = await ticketsRoute.POST(
    formRequest('/api/tickets', { ...baseFields, conversation: '' }),
  );
  assert.equal(noConv.status, 303);
  assert.equal(
    noConv.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/support?error=ask_first`,
  );
  assert.equal(turnstileCalls, 0);
  assert.equal(createCalls.length, 0);

  // 2. Missing TURNSTILE_SECRET_KEY -> error=unavailable, no Turnstile or support_create call.
  delete process.env.TURNSTILE_SECRET_KEY;
  const noSecret = await ticketsRoute.POST(formRequest('/api/tickets', baseFields));
  assert.equal(noSecret.status, 303);
  assert.equal(
    noSecret.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/support?conversation=${conversationId}&error=unavailable`,
  );
  assert.equal(turnstileCalls, 0);
  assert.equal(createCalls.length, 0);

  // 3. Configure secret; test Turnstile failure branches.
  process.env.TURNSTILE_SECRET_KEY = 'turnstile-test-secret';

  turnstileResponse = () => new Response('upstream error', { status: 502 });
  const badStatus = await ticketsRoute.POST(formRequest('/api/tickets', baseFields));
  assert.equal(badStatus.status, 303);
  assert.equal(
    badStatus.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/support?conversation=${conversationId}&error=unavailable`,
  );
  assert.equal(createCalls.length, 0);

  for (const [label, proof] of [
    [
      'success:false',
      {
        success: false,
        action: 'support_ticket',
        hostname: new URL(TEST_DOCS_ORIGIN).hostname,
      },
    ],
    [
      'wrong action',
      {
        success: true,
        action: 'login_form',
        hostname: new URL(TEST_DOCS_ORIGIN).hostname,
      },
    ],
    [
      'wrong hostname',
      {
        success: true,
        action: 'support_ticket',
        hostname: 'attacker.example',
      },
    ],
  ]) {
    turnstileResponse = () => Response.json(proof);
    const res = await ticketsRoute.POST(formRequest('/api/tickets', baseFields));
    assert.equal(res.status, 303, `Expected 303 for ${label}`);
    assert.equal(
      res.headers.get('location'),
      `${TEST_DOCS_ORIGIN}/support?conversation=${conversationId}&error=captcha`,
      `Expected error=captcha for ${label}`,
    );
  }
  assert.equal(createCalls.length, 0);

  // 4. Valid Turnstile proof -> calls support_create with session identity, ignoring spoofed fields.
  turnstileResponse = () =>
    Response.json({
      success: true,
      action: 'support_ticket',
      hostname: new URL(TEST_DOCS_ORIGIN).hostname,
    });
  const ok = await ticketsRoute.POST(formRequest('/api/tickets', baseFields));
  assert.equal(ok.status, 303);
  assert.equal(
    ok.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/support?ticket=${createdTicketId}`,
  );
  assert.equal(createCalls.length, 1);
  assert.deepEqual(createCalls[0], {
    p_tenant: customerA1.tenantId,
    p_user: customerA1.userId,
    p_email: customerA1.email,
    p_subject: baseFields.subject,
    p_body: baseFields.body,
    p_conversation: conversationId,
    p_request: requestId,
  });
});

test('POST /api/tickets/gaps requires same-origin, verified staff, urlencoded form, size limit, and binds p_agent from session', async () => {
  let staffRows = [];
  let ownerBindings = [];
  const rpcCalls = [];

  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_DOCS_SUPABASE_URL);
    if (url.pathname === '/rest/v1/support_staff') {
      return Response.json(staffRows);
    }
    if (url.pathname === '/rest/v1/support_owner_binding') {
      return Response.json(ownerBindings);
    }
    if (url.pathname === '/rest/v1/doc_gaps') {
      return Response.json([{ id: gapId, conversation_id: null, ticket_id: null }]);
    }
    if (url.pathname === '/rest/v1/rpc/support_review_gap') {
      rpcCalls.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    throw new Error('Unexpected fetch in gaps route: ' + url.href);
  };

  // Cross-origin -> 403
  authStub.setIdentity(agentUser);
  assert.equal(
    (
      await gapsRoute.POST(
        formRequest(
          '/api/tickets/gaps',
          { gap: gapId, action: 'ignore' },
          { origin: 'https://evil.example' },
        ),
      )
    ).status,
    403,
  );

  // Unauthenticated -> 403
  authStub.setIdentity(null);
  assert.equal(
    (
      await gapsRoute.POST(
        formRequest('/api/tickets/gaps', { gap: gapId, action: 'ignore' }),
      )
    ).status,
    403,
  );

  // Non-staff customer -> 403
  authStub.setIdentity(customerA1);
  staffRows = [];
  assert.equal(
    (
      await gapsRoute.POST(
        formRequest('/api/tickets/gaps', { gap: gapId, action: 'ignore' }),
      )
    ).status,
    403,
  );

  // Staff row with mismatched email -> 403
  authStub.setIdentity(agentUser);
  staffRows = [
    {
      user_id: agentUser.userId,
      email: 'wrong@support.example.invalid',
      role: 'agent',
      receive_ticket_emails: true,
    },
  ];
  assert.equal(
    (
      await gapsRoute.POST(
        formRequest('/api/tickets/gaps', { gap: gapId, action: 'ignore' }),
      )
    ).status,
    403,
  );
  assert.equal(rpcCalls.length, 0);

  // Verified staff -> test content-type (415) and size limit (413)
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
          '/api/tickets/gaps',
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
        formRequest('/api/tickets/gaps', null, {
          rawBody: 'a=' + 'x'.repeat(20000),
        }),
      )
    ).status,
    413,
  );

  // Agent cannot approve (owner-only) -> error=forbidden, no RPC
  const agentApprove = await gapsRoute.POST(
    formRequest('/api/tickets/gaps', {
      gap: gapId,
      action: 'approve',
      reviewed: 'on',
      question: 'How do I export a monthly invoice summary as PDF?',
      refs: '0123456789abcdef0123456789abcdef01234567:lib/billing.ts',
    }),
  );
  assert.equal(agentApprove.status, 303);
  assert.equal(
    agentApprove.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/doc-gaps?gap=${gapId}&error=forbidden`,
  );

  // Invalid published (unknown article) -> error=invalid, no RPC
  const missingPage = await gapsRoute.POST(
    formRequest('/api/tickets/gaps', {
      gap: gapId,
      action: 'published',
      confirmed: 'on',
      article: '/docs/nonexistent/page',
    }),
  );
  assert.equal(missingPage.status, 303);
  assert.equal(
    missingPage.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/doc-gaps?gap=${gapId}&error=invalid`,
  );
  assert.equal(rpcCalls.length, 0);

  // Valid ignore -> binds p_agent from session (ignoring spoofed agent/p_agent).
  const okIgnore = await gapsRoute.POST(
    formRequest('/api/tickets/gaps', {
      gap: gapId,
      action: 'ignore',
      agent: customerB1.userId,
      p_agent: customerB1.userId,
    }),
  );
  assert.equal(okIgnore.status, 303);
  assert.equal(
    okIgnore.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/doc-gaps`,
  );
  assert.deepEqual(rpcCalls[0], {
    p_agent: agentUser.userId,
    p_gap: gapId,
    p_action: 'ignore',
    p_question: '',
    p_refs: [],
    p_article: null,
    p_notes: null,
  });

  // Bound owner: invalid approve (email in question) -> error=private_content, no RPC
  authStub.setIdentity(ownerUser);
  staffRows = [
    {
      user_id: ownerUser.userId,
      email: ownerUser.email,
      role: 'owner',
      receive_ticket_emails: true,
    },
  ];
  ownerBindings = [{ user_id: ownerUser.userId }];
  const piiApprove = await gapsRoute.POST(
    formRequest('/api/tickets/gaps', {
      gap: gapId,
      action: 'approve',
      reviewed: 'on',
      question: 'Why did customer@alpha.example.invalid see an error?',
      refs: '0123456789abcdef0123456789abcdef01234567:lib/billing.ts',
    }),
  );
  assert.equal(piiApprove.status, 303);
  assert.equal(
    piiApprove.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/doc-gaps?gap=${gapId}&error=private_content&category=email`,
  );

  // Valid approve by bound owner -> calls support_review_gap with p_agent from session and deduplicated pinned refs.
  const pinnedRef = '0123456789abcdef0123456789abcdef01234567:lib/billing.ts';
  const okApprove = await gapsRoute.POST(
    formRequest('/api/tickets/gaps', {
      gap: gapId,
      action: 'approve',
      reviewed: 'on',
      question: 'How do I export a monthly invoice summary as PDF?',
      refs: `${pinnedRef}\n${pinnedRef}`,
      p_agent: customerB1.userId,
    }),
  );
  assert.equal(okApprove.status, 303);
  assert.equal(
    okApprove.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/doc-gaps`,
  );
  assert.deepEqual(rpcCalls[1], {
    p_agent: ownerUser.userId,
    p_gap: gapId,
    p_action: 'approve',
    p_question: 'How do I export a monthly invoice summary as PDF?',
    p_refs: [pinnedRef],
    p_article: null,
    p_notes: null,
  });

  // Valid published -> passes article path and binds p_agent from session.
  authStub.setIdentity(agentUser);
  staffRows = [
    {
      user_id: agentUser.userId,
      email: agentUser.email,
      role: 'agent',
      receive_ticket_emails: true,
    },
  ];
  const okPublished = await gapsRoute.POST(
    formRequest('/api/tickets/gaps', {
      gap: gapId,
      action: 'published',
      confirmed: 'on',
      article: '/docs/billing/invoices',
    }),
  );
  assert.equal(okPublished.status, 303);
  assert.equal(
    okPublished.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/doc-gaps`,
  );
  assert.equal(rpcCalls[2].p_agent, agentUser.userId);
  assert.equal(rpcCalls[2].p_article, '/docs/billing/invoices');
});

test('GET and POST /api/tickets/drain reject missing or wrong CRON_SECRET and authorize valid Bearer token', async () => {
  let claims = 0;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    assert.equal(url.href, `${TEST_DOCS_SUPABASE_URL}/rest/v1/rpc/support_claim`);
    claims++;
    return Response.json([]);
  };

  // Missing CRON_SECRET env var -> 403 even when sending "Bearer "
  delete process.env.CRON_SECRET;
  assert.equal(
    (
      await drainRoute.GET(
        new Request(`${TEST_DOCS_ORIGIN}/api/tickets/drain`, {
          headers: { authorization: 'Bearer ' },
        }),
      )
    ).status,
    403,
  );

  // Configured CRON_SECRET: missing, wrong length, or wrong value -> 403 for both GET and POST
  process.env.CRON_SECRET = 'cron-fixture-secret';
  process.env.SENDGRID_API_KEY = 'sg-fixture-key';
  process.env.SUPPORT_FROM_EMAIL = 'support@sending.example.invalid';
  for (const method of ['GET', 'POST']) {
    for (const header of [null, 'Bearer wrong', 'Bearer cron-fixture-secreX']) {
      const headers = header ? { authorization: header } : {};
      const res = await drainRoute[method](
        new Request(`${TEST_DOCS_ORIGIN}/api/tickets/drain`, { method, headers }),
      );
      assert.equal(res.status, 403);
    }
  }
  assert.equal(claims, 0);

  // Valid Bearer token -> claims batch and returns 200.
  const ok = await drainRoute.POST(
    new Request(`${TEST_DOCS_ORIGIN}/api/tickets/drain`, {
      method: 'POST',
      headers: { authorization: 'Bearer cron-fixture-secret' },
    }),
  );
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { claimed: 0, needsReview: 0 });
  assert.equal(claims, 1);
});

test('staff action=priority validates whitelist and rejects customers and non-staff with no RPC', async () => {
  const rpcCalls = [];
  let staffRows = [
    {
      user_id: agentUser.userId,
      email: agentUser.email,
      role: 'agent',
      receive_ticket_emails: true,
    },
  ];

  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    if (url.pathname === '/rest/v1/support_staff') {
      return Response.json(staffRows);
    }
    if (url.pathname === '/rest/v1/rpc/support_update') {
      rpcCalls.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    throw new Error('Unexpected fetch: ' + url.href);
  };

  // Customer cannot set priority (no RPC).
  authStub.setIdentity(customerA1);
  const custRes = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      action: 'priority',
      ticket: ticketA1Id,
      value: 'urgent',
      request: requestId,
    }),
  );
  assert.equal(custRes.status, 303);
  assert.equal(
    custRes.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/support?ticket=${ticketA1Id}&error=forbidden`,
  );
  assert.equal(rpcCalls.length, 0);

  // Non-staff with view=staff cannot set priority (no RPC).
  staffRows = [];
  const spoofStaff = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      view: 'staff',
      action: 'priority',
      ticket: ticketA1Id,
      value: 'urgent',
      request: requestId,
    }),
  );
  assert.equal(spoofStaff.status, 303);
  assert.equal(
    spoofStaff.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin?error=forbidden`,
  );
  assert.equal(rpcCalls.length, 0);

  // Listed staff can set all four whitelisted priority values.
  authStub.setIdentity(agentUser);
  staffRows = [
    {
      user_id: agentUser.userId,
      email: agentUser.email,
      role: 'agent',
      receive_ticket_emails: true,
    },
  ];
  for (const priority of ['low', 'normal', 'high', 'urgent']) {
    const res = await ticketsRoute.POST(
      formRequest('/api/tickets', {
        view: 'staff',
        action: 'priority',
        ticket: ticketB1Id,
        value: priority,
        request: requestId,
      }),
    );
    assert.equal(res.status, 303);
    assert.equal(
      res.headers.get('location'),
      `${TEST_DOCS_ORIGIN}/admin?ticket=${ticketB1Id}`,
    );
  }
  assert.equal(rpcCalls.length, 4);
  assert.deepEqual(
    rpcCalls.map((c) => [c.p_action, c.p_value, c.p_staff]),
    [
      ['priority', 'low', true],
      ['priority', 'normal', true],
      ['priority', 'high', true],
      ['priority', 'urgent', true],
    ],
  );

  // Invalid priority values return error=invalid with no RPC.
  for (const badPriority of ['critical', 'p0', '']) {
    const badRes = await ticketsRoute.POST(
      formRequest('/api/tickets', {
        view: 'staff',
        action: 'priority',
        ticket: ticketB1Id,
        value: badPriority,
        request: requestId,
      }),
    );
    assert.equal(badRes.status, 303);
    assert.equal(
      badRes.headers.get('location'),
      `${TEST_DOCS_ORIGIN}/admin?ticket=${ticketB1Id}&error=invalid`,
    );
  }
  assert.equal(rpcCalls.length, 4);
});

test('customer action=close and action=reopen bind session identity, enforce ownership, deny staff/staff-only misuse, and map new error codes', async () => {
  const ownership = new Map([
    [ticketA1Id, { tenant_id: customerA1.tenantId, user_id: customerA1.userId }],
    [ticketA2Id, { tenant_id: customerA2.tenantId, user_id: customerA2.userId }],
    [ticketB1Id, { tenant_id: customerB1.tenantId, user_id: customerB1.userId }],
  ]);
  const rpcCalls = [];
  let forceError = null;

  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    if (url.pathname === '/rest/v1/support_staff') {
      return Response.json([
        {
          user_id: agentUser.userId,
          email: agentUser.email,
          role: 'agent',
          receive_ticket_emails: true,
        },
      ]);
    }
    if (url.pathname === '/rest/v1/rpc/support_update') {
      const body = JSON.parse(init.body);
      rpcCalls.push(body);
      if (forceError) {
        return Response.json({ message: forceError }, { status: 400 });
      }
      const owner = ownership.get(body.p_ticket);
      const allowed =
        owner &&
        owner.tenant_id === body.p_tenant &&
        owner.user_id === body.p_user &&
        body.p_staff === false;
      if (!allowed) {
        return Response.json({ message: 'missing' }, { status: 400 });
      }
      return new Response(null, { status: 204 });
    }
    throw new Error('Unexpected fetch: ' + url.href);
  };

  // Own close & reopen succeed and ignore spoofed tenant/user/staff fields.
  authStub.setIdentity(customerA1);
  for (const action of ['close', 'reopen']) {
    const ok = await ticketsRoute.POST(
      formRequest('/api/tickets', {
        action,
        ticket: ticketA1Id,
        request: requestId,
        p_tenant: customerB1.tenantId,
        p_user: customerB1.userId,
        p_staff: 'true',
      }),
    );
    assert.equal(ok.status, 303);
    assert.equal(
      ok.headers.get('location'),
      `${TEST_DOCS_ORIGIN}/support?ticket=${ticketA1Id}`,
    );
  }
  assert.deepEqual(rpcCalls[0], {
    p_ticket: ticketA1Id,
    p_tenant: customerA1.tenantId,
    p_user: customerA1.userId,
    p_staff: false,
    p_action: 'close',
    p_value: '',
    p_flag: false,
    p_resolution: null,
    p_request: requestId,
  });
  assert.equal(rpcCalls[1].p_action, 'reopen');
  assert.equal(rpcCalls[1].p_staff, false);

  // Cross-tenant and same-tenant other-user close/reopen are denied with missing.
  for (const [targetTicket, action] of [
    [ticketB1Id, 'close'],
    [ticketB1Id, 'reopen'],
    [ticketA2Id, 'close'],
    [ticketA2Id, 'reopen'],
  ]) {
    const res = await ticketsRoute.POST(
      formRequest('/api/tickets', {
        action,
        ticket: targetTicket,
        request: requestId,
      }),
    );
    assert.equal(res.status, 303);
    assert.equal(
      res.headers.get('location'),
      `${TEST_DOCS_ORIGIN}/support?ticket=${targetTicket}&error=missing`,
    );
  }

  // Staff view=staff cannot use customer-only close/reopen (must use status action).
  const countBeforeStaff = rpcCalls.length;
  authStub.setIdentity(agentUser);
  for (const action of ['close', 'reopen']) {
    const res = await ticketsRoute.POST(
      formRequest('/api/tickets', {
        view: 'staff',
        action,
        ticket: ticketA1Id,
        request: requestId,
      }),
    );
    assert.equal(res.status, 303);
    assert.equal(
      res.headers.get('location'),
      `${TEST_DOCS_ORIGIN}/admin?ticket=${ticketA1Id}&error=forbidden`,
    );
  }
  assert.equal(rpcCalls.length, countBeforeStaff);

  // Staff-only session (no tenantId) cannot call customer close/reopen.
  authStub.setIdentity({
    userId: agentUser.userId,
    email: agentUser.email,
    staffOnly: true,
  });
  for (const action of ['close', 'reopen']) {
    const res = await ticketsRoute.POST(
      formRequest('/api/tickets', {
        action,
        ticket: ticketA1Id,
        request: requestId,
      }),
    );
    assert.equal(res.status, 303);
    assert.equal(
      res.headers.get('location'),
      `${TEST_DOCS_ORIGIN}/support?error=forbidden`,
    );
  }
  assert.equal(rpcCalls.length, countBeforeStaff);

  // New SQL error codes (rate_limited, reopen_expired, already_open) propagate cleanly.
  authStub.setIdentity(customerA1);
  for (const code of ['rate_limited', 'reopen_expired', 'already_open']) {
    forceError = code;
    const res = await ticketsRoute.POST(
      formRequest('/api/tickets', {
        action: 'reopen',
        ticket: ticketA1Id,
        request: requestId,
      }),
    );
    assert.equal(res.status, 303);
    assert.equal(
      res.headers.get('location'),
      `${TEST_DOCS_ORIGIN}/support?ticket=${ticketA1Id}&error=${code}`,
    );
  }
});

test('textarea CRLF line breaks count as one character, so a reply the form accepted at the 8000 limit is sent (with LF) instead of rejected', async () => {
  authStub.setIdentity(customerA1);
  const payloads = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    assert.equal(url.pathname, '/rest/v1/rpc/support_update');
    payloads.push(JSON.parse(init.body));
    return new Response(null, { status: 204 });
  };

  // What a browser textarea with maxLength=8000 accepts: 8000 characters
  // counting each line break as one ("\n"). Form submission sends "\r\n".
  const typed = ('x'.repeat(799) + '\n').repeat(9) + 'y'.repeat(800);
  assert.equal(typed.length, 8000);
  const submitted = typed.replace(/\n/g, '\r\n');
  assert.ok(submitted.length > 8000);

  const res = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      action: 'reply',
      ticket: ticketA1Id,
      body: submitted,
      request: requestId,
    }),
  );
  assert.equal(res.status, 303);
  assert.equal(
    res.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/support?ticket=${ticketA1Id}`,
  );
  assert.equal(payloads.length, 1);
  assert.equal(payloads[0].p_value, typed);

  // A body that is really over the limit is still rejected without an RPC.
  const tooLong = await ticketsRoute.POST(
    formRequest('/api/tickets', {
      action: 'reply',
      ticket: ticketA1Id,
      body: typed + 'z',
      request: requestId,
    }),
  );
  assert.equal(
    tooLong.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/support?ticket=${ticketA1Id}&error=invalid`,
  );
  assert.equal(payloads.length, 1);
});
