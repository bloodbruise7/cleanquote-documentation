import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { after, beforeEach, test } from 'node:test';
const require = createRequire(import.meta.url);
const { NextRequest } = require('next/server');
const lib = new URL('../lib/', import.meta.url);

// next/headers is stubbed so lib/auth.ts reads this jar instead of a live
// request; the callback routes read cookies from their NextRequest.
const jar = new Map();
globalThis.__docsTestCookies = jar;
const headersStub =
  'data:text/javascript,' +
  encodeURIComponent(
    'export async function cookies(){const jar=globalThis.__docsTestCookies;' +
      'return {get:(name)=>jar.has(name)?{name,value:jar.get(name)}:undefined};}',
  );
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'server-only')
      return {
        url: 'data:text/javascript,export default {}',
        shortCircuit: true,
      };
    if (specifier === 'next/headers')
      return { url: headersStub, shortCircuit: true };
    if (specifier.startsWith('@/lib/'))
      return {
        url: new URL(specifier.slice(6) + '.ts', lib).href,
        shortCircuit: true,
      };
    if (
      ['./auth-navigation', './db'].includes(specifier) &&
      context.parentURL?.startsWith(lib.href)
    )
      return {
        url: new URL(specifier + '.ts', lib).href,
        shortCircuit: true,
      };
    if (specifier === 'next/server') return next('next/server.js', context);
    return next(specifier, context);
  },
});
after(() => hooks.deregister());

const env = {
  DOCS_ORIGIN: 'https://docs.example',
  DOCS_SUPABASE_URL: 'https://dipqlymqsddvswjvmypk.supabase.co',
  DOCS_SUPABASE_SERVICE_ROLE_KEY: 'fixture-server-only',
  CLEANQUOTE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
};
Object.assign(process.env, env);
const core = 'https://jdkwdtpcodpycloktvyy.supabase.co';
const auth = await import('../lib/auth.ts');
const { GET } = await import('../app/auth/start/route.ts');
const { POST } = await import('../app/auth/callback/route.ts');

const user = crypto.randomUUID();
const jwt =
  'head.' +
  Buffer.from(
    JSON.stringify({ sub: user, role: 'authenticated', aal: 'aal1' }),
  ).toString('base64url') +
  '.sig';
const destination = '/admin?ticket=' + crypto.randomUUID();
const hex = async (value) =>
  Buffer.from(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)),
  ).toString('hex');

// One scripted world per test: CleanQuote Auth, the profiles row, and the
// documentation database. Every outbound request is recorded in order.
let calls, world;
beforeEach(() => {
  jar.clear();
  calls = [];
  world = {
    email: 'member@example.invalid',
    profiles: [{ id: user, business_id: 'real-text-id', account_type: 'customer_admin' }],
    userStatus: 200,
    docs: () => new Response(null, { status: 201 }),
  };
});
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(input);
  calls.push({
    origin: u.origin,
    path: u.pathname,
    method: init.method ?? 'GET',
    body: init.body,
  });
  assert.equal(init.redirect, 'error');
  if (u.origin === core) {
    assert.equal(init.headers.Authorization, 'Bearer ' + jwt);
    if (u.pathname === '/auth/v1/logout') {
      // Only the sign-in's own session: global would sign the user out of
      // CleanQuote on every device.
      assert.equal(init.method, 'POST');
      assert.equal(u.search, '?scope=local');
      return new Response(null, { status: 204 });
    }
    if (u.pathname === '/auth/v1/user')
      return Response.json(
        { id: user, email: world.email, email_confirmed_at: '2020-01-01' },
        { status: world.userStatus },
      );
    assert.equal(u.pathname, '/rest/v1/profiles');
    return Response.json(world.profiles);
  }
  assert.equal(u.origin, env.DOCS_SUPABASE_URL);
  return world.docs(u, init);
};

async function startNonce() {
  const signIn = await GET(
    new Request(
      env.DOCS_ORIGIN + '/auth/start?returnTo=' + encodeURIComponent(destination),
    ),
  );
  assert.equal(signIn.status, 303);
  assert.equal(
    new URL(signIn.headers.get('location')).searchParams.get('returnTo'),
    destination,
  );
  return signIn.cookies.get('__Host-cq-support-state').value;
}
function callback({ origin = env.DOCS_ORIGIN, body, nonce, bearer = jwt } = {}) {
  const headers = { origin };
  if (bearer) headers.authorization = 'Bearer ' + bearer;
  if (nonce) headers.cookie = '__Host-cq-support-state=' + nonce;
  return POST(
    new NextRequest(
      env.DOCS_ORIGIN + '/auth/callback?returnTo=' + encodeURIComponent(destination),
      { method: 'POST', headers, body },
    ),
  );
}
const corePaths = () =>
  calls.filter((c) => c.origin === core).map((c) => c.path);
const revokes = () =>
  calls.filter((c) => c.path === '/auth/v1/logout').length;

test('every exit after the origin gate ends the CleanQuote sign-in session exactly once, with scope=local', async () => {
  const nonce = await startNonce();

  // Refused before anything else: no outbound call of any kind.
  assert.equal((await callback({ origin: 'https://outside.example', nonce })).status, 403);
  assert.deepEqual(calls, []);

  // Without a bearer token there is no CleanQuote session to end.
  assert.equal((await callback({ nonce, bearer: null })).status, 401);
  assert.deepEqual(calls, []);

  // Rejected body and missing or malformed nonce: no membership read, one revoke.
  for (const attempt of [
    { nonce, body: 'bad body' },
    { nonce: undefined },
    { nonce: 'short' },
  ]) {
    calls = [];
    const status = (await callback(attempt)).status;
    assert.ok(status === 400 || status === 403, String(status));
    assert.deepEqual(corePaths(), ['/auth/v1/logout']);
  }

  // Refused membership: one revoke, after the check.
  calls = [];
  world.profiles = [];
  assert.equal((await callback({ nonce })).status, 403);
  assert.deepEqual(corePaths(), ['/auth/v1/user', '/rest/v1/profiles', '/auth/v1/logout']);

  // CleanQuote Auth failing (an exception inside the membership check).
  calls = [];
  world.userStatus = 500;
  assert.equal((await callback({ nonce })).status, 503);
  assert.deepEqual(corePaths(), ['/auth/v1/user', '/auth/v1/logout']);
  world.userStatus = 200;

  // Documentation storage failing after a good membership check.
  calls = [];
  world.profiles = [{ id: user, business_id: 'real-text-id', account_type: 'customer_admin' }];
  world.docs = () => {
    throw new Error('simulated storage outage');
  };
  assert.equal((await callback({ nonce, body: '' })).status, 503);
  assert.equal(revokes(), 1);

  // Success: the revoke precedes every documentation-side write, and nothing
  // reaches CleanQuote after the session is created.
  calls = [];
  let stored;
  world.docs = (u, init) => {
    assert.equal(u.pathname, '/rest/v1/portal_sessions');
    stored = JSON.parse(init.body);
    return new Response(null, { status: 201 });
  };
  const ok = await callback({ nonce, body: '' });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { destination });
  assert.deepEqual(
    calls.map((c) => c.path),
    ['/auth/v1/user', '/rest/v1/profiles', '/auth/v1/logout', '/rest/v1/portal_sessions'],
  );
  assert.equal(stored.user_id, user);
  assert.equal(stored.tenant_id, 'real-text-id');
  assert.doesNotMatch(JSON.stringify(stored), new RegExp(jwt.replaceAll('.', '\\.')));

  // A replayed nonce is refused (409) and still ends its CleanQuote session.
  calls = [];
  world.docs = () => new Response(null, { status: 409 });
  assert.equal((await callback({ nonce })).status, 409);
  assert.equal(revokes(), 1);
});

test('a session starts with the idle window and its cookie lasts for the absolute cap', async () => {
  assert.equal(auth.SESSION_IDLE_SECONDS, 60 * 60);
  assert.equal(auth.SESSION_MAX_SECONDS, 8 * 60 * 60);
  const nonce = await startNonce();
  let stored;
  world.docs = (u, init) => {
    stored = JSON.parse(init.body);
    return new Response(null, { status: 201 });
  };
  const before = Date.now();
  const result = await callback({ nonce });
  const afterwards = Date.now();
  assert.equal(result.status, 200);
  const expires = Date.parse(stored.expires_at);
  assert.ok(expires >= before + auth.SESSION_IDLE_SECONDS * 1000);
  assert.ok(expires <= afterwards + auth.SESSION_IDLE_SECONDS * 1000);
  const session = result.cookies.get('__Host-cq-support');
  assert.equal(session.maxAge, auth.SESSION_MAX_SECONDS);
  assert.equal(session.httpOnly, true);
  assert.equal(session.secure, true);
  assert.equal(session.sameSite, 'lax');
  assert.match(session.value, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(stored.token_hash, await hex(session.value));
  assert.match(
    result.headers.getSetCookie().find((c) => c.startsWith('__Host-cq-support=')),
    new RegExp('Max-Age=' + auth.SESSION_MAX_SECONDS + '(;|$)'),
  );
  assert.equal(result.cookies.get('__Host-cq-support-state').maxAge, 0);
});

test('the TypeScript policy mirrors the database policy', () => {
  const sql = readFileSync(
    new URL('../supabase/migrations/20261208020000_portal_session_sliding.sql', import.meta.url),
    'utf8',
  );
  const seconds = (fn) => {
    const m = new RegExp(
      'function public\\.' + fn + "\\(\\)[^$]*\\$\\$ select interval '(\\d+) (minutes|hours)' \\$\\$",
    ).exec(sql);
    assert.ok(m, fn + ' not found');
    return Number(m[1]) * (m[2] === 'hours' ? 3600 : 60);
  };
  assert.equal(seconds('portal_session_idle'), auth.SESSION_IDLE_SECONDS);
  assert.equal(seconds('portal_session_max'), auth.SESSION_MAX_SECONDS);
  // No fixed 15-minute lifetime survives in the session code paths.
  for (const file of [
    '../app/auth/callback/route.ts',
    '../app/auth/sso/callback/route.ts',
    '../lib/auth.ts',
  ]) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\b900\b|15 minutes/, file);
  }
});

test('getIdentity makes exactly one documentation-database call and none to CleanQuote', async () => {
  const token = Buffer.alloc(32, 7).toString('base64url');
  jar.set('__Host-cq-support', token);
  let answer = [{ user_id: user, tenant_id: 'real-text-id', email: 'member@example.invalid' }];
  world.docs = (u, init) => {
    assert.equal(u.pathname, '/rest/v1/rpc/portal_session_resume');
    assert.equal(init.method, 'POST');
    return Response.json(answer);
  };
  const expected = { userId: user, tenantId: 'real-text-id', email: 'member@example.invalid' };
  assert.deepEqual(await auth.getIdentity(), expected);
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].body), { p_token: await hex(token) });
  assert.deepEqual(await auth.getSupportSession(), expected);

  // A staff-only session (platform account, no business) is invisible to
  // customer surfaces and visible only to staff surfaces.
  answer = [{ user_id: user, tenant_id: null, email: 'platform@example.invalid' }];
  assert.equal(await auth.getIdentity(), null);
  assert.deepEqual(await auth.getSupportSession(), {
    userId: user,
    email: 'platform@example.invalid',
    staffOnly: true,
  });

  for (const empty of [[], {}, [{ user_id: user, tenant_id: 7, email: 'x@example.invalid' }]]) {
    answer = empty;
    assert.equal(await auth.getIdentity(), null);
    assert.equal(await auth.getSupportSession(), null);
  }
  assert.equal(corePaths().length, 0);

  world.docs = () => new Response(null, { status: 500 });
  await assert.rejects(auth.getIdentity());

  calls = [];
  jar.set('__Host-cq-support', 'not-a-session-token');
  assert.equal(await auth.getIdentity(), null);
  jar.clear();
  assert.equal(await auth.getSupportSession(), null);
  assert.deepEqual(calls, []);
});

test('a platform account without a business gets a staff-only session only where the support directory allows it', async () => {
  const nonce = await startNonce();
  const writes = [];
  let verdict = 201;
  world.docs = (u, init) => {
    writes.push({ path: u.pathname, body: JSON.parse(init.body ?? 'null') });
    if (u.pathname === '/rest/v1/rpc/support_bootstrap')
      return new Response(null, { status: 204 });
    assert.equal(u.pathname, '/rest/v1/portal_sessions');
    return new Response(null, { status: verdict });
  };
  for (const type of ['ultimate_super_admin', 'platform_admin']) {
    for (const business of [null, '']) {
      // The documentation database refuses the row (insufficient_privilege)
      // unless support_staff lists this account under this email.
      world.profiles = [{ id: user, business_id: business, account_type: type }];
      writes.length = 0;
      calls = [];
      verdict = 403;
      const refused = await callback({ nonce });
      assert.equal(refused.status, 403);
      assert.equal(refused.headers.get('set-cookie'), null);
      assert.equal(writes.at(-1).body.tenant_id, null);
      assert.equal(revokes(), 1);
      verdict = 201;
      const admitted = await callback({ nonce });
      assert.equal(admitted.status, 200);
      assert.equal(admitted.cookies.get('__Host-cq-support').maxAge, auth.SESSION_MAX_SECONDS);
      assert.equal(writes.at(-1).body.tenant_id, null);
    }
  }

  // The owner binds first, then the staff-only session is written.
  world.email = 'brandon@thecleanquote.com';
  world.profiles = [{ id: user, business_id: null, account_type: 'ultimate_super_admin' }];
  writes.length = 0;
  assert.equal((await callback({ nonce })).status, 200);
  assert.deepEqual(writes.map((w) => w.path), ['/rest/v1/rpc/support_bootstrap', '/rest/v1/portal_sessions']);
  assert.deepEqual(writes[0].body, { p_user: user, p_email: 'brandon@thecleanquote.com' });

  // A platform account with a business is an ordinary member of it.
  world.profiles = [{ id: user, business_id: 'owner-business', account_type: 'ultimate_super_admin' }];
  writes.length = 0;
  assert.equal((await callback({ nonce })).status, 200);
  assert.equal(writes.at(-1).body.tenant_id, 'owner-business');

  // Nobody else without a business gets anywhere near storage.
  world.email = 'member@example.invalid';
  for (const profile of [
    { id: user, business_id: null, account_type: 'customer_admin' },
    { id: user, business_id: null, account_type: 'cleaner' },
    { id: user, business_id: 'bad,business', account_type: 'ultimate_super_admin' },
  ]) {
    world.profiles = [profile];
    writes.length = 0;
    assert.equal((await callback({ nonce })).status, 403);
    assert.deepEqual(writes, []);
  }
});
