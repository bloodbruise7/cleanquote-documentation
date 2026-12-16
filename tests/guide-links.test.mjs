// Every internal link in a guide must point at a guide that exists.
// Guides link to each other with absolute `/docs/...` paths (Markdown links or
// href attributes). A typo or a link to a guide that was never written renders
// as a 404 for customers, and nothing else in `npm run verify` catches it.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const docsDir = join(root, 'content', 'docs');

function guides(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...guides(full));
    else if (name.endsWith('.mdx')) out.push(full);
  }
  return out;
}

// Strip fenced and inline code so example snippets are not treated as links.
function withoutCode(text) {
  return text.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
}

export function internalLinks(text) {
  const body = withoutCode(text);
  const links = [];
  for (const match of body.matchAll(/\]\((\/docs(?:\/[^)\s#?]*)?)[^)]*\)/g))
    links.push(match[1]);
  for (const match of body.matchAll(/href=["'](\/docs(?:\/[^"'\s#?]*)?)[^"']*["']/g))
    links.push(match[1]);
  return links;
}

export function resolves(link) {
  const path = link.replace(/^\/docs\/?/, '').replace(/\/$/, '');
  if (path === '') return existsSync(join(docsDir, 'index.mdx'));
  const base = join(docsDir, ...path.split('/'));
  return (
    existsSync(base + '.mdx') ||
    existsSync(join(base, 'index.mdx')) ||
    existsSync(join(base, 'meta.json'))
  );
}

test('internalLinks finds Markdown and href links and ignores code', () => {
  const sample = [
    'See [a](/docs/quotes/send-and-track-quotes) and [b](/docs/clients#x).',
    '<a href="/docs/reports">r</a> and [ext](https://example.com/docs/x).',
    '`[c](/docs/not-a-link)` and',
    '```',
    '[d](/docs/also-not-a-link)',
    '```',
  ].join('\n');
  assert.deepEqual(internalLinks(sample), [
    '/docs/quotes/send-and-track-quotes',
    '/docs/clients',
    '/docs/reports',
  ]);
});

test('every /docs link in a guide points at an existing guide or folder', () => {
  const broken = [];
  for (const file of guides(docsDir)) {
    const text = readFileSync(file, 'utf8');
    for (const link of internalLinks(text))
      if (!resolves(link))
        broken.push(`${relative(root, file).split(sep).join('/')} -> ${link}`);
  }
  assert.deepEqual(broken, [], `Broken guide links:\n${broken.join('\n')}`);
});
