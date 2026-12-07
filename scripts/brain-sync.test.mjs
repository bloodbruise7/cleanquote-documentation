import assert from 'node:assert/strict';
import test from 'node:test';
import { sections } from './brain-sync.mjs';
test('uses Fumadocs duplicate heading anchors, excludes fenced fake headings, maps index routes', () => {
  const md = [
    '---',
    'title: Help',
    'description: Overview',
    '---',
    '## Billing',
    'First paragraph.',
    '## Billing',
    'Second paragraph.',
    '```text',
    '## Fake',
    '```',
  ].join('\n');
  const rows = sections(md, 'account/index.mdx');
  assert.deepEqual(
    rows.map((r) => r.url),
    ['/docs/account', '/docs/account#billing', '/docs/account#billing-1'],
  );
  assert.match(rows[2].body, /Second paragraph/);
});
