import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  platformRoles,
  profileEligibility,
  publicApiKey,
  revokeCoreSession,
  tenantRoles,
  verifiedMembership,
} from '../lib/auth-membership.ts';
import { roles as ssoRoles, verifyHandoff } from '../lib/auth-sso.ts';

const key = 'sb_publishable_fixture';
const uuid = 'bede3347-b78c-48a2-ab16-0753d22e66aa';
const business = '252ec1cc09a647c2b8bef30b';
const user = {
  id: uuid,
  email: 'fixture@example.invalid',
  email_confirmed_at: '2026-12-01T00:00:00Z',
};
const row = { id: uuid, business_id: business, account_type: 'customer_admin' };
const payload = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const jwt = (claims = {}) =>
  [
    'header',
    payload({ sub: uuid, role: 'authenticated', aal: 'aal1', ...claims }),
    'signature',
  ].join('.');

test('accepts only public keys; rejects elevated keys before a network request', async () => {
  assert.equal(publicApiKey(key), key);
  for (const invalid of [
    undefined,
    'sb_secret_private',
    jwt({ role: 'service_role' }),
    jwt({ role: 'anon', ref: 'other' }),
  ]) {
    assert.equal(publicApiKey(invalid), null);
  }
});

test('revocation ends only the sign-in session (scope=local), never throws, and never sends an elevated key', async () => {
  const previous = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: url.href, method: init.method, auth: init.headers.Authorization });
    throw new Error('network down');
  };
  try {
    const token = jwt();
    await revokeCoreSession(token, key);
    assert.deepEqual(seen, [
      {
        url: 'https://jdkwdtpcodpycloktvyy.supabase.co/auth/v1/logout?scope=local',
        method: 'POST',
        auth: 'Bearer ' + token,
      },
    ]);
    seen.length = 0;
    await revokeCoreSession(token, 'sb_secret_private');
    await revokeCoreSession('not-a-jwt', key);
    assert.deepEqual(seen, []);
  } finally {
    globalThis.fetch = previous;
  }
});

test('one minimal caller-scoped lookup per authenticated login and no lookups after session creation', async () => {
  const previous = globalThis.fetch;
  let currentUser = user,
    membership = [row],
    authStatus = 200;
  const calls = [];
  let token = jwt();
  globalThis.fetch = async (url, init) => {
    calls.push(url.pathname);
    assert.equal(url.origin, 'https://jdkwdtpcodpycloktvyy.supabase.co');
    assert.equal(init.headers.apikey, key);
    assert.equal(init.headers.Authorization, 'Bearer ' + token);
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.method ?? 'GET', 'GET');
    if (url.pathname === '/auth/v1/user')
      return Response.json(currentUser, { status: authStatus });
    assert.equal(url.pathname, '/rest/v1/profiles');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      select: 'id,business_id,account_type',
      id: 'eq.' + uuid,
      limit: '1',
    });
    return Response.json(membership);
  };
  const check = async () => {
    calls.length = 0;
    return verifiedMembership(token, key);
  };
  try {
    for (const role of [
      'customer_admin',
      'office_assistant',
      'child_user',
      'platform_admin',
      'ultimate_super_admin',
    ]) {
      membership = [{ ...row, account_type: role }];
      assert.deepEqual(await check(), {
        userId: uuid,
        tenantId: business,
        accountType: role,
        email: user.email,
      });
      assert.deepEqual(calls, ['/auth/v1/user', '/rest/v1/profiles']);
    }
    for (const denied of [
      [],
      [{ ...row, id: crypto.randomUUID() }],
      [{ ...row, business_id: null }],
      [{ ...row, account_type: 'customer' }],
      [{ ...row, account_type: 'cleaner' }],
      [{ ...row, account_type: 'ultimate_super_admin', business_id: null }],
      [{ ...row, account_type: 'platform_admin', business_id: '' }],
      [{ ...row, account_type: 'ultimate_super_admin', business_id: 'bad,id' }],
      [row, row],
    ]) {
      membership = denied;
      assert.equal(await check(), null);
    }
    membership = [row];
    for (const denied of [
      { ...user, email_confirmed_at: null },
      { ...user, is_anonymous: true },
      { ...user, factors: [{ status: 'verified' }] },
    ]) {
      currentUser = denied;
      assert.equal(await check(), null);
      assert.deepEqual(calls, ['/auth/v1/user']);
    }
    token = jwt({ aal: 'aal2' });
    assert.deepEqual(await check(), {
      userId: uuid,
      tenantId: business,
      accountType: 'customer_admin',
      email: user.email,
    });
    authStatus = 401;
    assert.equal(await check(), null);
    assert.deepEqual(calls, ['/auth/v1/user']);
  } finally {
    globalThis.fetch = previous;
  }
});

test('a platform account without a business is only a staff-only candidate, and only when the caller opts in', async () => {
  const previous = globalThis.fetch;
  let membership;
  globalThis.fetch = async (url) =>
    url.pathname === '/auth/v1/user'
      ? Response.json(user)
      : Response.json(membership);
  try {
    for (const type of ['ultimate_super_admin', 'platform_admin']) {
      for (const business of [null, '']) {
        membership = [{ id: uuid, business_id: business, account_type: type }];
        // Default callers (the SSO issuer) never see a tenantless member.
        assert.equal(await verifiedMembership(jwt(), key), null);
        assert.deepEqual(
          await verifiedMembership(jwt(), key, { staffOnly: true }),
          { userId: uuid, tenantId: null, email: user.email, accountType: type },
        );
      }
    }
    for (const denied of [
      { id: uuid, business_id: null, account_type: 'customer_admin' },
      { id: uuid, business_id: null, account_type: 'office_assistant' },
      { id: uuid, business_id: null, account_type: 'child_user' },
      { id: uuid, business_id: null, account_type: 'cleaner' },
      { id: uuid, business_id: 'bad,id', account_type: 'ultimate_super_admin' },
      { id: uuid, business_id: ' ', account_type: 'platform_admin' },
      { id: uuid, account_type: 'ultimate_super_admin' },
      { id: crypto.randomUUID(), business_id: null, account_type: 'ultimate_super_admin' },
    ]) {
      membership = [denied];
      assert.equal(
        await verifiedMembership(jwt(), key, { staffOnly: true }),
        null,
      );
    }
    // A platform account with a business is an ordinary member of it.
    membership = [
      { id: uuid, business_id: business, account_type: 'ultimate_super_admin' },
    ];
    for (const result of [
      await verifiedMembership(jwt(), key),
      await verifiedMembership(jwt(), key, { staffOnly: true }),
    ])
      assert.deepEqual(result, {
        userId: uuid,
        tenantId: business,
        email: user.email,
        accountType: 'ultimate_super_admin',
      });
  } finally {
    globalThis.fetch = previous;
  }
});

test('profile eligibility is a pure decision over the caller-scoped row', () => {
  assert.deepEqual(profileEligibility([row], uuid), {
    tenantId: business,
    accountType: 'customer_admin',
  });
  for (const denied of [
    null,
    {},
    'row',
    [],
    [null],
    [row, row],
    [{ ...row, account_type: 7 }],
    [{ ...row, id: crypto.randomUUID() }],
  ])
    assert.equal(profileEligibility(denied, uuid), null);
  assert.deepEqual(
    [...platformRoles].sort(),
    ['platform_admin', 'ultimate_super_admin'],
  );
  for (const type of platformRoles) assert.ok(tenantRoles.has(type));
});

test('the password path and the SSO receiver accept exactly the same account types', async () => {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const publicKey = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const nonce = Buffer.alloc(32, 9).toString('base64url');
  const assertion = async (accountType) => {
    const now = Math.floor(Date.now() / 1000);
    const data = [
      { alg: 'ES256', typ: 'cq-docs+jwt' },
      {
        iss: 'https://app.thecleanquote.com/__docs-sso',
        aud: 'https://documentation.thecleanquote.com',
        purpose: 'docs_support_signin',
        sub: uuid,
        tenant_id: business,
        account_type: accountType,
        email: user.email,
        email_verified: true,
        active_member: true,
        nonce,
        iat: now,
        exp: now + 60,
        jti: crypto.randomUUID(),
      },
    ]
      .map(payload)
      .join('.');
    const signature = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      pair.privateKey,
      new TextEncoder().encode(data),
    );
    return data + '.' + Buffer.from(signature).toString('base64url');
  };
  const previous = globalThis.fetch;
  let accountType;
  globalThis.fetch = async (url) =>
    url.pathname === '/auth/v1/user'
      ? Response.json(user)
      : Response.json([
          { id: uuid, business_id: business, account_type: accountType },
        ]);
  try {
    assert.deepEqual([...ssoRoles].sort(), [...tenantRoles].sort());
    const accepted = [];
    for (accountType of [
      'customer_admin',
      'office_assistant',
      'child_user',
      'platform_admin',
      'ultimate_super_admin',
      'customer',
      'cleaner',
      'admin',
      'super_admin',
      'ULTIMATE_SUPER_ADMIN',
      '',
    ]) {
      const viaPassword = (await verifiedMembership(jwt(), key)) !== null;
      const viaSso = await verifyHandoff(
        await assertion(accountType),
        nonce,
        publicKey,
      ).then(
        () => true,
        () => false,
      );
      assert.equal(viaSso, viaPassword, accountType);
      if (viaPassword) accepted.push(accountType);
    }
    assert.deepEqual(accepted, [
      'customer_admin',
      'office_assistant',
      'child_user',
      'platform_admin',
      'ultimate_super_admin',
    ]);
  } finally {
    globalThis.fetch = previous;
  }
});
