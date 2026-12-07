import test from 'node:test';
import assert from 'node:assert/strict';
import issuer from '../sso/worker.mjs';
import { verifyHandoff } from '../lib/auth-sso.ts';

const app = 'https://app.thecleanquote.com',
  root = app + '/__docs-sso/';
const docs = 'https://documentation.thecleanquote.com',
  core = 'https://jdkwdtpcodpycloktvyy.supabase.co';
const client = crypto.randomUUID(),
  subject = crypto.randomUUID();
const key = 'sb_publishable_fixture',
  nonce = Buffer.alloc(32, 31).toString('base64url');
const pair = await crypto.subtle.generateKey(
  { name: 'ECDSA', namedCurve: 'P-256' },
  true,
  ['sign', 'verify'],
);
const env = {
  CLEANQUOTE_OAUTH_CLIENT_ID: client,
  CLEANQUOTE_PUBLISHABLE_KEY: key,
  DOCS_SSO_PRIVATE_JWK: JSON.stringify(
    await crypto.subtle.exportKey('jwk', pair.privateKey),
  ),
};
const publicKey = await crypto.subtle.exportKey('jwk', pair.publicKey);
const request = (url, cookie) =>
  new Request(url, { headers: cookie ? { cookie } : {} });
const get = (url, cookie) => issuer.fetch(request(url, cookie), env);

test('strict route boundary, cookie binding, PKCE exchange and signed portal-only handoff', async () => {
  assert.equal((await get(app + '/Login')).status, 404);
  assert.equal((await get(root + 'start?nonce=short')).status, 400);
  assert.equal(
    (await get(docs + '/__docs-sso/start?nonce=' + nonce)).status,
    404,
  );
  const begin = await get(
    root + 'start?nonce=' + nonce + '&redirect_uri=https://other.example',
  );
  const authorize = new URL(begin.headers.get('location'));
  assert.equal(begin.status, 303);
  assert.equal(
    authorize.origin + authorize.pathname,
    core + '/auth/v1/oauth/authorize',
  );
  assert.equal(authorize.searchParams.get('redirect_uri'), root + 'callback');
  assert.equal(authorize.searchParams.get('scope'), 'openid email');
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authorize.searchParams.has('code_verifier'), false);
  const cookie = begin.headers.get('set-cookie').split(';')[0];
  const state = authorize.searchParams.get('state');
  const authz = 'aB'.repeat(16);
  assert.equal(
    (await get(root + 'consent?authorization_id=' + authz)).status,
    403,
  );
  const consent = await get(root + 'consent?authorization_id=' + authz, cookie);
  assert.equal(consent.status, 200);
  assert.match(await consent.text(), /sdk\.js/);
  assert.match(
    consent.headers.get('Content-Security-Policy'),
    /frame-ancestors 'none'/,
  );
  const callback = root + 'callback?code=fixturecode&state=' + state;
  assert.equal((await get(callback, cookie + 'bad')).status, 403);
  assert.equal((await get(callback.replace(state, nonce), cookie)).status, 403);
  const token = (claims = {}) =>
    'head.' +
    Buffer.from(
      JSON.stringify({
        client_id: client,
        sub: subject,
        role: 'authenticated',
        aal: 'aal1',
        ...claims,
      }),
    ).toString('base64url') +
    '.sig';
  let access = token();
  const prior = globalThis.fetch,
    calls = [];
  let active = true,
    userinfo = () =>
      Response.json({
        sub: subject,
        email: 'member@example.invalid',
        email_verified: true,
      }),
    profile = { business_id: 'company-text-id', account_type: 'customer_admin' };
  // GoTrue omits an empty factors list from the user record.
  const userRecord = () =>
    Response.json({ id: subject, email: 'member@example.invalid' });
  globalThis.fetch = async (input, init) => {
    const u = new URL(input);
    calls.push(u.pathname);
    assert.equal(u.origin, core);
    assert.equal(init.redirect, 'error');
    if (u.pathname === '/auth/v1/oauth/token') {
      assert.equal(init.method, 'POST');
      assert.equal(init.body.get('grant_type'), 'authorization_code');
      assert.equal(init.body.get('client_id'), client);
      assert.equal(init.body.get('redirect_uri'), root + 'callback');
      const hash = await crypto.subtle.digest(
        'SHA-256',
        new TextEncoder().encode(init.body.get('code_verifier')),
      );
      assert.equal(
        Buffer.from(hash).toString('base64url'),
        authorize.searchParams.get('code_challenge'),
      );
      return Response.json({
        access_token: access,
        refresh_token: 'synthetic-unretained-refresh-token',
      });
    }
    assert.equal(init.headers.Authorization, 'Bearer ' + access);
    if (u.pathname === '/auth/v1/logout') {
      // Only the client-bound session may end; global would sign the user
      // out of CleanQuote everywhere.
      assert.equal(init.method, 'POST');
      assert.equal(u.search, '?scope=local');
      return new Response(null, { status: 204 });
    }
    // Membership comes from OIDC userinfo. /auth/v1/user serves OAuth-client
    // tokens only as a temporary exception, so the issuer uses it solely for
    // the deny-only second-factor check, after membership, with the same
    // pinned headers (call order is asserted below).
    if (u.pathname === '/auth/v1/user') {
      assert.equal(init.method ?? 'GET', 'GET');
      assert.equal(init.headers.apikey, key);
      assert.equal(init.cache, 'no-store');
      assert.equal(init.credentials, 'omit');
      assert.equal(u.search, '');
      return userRecord();
    }
    if (u.pathname === '/auth/v1/oauth/userinfo') return userinfo();
    assert.equal(u.pathname, '/rest/v1/profiles');
    assert.equal(u.searchParams.get('id'), 'eq.' + subject);
    assert.equal(u.searchParams.get('select'), 'id,business_id,account_type');
    return Response.json(active ? [{ id: subject, ...profile }] : []);
  };
  try {
    const handoff = await get(callback, cookie);
    assert.equal(handoff.status, 200);
    assert.equal(handoff.headers.get('referrer-policy'), 'strict-origin');
    assert.match(handoff.headers.get('set-cookie'), /Max-Age=0/);
    const html = await handoff.text();
    assert.match(
      html,
      /action="https:\/\/documentation\.thecleanquote\.com\/auth\/sso\/callback"/,
    );
    assert.equal(html.includes(access), false);
    assert.equal(html.includes('synthetic-unretained-refresh-token'), false);
    const assertion = html.match(/name="assertion" value="([^"]+)"/)[1];
    const verified = await verifyHandoff(assertion, nonce, publicKey);
    assert.equal(verified.userId, subject);
    assert.equal(verified.tenantId, 'company-text-id');
    await assert.rejects(verifyHandoff(assertion, 'x'.repeat(43), publicKey));
    assert.deepEqual(calls, [
      '/auth/v1/oauth/token',
      '/auth/v1/oauth/userinfo',
      '/rest/v1/profiles',
      '/auth/v1/user',
      '/auth/v1/logout',
    ]);
    // The platform owner with a business: the issuer signs, the portal accepts.
    profile = {
      business_id: 'owner-business-id',
      account_type: 'ultimate_super_admin',
    };
    const owner = await get(callback, cookie);
    assert.equal(owner.status, 200);
    const ownerAssertion = (await owner.text()).match(
      /name="assertion" value="([^"]+)"/,
    )[1];
    const ownerClaims = JSON.parse(
      Buffer.from(ownerAssertion.split('.')[1], 'base64url').toString(),
    );
    assert.equal(ownerClaims.account_type, 'ultimate_super_admin');
    const verifiedOwner = await verifyHandoff(ownerAssertion, nonce, publicKey);
    assert.equal(verifiedOwner.tenantId, 'owner-business-id');
    // A platform account without a business gets no assertion: SSO never
    // creates a staff-only session.
    profile = { business_id: null, account_type: 'ultimate_super_admin' };
    calls.length = 0;
    const tenantless = await get(callback, cookie);
    assert.equal(tenantless.status, 403);
    assert.doesNotMatch(await tenantless.text(), /name="assertion"/);
    assert.equal(calls.at(-1), '/auth/v1/logout');
    profile = { business_id: 'company-text-id', account_type: 'customer_admin' };
    active = false;
    calls.length = 0;
    assert.equal((await get(callback, cookie)).status, 403);
    assert.equal(calls.at(-1), '/auth/v1/logout');
    active = true;
    // Every outcome after the code exchange ends that session with
    // scope=local: a rejected identity, a foreign client and an unavailable
    // identity service alike.
    for (const [setup, status, expected] of [
      [
        () =>
          (userinfo = () =>
            Response.json({
              sub: subject,
              email: 'member@example.invalid',
              email_verified: false,
            })),
        403,
        ['/auth/v1/oauth/token', '/auth/v1/oauth/userinfo', '/auth/v1/logout'],
      ],
      [
        () => (userinfo = () => Response.json({ sub: crypto.randomUUID(), email: 'member@example.invalid', email_verified: true })),
        403,
        ['/auth/v1/oauth/token', '/auth/v1/oauth/userinfo', '/auth/v1/logout'],
      ],
      [
        () => (access = token({ client_id: crypto.randomUUID() })),
        403,
        ['/auth/v1/oauth/token', '/auth/v1/logout'],
      ],
      [
        () => (access = token({ is_anonymous: true })),
        403,
        ['/auth/v1/oauth/token', '/auth/v1/logout'],
      ],
      [
        () =>
          (userinfo = () =>
            Response.json(
              { code: 403, error_code: 'no_authorization', msg: 'fixture' },
              { status: 403 },
            )),
        503,
        ['/auth/v1/oauth/token', '/auth/v1/oauth/userinfo', '/auth/v1/logout'],
      ],
    ]) {
      access = token();
      userinfo = () =>
        Response.json({
          sub: subject,
          email: 'member@example.invalid',
          email_verified: true,
        });
      setup();
      calls.length = 0;
      const denied = await get(callback, cookie);
      assert.equal(denied.status, status);
      assert.doesNotMatch(await denied.text(), /assertion/);
      assert.deepEqual(calls, expected);
    }
  } finally {
    globalThis.fetch = prior;
  }
});

test('two-step accounts never get an assertion: the issuer checks factors server-side and fails closed', async () => {
  const begin = await get(root + 'start?nonce=' + nonce);
  const cookie = begin.headers.get('set-cookie').split(';')[0];
  const state = new URL(begin.headers.get('location')).searchParams.get('state');
  const callback = root + 'callback?code=fixturecode&state=' + state;
  const access =
    'head.' +
    Buffer.from(
      JSON.stringify({ client_id: client, sub: subject, role: 'authenticated', aal: 'aal1' }),
    ).toString('base64url') +
    '.sig';
  const prior = globalThis.fetch,
    calls = [];
  let userRecord;
  globalThis.fetch = async (input, init) => {
    const u = new URL(input);
    calls.push(u.pathname);
    assert.equal(u.origin, core);
    assert.equal(init.redirect, 'error');
    if (u.pathname === '/auth/v1/oauth/token')
      return Response.json({ access_token: access });
    assert.equal(init.headers.Authorization, 'Bearer ' + access);
    assert.equal(init.headers.apikey, key);
    if (u.pathname === '/auth/v1/logout') {
      assert.equal(u.search, '?scope=local');
      return new Response(null, { status: 204 });
    }
    if (u.pathname === '/auth/v1/oauth/userinfo')
      return Response.json({
        sub: subject,
        email: 'member@example.invalid',
        email_verified: true,
      });
    if (u.pathname === '/rest/v1/profiles')
      return Response.json([
        { id: subject, business_id: 'company-text-id', account_type: 'customer_admin' },
      ]);
    assert.equal(u.pathname, '/auth/v1/user');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.cache, 'no-store');
    assert.ok(init.signal instanceof AbortSignal);
    return userRecord();
  };
  const gotrue = (status, code) =>
    Response.json({ code: status, error_code: code, msg: 'fixture' }, { status });
  const record = (extra) => () => Response.json({ id: subject, email: 'member@example.invalid', ...extra });
  try {
    for (const [label, reply, status] of [
      // A verified factor of any type: denied with no assertion.
      ['verified totp', record({ factors: [{ id: 'f1', factor_type: 'totp', status: 'verified' }] }), 403],
      ['verified phone beside unverified', record({ factors: [{ status: 'unverified' }, { factor_type: 'phone', status: 'verified' }] }), 403],
      // userinfo accepted the token but /auth/v1/user did not answer with
      // this user's record: fail closed, no assertion.
      ['user endpoint refuses OAuth tokens', () => gotrue(403, 'no_authorization'), 503],
      ['user endpoint 401', () => gotrue(401, 'bad_jwt'), 503],
      ['user endpoint rate limited', () => gotrue(429, 'over_request_rate_limit'), 503],
      ['user endpoint outage', () => new Response('down', { status: 500 }), 503],
      ['user endpoint non-200 success', () => new Response(null, { status: 204 }), 503],
      ['user endpoint network failure', () => { throw new TypeError('fetch failed'); }, 503],
      ['user endpoint malformed body', () => new Response('not json', { status: 200 }), 503],
      ['another user record', () => Response.json({ id: crypto.randomUUID(), factors: [] }), 503],
      ['malformed factors', record({ factors: { status: 'verified' } }), 503],
      // No verified factor: the assertion is issued.
      ['factors omitted', record({}), 200],
      ['empty factors', record({ factors: [] }), 200],
      ['unverified factor only', record({ factors: [{ factor_type: 'totp', status: 'unverified' }] }), 200],
    ]) {
      userRecord = reply;
      calls.length = 0;
      const result = await get(callback, cookie);
      const html = await result.text();
      assert.equal(result.status, status, label);
      assert.deepEqual(
        calls,
        [
          '/auth/v1/oauth/token',
          '/auth/v1/oauth/userinfo',
          '/rest/v1/profiles',
          '/auth/v1/user',
          '/auth/v1/logout',
        ],
        label,
      );
      assert.equal(html.includes(access), false, label);
      if (status !== 200) {
        assert.doesNotMatch(html, /assertion/, label);
        if (status === 403) assert.match(html, /two-step verification/, label);
        continue;
      }
      const assertion = html.match(/name="assertion" value="([^"]+)"/)[1];
      assert.equal((await verifyHandoff(assertion, nonce, publicKey)).userId, subject, label);
    }
  } finally {
    globalThis.fetch = prior;
  }
});
