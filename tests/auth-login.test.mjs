import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  authFailure,
  callbackFailure,
  forgotPasswordUrl,
  hasVerifiedFactor,
  loginEntry,
  profileSecurityUrl,
  readRestart,
  restartError,
  restartLocation,
  startedWindowSeconds,
  teamAccountUrl,
} from '../lib/auth-login.ts';

const require = createRequire(import.meta.url);
const root = new URL('../', import.meta.url);
const lib = new URL('lib/', root);
const core = 'https://jdkwdtpcodpycloktvyy.supabase.co';
const membershipError =
  'An active CleanQuote business membership and completed sign-in are required.';

test('Auth failures map to a message and a next step', () => {
  const mismatch = authFailure(400, {
    code: 400,
    error_code: 'invalid_credentials',
    msg: 'Invalid login credentials',
  });
  assert.equal(mismatch.kind, 'mismatch');
  assert.equal(mismatch.action, 'retry');
  assert.match(mismatch.message, /Google/);
  assert.match(mismatch.message, /set one in CleanQuote/);
  assert.match(mismatch.message, /Forgot password\?/);
  // Older GoTrue bodies have no error_code.
  assert.equal(
    authFailure(400, { error: 'invalid_grant', error_description: 'x' }).kind,
    'mismatch',
  );
  for (const body of [
    { code: 400, error_code: 'email_not_confirmed', msg: 'Email not confirmed' },
    { code: 'email_not_confirmed', message: 'Email not confirmed' },
    { error: 'invalid_grant', error_description: 'Email not confirmed' },
  ]) {
    const outcome = authFailure(400, body);
    assert.equal(outcome.kind, 'unconfirmed');
    assert.match(outcome.message, /confirm/i);
  }
  for (const [status, body] of [
    [429, { error_code: 'over_request_rate_limit' }],
    [429, null],
  ]) {
    const outcome = authFailure(status, body);
    assert.equal(outcome.kind, 'rate-limited');
    assert.match(outcome.message, /Wait a minute/);
  }
  for (const status of [500, 502, 503, 0])
    assert.equal(authFailure(status, null).kind, 'unavailable');
  assert.equal(authFailure(403, { error_code: 'otp_expired' }, 'code').kind, 'code-rejected');
});

test('help center callback failures map to a message or a restart', () => {
  const member = callbackFailure(403, { error: membershipError });
  assert.equal(member.kind, 'not-member');
  assert.match(member.message, /not linked to an active CleanQuote business/);
  assert.equal(callbackFailure(403, { error: membershipError }, true).kind, 'two-step');
  for (const [status, body] of [
    [403, { error: restartError }],
    [409, { error: restartError }],
    [409, null],
  ]) {
    const outcome = callbackFailure(status, body);
    assert.equal(outcome.action, 'restart');
    assert.equal(outcome.kind, 'restart');
  }
  for (const [status, body] of [
    [403, { error: 'Invalid origin.' }],
    [401, { error: 'CleanQuote sign-in is required.' }],
    [503, { error: 'Sign-in is temporarily unavailable.' }],
    [500, null],
  ])
    assert.equal(callbackFailure(status, body).kind, 'unavailable');
});

test('a verified factor in the password grant only selects the clearer message', () => {
  assert.equal(hasVerifiedFactor({ user: { factors: [{ status: 'verified' }] } }), true);
  for (const grant of [
    { user: { factors: [{ status: 'unverified' }] } },
    { user: { factors: null } },
    { user: {} },
    null,
    'text',
  ])
    assert.equal(hasVerifiedFactor(grant), false);
});

test('restart keeps the typed email in the fragment only', () => {
  const dest = '/support?ticket=e0504c69-95e2-4226-a774-73fe78887079';
  const href = restartLocation(dest, ' member+help@example.invalid ');
  assert.ok(href.startsWith('/auth/start?returnTo=' + encodeURIComponent(dest) + '#'));
  const url = new URL(href, 'https://documentation.thecleanquote.com');
  assert.deepEqual([...url.searchParams.keys()], ['returnTo']);
  assert.equal(url.search.includes('example.invalid'), false);
  assert.deepEqual(readRestart(url.hash), {
    email: 'member+help@example.invalid',
    restarted: true,
  });
  const noEmail = restartLocation('/docs', 'not an email');
  assert.equal(noEmail, '/auth/start?returnTo=%2Fdocs#restarted=1');
  assert.deepEqual(readRestart(''), { email: '', restarted: false });
  assert.deepEqual(readRestart('#email=%3Cscript%3E&restarted=yes'), {
    email: '',
    restarted: false,
  });
  assert.equal(readRestart('#email=' + 'a'.repeat(300) + '%40example.invalid').email, '');
});

test('the login entry loop guard needs a recent marker', () => {
  const now = 1_800_000_000;
  assert.equal(loginEntry(true, undefined, now), 'form');
  assert.equal(loginEntry(true, String(now), now), 'form');
  assert.equal(loginEntry(false, undefined, now), 'start');
  assert.equal(loginEntry(false, String(now), now), 'cookies-blocked');
  assert.equal(loginEntry(false, String(now - startedWindowSeconds), now), 'cookies-blocked');
  for (const started of [
    String(now - startedWindowSeconds - 1),
    String(now + 31),
    '1',
    'yes',
    '',
    '1e9',
    [String(now), String(now)],
  ])
    assert.equal(loginEntry(false, started, now), 'start');
});

test('login code never writes browser storage or cookies', () => {
  const dir = new URL('app/auth/login/', root);
  for (const name of readdirSync(dir)) {
    const source = readFileSync(new URL(name, dir), 'utf8');
    assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie|indexedDB/, name);
  }
  const helpers = readFileSync(new URL('auth-login.ts', lib), 'utf8');
  assert.doesNotMatch(helpers, /localStorage|sessionStorage|document\.cookie|fetch\(/);
});

// Routes and the login page run for real, with Next.js server modules, a
// mocked cookie jar, and .tsx compiled by esbuild (already in the lockfile).
const jar = new Map();
globalThis.__cqLoginTest = {
  cookies: async () => ({
    get: (name) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
  }),
};
const esbuild = require('esbuild');
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'server-only' || specifier.endsWith('.css'))
      return { url: 'data:text/javascript,export default {}', shortCircuit: true };
    if (specifier === 'next/headers')
      return {
        url: 'data:text/javascript,export const cookies = (...a) => globalThis.__cqLoginTest.cookies(...a)',
        shortCircuit: true,
      };
    if (specifier === 'next/navigation')
      return {
        url:
          'data:text/javascript,export function redirect(location) { throw Object.assign(new Error("NEXT_REDIRECT"), { location }) }',
        shortCircuit: true,
      };
    if (specifier.startsWith('@/lib/'))
      return { url: new URL(specifier.slice(6) + '.ts', lib).href, shortCircuit: true };
    if (specifier === './login-form' && context.parentURL?.endsWith('page.tsx'))
      return { url: new URL('login-form.tsx', context.parentURL).href, shortCircuit: true };
    if (['./auth-navigation', './db'].includes(specifier) && context.parentURL?.startsWith(lib.href))
      return { url: new URL(specifier + '.ts', lib).href, shortCircuit: true };
    if (specifier === 'next/server') return next('next/server.js', context);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.endsWith('.tsx')) return next(url, context);
    const { code } = esbuild.transformSync(readFileSync(fileURLToPath(url), 'utf8'), {
      loader: 'tsx',
      jsx: 'automatic',
      format: 'esm',
      sourcefile: url,
    });
    return { format: 'module', source: code, shortCircuit: true };
  },
});
test.after(() => hooks.deregister());

async function withEnv(values, run) {
  const prior = Object.fromEntries(Object.keys(values).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await run();
  } finally {
    for (const [k, v] of Object.entries(prior)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}
const portal = {
  DOCS_ORIGIN: 'https://docs.example',
  DOCS_SUPABASE_URL: 'https://dipqlymqsddvswjvmypk.supabase.co',
  DOCS_SUPABASE_SERVICE_ROLE_KEY: 'fixture-server-only',
  CLEANQUOTE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
};

test('/auth/start marks its redirect so /auth/login can detect a blocked cookie', async () => {
  await withEnv(portal, async () => {
    const { GET } = await import('../app/auth/start/route.ts');
    const before = Math.floor(Date.now() / 1000);
    const response = await GET(
      new Request(portal.DOCS_ORIGIN + '/auth/start?returnTo=%2Fsupport'),
    );
    assert.equal(response.status, 303);
    const location = new URL(response.headers.get('location'));
    assert.equal(location.pathname, '/auth/login');
    assert.equal(location.searchParams.get('returnTo'), '/support');
    const started = location.searchParams.get('started');
    assert.ok(Number(started) >= before && Number(started) <= before + 5);
    assert.match(response.cookies.get('__Host-cq-support-state').value, /^[\w-]{43}$/);
    // A browser that dropped that cookie lands on the explanation, not a loop.
    assert.equal(loginEntry(false, started, Number(started) + 1), 'cookies-blocked');
    assert.equal(loginEntry(true, started, Number(started) + 1), 'form');
    assert.equal(location.searchParams.get('session_expired'), null);
  });
});

test('/auth/start forwards only an exact session_expired=1 flag, and the login page explains it', async () => {
  await withEnv(portal, async () => {
    const { GET } = await import('../app/auth/start/route.ts');
    const forwarded = new URL(
      (
        await GET(
          new Request(
            portal.DOCS_ORIGIN + '/auth/start?returnTo=%2Fsupport&session_expired=1',
          ),
        )
      ).headers.get('location'),
    );
    assert.equal(forwarded.searchParams.get('session_expired'), '1');
    for (const value of ['0', 'true', '1%3Cx%3E', '']) {
      const other = new URL(
        (
          await GET(
            new Request(
              portal.DOCS_ORIGIN + '/auth/start?returnTo=%2Fsupport&session_expired=' + value,
            ),
          )
        ).headers.get('location'),
      );
      assert.equal(other.searchParams.get('session_expired'), null, value);
    }
  });
  const expired = await renderLogin(passwordOnly, {
    params: { returnTo: '/support', session_expired: '1' },
  });
  assert.match(text(expired.html), /Your help center session ended\. Sign in again/);
  const normal = await renderLogin(passwordOnly, { params: { returnTo: '/support' } });
  assert.doesNotMatch(text(normal.html), /session ended/);
  // Without a state cookie the restart keeps the flag.
  const restarted = await renderLogin(passwordOnly, {
    cookie: false,
    params: { returnTo: '/support', session_expired: '1' },
  });
  assert.equal(restarted.redirect, '/auth/start?returnTo=%2Fsupport&session_expired=1');
});

test('the callback ends the password-grant session before asking for a restart', async () => {
  const { NextRequest } = require('next/server');
  const token =
    'head.' +
    Buffer.from(JSON.stringify({ sub: crypto.randomUUID(), role: 'authenticated', aal: 'aal1' })).toString('base64url') +
    '.sig';
  const prior = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    calls.push({ href: url.href, method: init.method, auth: init.headers.Authorization });
    if (url.pathname === '/auth/v1/logout') return new Response(null, { status: 204 });
    throw new Error('unexpected request ' + url.href);
  };
  const request = ({ origin = portal.DOCS_ORIGIN, authorization, cookie } = {}) =>
    new NextRequest(portal.DOCS_ORIGIN + '/auth/callback?returnTo=%2Fdocs', {
      method: 'POST',
      headers: {
        origin,
        ...(authorization ? { authorization } : {}),
        ...(cookie ? { cookie } : {}),
      },
    });
  try {
    await withEnv(portal, async () => {
      const { POST } = await import('../app/auth/callback/route.ts');
      for (const cookie of [undefined, '__Host-cq-support-state=short']) {
        calls.length = 0;
        const response = await POST(request({ authorization: 'Bearer ' + token, cookie }));
        assert.equal(response.status, 403);
        const body = await response.json();
        assert.deepEqual(body, { error: restartError });
        assert.equal(callbackFailure(response.status, body).action, 'restart');
        assert.deepEqual(calls, [
          {
            href: core + '/auth/v1/logout?scope=local',
            method: 'POST',
            auth: 'Bearer ' + token,
          },
        ]);
      }
      for (const options of [
        {},
        { authorization: 'Bearer not-a-jwt' },
        { authorization: 'Basic ' + token },
        { authorization: 'Bearer ' + token, origin: 'https://outside.example' },
      ]) {
        calls.length = 0;
        const response = await POST(request(options));
        assert.equal(response.status, 403);
        assert.deepEqual(calls, []);
      }
    });
  } finally {
    globalThis.fetch = prior;
  }
});

test('the callback membership refusal maps to the not-linked message', async () => {
  const { NextRequest } = require('next/server');
  const user = crypto.randomUUID();
  const token =
    'head.' +
    Buffer.from(JSON.stringify({ sub: user, role: 'authenticated', aal: 'aal1' })).toString('base64url') +
    '.sig';
  const prior = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(input);
    if (url.pathname === '/auth/v1/logout') return new Response(null, { status: 204 });
    if (url.pathname === '/auth/v1/user')
      return Response.json({ id: user, email: 'member@example.invalid', email_confirmed_at: '2026-12-01' });
    if (url.pathname === '/rest/v1/profiles') return Response.json([]);
    throw new Error('unexpected request ' + url.href);
  };
  try {
    await withEnv(portal, async () => {
      const { POST } = await import('../app/auth/callback/route.ts');
      const response = await POST(
        new NextRequest(portal.DOCS_ORIGIN + '/auth/callback', {
          method: 'POST',
          headers: {
            origin: portal.DOCS_ORIGIN,
            authorization: 'Bearer ' + token,
            cookie: '__Host-cq-support-state=' + 'n'.repeat(43),
          },
        }),
      );
      assert.equal(response.status, 403);
      assert.equal(callbackFailure(403, await response.json()).kind, 'not-member');
    });
  } finally {
    globalThis.fetch = prior;
  }
});

const { renderToStaticMarkup } = require('react-dom/server');
const text = (html) =>
  html
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ');
async function renderLogin(env, { cookie = true, params = {} } = {}) {
  jar.clear();
  if (cookie) jar.set('__Host-cq-support-state', 'n'.repeat(43));
  return withEnv(env, async () => {
    const { default: Page } = await import('../app/auth/login/page.tsx');
    try {
      const element = await Page({ searchParams: Promise.resolve(params) });
      return { html: renderToStaticMarkup(element) };
    } catch (error) {
      if (error.message === 'NEXT_REDIRECT') return { redirect: error.location };
      throw error;
    }
  });
}
const passwordOnly = {
  CLEANQUOTE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
  CLEANQUOTE_EMAIL_OTP_ENABLED: undefined,
  DOCS_SSO_ENABLED: undefined,
  DOCS_SSO_PUBLIC_JWK: undefined,
  DOCS_ORIGIN: 'https://documentation.thecleanquote.com',
};

test('the login page explains Google sign-in, password reset and who can sign in', async () => {
  const { html } = await renderLogin(passwordOnly, { params: { returnTo: '/support' } });
  const page = text(html);
  assert.ok(html.includes('href="' + forgotPasswordUrl + '"'));
  assert.equal(forgotPasswordUrl, 'https://app.thecleanquote.com/ForgotPassword');
  assert.match(page, /Forgot password\?/);
  assert.ok(
    page.includes(
      'Use Google to sign in to CleanQuote? Set a password first: Settings → My Profile → Sign-in & security → Set password (team members: Account → Sign-in & security).',
    ),
  );
  assert.equal(profileSecurityUrl, 'https://app.thecleanquote.com/BusinessSettings?tab=account_profile');
  assert.ok(html.includes('href="' + profileSecurityUrl.replace('&', '&amp;') + '"'));
  assert.ok(html.includes('href="' + teamAccountUrl + '"'));
  assert.match(page, /For people on a CleanQuote business account\./);
  // Without the bridge the page points Google users at the reset email.
  assert.match(page, /Send Reset Link/);
  assert.doesNotMatch(page, /Continue with your CleanQuote account/);
  assert.doesNotMatch(page, /email code/);
  assert.match(html, /<input[^>]*id="cq-email"[^>]*autoComplete="username"|<input[^>]*autoComplete="username"[^>]*id="cq-email"/i);
});

test('the email-code option and the SSO button each need their exact flag', async () => {
  const withCodes = await renderLogin({ ...passwordOnly, CLEANQUOTE_EMAIL_OTP_ENABLED: 'true' });
  assert.match(text(withCodes.html), /Use an email code instead/);
  for (const value of ['TRUE', '1', 'yes']) {
    const off = await renderLogin({ ...passwordOnly, CLEANQUOTE_EMAIL_OTP_ENABLED: value });
    assert.doesNotMatch(text(off.html), /email code/);
  }
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const jwk = JSON.stringify(await crypto.subtle.exportKey('jwk', pair.publicKey));
  const sso = await renderLogin(
    { ...passwordOnly, DOCS_SSO_ENABLED: 'true', DOCS_SSO_PUBLIC_JWK: jwk },
    { params: { returnTo: '/support' } },
  );
  assert.ok(sso.html.includes('href="/auth/sso/start?returnTo=%2Fsupport"'));
  assert.match(text(sso.html), /Continue with your CleanQuote account/);
  assert.doesNotMatch(text(sso.html), /Send Reset Link/);
  for (const flag of ['false', 'True', undefined]) {
    const off = await renderLogin({ ...passwordOnly, DOCS_SSO_ENABLED: flag, DOCS_SSO_PUBLIC_JWK: jwk });
    assert.doesNotMatch(text(off.html), /Continue with your CleanQuote account/);
  }
});

test('without a state cookie the page starts sign-in once, then explains blocked cookies', async () => {
  const now = Math.floor(Date.now() / 1000);
  assert.deepEqual(
    await renderLogin(passwordOnly, { cookie: false, params: { returnTo: '/admin' } }),
    { redirect: '/auth/start?returnTo=%2Fadmin' },
  );
  assert.deepEqual(
    await renderLogin(passwordOnly, {
      cookie: false,
      params: { returnTo: '/admin', started: String(now - 3600) },
    }),
    { redirect: '/auth/start?returnTo=%2Fadmin' },
  );
  const blocked = await renderLogin(passwordOnly, {
    cookie: false,
    params: { returnTo: '/admin', started: String(now) },
  });
  assert.match(text(blocked.html), /Enable cookies for documentation\.thecleanquote\.com and try again/);
  assert.ok(blocked.html.includes('href="/auth/start?returnTo=%2Fadmin"'));
  assert.doesNotMatch(blocked.html, /cq-secret/);
});

test('with no sign-in method configured the page says so and links the guides', async () => {
  const { html } = await renderLogin({ ...passwordOnly, CLEANQUOTE_PUBLISHABLE_KEY: undefined });
  assert.match(text(html), /Sign-in is unavailable/);
  assert.ok(html.includes('href="/docs"'));
});
