import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');

// Every signed-in or staff surface must tell crawlers not to index it, even after
// PORTAL_LIVE=true removes the gate's blanket X-Robots-Tag header. robots.txt
// disallows these paths, but a disallowed URL can still be indexed from links.
const privateRoutes = [
  'app/ask/layout.tsx',
  'app/support/page.tsx',
  'app/admin/page.tsx',
  'app/admin/settings/page.tsx',
  'app/admin/status/page.tsx',
  'app/admin/doc-gaps/page.tsx',
  'app/auth/login/page.tsx',
];

for (const file of privateRoutes) {
  test(`${file} exports a title and robots noindex, nofollow`, () => {
    const source = read(file);
    const metadata = source.match(/export const metadata[^=]*=\s*\{([\s\S]*?)\r?\n\};/);
    assert.ok(metadata, `${file} has no metadata export`);
    assert.match(metadata[1], /title:\s*'[^']+'/, `${file} metadata has no title`);
    assert.match(
      metadata[1],
      /robots:\s*\{\s*index:\s*false,\s*follow:\s*false\s*\}/,
      `${file} metadata is not noindex, nofollow`,
    );
  });
}

function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(join(root, dir))) {
    const rel = dir + '/' + name;
    if (statSync(join(root, rel)).isDirectory()) out.push(...sourceFiles(rel));
    else if (/\.(ts|tsx|mjs)$/.test(name)) out.push(rel);
  }
  return out;
}

// Server-side calls to other origins refuse redirects (wrangler.jsonc sets
// fetch_redirect_error so workerd honours it). A browser call to this site's own
// '/api/...' is same-origin and is not covered.
test('every server-side fetch to another origin sets redirect: error', () => {
  const offenders = [];
  for (const file of [...sourceFiles('app'), ...sourceFiles('lib')]) {
    const source = read(file);
    const calls = [...source.matchAll(/(?<![\w.])fetch\(\s*([^,)]*)/g)].filter(
      (m) => !/^['"`]\//.test(m[1].trim()),
    );
    if (calls.length === 0) continue;
    const guarded = (source.match(/redirect:\s*'error'/g) ?? []).length;
    if (guarded < calls.length) offenders.push(`${file} (${calls.length} calls, ${guarded} guarded)`);
  }
  assert.deepEqual(offenders, []);
});
