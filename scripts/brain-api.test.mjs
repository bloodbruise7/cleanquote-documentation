import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampComposedAnswer,
  verifiedCitations,
} from '../lib/brain-grounding.ts';
import { readBoundedJson } from '../lib/brain-input.ts';
import { tokenizePassage } from '../lib/brain-passage.ts';

const src = {
  title: 'Invite staff — Choose a role',
  url: '/docs/invite-staff#choose-a-role',
  body:
    "Open **Settings → Team Members**. Choose **Office Staff** for someone who prepares quotes.\n1. Check **Team Member Quota** for available capacity.\n2. Enter the person's first name, last name, and email.",
};

test('citations normalize Markdown, whitespace, curly quotes and list bullets while preserving original source markup', () => {
  // Exact match still works and ignores untrusted model URL.
  const exact = {
    source: 0,
    text: 'Open **Settings → Team Members**.',
    url: 'https://unrelated.test',
  };
  assert.deepEqual(verifiedCitations({ quotes: [exact] }, [src]), [
    {
      title: src.title,
      url: src.url,
      passage: 'Open **Settings → Team Members**.',
    },
  ]);

  // Quote without ** matches a body that has ** and preserves original ** in stored passage.
  assert.deepEqual(
    verifiedCitations(
      {
        quotes: [
          {
            source: 0,
            text: 'Open Settings → Team Members. Choose Office Staff for someone who prepares quotes.',
          },
        ],
      },
      [src],
    ),
    [
      {
        title: src.title,
        url: src.url,
        passage:
          'Open **Settings → Team Members**. Choose **Office Staff** for someone who prepares quotes.',
      },
    ],
  );

  // Quote with collapsed newline, curly apostrophe, and stripped list numbers matches body with \n.
  assert.deepEqual(
    verifiedCitations(
      {
        quotes: [
          {
            source: 0,
            text: 'Check Team Member Quota for available capacity. Enter the person’s first name, last name, and email.',
          },
        ],
      },
      [src],
    ),
    [
      {
        title: src.title,
        url: src.url,
        passage:
          "Check **Team Member Quota** for available capacity.\n2. Enter the person's first name, last name, and email.",
      },
    ],
  );

  // Quote starting right on a bold span keeps balanced ** markers.
  assert.deepEqual(
    verifiedCitations(
      {
        quotes: [
          {
            source: 0,
            text: 'Office Staff for someone who prepares quotes.',
          },
        ],
      },
      [src],
    ),
    [
      {
        title: src.title,
        url: src.url,
        passage: '**Office Staff** for someone who prepares quotes.',
      },
    ],
  );
});

test('citations drop invalid quotes individually, reject invented text, reject bad URLs/short quotes, and deduplicate', () => {
  // Invented text alone is rejected.
  assert.equal(
    verifiedCitations(
      { quotes: [{ source: 0, text: 'Invented answer not in docs.' }] },
      [src],
    ),
    null,
  );

  // One valid plus one invented/out-of-range/null quote returns only the valid one.
  const valid = {
    source: 0,
    text: 'Open Settings → Team Members.',
  };
  for (const bad of [
    { source: 0, text: 'Invented answer not in docs.' },
    { source: 4, text: 'Open Settings → Team Members.' },
    { source: 0, text: 'Short' },
    null,
  ]) {
    assert.deepEqual(verifiedCitations({ quotes: [valid, bad] }, [src]), [
      {
        title: src.title,
        url: src.url,
        passage: 'Open **Settings → Team Members**.',
      },
    ]);
  }

  // Duplicate quotes (even differing by ** markup) are deduplicated.
  assert.deepEqual(
    verifiedCitations(
      {
        quotes: [
          { source: 0, text: 'Open Settings → Team Members.' },
          { source: 0, text: 'Open **Settings → Team Members**.' },
        ],
      },
      [src],
    ),
    [
      {
        title: src.title,
        url: src.url,
        passage: 'Open **Settings → Team Members**.',
      },
    ],
  );

  // URL without anchor or outside /docs is still rejected.
  for (const badUrl of [
    '/docs/invite-staff',
    '/docs-evil#choose-a-role',
    'https://example.invalid/docs/invite-staff#choose-a-role',
  ]) {
    assert.equal(
      verifiedCitations({ quotes: [valid] }, [{ ...src, url: badUrl }]),
      null,
    );
  }
});

test('citations reject quotes made only of punctuation, table rules or Markdown markers even when the excerpt contains them', () => {
  const table = {
    title: 'Rates — Price table',
    url: '/docs/residential-cleaning-rates#price-table',
    body:
      '| Size | Rate |\n| ---------- | ---------- |\n| 1 bed | $90 |\n\nSee **Settings → Rates** ........ → → → → for more.',
  };
  for (const text of [
    '| ---------- | ---------- |',
    '----------',
    '........ → → → →',
    '**``__**``__**',
  ]) {
    assert.equal(
      verifiedCitations({ quotes: [{ source: 0, text }] }, [table]),
      null,
      `punctuation-only quote must not verify: ${text}`,
    );
  }
  // Positive control: a short quote with real words from the same table still verifies.
  assert.deepEqual(
    verifiedCitations({ quotes: [{ source: 0, text: '| 1 bed | $90 |' }] }, [table]),
    [{ title: table.title, url: table.url, passage: '| 1 bed | $90 |' }],
  );
});

test('clampComposedAnswer keeps at most 3 plain-language sentences and preserves decimals', () => {
  assert.equal(
    clampComposedAnswer(
      'Open Settings → Payments. CleanQuote charges a 1.5% fee. Click Check Status. Ignore this fourth sentence.',
      3,
    ),
    'Open Settings → Payments. CleanQuote charges a 1.5% fee. Click Check Status.',
  );
  assert.equal(clampComposedAnswer('   \n  ', 3), '');
  assert.equal(clampComposedAnswer(null, 3), '');
});

test('tokenizePassage turns **bold** into segments and keeps <script> as plain text', () => {
  assert.deepEqual(
    tokenizePassage('Open **Settings → Team Members** and choose **Office Staff**.'),
    [
      { text: 'Open ', bold: false },
      { text: 'Settings → Team Members', bold: true },
      { text: ' and choose ', bold: false },
      { text: 'Office Staff', bold: true },
      { text: '.', bold: false },
    ],
  );
  assert.deepEqual(tokenizePassage('**x**'), [{ text: 'x', bold: true }]);
  assert.deepEqual(tokenizePassage('Unclosed **Settings stays plain'), [
    { text: 'Unclosed **Settings stays plain', bold: false },
  ]);
  assert.deepEqual(
    tokenizePassage('<script>alert("xss")</script> and **<b>bold</b>**'),
    [
      { text: '<script>alert("xss")</script> and ', bold: false },
      { text: '<b>bold</b>', bold: true },
    ],
  );
  assert.deepEqual(tokenizePassage(''), []);
});

test('private API caps streamed bytes even without content length', async () => {
  const request = new Request('https://test.invalid', {
    method: 'POST',
    body: '"' + 'a'.repeat(200) + '"',
  });
  await assert.rejects(readBoundedJson(request, 50), RangeError);
});
