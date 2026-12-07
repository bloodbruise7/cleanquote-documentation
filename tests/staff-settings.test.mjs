import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import {
  registerTicketHooks,
  TEST_DOCS_ORIGIN,
  TEST_DOCS_SUPABASE_URL,
  withTestEnv,
} from './fixtures/ticket-hooks.mjs';

const ownerUser = {
  userId: '55555555-5555-4555-8555-555555555555',
  tenantId: 'biz_internal',
  email: 'owner@support.example.invalid',
};
const agentUser = {
  userId: '44444444-4444-4444-8444-444444444444',
  tenantId: 'biz_internal',
  email: 'agent@support.example.invalid',
};
const candidateUserId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
const deliveryId = 'ffffffff-ffff-4fff-8fff-fffffffffff2';

function formRequest(fields) {
  return new Request(`${TEST_DOCS_ORIGIN}/api/tickets`, {
    method: 'POST',
    headers: {
      origin: TEST_DOCS_ORIGIN,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(fields).toString(),
  });
}

let hooks;
let authStub;
let ticketsRoute;
let priorFetch;
let restoreEnv;

before(async () => {
  hooks = registerTicketHooks();
  authStub = await import('./fixtures/auth-stub.mjs');
  ticketsRoute = await import('../app/api/tickets/route.ts');
});

after(() => {
  hooks?.deregister();
});

beforeEach(() => {
  priorFetch = globalThis.fetch;
  restoreEnv = withTestEnv();
  authStub.setIdentity(ownerUser);
});

afterEach(() => {
  globalThis.fetch = priorFetch;
  restoreEnv?.();
  authStub.setIdentity(null);
});

test('member enrollment resolves email server-side from portal_sessions and ignores mismatched posted email', async () => {
  const rpcCalls = [];
  let sessionRows = [{ email: 'Verified.Agent@Alpha.Example.Invalid' }];
  let existingStaffLookupRows = [];

  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    assert.equal(url.origin, TEST_DOCS_SUPABASE_URL);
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
      return Response.json(existingStaffLookupRows);
    }
    if (url.pathname === '/rest/v1/portal_sessions') {
      assert.equal(url.searchParams.get('user_id'), 'eq.' + candidateUserId);
      return Response.json(sessionRows);
    }
    if (url.pathname === '/rest/v1/rpc/support_configure') {
      rpcCalls.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    throw new Error('Unexpected fetch: ' + url.href);
  };

  // Mismatched email in form is ignored; portal_sessions email wins.
  const enrolled = await ticketsRoute.POST(
    formRequest({
      view: 'staff',
      action: 'member',
      user: candidateUserId,
      email: 'forged-attacker@evil.example.invalid',
      role: 'agent',
    }),
  );
  assert.equal(enrolled.status, 303);
  assert.equal(
    enrolled.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/settings`,
  );
  assert.deepEqual(rpcCalls[0], {
    p_actor: ownerUser.userId,
    p_action: 'member',
    p_user: candidateUserId,
    p_email: 'verified.agent@alpha.example.invalid',
    p_role: 'agent',
    p_notify: null,
  });

  // Fallback to existing support_staff row for role change when portal_sessions has aged out (still ignores form email).
  sessionRows = [];
  existingStaffLookupRows = [{ email: 'existing.agent@support.example.invalid' }];
  const promoted = await ticketsRoute.POST(
    formRequest({
      view: 'staff',
      action: 'member',
      user: candidateUserId,
      email: 'still-ignored@evil.example.invalid',
      role: 'owner',
    }),
  );
  assert.equal(promoted.status, 303);
  assert.equal(
    promoted.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/settings`,
  );
  assert.equal(rpcCalls[1].p_email, 'existing.agent@support.example.invalid');
  assert.equal(rpcCalls[1].p_role, 'owner');

  // Unknown user (neither portal_sessions nor support_staff) redirects with error=missing and makes no RPC.
  sessionRows = [];
  existingStaffLookupRows = [];
  const unknownUser = await ticketsRoute.POST(
    formRequest({
      view: 'staff',
      action: 'member',
      user: candidateUserId,
      email: 'unverified@alpha.example.invalid',
      role: 'agent',
    }),
  );
  assert.equal(unknownUser.status, 303);
  assert.equal(
    unknownUser.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/settings?error=missing`,
  );
  assert.equal(rpcCalls.length, 2);
});

test('remove requires confirm=on and makes no RPC without it', async () => {
  const rpcCalls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.pathname === '/rest/v1/support_staff') {
      return Response.json([
        {
          user_id: ownerUser.userId,
          email: ownerUser.email,
          role: 'owner',
          receive_ticket_emails: true,
        },
      ]);
    }
    if (url.pathname === '/rest/v1/rpc/support_configure') {
      rpcCalls.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    throw new Error('Unexpected fetch: ' + url.href);
  };

  for (const confirmValue of [undefined, '', 'false', 'yes']) {
    const fields = {
      view: 'staff',
      action: 'remove',
      user: candidateUserId,
    };
    if (confirmValue !== undefined) fields.confirm = confirmValue;
    const res = await ticketsRoute.POST(formRequest(fields));
    assert.equal(res.status, 303);
    assert.equal(
      res.headers.get('location'),
      `${TEST_DOCS_ORIGIN}/admin/settings?error=invalid`,
    );
  }
  assert.equal(rpcCalls.length, 0);

  // With confirm=on -> calls support_configure.
  const ok = await ticketsRoute.POST(
    formRequest({
      view: 'staff',
      action: 'remove',
      user: candidateUserId,
      confirm: 'on',
    }),
  );
  assert.equal(ok.status, 303);
  assert.equal(ok.headers.get('location'), `${TEST_DOCS_ORIGIN}/admin/settings`);
  assert.deepEqual(rpcCalls[0], {
    p_actor: ownerUser.userId,
    p_action: 'remove',
    p_user: candidateUserId,
    p_email: null,
    p_role: null,
    p_notify: null,
  });
});

test('owner can retry and dismiss deliveries via support_review_delivery while agents are forbidden', async () => {
  const rpcCalls = [];
  let currentStaffRole = 'owner';

  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.pathname === '/rest/v1/support_staff') {
      const id = currentStaffRole === 'owner' ? ownerUser.userId : agentUser.userId;
      const email = currentStaffRole === 'owner' ? ownerUser.email : agentUser.email;
      return Response.json([
        {
          user_id: id,
          email,
          role: currentStaffRole,
          receive_ticket_emails: true,
        },
      ]);
    }
    if (url.pathname === '/rest/v1/rpc/support_review_delivery') {
      rpcCalls.push(JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    throw new Error('Unexpected fetch: ' + url.href);
  };

  // Owner retry & dismiss
  const retryRes = await ticketsRoute.POST(
    formRequest({
      view: 'staff',
      action: 'retry_delivery',
      delivery: deliveryId,
      p_actor: candidateUserId,
    }),
  );
  assert.equal(retryRes.status, 303);
  assert.equal(retryRes.headers.get('location'), `${TEST_DOCS_ORIGIN}/admin/settings`);
  assert.deepEqual(rpcCalls[0], {
    p_actor: ownerUser.userId,
    p_id: deliveryId,
    p_action: 'retry',
  });

  const dismissRes = await ticketsRoute.POST(
    formRequest({
      view: 'staff',
      action: 'dismiss_delivery',
      delivery: deliveryId,
    }),
  );
  assert.equal(dismissRes.status, 303);
  assert.equal(dismissRes.headers.get('location'), `${TEST_DOCS_ORIGIN}/admin/settings`);
  assert.deepEqual(rpcCalls[1], {
    p_actor: ownerUser.userId,
    p_id: deliveryId,
    p_action: 'dismiss',
  });

  // Invalid UUID -> error=invalid, no RPC
  const badId = await ticketsRoute.POST(
    formRequest({
      view: 'staff',
      action: 'retry_delivery',
      delivery: 'not-a-uuid',
    }),
  );
  assert.equal(badId.status, 303);
  assert.equal(
    badId.headers.get('location'),
    `${TEST_DOCS_ORIGIN}/admin/settings?error=invalid`,
  );
  assert.equal(rpcCalls.length, 2);

  // Agent -> forbidden, no RPC
  currentStaffRole = 'agent';
  authStub.setIdentity(agentUser);
  for (const action of ['retry_delivery', 'dismiss_delivery']) {
    const res = await ticketsRoute.POST(
      formRequest({
        view: 'staff',
        action,
        delivery: deliveryId,
      }),
    );
    assert.equal(res.status, 303);
    assert.equal(
      res.headers.get('location'),
      `${TEST_DOCS_ORIGIN}/admin?error=forbidden`,
    );
  }
  assert.equal(rpcCalls.length, 2);
});

test('settings page and non-staff enrollment notice enforce robots noindex, enrollment ID guidance, no-recipient banner, and safe removal', () => {
  const settingsPage = readFileSync(
    new URL('../app/admin/settings/page.tsx', import.meta.url),
    'utf8',
  );
  const notStaff = readFileSync(
    new URL('../lib/staff-enrollment.tsx', import.meta.url),
    'utf8',
  );

  // Metadata robots noindex + dynamic force-dynamic
  assert.match(settingsPage, /export const dynamic = 'force-dynamic';/);
  assert.match(settingsPage, /robots:\s*\{\s*index:\s*false,\s*follow:\s*false\s*\}/);

  // Signed-in non-staff notice wording
  assert.match(notStaff, /Signed in as \{user\.email\}\. This account is not on the support staff/);
  assert.match(notStaff, /To request access, send this ID to the support owner:/);
  assert.match(notStaff, /\{user\.userId\}/);

  // Settings page UI contracts
  assert.match(settingsPage, /NotStaffNotice/);
  assert.match(settingsPage, /support_recipient_emails/);
  assert.match(settingsPage, /recipients\.length === 0/);
  assert.match(settingsPage, /support_recent_signins/);
  assert.match(settingsPage, /Add as agent/);
  assert.match(settingsPage, /Add as owner/);
  assert.match(settingsPage, /CleanQuote user ID/);
  assert.match(settingsPage, /name="confirm"/);
  assert.match(settingsPage, /value="retry_delivery"/);
  assert.match(settingsPage, /value="dismiss_delivery"/);
  assert.match(settingsPage, /support_owner_binding/);
});
