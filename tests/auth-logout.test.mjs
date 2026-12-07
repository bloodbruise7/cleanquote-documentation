import assert from 'node:assert/strict';
import { createRequire, registerHooks } from 'node:module';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const { NextRequest } = require('next/server');
const lib = new URL('../lib/', import.meta.url);
const emptyModule = 'data:text/javascript,export default {}';

test('logout confirms database revocation, clears handoff cookies, and rejects other origins', async () => {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'server-only') return { url: emptyModule, shortCircuit: true };
      if (specifier.startsWith('@/lib/')) return { url: new URL(specifier.slice(6) + '.ts', lib).href, shortCircuit: true };
      if (['./auth-navigation', './auth-assertion', './db'].includes(specifier) && context.parentURL?.startsWith(lib.href))
        return { url: new URL(specifier + '.ts', lib).href, shortCircuit: true };
      if (specifier === 'next/server' || specifier === 'next/headers') return next(specifier + '.js', context);
      return next(specifier, context);
    }
  });
  const priorFetch = globalThis.fetch;
  const env = { DOCS_ORIGIN: 'https://docs.example', DOCS_SUPABASE_URL: 'https://dipqlymqsddvswjvmypk.supabase.co', DOCS_SUPABASE_SERVICE_ROLE_KEY: 'local-test-only' };
  const previous = Object.fromEntries(Object.keys(env).map(k => [k, process.env[k]]));
  try {
    Object.assign(process.env, env);
    const { POST } = await import('../app/auth/logout/route.ts');
    const token = Buffer.alloc(32, 17).toString('base64url');
    const request = (origin) => new NextRequest(env.DOCS_ORIGIN + '/auth/logout', {
      method: 'POST', headers: { origin, cookie: '__Host-cq-support=' + token }
    });
    let calls = 0;
    globalThis.fetch = async (url, init) => {
      calls++;
      assert.equal(url.origin, env.DOCS_SUPABASE_URL);
      assert.equal(url.pathname, '/rest/v1/portal_sessions');
      assert.match(url.searchParams.get('token_hash'), /^eq\.[0-9a-f]{64}$/);
      assert.equal(init.method, 'PATCH');
      // A fixed past instant: revocation never depends on this Worker's
      // clock agreeing with the database's (a sliding session must not revive).
      assert.equal(JSON.parse(init.body).expires_at, new Date(0).toISOString());
      return new Response(null, { status: 204 });
    };
    assert.equal((await POST(request('https://another.example'))).status, 403);
    assert.equal(calls, 0);
    const out = await POST(request(env.DOCS_ORIGIN));
    assert.equal(calls, 1);
    assert.equal(out.status, 303);
    assert.equal(out.headers.get('location'), env.DOCS_ORIGIN + '/');
    for (const name of ['__Host-cq-support', '__Host-cq-support-state', '__Host-cq-support-return']) {
      assert.equal(out.cookies.get(name).value, '');
      assert.equal(out.cookies.get(name).maxAge, 0);
    }
    globalThis.fetch = async () => { throw new Error('simulated storage outage'); };
    const unavailable = await POST(request(env.DOCS_ORIGIN));
    assert.equal(unavailable.status, 503);
    assert.equal(unavailable.headers.get('set-cookie'), null);
  } finally {
    globalThis.fetch = priorFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    hooks.deregister();
  }
});
