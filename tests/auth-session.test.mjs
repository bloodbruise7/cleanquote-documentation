import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { test } from 'node:test';
const require = createRequire(import.meta.url);
const { NextRequest } = require('next/server');
const lib = new URL('../lib/', import.meta.url);

test('portal routes issue only an opaque support cookie after verified membership and preserve the ticket destination', async () => {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'server-only')
        return {
          url: 'data:text/javascript,export default {}',
          shortCircuit: true,
        };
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
      if (specifier === 'next/server' || specifier === 'next/headers')
        return next(specifier + '.js', context);
      return next(specifier, context);
    },
  });
  const priorFetch = globalThis.fetch;
  const env = {
    DOCS_ORIGIN: 'https://docs.example',
    DOCS_SUPABASE_URL: 'https://dipqlymqsddvswjvmypk.supabase.co',
    DOCS_SUPABASE_SERVICE_ROLE_KEY: 'fixture-server-only',
    CLEANQUOTE_PUBLISHABLE_KEY: 'sb_publishable_fixture',
  };
  const previous = Object.fromEntries(
    Object.keys(env).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, env);
  try {
    const { GET } = await import('../app/auth/start/route.ts');
    const { POST } = await import('../app/auth/callback/route.ts');
    const user = crypto.randomUUID(),
      destination = '/admin?ticket=' + crypto.randomUUID();
    const signIn = await GET(
      new Request(
        env.DOCS_ORIGIN +
          '/auth/start?returnTo=' +
          encodeURIComponent(destination),
      ),
    );
    assert.equal(signIn.status, 303);
    assert.equal(
      new URL(signIn.headers.get('location')).searchParams.get('returnTo'),
      destination,
    );
    const nonce = signIn.cookies.get('__Host-cq-support-state').value;
    const jwt =
      'head.' +
      Buffer.from(
        JSON.stringify({ sub: user, role: 'authenticated', aal: 'aal1' }),
      ).toString('base64url') +
      '.sig';
    const makeRequest = (origin = env.DOCS_ORIGIN, body = undefined) =>
      new NextRequest(
        env.DOCS_ORIGIN +
          '/auth/callback?returnTo=' +
          encodeURIComponent(destination),
        {
          method: 'POST',
          headers: {
            origin,
            authorization: 'Bearer ' + jwt,
            cookie: '__Host-cq-support-state=' + nonce,
          },
          body,
        },
      );
    let hasAccess = false,
      storage,
      bootstraps = 0,
      reads = 0,
      revokes = 0;
    globalThis.fetch = async (input, init) => {
      const u = new URL(input);
      if (u.pathname === '/auth/v1/logout') {
        assert.equal(u.origin, 'https://jdkwdtpcodpycloktvyy.supabase.co');
        assert.equal(init.method, 'POST');
        assert.equal(u.search, '?scope=local');
        assert.equal(init.headers.Authorization, 'Bearer ' + jwt);
        revokes++;
        return new Response(null, { status: 204 });
      }
      if (u.pathname === '/auth/v1/user')
        return Response.json({
          id: user,
          email: 'brandon@thecleanquote.com',
          email_confirmed_at: '2020-01-01',
        });
      if (u.pathname === '/rest/v1/profiles') {
        reads++;
        return Response.json(
          hasAccess
            ? [
                {
                  id: user,
                  business_id: 'real-text-id',
                  account_type: 'customer_admin',
                },
              ]
            : [],
        );
      }
      assert.equal(u.origin, env.DOCS_SUPABASE_URL);
      if (u.pathname === '/rest/v1/rpc/support_bootstrap') {
        bootstraps++;
        return new Response(null, { status: 204 });
      }
      assert.equal(u.pathname, '/rest/v1/portal_sessions');
      if (storage) return new Response(null, { status: 409 });
      storage = JSON.parse(init.body);
      return new Response(null, { status: 201 });
    };
    assert.equal(
      (await POST(makeRequest('https://outside.example'))).status,
      403,
    );
    assert.equal(
      (await POST(makeRequest(env.DOCS_ORIGIN, 'bad body'))).status,
      400,
    );
    assert.equal(reads, 0);
    assert.equal(revokes, 0);
    assert.equal((await POST(makeRequest())).status, 403);
    assert.equal(revokes, 1);
    assert.equal(bootstraps, 0);
    assert.equal(storage, undefined);
    hasAccess = true;
    const result = await POST(makeRequest(env.DOCS_ORIGIN, ''));
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { destination });
    assert.equal(reads, 2);
    assert.equal(revokes, 2);
    assert.equal(bootstraps, 1);
    assert.equal(storage.user_id, user);
    assert.equal(storage.tenant_id, 'real-text-id');
    assert.equal(result.cookies.get('__Host-cq-support').httpOnly, true);
    assert.match(
      result.cookies.get('__Host-cq-support').value,
      /^[A-Za-z0-9_-]{43}$/,
    );
    assert.doesNotMatch(
      JSON.stringify(storage),
      new RegExp(jwt.replaceAll('.', '\\.')),
    );
    assert.equal((await POST(makeRequest())).status, 409);
  } finally {
    globalThis.fetch = priorFetch;
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    hooks.deregister();
  }
});
