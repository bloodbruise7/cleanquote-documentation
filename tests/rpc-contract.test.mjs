// PostgREST picks an RPC by the exact set of JSON keys in the request body, so
// a renamed SQL parameter (or a call that sends a stale key) fails only against
// the real database: route tests mock rpc(). This checks every literal call
// site in the Worker code against the current signature, i.e. the last
// definition across supabase/migrations applied in filename order.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');

function splitTopLevel(text, separator = ',') {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
    else if (c === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

function balanced(text, open) {
  const pairs = { '(': ')', '{': '}' };
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === text[open]) depth++;
    else if (text[i] === pairs[text[open]]) {
      depth--;
      if (depth === 0) return text.slice(open + 1, i);
    }
  }
  throw new Error('unbalanced at ' + open);
}

/** name -> [{ name, hasDefault }] for the live definition of each public function. */
function sqlSignatures() {
  const dir = join(root, 'supabase/migrations');
  const live = new Map();
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    const sql = readFileSync(join(dir, file), 'utf8').replace(/--[^\n]*/g, '');
    const re = /\b(create\s+(?:or\s+replace\s+)?function|drop\s+function(?:\s+if\s+exists)?)\s+public\.([a-z0-9_]+)\s*\(/gi;
    for (const m of sql.matchAll(re)) {
      if (/^drop/i.test(m[1])) {
        live.delete(m[2]);
        continue;
      }
      const args = splitTopLevel(balanced(sql, m.index + m[0].length - 1)).map((arg) => ({
        name: arg.split(/\s+/)[0].replace(/"/g, ''),
        hasDefault: /\bdefault\b|=/i.test(arg),
      }));
      live.set(m[2], args);
    }
  }
  return live;
}

function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const rel = dir + '/' + entry.name;
    if (entry.isDirectory()) out.push(...sourceFiles(rel));
    else if (/\.(ts|tsx|mjs)$/.test(entry.name) && !entry.name.endsWith('.test.mjs')) out.push(rel);
  }
  return out;
}

/** Top-level keys of an object literal body (shorthand, `key:`, or `'key':`). */
function literalKeys(body) {
  return splitTopLevel(body).map((part) => {
    if (part.startsWith('...')) return part; // checked by the dynamic test below
    const m = /^(?:'([a-z_]+)'|([A-Za-z_$][\w$]*))\s*(?::|$)/.exec(part);
    assert.ok(m, 'unparsed object entry: ' + part.slice(0, 60));
    return m[1] ?? m[2];
  });
}

/** Every rpc call whose function name and argument object are literals. */
function callSites() {
  const calls = [];
  const files = ['worker.mjs', ...sourceFiles('lib'), ...sourceFiles('app')];
  for (const file of files) {
    const text = read(file);
    // rpc('x', {..}) / rpc<T>('x', {..}) / deps.rpc('x', {..}) / runRpc(env, 'x', {..})
    const helper = /\b(?:rpc|runRpc)(?:<[^>()]*(?:<[^>]*>)?[^>()]*>)?\(\s*(?:env,\s*)?'([a-z_]+)'\s*,\s*\{/g;
    for (const m of text.matchAll(helper))
      calls.push({ file, name: m[1], keys: literalKeys(balanced(text, m.index + m[0].length - 1)) });
    // docsDb('rpc/x', { ... body: JSON.stringify({ .. }) }) or body: '{}'
    const direct = /docsDb\(\s*'rpc\/([a-z_]+)'\s*,\s*\{/g;
    for (const m of text.matchAll(direct)) {
      const init = balanced(text, m.index + m[0].length - 1);
      const json = /body:\s*JSON\.stringify\(\s*\{/.exec(init);
      if (json) calls.push({ file, name: m[1], keys: literalKeys(balanced(init, json.index + json[0].length - 1)) });
      else if (/body:\s*'\{\}'/.test(init)) calls.push({ file, name: m[1], keys: [] });
      else assert.fail(file + ': cannot read the body of rpc/' + m[1]);
    }
  }
  return calls;
}

test('every literal RPC call sends exactly the parameters of the live SQL signature', () => {
  const live = sqlSignatures();
  const calls = callSites();
  assert.ok(calls.length >= 29, 'found ' + calls.length + ' call sites; the scanner is too narrow');
  for (const { file, name, keys } of calls) {
    if (keys.some((key) => key.startsWith('...'))) {
      assert.deepEqual([file, name], ['lib/brain-index-worker.mjs', 'docs_next_index_batch'], 'unexpected spread in an RPC body');
      continue;
    }
    const args = live.get(name);
    assert.ok(args, `${file}: public.${name} is not defined by any migration`);
    const params = new Set(args.map((a) => a.name));
    for (const key of keys)
      assert.ok(params.has(key), `${file}: ${name} has no parameter "${key}" (has ${[...params].join(', ') || 'none'})`);
    for (const arg of args)
      if (!arg.hasDefault)
        assert.ok(keys.includes(arg.name), `${file}: ${name} call omits required "${arg.name}"`);
  }
});

test('the dynamic RPC call sites use names and keys the migrations define', () => {
  const live = sqlSignatures();
  const keysOf = (name) => live.get(name)?.map((a) => a.name);
  // app/api/ai/gaps/route.ts builds (name, body) per action.
  assert.deepEqual(keysOf('docs_claim_gap'), []);
  assert.deepEqual(keysOf('docs_return_gap_to_review'), ['gap_id', 'token']);
  assert.deepEqual(keysOf('docs_finish_gap'), ['gap_id', 'token', 'next_status', 'pull_url']);
  const gaps = read('app/api/ai/gaps/route.ts');
  assert.match(gaps, /name = 'docs_return_gap_to_review';\s*body = \{ gap_id: id, token \};/);
  assert.match(gaps, /name = 'docs_finish_gap';\s*body = \{ gap_id: id, token, next_status: 'pr_opened', pull_url: url \};/);
  // lib/brain-index-worker.mjs spreads a shared target into docs_next_index_batch.
  assert.deepEqual(
    [...keysOf('docs_next_index_batch')].sort(),
    ['p_format', 'p_hash', 'p_manifest', 'p_model', 'p_tick'],
  );
  const index = read('lib/brain-index-worker.mjs');
  for (const key of ['p_tick', 'p_hash', 'p_model', 'p_format']) assert.match(index, new RegExp('\\b' + key + ':'));
  assert.match(index, /'docs_next_index_batch', \{ \.\.\.target, p_manifest: chunks \}/);
  // lib/ops-retention.mjs posts '{}' to docs_retention_sweep.
  assert.deepEqual(keysOf('docs_retention_sweep'), []);
});
