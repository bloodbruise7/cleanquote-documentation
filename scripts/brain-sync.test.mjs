import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { structure } from 'fumadocs-core/mdx-plugins';
import { createSearchAPI } from 'fumadocs-core/search/server';
import remarkMdx from 'remark-mdx';
import {
  buildCommit,
  manifestFor,
  pageUrlFor,
  sections,
  writeManifestFiles,
} from './brain-sync.mjs';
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
test('<Screenshot> JSX leaves indexed chunks, manifest hash, and static keyword index unchanged', async () => {
  const withoutShot = [
    '---',
    'title: Business Profile',
    'description: Update your business details.',
    '---',
    '',
    '## Hours',
    '',
    'Open **Settings → Business Profile** to adjust your hours.',
    '',
    '1. Pick your opening time.',
    '2. Select **Save**.',
    '',
    'Changes apply right away.',
  ].join('\n');

  const withShot = [
    '---',
    'title: Business Profile',
    'description: Update your business details.',
    '---',
    '',
    '## Hours',
    '',
    'Open **Settings → Business Profile** to adjust your hours.',
    '',
    '<Screenshot src="/docs-images/root/profile/hours.webp" alt="AltSentinelTokenXYZ showing Business Hours card" width={600} height={240} kind="crop" caption="CaptionSentinelTokenXYZ below the hours card." />',
    '',
    '1. Pick your opening time.',
    '',
    '   <Screenshot',
    '     src="/docs-images/root/profile/save.webp"',
    '     alt="InlineAltSentinelABC Save button in orange ring"',
    '     width={320}',
    '     height={100}',
    '     kind="crop"',
    '   />',
    '',
    '2. Select **Save**.',
    '',
    'Changes apply right away.',
  ].join('\n');

  const baseRows = sections(withoutShot, 'profile.mdx');
  const shotRows = sections(withShot, 'profile.mdx');
  assert.deepEqual(shotRows, baseRows);
  assert.equal(manifestFor(shotRows).hash, manifestFor(baseRows).hash);

  const stripFront = (md) => md.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
  const baseStruct = structure(stripFront(withoutShot), [remarkMdx]);
  const shotStruct = structure(stripFront(withShot), [remarkMdx]);
  assert.deepEqual(shotStruct, baseStruct);

  const serialized = JSON.stringify(shotRows) + JSON.stringify(shotStruct);
  for (const sentinel of [
    'AltSentinelTokenXYZ',
    'CaptionSentinelTokenXYZ',
    'InlineAltSentinelABC',
    'docs-images',
  ]) {
    assert.equal(serialized.includes(sentinel), false, `must not index ${sentinel}`);
  }

  const server = createSearchAPI('advanced', {
    indexes: [
      {
        id: '/docs/profile',
        title: 'Business Profile',
        description: 'Update your business details.',
        url: '/docs/profile',
        structuredData: shotStruct,
      },
    ],
  });
  const exported = await (await server.staticGET()).text();
  assert.equal(exported.includes('AltSentinelTokenXYZ'), false);
  assert.equal(exported.includes('CaptionSentinelTokenXYZ'), false);
  assert.equal(exported.includes('Business Profile'), true);
});

test('writeManifestFiles splits chunkless metadata from internal ASSETS manifest and page list', async () => {
  assert.equal(pageUrlFor('index.mdx'), '/docs');
  assert.equal(pageUrlFor('quickstart.mdx'), '/docs/quickstart');
  assert.equal(pageUrlFor('account\\index.mdx'), '/docs/account');
  assert.equal(pageUrlFor('billing/invoices.mdx'), '/docs/billing/invoices');

  const manifest = manifestFor([
    { title: 'Guide', url: '/docs/guide', body: 'Body text.' },
  ]);
  const pages = ['/docs', '/docs/guide'];
  const commit = 'f'.repeat(40);
  const dir = mkdtempSync(path.join(tmpdir(), 'cq-manifest-'));
  try {
    await writeManifestFiles({ manifest, pages, commit }, dir);
    const meta = JSON.parse(readFileSync(path.join(dir, 'docs-index-meta.json'), 'utf8'));
    assert.deepEqual(meta, {
      hash: manifest.hash,
      format: manifest.format,
      build: { commit },
    });
    assert.equal('chunks' in meta, false);

    const full = JSON.parse(
      readFileSync(path.join(dir, 'assets', 'cdn-cgi', 'docs-index.json'), 'utf8'),
    );
    assert.deepEqual(full, { ...manifest, build: { commit } });

    const writtenPages = JSON.parse(
      readFileSync(path.join(dir, 'assets', 'cdn-cgi', 'docs-pages.json'), 'utf8'),
    );
    assert.deepEqual(writtenPages, pages);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
