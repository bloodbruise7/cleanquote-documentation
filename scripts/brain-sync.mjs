import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { structure } from 'fumadocs-core/mdx-plugins';
import remarkMdx from 'remark-mdx';
import { parse } from 'yaml';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { EMBEDDING_INPUT_FORMAT } from '../lib/brain-gemini.ts';

export function sections(markdown, relativePath) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown);
  if (!front) throw new Error('Missing front matter for ' + relativePath);
  const meta = parse(front[1]);
  if (!meta?.title || typeof meta.title !== 'string')
    throw new Error('Missing title for ' + relativePath);
  const slug = relativePath
    .replaceAll('\\', '/')
    .replace(/\.mdx$/, '')
    .split('/');
  if (slug.at(-1) === 'index') slug.pop();
  const url = ['', 'docs', ...slug.map(encodeURIComponent)].join('/');
  const data = structure(markdown.slice(front[0].length), [remarkMdx]);
  const titles = new Map(data.headings.map((h) => [h.id, h.content]));
  const grouped = new Map();
  if (typeof meta.description === 'string') grouped.set('', [meta.description]);
  for (const item of data.contents) {
    const anchor = item.heading || '';
    if (!grouped.has(anchor)) grouped.set(anchor, []);
    grouped.get(anchor).push(item.content);
  }
  const rows = [];
  for (const [anchor, parts] of grouped) {
    const title = anchor ? meta.title + ' — ' + titles.get(anchor) : meta.title;
    let remaining = parts.join('\n').trim();
    while (remaining) {
      let end = Math.min(remaining.length, 2600);
      if (end < remaining.length) {
        const space = remaining.lastIndexOf(' ', end);
        if (space > 1300) end = space;
      }
      rows.push({
        title,
        url: url + (anchor ? '#' + encodeURIComponent(anchor) : ''),
        body: remaining.slice(0, end),
      });
      remaining = remaining.slice(end).trimStart();
    }
  }
  return rows;
}
async function readDir(root, dir = root) {
  const rows = [];
  for (const item of (await readdir(dir, { withFileTypes: true })).sort(
    (a, b) => a.name.localeCompare(b.name),
  )) {
    const full = path.join(dir, item.name);
    if (item.isDirectory()) rows.push(...(await readDir(root, full)));
    else if (item.isFile() && item.name.endsWith('.mdx'))
      rows.push(
        ...sections(await readFile(full, 'utf8'), path.relative(root, full)),
      );
  }
  return rows;
}
export function manifestFor(rows) {
  if (!rows.length) throw new Error('No publishable documentation found.');
  const sha = (value) =>
    createHash('sha256').update(value, 'utf8').digest('hex');
  const chunks = rows.map(({ title, url, body }) => ({
    title,
    url,
    body,
    key: sha(JSON.stringify([EMBEDDING_INPUT_FORMAT, title, body])),
  }));
  // Includes order, URLs and text. Moved anchors reuse vectors and still trigger publication.
  return {
    hash: sha(JSON.stringify(['docs-manifest-v1', chunks])),
    format: EMBEDDING_INPUT_FORMAT,
    chunks,
  };
}
function gitHead() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return null;
  }
}
// The commit this build came from, for /admin/status: Workers Builds sets
// WORKERS_CI_COMMIT_SHA, GitHub Actions sets GITHUB_SHA, else ask git. It is
// recorded next to the manifest and never feeds the manifest hash, so a new
// commit with unchanged guides does not trigger re-indexing.
export function buildCommit(environment = process.env, head = gitHead) {
  for (const read of [
    () => environment.WORKERS_CI_COMMIT_SHA,
    () => environment.GITHUB_SHA,
    head,
  ]) {
    const value = read();
    if (typeof value === 'string' && /^[0-9a-f]{40}$/.test(value.trim()))
      return value.trim();
  }
  return null;
}
async function main() {
  const manifest = manifestFor(await readDir('content/docs'));
  if (process.argv.includes('--manifest')) {
    await mkdir('.open-next', { recursive: true });
    await writeFile(
      '.open-next/docs-index.json',
      JSON.stringify({ ...manifest, build: { commit: buildCommit() } }),
    );
  } else if (!process.argv.includes('--check')) {
    throw new Error(
      'Use --check or --manifest. The deployed Worker publishes the index.',
    );
  }
  console.log(
    manifest.chunks.length +
      ' document chunks validated, manifest ' +
      manifest.hash +
      '.',
  );
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main();
