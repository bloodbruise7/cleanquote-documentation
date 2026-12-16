import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, beforeEach, test } from 'node:test';
import {
  isInternalAssetPath,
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

test('stripCacheBypass removes Next preview/revalidate/action bypasses while keeping session cookies and internal headers', () => {
  const req = new Request('https://documentation.thecleanquote.com/docs/quickstart', {
    headers: {
      'next-action': 'abc',
      'x-prerender-revalidate': 'xyz',
      'x-docs-manifest': manifestHash,
      cookie: '__Host-cq-support=sess1; __prerender_bypass=1; __next_preview_data=2; other=ok',
    },
  });
  const cleaned = stripCacheBypass(req);
  assert.equal(cleaned.headers.get('next-action'), null);
  assert.equal(cleaned.headers.get('x-prerender-revalidate'), null);
  assert.equal(cleaned.headers.get('x-docs-manifest'), manifestHash);
  assert.equal(cleaned.headers.get('cookie'), '__Host-cq-support=sess1; other=ok');

  const onlyBypass = stripCacheBypass(
    new Request('https://documentation.thecleanquote.com/docs', {
      headers: { cookie: '__prerender_bypass=1' },
    }),
  );
  assert.equal(onlyBypass.headers.get('cookie'), null);
});

test('loadPublishedDocPages reads from ASSETS, caches success, and fails closed without poisoning cache', async () => {
  let calls = 0;
  let mode = 'missing';
  const assets = {
    async fetch(url, init) {
      calls++;
      assert.equal(url, DOCS_PAGES_ASSET_URL);
      assert.equal(init?.redirect, 'error');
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
  for (const p of ['/cdn-cgi/docs-index.json', '/cdn-cgi/docs-pages.json', '/cdn-cgi/_next_cache/x.cache']) {
    const res = await worker.fetch(req(p), live, {});
    assert.equal(res.status, 404, p);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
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

  // 404 on unknown /docs path passes through as 404 (not turned into 503).
  globalThis.__staticAssetsTest.appFetch = async () => new Response('not found', { status: 404 });
  assert.equal((await worker.fetch(req('/docs/nonexistent'), live, {})).status, 404);
  assert.equal((await staticUnavailableResponse('/').text()).includes('temporarily unavailable'), true);
});
