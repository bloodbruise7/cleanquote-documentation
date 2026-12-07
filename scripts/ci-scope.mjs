import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const ZERO_SHA = '0000000000000000000000000000000000000000';

export function normalizePath(filePath) {
  return String(filePath).replaceAll('\\', '/').replace(/^\.\//, '').trim();
}

export function classifyFiles(files) {
  const flags = { app: false, sql: false, sso: false };

  for (const rawPath of files) {
    const file = normalizePath(rawPath);
    if (!file) continue;

    // Workflow or scope classifier changes trigger the full matrix.
    if (
      file.startsWith('.github/workflows/') ||
      file === 'scripts/ci-scope.mjs'
    ) {
      flags.app = true;
      flags.sql = true;
      flags.sso = true;
      continue;
    }

    // tests/env-matrix.test.mjs checks the release runbook against the code,
    // so editing it runs the app suite (Workers Builds runs it before deploy).
    if (file === 'docs/operator-release.md') {
      flags.app = true;
      continue;
    }

    // Operator / repository Markdown docs do not require app, SQL, or SSO builds.
    if (file === 'README.md' || /^docs\/.*\.md$/i.test(file)) {
      continue;
    }

    // Database migrations, SQL tests, and SQL fixtures run Postgres/pgvector checks.
    if (
      file.startsWith('supabase/') ||
      /^scripts\/.*fixture\.sql$/i.test(file) ||
      /\.sql$/i.test(file)
    ) {
      flags.sql = true;
      continue;
    }

    // JS/TS tests or scripts touching SQL run both app verification and Postgres checks.
    if (
      /^(?:tests|scripts)\/.*(?:db|sql)[^/]*\.(?:mjs|cjs|js|ts)$/i.test(file)
    ) {
      flags.app = true;
      flags.sql = true;
      continue;
    }

    // SSO worker, shared auth modules, and shared Node/npm dependency manifests run app + SSO.
    if (
      file.startsWith('sso/') ||
      file === 'lib/auth-sso.ts' ||
      file === 'lib/auth-membership.ts' ||
      /^tests\/(?:sso-|auth-sso|auth-membership)/.test(file) ||
      file === 'package.json' ||
      file === 'package-lock.json' ||
      file === '.node-version'
    ) {
      flags.app = true;
      flags.sso = true;
      continue;
    }

    // Everything else (app/, components/, content/docs/, lib/, scripts/, tests/, worker.mjs, configs) runs app checks.
    flags.app = true;
  }

  return flags;
}

function defaultGitDiff(baseSha, headSha, cwd) {
  const output = execFileSync(
    'git',
    ['diff', '--name-only', `${baseSha}...${headSha}`],
    { cwd, encoding: 'utf8' },
  );
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function resolveScope({
  eventName = process.env.GITHUB_EVENT_NAME || '',
  baseSha = process.env.BASE_SHA || '',
  headSha = process.env.HEAD_SHA || '',
  cwd = process.cwd(),
  gitDiff = defaultGitDiff,
} = {}) {
  // workflow_dispatch, push, or any non-PR event runs every suite.
  if (eventName !== 'pull_request') {
    return {
      app: true,
      sql: true,
      sso: true,
      reason: `full-run:${eventName || 'manual'}`,
      files: [],
    };
  }

  if (!baseSha || !headSha || baseSha === ZERO_SHA || headSha === ZERO_SHA) {
    return {
      app: true,
      sql: true,
      sso: true,
      reason: 'full-run:missing-refs',
      files: [],
    };
  }

  try {
    const files = gitDiff(baseSha, headSha, cwd);
    const flags = classifyFiles(files);
    return { ...flags, reason: 'pull_request', files };
  } catch (error) {
    console.warn(
      `ci-scope: failed to diff ${baseSha}...${headSha}, falling back to full CI run (${error.message})`,
    );
    return {
      app: true,
      sql: true,
      sso: true,
      reason: 'full-run:diff-error',
      files: [],
    };
  }
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--event' && argv[i + 1]) opts.eventName = argv[++i];
    else if (argv[i] === '--base' && argv[i + 1]) opts.baseSha = argv[++i];
    else if (argv[i] === '--head' && argv[i + 1]) opts.headSha = argv[++i];
  }
  return opts;
}

function main() {
  const result = resolveScope(parseCliArgs(process.argv.slice(2)));
  const lines = [
    `app=${result.app}`,
    `sql=${result.sql}`,
    `sso=${result.sso}`,
  ];
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n', 'utf8');
  }
  console.log(
    `ci-scope (${result.reason}, ${result.files.length} changed files): ${lines.join(' ')}`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
