import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Supabase PostgreSQL 17.6.1.165 includes pgvector and the Supabase roles.
export const POSTGRES_IMAGE =
  'public.ecr.aws/supabase/postgres@sha256:28f0e16a019e648089fc1a6d333549a55548f6019c15ae4bd7cd58b989027518';

export function asciiSort(items) {
  return [...items].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function listMatching(dir, predicate) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') return [];
    throw error;
  }
  return asciiSort(
    entries
      .filter((entry) => entry.isFile() && predicate(entry.name))
      .map((entry) => entry.name),
  );
}

export function collectSqlFiles(rootDir = process.cwd()) {
  const migrations = listMatching(
    path.join(rootDir, 'supabase', 'migrations'),
    (name) => name.endsWith('.sql'),
  ).map((name) => `supabase/migrations/${name}`);

  const supabaseTests = listMatching(
    path.join(rootDir, 'supabase', 'tests'),
    (name) => name.endsWith('.sql'),
  ).map((name) => `supabase/tests/${name}`);

  const scriptFixtures = listMatching(
    path.join(rootDir, 'scripts'),
    (name) => name.endsWith('fixture.sql'),
  ).map((name) => `scripts/${name}`);

  const fixtures = [...supabaseTests, ...scriptFixtures];
  if (migrations.length === 0) {
    throw new Error('No SQL migrations found under supabase/migrations.');
  }
  if (fixtures.length === 0) {
    throw new Error(
      'No SQL fixtures found under supabase/tests/*.sql or scripts/*fixture.sql.',
    );
  }
  return { migrations, fixtures };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForPostgres(containerId, maxRetries = 45, intervalMs = 2000) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      execFileSync(
        'docker',
        ['exec', containerId, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'],
        { stdio: 'ignore' },
      );
      execFileSync(
        'docker',
        [
          'exec',
          containerId,
          'psql',
          '-X',
          '-U',
          'postgres',
          '-d',
          'postgres',
          '-c',
          'SELECT 1',
        ],
        { stdio: 'ignore' },
      );
      return;
    } catch {
      if (attempt === maxRetries) {
        throw new Error(
          `PostgreSQL container ${containerId} did not become ready after ${maxRetries} attempts.`,
        );
      }
      await sleep(intervalMs);
    }
  }
}

export async function runDatabaseRegression(rootDir = process.cwd()) {
  const { migrations, fixtures } = collectSqlFiles(rootDir);
  const containerId = execFileSync(
    'docker',
    [
      'run',
      '--rm',
      '-d',
      '-e',
      'POSTGRES_PASSWORD=disposable-ci-only',
      POSTGRES_IMAGE,
    ],
    { encoding: 'utf8' },
  ).trim();

  if (!containerId) {
    throw new Error('Failed to start disposable PostgreSQL container.');
  }

  try {
    await waitForPostgres(containerId);

    const runPsqlFile = (relPath, extraArgs = []) => {
      const sql = readFileSync(path.join(rootDir, relPath));
      execFileSync(
        'docker',
        [
          'exec',
          '-i',
          containerId,
          'psql',
          '-X',
          '-U',
          'postgres',
          '-d',
          'postgres',
          '--set=ON_ERROR_STOP=1',
          ...extraArgs,
          '--file=-',
        ],
        { input: sql, stdio: ['pipe', 'inherit', 'inherit'] },
      );
    };

    for (const migration of migrations) {
      console.log(`Applying ${migration}`);
      runPsqlFile(migration, ['--single-transaction']);
    }
    for (const fixture of fixtures) {
      console.log(`Testing ${fixture}`);
      runPsqlFile(fixture);
    }
  } finally {
    try {
      execFileSync('docker', ['rm', '-f', containerId], { stdio: 'ignore' });
    } catch {
      // Container may already have exited with --rm.
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await runDatabaseRegression();
}
