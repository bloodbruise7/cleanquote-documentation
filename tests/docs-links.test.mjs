// Keeps the takeover documents honest about the repository they describe:
// - every relative link (and #anchor into a Markdown file) in README.md,
//   AGENTS.md, CLAUDE.md and docs/*.md points at something that exists;
// - the go-live checklist lists every migration newer than the initial set,
//   in filename order, and names every runtime setting;
// - the README configuration table agrees with the environment matrix in
//   docs/operator-release.md (which tests/env-matrix.test.mjs checks against
//   the code).
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) =>
  readFileSync(join(root, path), 'utf8').replace(/^﻿/, '');

const documents = [
  'README.md',
  'AGENTS.md',
  'CLAUDE.md',
  ...readdirSync(join(root, 'docs'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => 'docs/' + name),
];

// The six migrations applied to the documentation project on 2026-12-07
// (docs/operator-release.md, release snapshot). Everything later must be in
// go-live step 2.
const INITIAL_MIGRATIONS = [
  '20261207195526_brain.sql',
  '20261207195529_identity.sql',
  '20261207195627_tickets.sql',
  '20261207200307_deployed_index.sql',
  '20261207200824_membership_tenant_key.sql',
  '20261207201444_support_owner_binding.sql',
];

const migrations = readdirSync(join(root, 'supabase/migrations'))
  .filter((name) => name.endsWith('.sql'))
  .sort();

// A fenced code block, including one indented inside a list item.
const FENCED = /^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm;

/** Markdown without fenced code blocks or inline code spans. */
function prose(markdown) {
  return markdown.replace(FENCED, '').replace(/`[^`\n]*`/g, '');
}

/** GitHub's heading anchor: lower case, punctuation dropped, spaces to hyphens. */
function slug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

const anchorCache = new Map();
function anchors(file) {
  if (!anchorCache.has(file)) {
    const seen = new Map();
    const set = new Set();
    const text = read(file).replace(FENCED, '');
    for (const match of text.matchAll(/^#{1,6}[ \t]+(.+?)[ \t#]*$/gm)) {
      const base = slug(match[1]);
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      set.add(count === 0 ? base : base + '-' + count);
    }
    anchorCache.set(file, set);
  }
  return anchorCache.get(file);
}

function links(markdown) {
  const found = [];
  for (const match of prose(markdown).matchAll(/!?\[[^\]\n]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g))
    found.push(match[1]);
  return found;
}

test('the takeover documents exist', () => {
  for (const file of ['README.md', 'AGENTS.md', 'CLAUDE.md', 'docs/decisions.md', 'docs/blueprint-delta.md'])
    assert.ok(existsSync(join(root, file)), file + ' is missing');
  assert.match(read('CLAUDE.md'), /^@AGENTS\.md$/m, 'CLAUDE.md imports AGENTS.md');
});

test('every relative link and Markdown anchor resolves', () => {
  const broken = [];
  let checked = 0;
  for (const file of documents) {
    for (const target of links(read(file))) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue; // https:, mailto:
      checked++;
      const [rawPath, anchor] = target.split('#');
      const path = decodeURIComponent(rawPath.split('?')[0]);
      const resolved = path
        ? normalize(join(dirname(file), path)).replaceAll('\\', '/')
        : file;
      if (resolved.startsWith('..') || !existsSync(join(root, resolved))) {
        broken.push(file + ' -> ' + target + ' (no such path)');
        continue;
      }
      if (
        anchor &&
        resolved.endsWith('.md') &&
        statSync(join(root, resolved)).isFile() &&
        !anchors(resolved).has(anchor)
      )
        broken.push(file + ' -> ' + target + ' (no heading #' + anchor + ')');
    }
  }
  assert.ok(checked > 50, 'link scan found links (' + checked + ')');
  assert.deepEqual(broken, []);
});

test('every migration file named in the documents exists', () => {
  const missing = [];
  for (const file of documents)
    for (const match of read(file).matchAll(/\b(\d{14}_[a-z0-9_]+\.sql)\b/g))
      if (!migrations.includes(match[1])) missing.push(file + ': ' + match[1]);
  assert.deepEqual(missing, []);
});

function goLiveStep(number) {
  const markdown = read('docs/operator-release.md');
  const start = markdown.indexOf('## Go-live checklist');
  assert.notEqual(start, -1, 'go-live checklist section');
  const end = markdown.indexOf('\n## ', start + 5);
  const checklist = markdown.slice(start, end === -1 ? undefined : end);
  const lines = checklist.split('\n');
  const first = lines.findIndex((line) => line.startsWith(number + '. **'));
  assert.notEqual(first, -1, 'go-live step ' + number);
  let last = lines.findIndex((line, i) => i > first && line.startsWith(number + 1 + '. **'));
  if (last === -1) last = lines.length;
  return lines.slice(first, last).join('\n');
}

test('go-live step 2 lists every migration after the initial set, in filename order', () => {
  // A backdated migration would sort into (or before) the applied set and be
  // skipped or misordered by db push, so the applied prefix is pinned too.
  const boundary = INITIAL_MIGRATIONS.at(-1);
  assert.deepEqual(
    migrations.filter((name) => name <= boundary),
    INITIAL_MIGRATIONS,
    'no new migration may sort at or before ' + boundary,
  );
  const pending = migrations.filter((name) => name > boundary);
  const listed = [...goLiveStep(2).matchAll(/^\s+\d+\.\s+`(\d{14}_[a-z0-9_]+\.sql)`\s*$/gm)].map(
    (m) => m[1],
  );
  assert.deepEqual(listed, pending, 'docs/operator-release.md go-live step 2');
});

// Rows of the markdown tables in one section: `NAME`(, `NAME`)* | Storage | ...
function tableRows(markdown, heading) {
  const start = markdown.indexOf(heading);
  assert.notEqual(start, -1, 'missing section ' + heading);
  const end = markdown.indexOf('\n#', start + heading.length);
  const section = markdown.slice(start, end === -1 ? undefined : end);
  const rows = new Map();
  for (const line of section.split('\n')) {
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length < 4 || !cells[1].startsWith('`')) continue;
    for (const m of cells[1].matchAll(/`([A-Z][A-Z0-9_]+)`/g)) rows.set(m[1], cells[2]);
  }
  return rows;
}

const matrix = tableRows(read('docs/operator-release.md'), '## Portal environment matrix');

test('go-live step 3 names every runtime setting in the environment matrix', () => {
  assert.ok(matrix.size >= 20, 'environment matrix parsed');
  const step = goLiveStep(3);
  const missing = [...matrix.keys()].filter((name) => !step.includes('`' + name + '`'));
  assert.deepEqual(missing, [], 'docs/operator-release.md go-live step 3');
});

test('the README configuration table matches the environment matrix', () => {
  const readme = tableRows(read('README.md'), '### Documentation Worker settings');
  for (const [name, where] of matrix)
    assert.equal(readme.get(name), where, name + ' in README.md "Documentation Worker settings"');
  for (const name of readme.keys())
    assert.ok(matrix.has(name), name + ' is in README.md but not in the environment matrix');
});

test('hard rules stay at the top of AGENTS.md', () => {
  const agents = read('AGENTS.md');
  const rules = agents.indexOf('## Hard rules');
  assert.notEqual(rules, -1);
  assert.equal(agents.indexOf('\n## '), rules - 1, 'Hard rules is the first section');
  for (const fact of ['jdkwdtpcodpycloktvyy', 'dipqlymqsddvswjvmypk', 'scope=local', 'npm run verify', 'npm run test:db'])
    assert.ok(agents.slice(rules).includes(fact), 'AGENTS.md hard rules mention ' + fact);
});
