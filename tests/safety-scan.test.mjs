import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  formatFinding,
  scanBuffer,
  scanRepo,
  scanText,
} from '../scripts/safety-scan.mjs';

test('positive-control: detects every secret signature without exposing matched values', () => {
  const sendgrid = ['SG', 'aBcDeFgHiJkLmNoPqRsT12', 'uVwXyZ0123456789abcdef'].join(
    '.',
  );
  const google = 'AI' + 'za' + 'SyA1234567890abcdefghijklmnopqrstuv';
  const supabase = ['sb', 'secret', '0123456789abcdefghijkl'].join('_');
  const jwt = [
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
    'eyJyb2xlIjoic2VydmljZV9yb2xlIiwiaXNzIjoic3VwYWJhc2UifQ',
    'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
  ].join('.');
  const cfPrefixed = ['cfat', 'AbCdEfGhIjKlMnOpQrStUvWxYz012345'].join('_');
  const cfAssigned =
    ['CLOUDFLARE', 'API', 'TOKEN'].join('_') +
    '=' +
    'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd';
  const pem = ['-----BEGIN EC ', 'PRIVATE ', 'KEY-----'].join('');
  const fakeJwkD = '870MB6gfuTJ4HtUn' + 'UvYMyJpr5eUZNP4Bk43bVdj3eAE';
  const jwkInline = JSON.stringify({
    kty: 'EC',
    crv: 'P-256',
    x: 'MKBCTNIcKUSDii11ySs3526iDZ8AiTo7Tu6KPAqv7D4',
    ['d']: fakeJwkD,
  });
  const jwkMultiline = [
    '{',
    '  "kty": "EC",',
    '  "crv": "P-256",',
    `  "${'d'}": "${fakeJwkD}"`,
    '}',
  ].join('\n');

  const cases = [
    { rule: 'sendgrid-api-key', sample: `key=${sendgrid}`, secret: sendgrid },
    { rule: 'google-api-key', sample: `key=${google}`, secret: google },
    { rule: 'supabase-secret-key', sample: `key=${supabase}`, secret: supabase },
    { rule: 'jwt-token', sample: `token=${jwt}`, secret: jwt },
    {
      rule: 'cloudflare-api-token',
      sample: `token=${cfPrefixed}`,
      secret: cfPrefixed,
    },
    {
      rule: 'cloudflare-api-token',
      sample: cfAssigned,
      secret: cfAssigned.split('=')[1],
    },
    { rule: 'pem-private-key', sample: pem, secret: pem },
    {
      rule: 'private-jwk',
      sample: jwkInline,
      secret: fakeJwkD,
    },
    {
      rule: 'private-jwk',
      sample: jwkMultiline,
      secret: fakeJwkD,
    },
  ];

  for (const c of cases) {
    const { errors } = scanText('lib/fixture.ts', c.sample);
    assert.ok(
      errors.some((e) => e.rule === c.rule),
      `expected rule ${c.rule} to fire`,
    );
    for (const err of errors) {
      const formatted = formatFinding('FAIL', err);
      assert.equal(
        formatted.includes(c.secret),
        false,
        `formatted output must not contain matched secret for ${c.rule}`,
      );
    }
  }
});

test('enforces email allowlist and flags non-allowlisted customer emails', () => {
  const allowed = [
    'brandon@thecleanquote.com',
    'BRANDON@thecleanquote.com',
    'support@sending.thecleanquote.com',
    'support@thecleanquote.com',
    'owner@example.invalid',
    'customer@example.test',
    'staff@example.org',
    'demo@example.com',
    'customer-a1@alpha.example.invalid',
    'agent@support.example.invalid',
    'tester@qa.example.test',
  ].join('\n');
  assert.deepEqual(scanText('docs/notes.md', allowed).errors, []);

  // A reserved name must be the domain's suffix, not just appear inside it.
  for (const lookalike of [
    ['owner', 'example.invalid.acme-cleaners.net'].join('@'),
    ['owner', 'notexample.com'].join('@'),
    ['owner', 'invalid-cleaning.com'].join('@'),
  ])
    assert.equal(
      scanText('lib/sample.ts', `const to = "${lookalike}";`).errors.length,
      1,
      lookalike,
    );

  const customerEmail = ['jane.doe', 'acme-cleaners.net'].join('@');
  const flagged = scanText('lib/sample.ts', `const to = "${customerEmail}";`);
  assert.deepEqual(flagged.errors, [
    { file: 'lib/sample.ts', line: 1, rule: 'disallowed-email' },
  ]);
  assert.equal(
    formatFinding('FAIL', flagged.errors[0]).includes(customerEmail),
    false,
  );
});

test('flags UUIDs, phone numbers, and SSNs in content/docs MDX while allowing clean docs', () => {
  const uuid = ['123e4567', 'e89b', '12d3', 'a456', '426614174000'].join('-');
  const usPhone = ['(312)', '555', '0199'].join('-').replace(')-', ') ');
  const intlPhone = ['+44', '20', '7946', '0958'].join(' ');
  const ssn = ['123', '45', '6789'].join('-');

  const mdx = [
    '---',
    'title: Example',
    '---',
    `Customer ID: ${uuid}`,
    `Call ${usPhone} or ${intlPhone}`,
    `Tax id ${ssn}`,
  ].join('\n');

  const { errors } = scanText('content/docs/sample.mdx', mdx);
  const rules = new Set(errors.map((e) => e.rule));
  assert.equal(rules.has('mdx-uuid'), true);
  assert.equal(rules.has('mdx-phone-number'), true);
  assert.equal(rules.has('mdx-ssn'), true);

  // Dates, version numbers, and score ranges must not false-positive in MDX.
  const cleanMdx = [
    '---',
    'title: Clean guide',
    '---',
    'Updated 2026-12-07 for CleanQuote v16.20.0. Track 1-10 quality scores.',
  ].join('\n');
  assert.deepEqual(scanText('content/docs/clean.mdx', cleanMdx).errors, []);

  // UUIDs and phone formats outside content/docs (e.g. migrations/tests) are not blocked by MDX rules.
  assert.deepEqual(scanText('tests/fixture.test.mjs', uuid).errors, []);
});

test('warns on UTF-8 BOM in .github/workflows/* and skips binaries and package-lock.json', () => {
  const bomYaml = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from('name: CI\n', 'utf8'),
  ]);
  const res = scanBuffer('.github/workflows/ci.yml', bomYaml);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.warnings, [
    { file: '.github/workflows/ci.yml', line: 1, rule: 'workflow-utf8-bom' },
  ]);

  // Binary buffer with NUL bytes is skipped even if it contains trigger strings.
  const secret = ['sb', 'secret', '0123456789abcdefghijkl'].join('_');
  const binBuf = Buffer.concat([Buffer.from([0, 1, 2, 3]), Buffer.from(secret)]);
  assert.equal(scanBuffer('public/blob.dat', binBuf).skipped, true);
  assert.equal(
    scanBuffer('package-lock.json', Buffer.from(secret, 'utf8')).skipped,
    true,
  );
});

test('CLI positive-control: exits non-zero on a fixture repo containing a secret without leaking it', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'cq-safety-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    mkdirSync(path.join(dir, 'content', 'docs'), { recursive: true });
    const fakeKey = ['SG', 'fixturePartOne123456', 'fixturePartTwo654321'].join(
      '.',
    );
    writeFileSync(
      path.join(dir, 'content', 'docs', 'leak.mdx'),
      `Do not commit ${fakeKey}\n`,
      'utf8',
    );

    const scriptPath = path.resolve('scripts/safety-scan.mjs');
    let failed = false;
    let stderr = '';
    try {
      execFileSync(process.execPath, [scriptPath, dir], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      failed = true;
      stderr = String(err.stderr || '');
    }
    assert.equal(failed, true, 'safety-scan CLI must exit non-zero on secret');
    assert.match(stderr, /FAIL content\/docs\/leak\.mdx:1 \[sendgrid-api-key\]/);
    assert.equal(stderr.includes(fakeKey), false, 'CLI must never print secret');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('scans MDX <Screenshot> alt and caption for disallowed emails, phones, UUIDs, and SSNs while skipping .webp binaries', () => {
  const realEmail = ['owner', 'real-cleaners.net'].join('@');
  const escapedEmail = ['owner', 'real-cleaners.net'].join('\\u0040');
  const entityEmail = ['owner', 'real-cleaners.net'].join('&#64;');
  const uuid = ['123e4567', 'e89b', '12d3', 'a456', '426614174000'].join('-');
  const phone = ['(312)', '555', '0199'].join(' ');
  const ssn = ['123', '45', '6789'].join('-');

  // WebP binary with a secret string is skipped.
  const secret = ['sb', 'secret', '0123456789abcdefghijkl'].join('_');
  const webpBuf = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP'), Buffer.from(secret)]);
  assert.equal(
    scanBuffer('public/docs-images/root/demo/shot.webp', webpBuf).skipped,
    true,
  );

  // Clean Screenshot with allowed example.invalid email passes.
  const clean = [
    '<Screenshot',
    '  src="/docs-images/root/demo/shot.webp"',
    '  alt="Client profile for Bubbles O\'Squeegee (bubbles@example.invalid)"',
    '  width={400}',
    '  height={120}',
    '  kind="crop"',
    '  caption="Support replies go to brandon@thecleanquote.com."',
    '/>',
  ].join('\n');
  assert.deepEqual(scanText('content/docs/demo.mdx', clean).errors, []);

  // Plain text leaks in content/docs MDX alt and caption.
  const leaky = [
    `<Screenshot src="/docs-images/root/demo/a.webp" alt="Email ${realEmail} in profile" width={400} height={120} kind="crop" caption="ID ${uuid}" />`,
    `<Screenshot src="/docs-images/root/demo/b.webp" alt="Phone ${phone} field" width={400} height={120} kind="crop" caption="SSN ${ssn}" />`,
  ].join('\n');
  const leakyErrors = scanText('content/docs/demo.mdx', leaky).errors;
  const leakyRules = new Set(leakyErrors.map((e) => e.rule));
  assert.equal(leakyRules.has('screenshot-disallowed-email'), true);
  assert.equal(leakyRules.has('screenshot-uuid'), true);
  assert.equal(leakyRules.has('screenshot-phone-number'), true);
  assert.equal(leakyRules.has('screenshot-ssn'), true);
  for (const err of leakyErrors) {
    const formatted = formatFinding('FAIL', err);
    assert.equal(formatted.includes(realEmail), false);
    assert.equal(formatted.includes(uuid), false);
    assert.equal(formatted.includes(phone), false);
    assert.equal(formatted.includes(ssn), false);
  }

  // Obfuscated JSX escape, HTML entity, and multi-line phone are caught even outside content/docs/.
  const obfuscated = [
    `<Screenshot src="/docs-images/root/demo/a.webp" alt={"Contact ${escapedEmail}"} width={400} height={120} kind="crop" />`,
    `<Screenshot src="/docs-images/root/demo/b.webp" alt="Contact ${entityEmail} today" width={400} height={120} kind="crop" />`,
    `<Screenshot src="/docs-images/root/demo/c.webp" alt="Call (312)\n555-0199 now" width={400} height={120} kind="crop" caption="Ref ${uuid}" />`,
  ].join('\n');
  const obfErrors = scanText('fixtures/sample.mdx', obfuscated).errors;
  assert.deepEqual(
    obfErrors.map((e) => e.rule),
    [
      'screenshot-disallowed-email',
      'screenshot-disallowed-email',
      'screenshot-phone-number',
      'screenshot-uuid',
    ],
  );
});

test('current repository passes the public safety scan with zero errors', () => {
  const { scannedCount, errors } = scanRepo(process.cwd());
  assert.ok(scannedCount > 20, 'expected repository files to be scanned');
  assert.deepEqual(errors, []);
});
