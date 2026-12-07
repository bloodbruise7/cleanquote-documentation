import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

function listMatching(dir, predicate) {
  return readdirSync(join(root, dir))
    .filter(predicate)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .map((name) => join(root, dir, name));
}

function sqlFiles() {
  return [
    ...listMatching('supabase/migrations', (f) => f.endsWith('.sql')),
    ...listMatching('supabase/tests', (f) => f.endsWith('.sql')),
    ...listMatching('scripts', (f) => f.endsWith('fixture.sql')),
  ];
}

test('SQL migrations and fixtures have no BOM, invalid UTF-8, NUL bytes, or psql-breaking CR issues', () => {
  const migrations = listMatching('supabase/migrations', (f) => f.endsWith('.sql'));
  const fixtures = listMatching('supabase/tests', (f) => f.endsWith('.sql'));
  const scriptFixtures = listMatching('scripts', (f) => f.endsWith('fixture.sql'));
  assert.ok(migrations.length > 0, 'expected at least one migration file');
  assert.ok(fixtures.length > 0, 'expected at least one supabase/tests SQL fixture');
  assert.ok(scriptFixtures.length > 0, 'expected at least one scripts/*fixture.sql file');

  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (const filePath of sqlFiles()) {
    const rel = relative(root, filePath).replaceAll('\\', '/');
    const bytes = readFileSync(filePath);
    assert.ok(bytes.length > 0, `${rel} must not be empty`);

    // Reject UTF-8, UTF-16, and UTF-32 BOMs: psql does not strip BOMs when piped via --file=-.
    const hasUtf8Bom =
      bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
    const hasUtf16LeBom = bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe;
    const hasUtf16BeBom = bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff;
    assert.equal(hasUtf8Bom, false, `${rel} must not start with a UTF-8 BOM (EF BB BF)`);
    assert.equal(hasUtf16LeBom, false, `${rel} must not start with a UTF-16 LE BOM`);
    assert.equal(hasUtf16BeBom, false, `${rel} must not start with a UTF-16 BE BOM`);

    // Reject NUL bytes (psql stops/fails on NUL bytes).
    assert.equal(bytes.includes(0x00), false, `${rel} must not contain NUL bytes`);

    // Must decode as valid UTF-8.
    let text;
    assert.doesNotThrow(() => {
      text = decoder.decode(bytes);
    }, `${rel} must be valid UTF-8`);

    // Reject bare CR (\r not followed by \n), which swallows lines after -- comments in psql.
    assert.equal(
      /\r(?!\n)/.test(text),
      false,
      `${rel} must not contain bare CR (\\r) line endings`,
    );

    // Reject psql backslash meta-commands or line continuations terminated by CRLF,
    // which cause psql on Linux to include \r in command arguments.
    assert.equal(
      /^\\[^\n]*\r\n/m.test(text),
      false,
      `${rel} must not contain CRLF-terminated psql backslash commands`,
    );
    assert.equal(
      /\\\r\n/.test(text),
      false,
      `${rel} must not contain backslash-CRLF line continuations`,
    );
  }
});
