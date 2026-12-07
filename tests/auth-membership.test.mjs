import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  publicApiKey,
  revokeCoreSession,
  verifiedMembership,
} from '../lib/auth-membership.ts';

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
    for (const role of ['customer_admin', 'office_assistant', 'child_user']) {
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
