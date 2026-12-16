import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, beforeEach, test } from 'node:test';
import {
  guardFetchAssets,
  isBlockedExternalRequest,
  isInternalAssetPath,
  isNextDataPath,
  isStaticOnlyPath,
  staticUnavailableResponse,
  stripCacheBypass,
} from '../lib/worker-static.mjs';

const libUrl = new URL('../lib/', import.meta.url);
const stub = (source) => 'data:text/javascript,' + encodeURIComponent(source);
const manifestHash = 'a'.repeat(64);
const commit = 'b'.repeat(40);

globalThis.__staticAssetsTest = {
  cloudflare: { env: {} },
  appFetch: async () => new Response('ok', { status: 200 }),
};

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'server-only') {
      return { url: 'data:text/javascript,export default {}', shortCircuit: true };
    }
    if (specifier === '@opennextjs/cloudflare') {
      return {
        url: stub(
          'export function getCloudflareContext(){const c=globalThis.__staticAssetsTest.cloudflare;' +
            'if(!c)throw new Error("no context");return c;}',
        ),
        shortCircuit: true,
      };
    }
    if (context.parentURL?.startsWith(libUrl.href) && specifier === './cloudflare-env') {
      return { url: new URL('cloudflare-env.ts', libUrl).href, shortCircuit: true };
    }
    if (specifier === './.open-next/worker.js') {
      return {
        url: stub(
          'export default { fetch: (r, e, c) => globalThis.__staticAssetsTest.appFetch(r, e, c) }',
        ),
        shortCircuit: true,
      };
    }
    if (specifier === './.open-next/docs-index-meta.json') {
      return {
        url:
          'data:text/javascript;base64,' +
          Buffer.from(
            'export default ' +
              JSON.stringify({ hash: manifestHash, format: 'docs-input-v2', build: { commit } }),
          ).toString('base64'),
        shortCircuit: true,
      };
    }
    return next(specifier, context);
  },
});

after(() => {
  hooks.deregister();
  delete globalThis.__staticAssetsTest;
});

const {
  DOCS_PAGES_ASSET_URL,
  hasPublishedDocPage,
  loadPublishedDocPages,
  resetDocPagesCache,
} = await import('../lib/doc-pages.ts');
const { default: worker } = await import('../worker.mjs?static-assets');

beforeEach(() => {
  resetDocPagesCache();
  globalThis.__staticAssetsTest.cloudflare = { env: {} };
  globalThis.__staticAssetsTest.appFetch = async () => new Response('ok', { status: 200 });
});

test('isInternalAssetPath blocks internal cdn-cgi artifacts including encoded and traversal variants', () => {
  for (const blocked of [
    '/cdn-cgi/docs-index.json',
    '/cdn-cgi/docs-pages.json',
    '/cdn-cgi/_next_cache',
    '/cdn-cgi/_next_cache/abc/route.cache',
    '//cdn-cgi//docs-index.json',
    '/CDN-CGI/DOCS-INDEX.JSON',
    '/cdn-cgi/%64ocs-index.json',
    '/cdn-cgi/foo/%2e%2e/docs-pages.json',
    '/docs/%2e%2e/cdn-cgi/docs-index.json',
    '/cdn-cgi/%ZZ',
    '/%63dn-cgi/%ZZ',
    '/cdn-cgi/%2564ocs-index.json',
    '/%2563dn-cgi/docs-index.json',
  ]) {
    assert.equal(isInternalAssetPath(blocked), true, blocked);
  }
  for (const allowed of [
    '/',
    '/docs',
    '/docs/quickstart',
    '/docs-images/getting-started/a.webp',
    '/api/search',
    '/cdn-cgi/image/foo.png',
    '/docs/%ZZ',
  ]) {
    assert.equal(isInternalAssetPath(allowed), false, allowed);
  }
});

test('isStaticOnlyPath matches only the 4 prerendered routes', () => {
  for (const matched of [
    '/',
    '/docs',
    '/docs/',
    '/docs/quickstart',
    '/docs/billing/invoices',
    '/api/search',
    '/api/search/',
    '/sitemap.xml',
  ]) {
    assert.equal(isStaticOnlyPath(matched), true, matched);
  }
  for (const dynamic of [
    '/docs-images/foo.webp',
    '/api/semantic',
    '/api/ai',
    '/api/tickets/gaps',
    '/ask',
    '/support',
    '/admin',
    '/auth/login',
    '/robots.txt',
    '/docs/%2e%2e/admin',
  ]) {
    assert.equal(isStaticOnlyPath(dynamic), false, dynamic);
  }
});

test('isNextDataPath and isBlockedExternalRequest block _next/data rewrites and image-proxy internal asset probes', () => {
  for (const blocked of [
    '/_next/data',
    '/_next/data/',
    '/_next/data/build123/cdn-cgi/docs-index.json.json',
    '/_next/data/build123/cdn-cgi/docs-pages.json.json',
    '/_next/data/build123/cdn-cgi/_next_cache/x/%24/index.cache.json',
    '/_next/data/build123/index.json',
    '/%5fnext/data/build123/cdn-cgi/docs-index.json.json',
    '/%255fnext/data/build123/cdn-cgi/docs-index.json.json',
    '/_NEXT/DATA/build123/index.json',
    '/docs/%2e%2e/_next/data/build123/index.json',
    '/%5fnext/data/%ZZ',
  ]) {
    assert.equal(isNextDataPath(blocked), true, blocked);
    assert.equal(isBlockedExternalRequest(blocked), true, blocked);
  }

  for (const blockedUrl of [
    '/_next/image?url=/cdn-cgi/docs-index.json&w=640&q=75',
    '/_next/image?url=%2Fcdn-cgi%2Fdocs-index.json&w=640&q=75',
    '/_next/image?url=/cdn-cgi/docs-pages.json&w=640&q=75',
    '/_next/image?url=/cdn-cgi/_next_cache/x.cache&w=640&q=75',
    '/_next/image?url=/docs/%2e%2e/cdn-cgi/docs-index.json&w=640&q=75',
    '/_next/image?url=/cdn-cgi/docs-index.json%3Ffoo=1&w=640&q=75',
    '/_next/image?url=/cdn-cgi/docs-index.json%253Ffoo=1&w=640&q=75',
    '/_next/image?url=/_next/data/build123/index.json&w=640&q=75',
    '/_next/image?url=/favicon.ico&url=/cdn-cgi/docs-index.json&w=640&q=75',
    '/_next/image/?url=/cdn-cgi/docs-index.json&w=640&q=75',
    '/_next/image?url=https://documentation.thecleanquote.com/cdn-cgi/docs-index.json&w=640&q=75',
    '/cdn-cgi/image/w=100/cdn-cgi/docs-index.json',
    '/cdn-cgi/image/w=100,format=auto/cdn-cgi/_next_cache/x.cache',
    '/cdn-cgi/image/w=100/https://documentation.thecleanquote.com/cdn-cgi/docs-index.json',
  ]) {
    assert.equal(isBlockedExternalRequest(blockedUrl), true, blockedUrl);
  }

  for (const allowedUrl of [
    '/_next/static/chunks/app.js',
    '/_next/image?url=/docs-images/getting-started/a.webp&w=640&q=75',
    '/_next/image?url=/favicon-192.png&w=640&q=75',
    '/cdn-cgi/image/w=100/favicon-192.png',
    '/cdn-cgi/image/foo.png',
  ]) {
    assert.equal(isBlockedExternalRequest(allowedUrl), false, allowedUrl);
  }
});

test('stripCacheBypass removes Next cache-bypass headers and all cookies while keeping internal and RSC headers', () => {
  const req = new Request('https://documentation.thecleanquote.com/docs/quickstart', {
    headers: {
      'next-action': 'abc',
      'x-prerender-revalidate': 'xyz',
      'x-prerender-revalidate-if-generated': '1',
      'x-next-revalidate-tag-token': 'tok',
      'x-action-forwarded': '1',
      'x-docs-manifest': manifestHash,
      rsc: '1',
      cookie:
        '__Host-cq-support=sess1; __prerender_bypass=1; foo=__prerender_bypass; x__next_preview_data=2; other=ok',
    },
  });
  const cleaned = stripCacheBypass(req);
  for (const name of [
    'next-action',
    'x-prerender-revalidate',
    'x-prerender-revalidate-if-generated',
    'x-next-revalidate-tag-token',
    'x-action-forwarded',
    'cookie',
  ]) {
    assert.equal(cleaned.headers.get(name), null, name);
  }
  assert.equal(cleaned.headers.get('x-docs-manifest'), manifestHash);
  assert.equal(cleaned.headers.get('rsc'), '1');
});

test('guardFetchAssets denies docs-index.json during fetch while preserving binding identity for allowed assets', async () => {
  const calls = [];
  const rawAssets = {
    async fetch(input) {
      calls.push(typeof input === 'string' ? input : input.url ?? String(input));
      return new Response('ok', { status: 200 });
    },
  };
  const envA = guardFetchAssets({ PORTAL_LIVE: 'true', ASSETS: rawAssets });
  const envB = guardFetchAssets({ PORTAL_LIVE: 'true', ASSETS: rawAssets });
  assert.equal(envA.ASSETS, envB.ASSETS, 'WeakMap preserves binding identity per isolate');
  assert.equal(envA.PORTAL_LIVE, 'true');

  for (const denied of [
    'http://assets.local/cdn-cgi/docs-index.json',
    new URL('https://assets.local/CDN-CGI/%64ocs-index.json'),
    new Request('http://assets.local/docs/../cdn-cgi/docs-index.json'),
    'http://assets.local/%63dn-cgi/docs-index%ZZ',
    null,
  ]) {
    const res = await envA.ASSETS.fetch(denied);
    assert.equal(res.status, 404);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
  assert.equal(calls.length, 0);

  for (const allowed of [
    'http://assets.local/cdn-cgi/docs-pages.json',
    'http://assets.local/cdn-cgi/_next_cache/abc/index.cache',
    'https://assets.local/favicon.ico',
  ]) {
    const res = await envA.ASSETS.fetch(allowed);
    assert.equal(res.status, 200);
  }
  assert.equal(calls.length, 3);
});

test('loadPublishedDocPages reads from ASSETS, caches success, and fails closed without poisoning cache', async () => {
  let calls = 0;
  let mode = 'missing';
  const assets = {
    async fetch(url, init) {
      calls++;
      assert.equal(url, DOCS_PAGES_ASSET_URL);
      assert.equal(init?.redirect, 'error');
      assert.ok(init?.signal instanceof AbortSignal);
      if (mode === 'missing') return new Response('not found', { status: 404 });
      if (mode === 'throw') throw new Error('boom');
      if (mode === 'bad-json') return new Response('{', { status: 200 });
      if (mode === 'bad-shape') return Response.json(['/admin']);
      return Response.json(['/docs', '/docs/quickstart', '/docs/billing/invoices']);
    },
  };

  await assert.rejects(() => loadPublishedDocPages(undefined), /temporarily unavailable/i);
  for (const m of ['missing', 'throw', 'bad-json', 'bad-shape']) {
    mode = m;
    await assert.rejects(() => loadPublishedDocPages(assets), /temporarily unavailable/i, m);
  }
  assert.equal(calls, 4);

  // Recovery works because failures are not cached; subsequent hits reuse the cached Set.
  mode = 'ok';
  globalThis.__staticAssetsTest.cloudflare = { env: { ASSETS: assets } };
  assert.equal(await hasPublishedDocPage('/docs/billing/invoices'), true);
  assert.equal(await hasPublishedDocPage('/docs/missing'), false);
  assert.equal(await hasPublishedDocPage('/admin'), false);
  assert.equal(calls, 5);
});

test('worker.mjs fetch keeps launch gate first, blocks internal assets, enforces static-only guards, and fails closed with 503', async () => {
  const live = { PORTAL_LIVE: 'true' };
  const staged = { PORTAL_LIVE: 'false' };
  const req = (path, init) =>
    new Request('https://documentation.thecleanquote.com' + path, init);

  // Staged gate still wins over internal asset 404 and static 405.
  assert.equal((await worker.fetch(req('/cdn-cgi/docs-index.json'), staged, {})).status, 503);
  assert.equal((await worker.fetch(req('/docs/quickstart', { method: 'POST' }), staged, {})).status, 503);

  // Live requests to internal assets get 404 with security headers and never reach app.fetch.
  let appCalls = 0;
  const forwarded = [];
  globalThis.__staticAssetsTest.appFetch = async (r) => {
    appCalls++;
    forwarded.push(r);
    return new Response('ok', { status: 200 });
  };
  for (const p of [
    '/cdn-cgi/docs-index.json',
    '/cdn-cgi/docs-pages.json',
    '/cdn-cgi/_next_cache/x.cache',
    '/_next/data/build123/cdn-cgi/docs-index.json.json',
    '/_next/data/build123/index.json',
    '/_next/image?url=/cdn-cgi/docs-index.json&w=640&q=75',
    '/cdn-cgi/image/w=100/cdn-cgi/docs-index.json',
  ]) {
    const res = await worker.fetch(req(p), live, {});
    assert.equal(res.status, 404, p);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
  const headBlocked = await worker.fetch(req('/cdn-cgi/docs-index.json', { method: 'HEAD' }), live, {});
  assert.equal(headBlocked.status, 404);
  assert.equal(headBlocked.body, null);
  assert.equal((await worker.fetch(req('/_next/data/build123/index.json', { method: 'POST' }), live, {})).status, 404);
  assert.equal(appCalls, 0);

  // Non-GET/HEAD on static-only routes returns 405 without reaching app.fetch.
  const postRes = await worker.fetch(req('/api/search', { method: 'POST' }), live, {});
  assert.equal(postRes.status, 405);
  assert.equal(postRes.headers.get('allow'), 'GET, HEAD');
  assert.equal(appCalls, 0);

  // Cache-bypass headers are stripped on static-only routes; 500 becomes 503 temporarily unavailable.
  globalThis.__staticAssetsTest.appFetch = async (r) => {
    forwarded.push(r);
    return new Response('boom', { status: 500 });
  };
  const miss = await worker.fetch(
    req('/docs/quickstart', {
      headers: { 'x-prerender-revalidate': '1', cookie: '__prerender_bypass=1' },
    }),
    live,
    {},
  );
  assert.equal(forwarded[0].headers.get('x-prerender-revalidate'), null);
  assert.equal(forwarded[0].headers.get('cookie'), null);
  assert.equal(miss.status, 503);
  assert.equal(miss.headers.get('cache-control'), 'no-store');
  assert.match(await miss.text(), /temporarily unavailable/i);

  const searchMiss = await worker.fetch(req('/api/search'), live, {});
  assert.equal(searchMiss.status, 503);
  assert.match((await searchMiss.json()).error, /temporarily unavailable/i);

  const headMiss = await worker.fetch(req('/docs/quickstart', { method: 'HEAD' }), live, {});
  assert.equal(headMiss.status, 503);
  assert.equal(headMiss.body, null);

  // Thrown errors from app.fetch on static-only routes also fail closed as 503.
  globalThis.__staticAssetsTest.appFetch = async () => {
    throw new Error('stub exploded');
  };
  const thrown = await worker.fetch(req('/docs/quickstart'), live, {});
  assert.equal(thrown.status, 503);
  assert.equal(thrown.headers.get('cache-control'), 'no-store');
  assert.match(await thrown.text(), /temporarily unavailable/i);

  // 404 on unknown /docs path passes through as 404 (not turned into 503).
  globalThis.__staticAssetsTest.appFetch = async () => new Response('not found', { status: 404 });
  assert.equal((await worker.fetch(req('/docs/nonexistent'), live, {})).status, 404);
  assert.equal((await staticUnavailableResponse('/').text()).includes('temporarily unavailable'), true);

  // worker.fetch passes a guarded ASSETS binding that blocks docs-index.json to app.fetch.
  let rawAssetCalls = 0;
  let seenEnv = null;
  globalThis.__staticAssetsTest.appFetch = async (_r, e) => {
    seenEnv = e;
    const denied = await e.ASSETS.fetch('http://assets.local/cdn-cgi/docs-index.json');
    assert.equal(denied.status, 404);
    const allowed = await e.ASSETS.fetch('http://assets.local/cdn-cgi/docs-pages.json');
    assert.equal(allowed.status, 200);
    return new Response('ok', { status: 200 });
  };
  const guardedEnv = {
    PORTAL_LIVE: 'true',
    ASSETS: {
      async fetch() {
        rawAssetCalls++;
        return Response.json(['/docs']);
      },
    },
  };
  assert.equal((await worker.fetch(req('/api/ai'), guardedEnv, {})).status, 200);
  assert.equal(rawAssetCalls, 1);
  assert.equal(seenEnv.PORTAL_LIVE, 'true');
});
