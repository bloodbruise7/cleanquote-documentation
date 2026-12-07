import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parse as parseYaml } from 'yaml';
import { classifyFiles, resolveScope } from '../scripts/ci-scope.mjs';
import { asciiSort, collectSqlFiles, POSTGRES_IMAGE } from '../scripts/ci-db.mjs';
import { measureGzippedBundle } from '../scripts/check-bundle-size.mjs';

test('docs-only edits (README.md, docs/*.md) set no CI scope flags', () => {
  assert.deepEqual(classifyFiles(['README.md']), {
    app: false,
    sql: false,
    sso: false,
  });
  assert.deepEqual(classifyFiles(['docs/portal-sign-in.md', 'docs/support-email.md']), {
    app: false,
    sql: false,
    sso: false,
  });
});

test('the release runbook runs app checks because tests/env-matrix.test.mjs reads it', () => {
  assert.deepEqual(classifyFiles(['docs/operator-release.md']), {
    app: true,
    sql: false,
    sso: false,
  });
});

test('content/docs MDX edits trigger app only', () => {
  assert.deepEqual(classifyFiles(['content/docs/quickstart.mdx']), {
    app: true,
    sql: false,
    sso: false,
  });
});

test('SQL migrations, supabase tests, and SQL fixtures trigger sql only', () => {
  assert.deepEqual(
    classifyFiles(['supabase/migrations/20261207195526_brain.sql']),
    { app: false, sql: true, sso: false },
  );
  assert.deepEqual(classifyFiles(['supabase/tests/tickets.sql']), {
    app: false,
    sql: true,
    sso: false,
  });
  assert.deepEqual(classifyFiles(['scripts/brain-fixture.sql']), {
    app: false,
    sql: true,
    sso: false,
  });
});

test('JS/TS tests and scripts touching SQL trigger app + sql', () => {
  assert.deepEqual(classifyFiles(['tests/db-regression.test.mjs']), {
    app: true,
    sql: true,
    sso: false,
  });
  assert.deepEqual(classifyFiles(['scripts/ci-db.mjs']), {
    app: true,
    sql: true,
    sso: false,
  });
});

test('SSO paths, shared auth libs, and package-lock.json trigger app + sso', () => {
  assert.deepEqual(classifyFiles(['sso/worker.mjs']), {
    app: true,
    sql: false,
    sso: true,
  });
  assert.deepEqual(classifyFiles(['lib/auth-sso.ts']), {
    app: true,
    sql: false,
    sso: true,
  });
  assert.deepEqual(classifyFiles(['lib/auth-membership.ts']), {
    app: true,
    sql: false,
    sso: true,
  });
  assert.deepEqual(classifyFiles(['package-lock.json']), {
    app: true,
    sql: false,
    sso: true,
  });
});

test('workflow edits trigger all flags', () => {
  assert.deepEqual(classifyFiles(['.github/workflows/ci.yml']), {
    app: true,
    sql: true,
    sso: true,
  });
  assert.deepEqual(classifyFiles(['scripts/ci-scope.mjs']), {
    app: true,
    sql: true,
    sso: true,
  });
});

test('resolveScope sets all flags for workflow_dispatch, push, and diff failures, and uses gitDiff for PRs', () => {
  for (const eventName of ['workflow_dispatch', 'push']) {
    const scope = resolveScope({ eventName });
    assert.deepEqual(
      { app: scope.app, sql: scope.sql, sso: scope.sso },
      { app: true, sql: true, sso: true },
    );
  }

  const prDocs = resolveScope({
    eventName: 'pull_request',
    baseSha: '1111111111111111111111111111111111111111',
    headSha: '2222222222222222222222222222222222222222',
    gitDiff: () => ['README.md', 'docs/support-email.md'],
  });
  assert.deepEqual(
    { app: prDocs.app, sql: prDocs.sql, sso: prDocs.sso },
    { app: false, sql: false, sso: false },
  );

  const prFallback = resolveScope({
    eventName: 'pull_request',
    baseSha: '1111111111111111111111111111111111111111',
    headSha: '2222222222222222222222222222222222222222',
    gitDiff: () => {
      throw new Error('simulated shallow clone');
    },
  });
  assert.deepEqual(
    { app: prFallback.app, sql: prFallback.sql, sso: prFallback.sso },
    { app: true, sql: true, sso: true },
  );
});

test('ci-db discovers migrations and fixtures in deterministic ASCII order and pins pgvector image by digest', () => {
  assert.match(POSTGRES_IMAGE, /^public\.ecr\.aws\/supabase\/postgres@sha256:[0-9a-f]{64}$/);
  const { migrations, fixtures } = collectSqlFiles(process.cwd());
  assert.ok(migrations.length >= 7);
  assert.deepEqual(migrations, asciiSort(migrations));
  assert.ok(fixtures.some((f) => f === 'supabase/tests/tickets.sql'));
  assert.ok(fixtures.some((f) => f === 'supabase/tests/owner_binding.sql'));
  assert.ok(fixtures.some((f) => f === 'supabase/tests/sso_redemption.sql'));
  assert.ok(fixtures.some((f) => f === 'scripts/brain-fixture.sql'));
  assert.ok(fixtures.some((f) => f === 'scripts/brain-index-fixture.sql'));
});

test('consolidated ci.yml is the sole workflow, has no BOM, parses, and enforces cost/safety guardrails', () => {
  const workflowFiles = readdirSync(path.join(process.cwd(), '.github', 'workflows'));
  assert.deepEqual(workflowFiles, ['ci.yml']);

  const raw = readFileSync(path.join(process.cwd(), '.github', 'workflows', 'ci.yml'));
  assert.equal(
    raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf,
    false,
    'ci.yml must not start with a UTF-8 BOM',
  );

  const parsed = parseYaml(raw.toString('utf8'));
  assert.equal(parsed.on.push, undefined, 'ci.yml must not trigger on push to main');
  assert.deepEqual(parsed.on.pull_request.branches, ['main']);
  assert.deepEqual(parsed.on.pull_request.types, [
    'opened',
    'synchronize',
    'reopened',
    'ready_for_review',
  ]);
  assert.ok('workflow_dispatch' in parsed.on);
  assert.equal(parsed.permissions?.contents, 'read');
  assert.equal(parsed.concurrency?.['cancel-in-progress'], true);
  assert.deepEqual(Object.keys(parsed.jobs), ['ci']);
  assert.match(parsed.jobs.ci.if, /draft == false/);
  assert.ok(parsed.jobs.ci['timeout-minutes'] > 0);
  const checkout = parsed.jobs.ci.steps.find((s) =>
    String(s.uses || '').startsWith('actions/checkout@'),
  );
  assert.equal(checkout?.with?.['persist-credentials'], false);
});

test('measureGzippedBundle enforces gzipped MiB budgets', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cq-bundle-'));
  try {
    const file = path.join(dir, 'worker.js');
    writeFileSync(file, 'console.log("hello");\n'.repeat(100), 'utf8');
    const ok = measureGzippedBundle(file, 1);
    assert.equal(ok.withinBudget, true);
    const over = measureGzippedBundle(file, 0.00001);
    assert.equal(over.withinBudget, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
