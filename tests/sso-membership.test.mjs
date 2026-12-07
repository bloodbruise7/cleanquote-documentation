import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  verifiedMembership,
  verifiedOAuthMembership,
} from '../lib/auth-membership.ts';

const core = 'https://jdkwdtpcodpycloktvyy.supabase.co';
const key = 'sb_publishable_fixture';
const subject = 'bede3347-b78c-48a2-ab16-0753d22e66aa';
const client = '0d2f7d8e-9b1a-4c3e-8f6a-5b4c3d2e1f00';
const business = 'fixture-business-01';
const email = 'member@example.invalid';
const segment = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const jwt = (claims = {}) =>
  [
    'header',
    segment({
      sub: subject,
      role: 'authenticated',
      aal: 'aal1',
      client_id: client,
      ...claims,
    }),
    'signature',
  ].join('.');
const row = { id: subject, business_id: business, account_type: 'customer_admin' };

// One scripted CleanQuote Auth + Data API. Every call is recorded.
function stub() {
  const state = {
    calls: [],
    userinfo: () => Response.json({ sub: subject, email, email_verified: true }),
    user: () =>
      Response.json({ id: subject, email, email_confirmed_at: '2026-12-01' }),
    profiles: () => Response.json([row]),
  };
  state.fetch = async (url, init) => {
    state.calls.push(url.pathname);
    assert.equal(url.origin, core);
    assert.equal(init.headers.apikey, key);
    assert.match(init.headers.Authorization, /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.method ?? 'GET', 'GET');
    if (url.pathname === '/auth/v1/oauth/userinfo') return state.userinfo();
    if (url.pathname === '/auth/v1/user') return state.user();
    assert.equal(url.pathname, '/rest/v1/profiles');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      select: 'id,business_id,account_type',
      id: 'eq.' + subject,
      limit: '1',
    });
    return state.profiles();
  };
  return state;
}
async function withStub(run) {
  const prior = globalThis.fetch;
  const state = stub();
  globalThis.fetch = state.fetch;
  try {
    await run(state);
  } finally {
    globalThis.fetch = prior;
  }
}
const gotrue = (status, code) =>
  Response.json({ code: status, error_code: code, msg: 'fixture' }, { status });

test('OAuth tokens are verified through userinfo, never /auth/v1/user', async () => {
  await withStub(async (s) => {
    assert.deepEqual(await verifiedOAuthMembership(jwt(), key, client), {
      userId: subject,
      tenantId: business,
      email,
      accountType: 'customer_admin',
    });
    assert.deepEqual(s.calls, ['/auth/v1/oauth/userinfo', '/rest/v1/profiles']);
  });
});

test('token claims are checked before any network request', async () => {
  await withStub(async (s) => {
    for (const [token, k, c] of [
      [jwt({ client_id: crypto.randomUUID() }), key, client],
      [jwt({ client_id: undefined }), key, client],
      [jwt({ role: 'anon' }), key, client],
      [jwt({ is_anonymous: true }), key, client],
      [jwt({ sub: 'not-a-uuid' }), key, client],
      ['header.' + Buffer.from('not json').toString('base64url') + '.sig', key, client],
      ['not-a-jwt', key, client],
      [jwt(), 'sb_secret_private', client],
      [jwt(), key, 'not-a-uuid'],
    ]) {
      assert.equal(await verifiedOAuthMembership(token, k, c), null);
    }
    assert.deepEqual(s.calls, []);
  });
});

test('userinfo must name the same subject with a verified email', async () => {
  await withStub(async (s) => {
    for (const body of [
      { sub: crypto.randomUUID(), email, email_verified: true },
      { sub: subject, email, email_verified: false },
      { sub: subject, email, email_verified: 'true' },
      { sub: subject, email },
      { sub: subject, email: 'no-at-sign', email_verified: true },
      { sub: subject, email_verified: true },
      null,
    ]) {
      s.userinfo = () => Response.json(body);
      s.calls.length = 0;
      assert.equal(await verifiedOAuthMembership(jwt(), key, client), null);
      assert.deepEqual(s.calls, ['/auth/v1/oauth/userinfo']);
    }
  });
});

test('only a definitive identity answer denies; any other refusal is unavailable', async () => {
  await withStub(async (s) => {
    const paths = [
      ['oauth', () => verifiedOAuthMembership(jwt(), key, client), 'userinfo'],
      ['password', () => verifiedMembership(jwt(), key), 'user'],
    ];
    for (const [name, check, endpoint] of paths) {
      for (const answer of [
        () => new Response(null, { status: 401 }),
        () => gotrue(403, 'session_not_found'),
        () => gotrue(403, 'user_not_found'),
        // GoTrue's 2024-01-01 error body names the code in `code`.
        () =>
          Response.json(
            { code: 'session_not_found', message: 'fixture' },
            { status: 403 },
          ),
      ]) {
        s[endpoint] = answer;
        s.calls.length = 0;
        assert.equal(await check(), null, name);
        assert.equal(s.calls.length, 1, name);
      }
      for (const answer of [
        () => gotrue(403, 'no_authorization'),
        () => gotrue(403, 'bad_jwt'),
        () => new Response('<html>denied</html>', { status: 403 }),
        () => new Response(null, { status: 403 }),
        () => gotrue(400, 'validation_failed'),
        () => gotrue(404, 'not_found'),
        () => gotrue(429, 'over_request_rate_limit'),
        () => new Response(null, { status: 500 }),
      ]) {
        s[endpoint] = answer;
        s.calls.length = 0;
        await assert.rejects(check(), /Identity service unavailable/, name);
        assert.equal(s.calls.length, 1, name);
      }
      s.userinfo = stub().userinfo;
      s.user = stub().user;
    }
  });
});

// The hand-merged seam: profileMembership() is shared, and only the password
// callback opts into staff-only (tenantless) candidates. The OAuth path must
// never return one, whatever the platform role or empty-business spelling.
test('the OAuth path never yields a tenantless (staff-only) identity', async () => {
  await withStub(async (s) => {
    for (const account_type of ['ultimate_super_admin', 'platform_admin']) {
      for (const business_id of [null, '']) {
        s.profiles = () => Response.json([{ ...row, business_id, account_type }]);
        assert.equal(await verifiedOAuthMembership(jwt(), key, client), null);
        // The same row is a staff-only candidate on the password path only
        // when that caller opts in.
        assert.equal(await verifiedMembership(jwt(), key), null);
        assert.equal(
          (await verifiedMembership(jwt(), key, { staffOnly: true }))?.tenantId,
          null,
        );
      }
      s.profiles = () => Response.json([{ ...row, account_type }]);
      assert.equal(
        (await verifiedOAuthMembership(jwt(), key, client))?.tenantId,
        business,
      );
    }
  });
});

test('both paths apply the same business membership rules to the profile row', async () => {
  await withStub(async (s) => {
    for (const rows of [
      [],
      [{ ...row, id: crypto.randomUUID() }],
      [{ ...row, business_id: null }],
      [{ ...row, business_id: 'bad,tenant' }],
      [{ ...row, account_type: 'customer' }],
      [{ ...row, account_type: 'cleaner' }],
      [row, row],
    ]) {
      s.profiles = () => Response.json(rows);
      assert.equal(await verifiedOAuthMembership(jwt(), key, client), null);
      assert.equal(await verifiedMembership(jwt(), key), null);
    }
    for (const account_type of ['customer_admin', 'office_assistant', 'child_user']) {
      s.profiles = () => Response.json([{ ...row, account_type }]);
      const oauth = await verifiedOAuthMembership(jwt(), key, client);
      assert.equal(oauth.accountType, account_type);
      assert.deepEqual(await verifiedMembership(jwt(), key), oauth);
    }
    for (const status of [401, 403, 500]) {
      s.profiles = () => new Response(null, { status });
      await assert.rejects(
        verifiedOAuthMembership(jwt(), key, client),
        /Membership service unavailable/,
      );
    }
  });
});
