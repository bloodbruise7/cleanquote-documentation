import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ASK_SIGN_IN_NOTE,
  SEMANTIC_DEBOUNCE_MS,
  buildAskHref,
  buildAskLabel,
  countKeywordPageHits,
  createSemanticFetcher,
  formatSearchStatus,
  isDocUrl,
  mergeSearchResults,
  normalizeKeywordResults,
  shouldFetchSemantic,
  stripMarkdown,
} from '../lib/search-results.ts';

// Captured directly from /api/search?query=stripe against next start
const STRIPE_API_SEARCH_FIXTURE = [
  {
    id: '/docs/connect-stripe',
    type: 'page',
    content: 'Connect Stripe for card and bank payments',
    breadcrumbs: ['Getting started'],
    url: '/docs/connect-stripe',
  },
  {
    id: '/docs/connect-stripe#4',
    content:
      'Open **Settings → Payments** and choose **Connect Stripe Account**.',
    type: 'text',
    url: '/docs/connect-stripe#connect-your-account',
  },
  {
    id: '/docs/connect-stripe#0',
    content:
      'Complete Stripe onboarding, check your account status, and enable ACH bank transfers.',
    type: 'text',
    url: '/docs/connect-stripe',
  },
  {
    id: '/docs/connect-stripe#6',
    content:
      'Select **Check Status** after finishing. Look for **Stripe Account Connected**, **Active**, and **Cards Enabled**.',
    type: 'text',
    url: '/docs/connect-stripe#connect-your-account',
  },
  {
    id: '/docs/connect-stripe#8',
    content:
      "CleanQuote charges a **1% platform fee** on card and bank payments taken through CleanQuote. Stripe's processing fees are separate. The **Card Processing Surcharge** control is a separate customer-facing setting. Connecting Stripe does not require enabling a surcharge.",
    type: 'text',
    url: '/docs/connect-stripe#check-the-fees',
  },
  {
    id: '/docs/connect-stripe#5',
    content:
      "Complete Stripe's onboarding for your business. If you leave partway through, return to **Payments** and choose **Resume Setup**.",
    type: 'text',
    url: '/docs/connect-stripe#connect-your-account',
  },
  {
    id: '/docs',
    type: 'page',
    content: 'Getting started',
    breadcrumbs: ['Getting started'],
    url: '/docs',
  },
  {
    id: '/docs#7',
    content: 'Connect Stripe to take card payments and offer bank transfers.',
    type: 'text',
    url: '/docs#accept-payments',
  },
  {
    id: '/docs/quickstart',
    type: 'page',
    content: 'Set up your cleaning business',
    breadcrumbs: ['Getting started'],
    url: '/docs/quickstart',
  },
  {
    id: '/docs/quickstart#9',
    content:
      'If customers will pay online, connect your Stripe account and confirm that it shows **Active**.',
    type: 'text',
    url: '/docs/quickstart#prepare-for-customer-work',
  },
];

test('normalizeKeywordResults strips markdown, keeps one entry per page with page title and best anchored snippet, and keeps /docs index hits', () => {
  const normalized = normalizeKeywordResults(STRIPE_API_SEARCH_FIXTURE);

  assert.equal(normalized.length, 3);
  assert.deepEqual(
    normalized.map((item) => item.pageUrl),
    ['/docs/connect-stripe', '/docs', '/docs/quickstart'],
  );

  for (const item of normalized) {
    assert.ok(!item.title.includes('*'), `Title contains '*': ${item.title}`);
    assert.ok(
      !item.snippet?.includes('*'),
      `Snippet contains '*': ${item.snippet}`,
    );
  }

  assert.equal(normalized[0].title, 'Connect Stripe for card and bank payments');
  assert.equal(
    normalized[0].url,
    '/docs/connect-stripe#connect-your-account',
  );
  assert.equal(
    normalized[0].snippet,
    'Open Settings → Payments and choose Connect Stripe Account.',
  );

  assert.equal(normalized[1].title, 'Getting started');
  assert.equal(normalized[1].url, '/docs#accept-payments');
  assert.equal(
    normalized[1].snippet,
    'Connect Stripe to take card payments and offer bank transfers.',
  );

  assert.equal(normalized[2].title, 'Set up your cleaning business');
  assert.equal(
    normalized[2].url,
    '/docs/quickstart#prepare-for-customer-work',
  );
  assert.equal(
    normalized[2].snippet,
    'If customers will pay online, connect your Stripe account and confirm that it shows Active.',
  );
});

test('normalizeKeywordResults handles text rows arriving before page rows and drops non-docs URLs', () => {
  const rows = [
    {
      type: 'text',
      url: '/docs/connect-stripe#connect-your-account',
      content: 'return to **Payments** and choose **Resume Setup**.',
    },
    {
      type: 'page',
      url: '/docs/connect-stripe',
      content: 'Connect Stripe for card and bank payments',
    },
    {
      type: 'page',
      url: '/docs/',
      content: 'Getting started',
    },
    {
      type: 'page',
      url: '/support',
      content: 'Support',
    },
    {
      type: 'page',
      url: 'https://evil.example/docs/connect-stripe',
      content: 'External',
    },
    {
      type: 'page',
      url: '/docs/../admin',
      content: 'Traversal',
    },
  ];

  const normalized = normalizeKeywordResults(rows);
  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].title, 'Connect Stripe for card and bank payments');
  assert.equal(normalized[0].url, '/docs/connect-stripe#connect-your-account');
  assert.equal(
    normalized[0].snippet,
    'return to Payments and choose Resume Setup.',
  );
  assert.equal(normalized[1].pageUrl, '/docs');
  assert.equal(normalized[1].url, '/docs');
});

test('mergeSearchResults deduplicates semantic rows against keyword pages and cleans markdown', () => {
  const keyword = normalizeKeywordResults(STRIPE_API_SEARCH_FIXTURE);
  const semantic = [
    {
      title: 'Connect Stripe for card and bank payments',
      url: '/docs/connect-stripe#offer-ach-bank-transfers',
      description: 'Use **ACH Bank Transfer** in **Payments**.',
    },
    {
      title: 'Getting started',
      url: '/docs#accept-payments',
      description: 'Set up payments.',
    },
    {
      title: 'Import customers from Jobber or a CSV',
      url: '/docs/import-customers#prepare-the-file',
      description: 'Export your **customer list** as a CSV.',
    },
    {
      title: 'Import customers duplicate',
      url: '/docs/import-customers#confirm-the-batch',
      description: 'Duplicate page should be deduplicated.',
    },
    {
      title: 'Outside URL',
      url: '/ask?q=stripe',
      description: 'Should be filtered out.',
    },
  ];

  const merged = mergeSearchResults(keyword, semantic, 6);
  assert.equal(merged.length, 4);
  assert.deepEqual(
    merged.map((item) => [item.pageUrl, item.source]),
    [
      ['/docs/connect-stripe', 'keyword'],
      ['/docs', 'keyword'],
      ['/docs/quickstart', 'keyword'],
      ['/docs/import-customers', 'semantic'],
    ],
  );
  assert.equal(
    merged[3].snippet,
    'Export your customer list as a CSV.',
  );
  assert.ok(!merged[3].snippet.includes('*'));
});

test('buildAskHref trims and caps at 256 characters, and copy helpers match the agreed wording', () => {
  assert.equal(
    buildAskHref('  how do I export payroll?  '),
    '/ask?q=' + encodeURIComponent('how do I export payroll?'),
  );
  const longQuery = 'a'.repeat(300);
  assert.equal(
    buildAskHref('  ' + longQuery + '  '),
    '/ask?q=' + encodeURIComponent('a'.repeat(256)),
  );
  assert.equal(
    buildAskLabel('how do I export payroll'),
    "Didn't find it? Ask CleanQuote AI about \u201chow do I export payroll\u201d",
  );
  assert.equal(buildAskLabel('   '), "Didn't find it? Ask CleanQuote AI");
  assert.equal(ASK_SIGN_IN_NOTE, 'Requires your CleanQuote account sign-in');
});

test('shouldFetchSemantic enforces <3 chars guard, 0 page-level hits fallback, and 3+ word trigger', () => {
  assert.ok(SEMANTIC_DEBOUNCE_MS >= 600);

  // Never for < 3 characters
  assert.equal(shouldFetchSemantic('', 0), false);
  assert.equal(shouldFetchSemantic('a', 0), false);
  assert.equal(shouldFetchSemantic('st', 0), false);
  assert.equal(shouldFetchSemantic('  ab  ', 0), false);

  // Short queries with keyword page hits stay keyword-only
  assert.equal(shouldFetchSemantic('stripe', 3), false);
  assert.equal(shouldFetchSemantic('connect stripe', 1), false);
  assert.equal(shouldFetchSemantic('a b', 1), false);

  // 0 page-level hits triggers semantic (>= 3 chars)
  assert.equal(shouldFetchSemantic('payroll', 0), true);
  assert.equal(shouldFetchSemantic('export payroll', 0), true);
  assert.equal(shouldFetchSemantic('a b', 0), true);

  // 3+ words always triggers semantic even when keyword search has page hits
  assert.equal(shouldFetchSemantic('how do I export payroll', 4), true);
  assert.equal(shouldFetchSemantic('set up stripe', 2), true);
  assert.equal(shouldFetchSemantic('  set   up   stripe  ', 1), true);

  // Page hit counting counts distinct valid doc page rows only
  assert.equal(countKeywordPageHits(STRIPE_API_SEARCH_FIXTURE), 3);
  assert.equal(
    countKeywordPageHits([
      { type: 'text', url: '/docs/connect-stripe#connect-your-account' },
      { type: 'heading', url: '/docs/connect-stripe#connect-your-account' },
    ]),
    0,
  );
});

test('createSemanticFetcher caches per distinct query, deduplicates in-flight calls, and skips <3 chars', async () => {
  let calls = 0;
  let releaseFirst;
  const fetcher = createSemanticFetcher(async (query) => {
    calls++;
    if (query === 'how do I export payroll' && releaseFirst) {
      await releaseFirst;
    }
    return [
      {
        title: 'Import customers from Jobber or a CSV',
        url: '/docs/import-customers',
        description: 'Export your customer list.',
      },
    ];
  });

  // Never calls for < 3 chars
  assert.deepEqual(await fetcher.search('st'), []);
  assert.equal(calls, 0);

  // Concurrent calls for the same query (even with spacing/casing differences) send only one request
  let resolveGate;
  releaseFirst = new Promise((resolve) => {
    resolveGate = resolve;
  });
  const p1 = fetcher.search('how do I export payroll');
  const p2 = fetcher.search('  HOW   do i export payroll  ');
  resolveGate();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(calls, 1);
  assert.equal(r1.length, 1);
  assert.deepEqual(r1, r2);

  // Subsequent repeat call hits cache
  const r3 = await fetcher.search('how do i export payroll');
  assert.equal(calls, 1);
  assert.deepEqual(r3, r1);
  assert.deepEqual(fetcher.getCached('HOW DO I EXPORT PAYROLL'), r1);

  // Empty successful results are also cached so the same miss is not re-requested
  let emptyCalls = 0;
  const emptyFetcher = createSemanticFetcher(async () => {
    emptyCalls++;
    return [];
  });
  assert.deepEqual(await emptyFetcher.search('payroll'), []);
  assert.deepEqual(await emptyFetcher.search('payroll'), []);
  assert.equal(emptyCalls, 1);
});

test('stripMarkdown, isDocUrl, and formatSearchStatus handle edge cases', () => {
  assert.equal(
    stripMarkdown('Use **ACH** and `docs_chunks` with *no* [stars](/docs) *'),
    'Use ACH and docs_chunks with no stars',
  );
  assert.equal(isDocUrl('/docs'), true);
  assert.equal(isDocUrl('/docs#accept-payments'), true);
  assert.equal(isDocUrl('/docs/connect-stripe#check-the-fees'), true);
  assert.equal(isDocUrl('/docs-extra'), false);
  assert.equal(isDocUrl('//evil.example/docs'), false);

  assert.equal(formatSearchStatus(0), 'No matching guides');
  assert.equal(formatSearchStatus(1), '1 guide found');
  assert.equal(formatSearchStatus(4), '4 guides found');
});

test('resolveSearchEnter waits for pending results instead of sending a quick Enter to the sign-in-only Ask page', async () => {
  const { resolveSearchEnter } = await import('../lib/search-results.ts');
  assert.equal(typeof resolveSearchEnter, 'function');
  const results = [
    { url: '/docs/connect-stripe#connect-your-account' },
    { url: '/docs/quickstart' },
  ];

  // "stripe" + Enter before the keyword results arrive: remember the press.
  assert.deepEqual(resolveSearchEnter('stripe', [], -1, true), { action: 'wait' });
  // Results arrived: the first result (or the highlighted one) opens.
  assert.deepEqual(resolveSearchEnter('stripe', results, -1, false), {
    action: 'navigate',
    href: '/docs/connect-stripe#connect-your-account',
  });
  assert.deepEqual(resolveSearchEnter('stripe', results, 1, false), {
    action: 'navigate',
    href: '/docs/quickstart',
  });
  assert.deepEqual(resolveSearchEnter('stripe', results, 9, false), {
    action: 'navigate',
    href: '/docs/connect-stripe#connect-your-account',
  });
  // Only a settled search with no matches goes to Ask.
  assert.deepEqual(resolveSearchEnter('  how do I export payroll  ', [], -1, false), {
    action: 'navigate',
    href: buildAskHref('how do I export payroll'),
  });
  assert.deepEqual(resolveSearchEnter('   ', results, 0, false), { action: 'none' });
});
