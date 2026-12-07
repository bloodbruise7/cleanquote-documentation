import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';
import {
  ssoAudience,
  ssoIssuer,
  issuerOrigin,
  ssoNonce,
  ssoReturn,
} from '../lib/auth-sso.ts';
const require = createRequire(import.meta.url),
  { NextRequest } = require('next/server');
const lib = new URL('../lib/', import.meta.url);
test('real portal SSO routes bind a signed eligible account to its original browser without a second core read', async () => {
  const hooks = registerHooks({
    resolve(s, c, next) {
      if (s === 'server-only')
        return {
          url: 'data:text/javascript,export default {}',
          shortCircuit: true,
        };
      if (s.startsWith('@/lib/'))
        return {
          url: new URL(s.slice(6) + '.ts', lib).href,
          shortCircuit: true,
        };
      if (
        ['./auth-navigation', './db'].includes(s) &&
        c.parentURL?.startsWith(lib.href)
      )
        return { url: new URL(s + '.ts', lib).href, shortCircuit: true };
      if (['next/server', 'next/headers'].includes(s))
        return next(s + '.js', c);
      return next(s, c);
    },
  });
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const key = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const env = {
    DOCS_ORIGIN: ssoAudience,
    DOCS_SSO_PUBLIC_JWK: JSON.stringify(key),
    DOCS_SSO_ENABLED: 'true',
    DOCS_SUPABASE_URL: 'https://dipqlymqsddvswjvmypk.supabase.co',
    DOCS_SUPABASE_SERVICE_ROLE_KEY: 'fixture',
  };
  const prev = Object.fromEntries(
      Object.keys(env).map((k) => [k, process.env[k]]),
    ),
    oldFetch = globalThis.fetch;
  Object.assign(process.env, env);
  try {
    const { GET } = await import('../app/auth/sso/start/route.ts'),
      { POST } = await import('../app/auth/sso/callback/route.ts'),
      { SESSION_MAX_SECONDS } = await import('../lib/auth.ts');
    const path = '/admin?ticket=' + crypto.randomUUID();
    const begin = await GET(
      new Request(
        ssoAudience + '/auth/sso/start?returnTo=' + encodeURIComponent(path),
      ),
    );
    const location = new URL(begin.headers.get('location'));
    assert.equal(location.origin + location.pathname, ssoIssuer + '/start');
    assert.deepEqual([...location.searchParams.keys()], ['nonce']);
    const nonce = begin.cookies.get(ssoNonce).value;
    assert.equal(location.searchParams.get('nonce'), nonce);
    assert.equal(begin.cookies.get(ssoReturn).value, path);
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: ssoIssuer,
      aud: ssoAudience,
      purpose: 'docs_support_signin',
      sub: crypto.randomUUID(),
      tenant_id: 'business_fixture-01',
      account_type: 'office_assistant',
      email: 'test@example.org',
      active_member: true,
      email_verified: true,
      nonce,
      iat: now,
      exp: now + 60,
      jti: crypto.randomUUID(),
    };
    async function sign(
      changes = {},
      header = { alg: 'ES256', typ: 'cq-docs+jwt' },
      privateKey = pair.privateKey,
    ) {
      const data = [header, { ...claims, ...changes }]
        .map((a) => Buffer.from(JSON.stringify(a)).toString('base64url'))
        .join('.');
      const sig = await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        privateKey,
        new TextEncoder().encode(data),
      );
      return data + '.' + Buffer.from(sig).toString('base64url');
    }
    function callback(
      assertion,
      origin = issuerOrigin,
      challenge = nonce,
      dest = path,
    ) {
      return POST(
        new NextRequest(ssoAudience + '/auth/sso/callback', {
          method: 'POST',
          headers: {
            origin,
            'content-type': 'application/x-www-form-urlencoded',
            cookie:
              ssoNonce +
              '=' +
              challenge +
              '; ' +
              ssoReturn +
              '=' +
              encodeURIComponent(dest),
          },
          body: new URLSearchParams({ assertion }).toString(),
        }),
      );
    }
    let writes = 0;
    globalThis.fetch = async (input, init) => {
      const uri = new URL(input);
      assert.equal(
        uri.href,
        env.DOCS_SUPABASE_URL + '/rest/v1/rpc/docs_redeem_sso',
      );
      assert.equal(init.method, 'POST');
      const body = JSON.parse(init.body);
      assert.equal(body.p_user, claims.sub);
      assert.equal(body.p_business, claims.tenant_id);
      assert.match(body.p_nonce, /^[a-f0-9]{64}$/);
      assert.match(body.p_token, /^[a-f0-9]{64}$/);
      writes++;
      return Response.json(writes === 1);
    };
    const signed = await sign();
    for (const patch of [
      { iss: issuerOrigin },
      { aud: issuerOrigin },
      { purpose: 'other' },
      { nonce: 'other' },
      { iat: now + 2 },
      { exp: now },
      { exp: now + 90 },
      { sub: 'opaque' },
      { tenant_id: 'bad,tenant' },
      { account_type: 'cleaner' },
      { email_verified: false },
      { active_member: false },
      { jti: 'bad' },
    ])
      assert.equal((await callback(await sign(patch))).status, 403);
    const untrusted = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify'],
    );
    assert.equal(
      (await callback(await sign({}, undefined, untrusted.privateKey))).status,
      403,
    );
    for (const origin of ['null', ssoAudience, 'https://foreign.example'])
      assert.equal((await callback(signed, origin)).status, 403);
    assert.equal(
      (await callback(signed, issuerOrigin, 'B'.repeat(43))).status,
      403,
    );
    assert.equal(writes, 0);
    const accepted = await callback(signed);
    assert.equal(accepted.status, 303);
    assert.equal(accepted.headers.get('location'), ssoAudience + path);
    const session = accepted.cookies.get('__Host-cq-support');
    assert.equal(session.httpOnly, true);
    assert.equal(session.secure, true);
    // docs_redeem_sso starts the idle window; the cookie lasts for the cap.
    assert.equal(SESSION_MAX_SECONDS, 8 * 60 * 60);
    assert.equal(session.maxAge, SESSION_MAX_SECONDS);
    assert.match(session.value, /^[\w-]{43}$/);
    assert.equal(accepted.cookies.get(ssoNonce).maxAge, 0);
    assert.equal((await callback(signed)).status, 409);
    // Platform accounts that belong to a business sign in like its members.
    for (const account_type of ['ultimate_super_admin', 'platform_admin']) {
      writes = 0;
      const platform = await callback(await sign({ account_type }));
      assert.equal(platform.status, 303);
      assert.equal(
        platform.cookies.get('__Host-cq-support').maxAge,
        SESSION_MAX_SECONDS,
      );
    }
    // SSO always carries a business; no staff-only session comes this way.
    for (const tenant_id of [null, ''])
      assert.equal((await callback(await sign({ tenant_id }))).status, 403);
    writes = 0;
    assert.equal(
      (
        await callback(signed, issuerOrigin, nonce, '//evil.example')
      ).headers.get('location'),
      ssoAudience + '/docs',
    );
    process.env.DOCS_SSO_ENABLED = 'false';
    assert.equal(
      (await GET(new Request(ssoAudience + '/auth/sso/start'))).status,
      503,
    );
  } finally {
    globalThis.fetch = oldFetch;
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    hooks.deregister();
  }
});
