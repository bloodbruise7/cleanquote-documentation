import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCommit, manifestFor, sections } from './brain-sync.mjs';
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
test('records the build commit next to the manifest without changing its hash', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const c = 'c'.repeat(40);
  const noGit = () => null;
  assert.equal(buildCommit({ WORKERS_CI_COMMIT_SHA: a, GITHUB_SHA: b }, () => c), a);
  assert.equal(buildCommit({ GITHUB_SHA: b }, () => c), b);
  assert.equal(buildCommit({}, () => c + String.fromCharCode(10)), c);
  assert.equal(buildCommit({ WORKERS_CI_COMMIT_SHA: 'main', GITHUB_SHA: 'abc' }, noGit), null);
  assert.equal(buildCommit({ WORKERS_CI_COMMIT_SHA: a.toUpperCase() }, noGit), null);
  let asked = false;
  buildCommit({ WORKERS_CI_COMMIT_SHA: a }, () => {
    asked = true;
    return c;
  });
  assert.equal(asked, false, 'git is only asked when CI provides no commit');
  const rows = [{ title: 'Guide', url: '/docs/guide', body: 'Body text.' }];
  assert.equal(manifestFor(rows).hash, manifestFor(rows).hash);
  assert.equal('build' in manifestFor(rows), false, 'the hash input never includes the commit');
});
