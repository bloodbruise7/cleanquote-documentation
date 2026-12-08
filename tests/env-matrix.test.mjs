import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');

// JSONC: drop comments outside strings, then trailing commas.
function parseJsonc(text) {
  let out = '';
  for (let i = 0, inString = false; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') out += text[++i];
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2) + 1;
    } else out += c;
  }
  return JSON.parse(out.replace(/^﻿/, '').replace(/,(\s*[}\]])/g, '$1'));
}

function sourceFiles(dir) {
  const files = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const rel = dir + '/' + entry.name;
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && !entry.name.startsWith('.')) files.push(...sourceFiles(rel));
    } else if (/\.(mjs|js|ts|tsx)$/.test(entry.name)) files.push(rel);
  }
  return files;
}

// Every process.env.X / env.X / env?.X / cloudflareBinding('X') the runtime
// reads, plus the names the index worker checks through an array.
function namesReadBy(files) {
  const names = new Map();
  for (const file of files) {
    const text = read(file);
    for (const match of text.matchAll(/\b(?:process\.env|env)\??\.([A-Z][A-Z0-9_]+)\b/g)) {
      if (!names.has(match[1])) names.set(match[1], file);
    }
    // Bindings read from Next.js routes (lib/cloudflare-env.ts).
    for (const match of text.matchAll(/\bcloudflareBinding\(\s*'([A-Z][A-Z0-9_]+)'/g)) {
      if (!names.has(match[1])) names.set(match[1], file);
    }
    const required = /requiredEnvVars\s*=\s*\[([^\]]*)\]/.exec(text);
    if (required)
      for (const m of required[1].matchAll(/'([A-Z][A-Z0-9_]+)'/g))
        if (!names.has(m[1])) names.set(m[1], file);
  }
  return names;
}

// Rows of the markdown tables in one section: `NAME`(, `NAME`)* | Storage | ...
function documented(markdown, heading) {
  const start = markdown.indexOf(heading);
  assert.notEqual(start, -1, 'missing section ' + heading);
  const end = markdown.indexOf('\n#', start + heading.length);
  const section = markdown.slice(start, end === -1 ? undefined : end);
  const rows = new Map();
  for (const line of section.split('\n')) {
    const cells = line.split('|').map((c) => c.trim());
    if (cells.length < 4 || !cells[1].startsWith('`')) continue;
    const storage = cells[2];
    for (const m of cells[1].matchAll(/`([A-Z][A-Z0-9_]+)`/g)) rows.set(m[1], storage);
  }
  return rows;
}

const STORAGE = ['`wrangler.jsonc` var', 'Secret', 'Binding'];
const markdown = read('docs/operator-release.md');
const portal = documented(markdown, '## Portal environment matrix');
const sso = documented(markdown, '### App-origin single sign-on configuration');
const portalConfig = parseJsonc(read('wrangler.jsonc'));
const ssoConfig = parseJsonc(read('sso/wrangler.jsonc'));
const portalFiles = [
  'worker.mjs',
  ...sourceFiles('app'),
  ...sourceFiles('lib'),
];
const ssoFiles = sourceFiles('sso');
// Provided by the framework, not configured by an operator.
const frameworkNames = new Set(['NODE_ENV', 'NEXT_RUNTIME', 'NEXT_PHASE']);

test('every documented setting has exactly one storage type', () => {
  assert.ok(portal.size >= 20, 'portal matrix parsed');
  assert.ok(sso.size >= 5, 'SSO matrix parsed');
  for (const [name, storage] of [...portal, ...sso])
    assert.ok(STORAGE.includes(storage), name + ' has storage "' + storage + '"');
});

test('every setting the portal Worker reads is in the portal matrix', () => {
  const names = namesReadBy(portalFiles);
  for (const name of ['DOCS_PREVIEW_SECRET', 'PORTAL_LIVE', 'GEMINI_API_KEY', 'CF_VERSION_METADATA', 'SEMANTIC_RATE_LIMITER', 'PREVIEW_RATE_LIMITER'])
    assert.ok(names.has(name), 'scanner missed ' + name);
  for (const [name, file] of names) {
    if (frameworkNames.has(name)) continue;
    assert.ok(portal.has(name), name + ' (read in ' + file + ') is missing from the portal environment matrix');
  }
});

test('every setting the SSO Worker reads is in the SSO matrix', () => {
  const names = namesReadBy(ssoFiles);
  assert.ok(names.size >= 4, 'scanner found SSO settings');
  for (const [name, file] of names)
    assert.ok(sso.has(name), name + ' (read in ' + file + ') is missing from the SSO matrix');
});

test('committed variables and bindings match the documented storage', () => {
  const vars = Object.keys(portalConfig.vars ?? {});
  assert.ok(vars.includes('PORTAL_LIVE'));
  for (const name of vars)
    assert.equal(portal.get(name), '`wrangler.jsonc` var', name + ' must be documented as a wrangler.jsonc var');
  for (const [name, storage] of portal)
    if (storage === '`wrangler.jsonc` var')
      assert.ok(vars.includes(name), name + ' is documented as committed but is not in wrangler.jsonc vars');

  const bindings = [
    portalConfig.assets?.binding,
    portalConfig.version_metadata?.binding,
    ...(portalConfig.ratelimits ?? []).map((r) => r.name),
  ].filter(Boolean);
  assert.deepEqual(bindings.sort(), ['ASSETS', 'CF_VERSION_METADATA', 'PREVIEW_RATE_LIMITER', 'SEMANTIC_RATE_LIMITER']);
  for (const name of bindings)
    assert.equal(portal.get(name), 'Binding', name + ' must be documented as a binding');
  for (const [name, storage] of portal)
    if (storage === 'Binding') assert.ok(bindings.includes(name), name + ' is not bound in wrangler.jsonc');

  for (const name of Object.keys(ssoConfig.vars ?? {}))
    assert.equal(sso.get(name), '`wrangler.jsonc` var', name);
  assert.equal(sso.get(ssoConfig.assets.binding), 'Binding');
});

test('secrets are never committed, and deploys keep dashboard-only variables', () => {
  for (const config of [portalConfig, ssoConfig])
    for (const [name] of [...portal, ...sso])
      if ((portal.get(name) ?? sso.get(name)) === 'Secret')
        assert.equal(Object.hasOwn(config.vars ?? {}, name), false, name + ' must not be a committed var');
  assert.equal(portalConfig.keep_vars, true);
  // The owner opened the site on 2026-12-07. Changing the launch state again
  // (closing it) means changing this assertion in the same reviewed commit.
  assert.equal(portalConfig.vars.PORTAL_LIVE, 'true', 'the committed launch state is live');
  const ids = (portalConfig.ratelimits ?? []).map((r) => r.namespace_id);
  assert.equal(new Set(ids).size, ids.length, 'rate-limit namespaces are distinct');
  for (const r of portalConfig.ratelimits) assert.ok([10, 60].includes(r.simple.period));
});

test('the operator checklist names every migration in order and only the documentation project', () => {
  const start = markdown.indexOf('## Go-live checklist');
  const checklist = markdown.slice(start, markdown.indexOf('\n## ', start + 5));
  // Only the numbered "apply these" items count; prose may name applied files.
  const listed = [...checklist.matchAll(/^\s+\d+\.\s+`(\d{14}_[a-z0-9_]+)\.sql`/gm)].map((m) => m[1]);
  // Applied to the documentation project before this release. Every other
  // file in supabase/migrations must be in the checklist, in filename order,
  // so a migration added by a later merge cannot be skipped at go-live.
  const alreadyApplied = new Set([
    '20261207195526_brain',
    '20261207195529_identity',
    '20261207195627_tickets',
    '20261207200307_deployed_index',
    '20261207200824_membership_tenant_key',
    '20261207201444_support_owner_binding',
  ]);
  const onDisk = readdirSync(join(root, 'supabase/migrations'))
    .filter((name) => name.endsWith('.sql'))
    .map((name) => name.slice(0, -4))
    .sort();
  for (const name of alreadyApplied) assert.ok(onDisk.includes(name), name + ' is still on disk');
  const expected = onDisk.filter((name) => !alreadyApplied.has(name));
  assert.ok(expected.length > 0);
  assert.deepEqual(listed, expected, 'the go-live checklist lists every unapplied migration once, in filename order');
  assert.match(checklist, /dipqlymqsddvswjvmypk/);
  assert.doesNotMatch(checklist, /jdkwdtpcodpycloktvyy/);
  assert.doesNotMatch(markdown, /\?[^)\s`]*secret=/i, 'never show a secret in a query string');
});
