import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { after, beforeEach, test } from 'node:test';
import { createSearchAPI } from 'fumadocs-core/search/server';
import { staticClient } from 'fumadocs-core/search/client/orama-static';

const lib = new URL('../lib/', import.meta.url);
const stub = (source) => 'data:text/javascript,' + encodeURIComponent(source);
globalThis.__semanticTest = { matches: [], cloudflare: { env: {} } };
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@/lib/brain')
      return {
        url: stub(
          'export async function matches(q){const t=globalThis.__semanticTest;t.matches.push(q);' +
            'return [{title:"Connect Stripe",url:"/docs/connect-stripe",body:"Open Settings and connect Stripe.",score:0.9}];}',
        ),
        shortCircuit: true,
      };
    if (specifier === '@opennextjs/cloudflare')
      return {
        url: stub(
          'export function getCloudflareContext(){const c=globalThis.__semanticTest.cloudflare;' +
            'if(!c)throw new Error("no context");return c;}',
        ),
        shortCircuit: true,
      };
    if (specifier.startsWith('@/lib/'))
      return { url: new URL(specifier.slice(6) + '.ts', lib).href, shortCircuit: true };
    return next(specifier, context);
  },
});
after(() => hooks.deregister());
const { GET } = await import('../app/api/semantic/route.ts');

// A fixed one-minute window per key, like the Workers Rate Limiting binding.
function fakeLimiter(limit) {
  const used = new Map();
  const keys = [];
  return {
    keys,
    async limit({ key }) {
      keys.push(key);
      const next = (used.get(key) ?? 0) + 1;
      used.set(key, next);
      return { success: next <= limit };
    },
  };
}
const ask = (q, ip) =>
  GET(
    new Request('https://docs.example/api/semantic?q=' + encodeURIComponent(q), {
      headers: ip ? { 'cf-connecting-ip': ip } : {},
    }),
  );
beforeEach(() => {
  globalThis.__semanticTest.matches = [];
  globalThis.fetch = async (input) => {
    throw new Error('no network call expected: ' + input);
  };
});

test('/api/semantic: one client over its per-minute limit gets 429 before any Gemini or budget call', async () => {
  const limiter = fakeLimiter(20);
  globalThis.__semanticTest.cloudflare = { env: { SEMANTIC_RATE_LIMITER: limiter } };
  for (let i = 0; i < 20; i++) {
    const response = await ask('how do I connect stripe ' + i, '203.0.113.7');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).results[0].url, '/docs/connect-stripe');
  }
  assert.equal(globalThis.__semanticTest.matches.length, 20);
  const limited = await ask('how do I connect stripe again', '203.0.113.7');
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
  assert.equal(limited.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await limited.json(), { results: [] });
  assert.equal(globalThis.__semanticTest.matches.length, 20, 'no matches() call once limited');

  // Another client keeps working; a neighbour in the same IPv6 /64 does not.
  assert.equal((await ask('reset a password', '198.51.100.4')).status, 200);
  const v6 = fakeLimiter(1);
  globalThis.__semanticTest.cloudflare = { env: { SEMANTIC_RATE_LIMITER: v6 } };
  assert.equal((await ask('reset a password', '2001:db8:1:2::10')).status, 200);
  assert.equal((await ask('reset a password', '2001:db8:1:2:ffff::99')).status, 429);
  assert.equal((await ask('reset a password', '2001:db8:1:3::10')).status, 200);

  // Keys are 32 hex characters (a SHA-256 prefix), never an address.
  for (const key of [...limiter.keys, ...v6.keys]) assert.match(key, /^[a-f0-9]{32}$/);
});

test('/api/semantic: queries that never reach Gemini do not use up the client limit', async () => {
  const limiter = fakeLimiter(1);
  globalThis.__semanticTest.cloudflare = { env: { SEMANTIC_RATE_LIMITER: limiter } };
  for (const q of ['', 'ab', 'x'.repeat(257)])
    assert.deepEqual(await (await ask(q, '203.0.113.9')).json(), { results: [] });
  assert.equal(limiter.keys.length, 0);
  assert.equal((await ask('invoice reminders', '203.0.113.9')).status, 200);
});

test('/api/semantic: a failing limiter fails closed; no binding leaves only the global budget', async () => {
  globalThis.__semanticTest.cloudflare = {
    env: { SEMANTIC_RATE_LIMITER: { limit: async () => { throw new Error('down'); } } },
  };
  let response = await ask('invoice reminders', '203.0.113.9');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { results: [] });
  assert.equal(globalThis.__semanticTest.matches.length, 0);

  globalThis.__semanticTest.cloudflare = { env: { SEMANTIC_RATE_LIMITER: 'not-a-binding' } };
  response = await ask('invoice reminders', '203.0.113.9');
  assert.deepEqual(await response.json(), { results: [] });
  assert.equal(globalThis.__semanticTest.matches.length, 0);

  // next dev / no Worker context: matches() still enforces docs_take_budget.
  globalThis.__semanticTest.cloudflare = null;
  response = await ask('invoice reminders', '203.0.113.9');
  assert.equal(response.status, 200);
  assert.equal(globalThis.__semanticTest.matches.length, 1);
});

test('the search route is a static export and both search UIs use the static client', () => {
  const route = readFileSync(new URL('../app/api/search/route.ts', import.meta.url), 'utf8');
  assert.match(route, /export const revalidate = false;/);
  assert.match(route, /export const \{ staticGET: GET \} = createFromSource\(source\);/);
  const guide = readFileSync(new URL('../components/guide-search.tsx', import.meta.url), 'utf8');
  assert.match(guide, /staticClient\(\{ from: KEYWORD_INDEX_URL \}\)/);
  assert.doesNotMatch(guide, /api\/search\?query=/);
  const dialog = readFileSync(new URL('../components/search-dialog.tsx', import.meta.url), 'utf8');
  assert.match(dialog, /type: 'static',\s*from: KEYWORD_INDEX_URL/);
  assert.doesNotMatch(dialog, /type: 'fetch'/);
});

test('the static client returns exactly what the per-request route returned', async () => {
  const pages = [
    {
      id: '/docs/connect-stripe',
      title: 'Connect Stripe for card and bank payments',
      description: 'Complete Stripe onboarding and enable ACH bank transfers.',
      url: '/docs/connect-stripe',
      breadcrumbs: ['Getting started'],
      structuredData: {
        headings: [{ id: 'connect-your-account', content: 'Connect your account' }],
        contents: [
          { heading: 'connect-your-account', content: 'Open Settings → Payments and choose Connect Stripe Account.' },
          { heading: undefined, content: 'Stripe handles card and bank payments.' },
        ],
      },
    },
    {
      id: '/docs/send-invoices',
      title: 'Send invoices',
      description: 'Email an invoice to a customer.',
      url: '/docs/send-invoices',
      structuredData: {
        headings: [{ id: 'payment-links', content: 'Payment links' }],
        contents: [{ heading: 'payment-links', content: 'Invoices include a pay link when Stripe is connected.' }],
      },
    },
    {
      id: '/docs/schedule',
      title: 'Schedule a cleaning',
      url: '/docs/schedule',
      structuredData: { headings: [], contents: [{ heading: undefined, content: 'Pick a date and a team.' }] },
    },
  ];
  const server = createSearchAPI('advanced', { indexes: pages });
  const exported = await (await server.staticGET()).json();
  globalThis.fetch = async (input) => {
    assert.equal(String(input), '/api/search-fixture');
    return Response.json(exported);
  };
  const client = staticClient({ from: '/api/search-fixture' });
  for (const query of ['stripe', 'invoice', 'team', 'nothing-matches-this']) {
    const before = await (
      await server.GET(new Request('https://docs.example/api/search?query=' + query))
    ).json();
    // Compared as JSON: the route serialized its rows, dropping undefined fields.
    const now = JSON.parse(JSON.stringify(await client.search(query)));
    assert.deepEqual(now, before, query);
  }
  const stripePages = (await client.search('stripe'))
    .filter((row) => row.type === 'page')
    .map((row) => row.url);
  assert.deepEqual(stripePages.sort(), ['/docs/connect-stripe', '/docs/send-invoices']);
});
