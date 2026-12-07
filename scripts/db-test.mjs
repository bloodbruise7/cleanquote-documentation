import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';

const root = fileURLToPath(new URL('..', import.meta.url));

function sortCLocale(list) {
  return [...list].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function listSql(dir, predicate) {
  return sortCLocale(readdirSync(join(root, dir)).filter(predicate)).map((name) =>
    join(root, dir, name),
  );
}

// Mirror the Supabase Postgres 17 image roles and schemas before applying migrations.
// Runs strictly against an in-memory PGlite instance (never connects to any remote database).
const SUPABASE_BOOTSTRAP_SQL = `
do $$
begin
  if not exists (select from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end $$;
create schema if not exists extensions;
`;

async function run() {
  const migrations = listSql('supabase/migrations', (f) => f.endsWith('.sql'));
  const fixtures = [
    ...listSql('supabase/tests', (f) => f.endsWith('.sql')),
    ...listSql('scripts', (f) => f.endsWith('fixture.sql')),
  ];

  if (migrations.length === 0) {
    throw new Error('No migration files found under supabase/migrations/*.sql');
  }
  if (fixtures.length === 0) {
    throw new Error('No fixture files found under supabase/tests/*.sql or scripts/*fixture.sql');
  }

  const db = new PGlite({ extensions: { vector } });
  try {
    await db.exec(SUPABASE_BOOTSTRAP_SQL);

    for (const filePath of migrations) {
      const rel = relative(root, filePath).replaceAll('\\', '/');
      console.log(`Applying ${rel}`);
      // Do not strip BOMs: match psql --file=- behavior so BOM bugs fail locally too.
      const sql = readFileSync(filePath, 'utf8');
      await db.exec('RESET ALL;');
      await db.exec('BEGIN;');
      try {
        await db.exec(sql);
        await db.exec('COMMIT;');
      } catch (err) {
        await db.exec('ROLLBACK;').catch(() => {});
        throw new Error(`Migration failed: ${rel}\n${err?.message ?? err}`);
      }
    }

    for (const filePath of fixtures) {
      const rel = relative(root, filePath).replaceAll('\\', '/');
      console.log(`Testing ${rel}`);
      const sql = readFileSync(filePath, 'utf8');
      await db.exec('RESET ALL;');
      try {
        await db.exec(sql);
      } catch (err) {
        await db.exec('ROLLBACK;').catch(() => {});
        throw new Error(`Fixture failed: ${rel}\n${err?.message ?? err}`);
      }
    }

    console.log(
      `PASS: applied ${migrations.length} migrations and ran ${fixtures.length} fixtures in local PGlite.`,
    );
  } finally {
    await db.close();
  }
}

run().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
