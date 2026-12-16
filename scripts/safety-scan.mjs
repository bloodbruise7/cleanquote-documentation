import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractMdxImages } from './screenshot-check.mjs';

const SKIP_EXACT = new Set(['package-lock.json']);

const BINARY_EXTENSIONS = new Set([
  '.avif',
  '.eot',
  '.gif',
  '.gz',
  '.ico',
  '.jpeg',
  '.jpg',
  '.mov',
  '.mp4',
  '.pdf',
  '.png',
  '.svgz',
  '.ttf',
  '.wasm',
  '.webm',
  '.webp',
  '.woff',
  '.woff2',
  '.zip',
]);

const ALLOWED_EMAIL_EXACT = new Set([
  'brandon@thecleanquote.com',
  'support@sending.thecleanquote.com',
  'support@thecleanquote.com',
]);

const ALLOWED_EMAIL_DOMAINS = new Set([
  'example.invalid',
  'example.test',
  'example.org',
  'example.com',
]);

// Regexes avoid literal secret prefixes or PEM headers that would trip this file itself.
const SENDGRID_RE = /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/;
const GOOGLE_API_KEY_RE = /\bAIza[0-9A-Za-z_-]{30,}\b/;
const SUPABASE_SECRET_RE = /\bsb_secret_[A-Za-z0-9_-]{16,}\b/;
const JWT_RE =
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/;
const CLOUDFLARE_PREFIXED_RE = /\b(?:cfat|cfut|cfrt)_[A-Za-z0-9_-]{20,}\b/;
const CLOUDFLARE_ASSIGNED_RE =
  /\b(?:CLOUDFLARE_API_TOKEN|CF_API_TOKEN|CLOUDFLARE_API_KEY|CF_API_KEY)\b\s*[:=]\s*['"]?([A-Za-z0-9_-]{32,})['"]?/i;
const CLOUDFLARE_PLACEHOLDER_RE =
  /^(?:placeholder|fixture|example|test|changeme|replace|your[_-]|dummy|fake|0+|x+)$/i;
const PEM_PRIVATE_KEY_RE = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE\x20KEY-----/;
const JWK_PRIVATE_D_RE = /(?:"d"|'d'|\bd)\s*:\s*["']([A-Za-z0-9_-]{16,})["']/;
const JWK_CONTEXT_RE =
  /(?:"kty"|'kty'|\bkty\s*:|"crv"|'crv'|\bcrv\s*:|DOCS_SSO_PRIVATE_JWK)/;

const EMAIL_RE =
  /(?<![A-Za-z0-9._%+-/])([A-Za-z0-9._%+-]+@(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(?![A-Za-z0-9._%+-])/g;

const UUID_RE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const US_PHONE_RE =
  /(?<!\d)(?:\+?1[-.\s]?)?(?:\(\d{3}\)[-.\s]?|\d{3}[-.\s])\d{3}[-.\s]\d{4}(?!\d)/;
const INTL_PHONE_RE =
  /(?<!\d)\+[1-9]\d{1,2}(?:[-.\s]?\d{2,4}){2,4}(?!\d)/g;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/;

export function normalizeRepoPath(filePath) {
  return String(filePath).replaceAll('\\', '/').replace(/^\.\//, '');
}

export function isBinaryBuffer(buffer) {
  const limit = Math.min(buffer.length, 8192);
  for (let i = 0; i < limit; i++) {
    if (buffer[i] === 0) return true;
  }
  return false;
}

export function shouldSkipPath(filePath) {
  const rel = normalizeRepoPath(filePath);
  if (SKIP_EXACT.has(rel)) return true;
  const ext = path.posix.extname(rel).toLowerCase();
  return BINARY_EXTENSIONS.has(ext);
}

export function isAllowedEmail(address) {
  const lower = address.toLowerCase();
  if (ALLOWED_EMAIL_EXACT.has(lower)) return true;
  const at = lower.lastIndexOf('@');
  if (at === -1) return false;
  const domain = lower.slice(at + 1);
  // RFC 2606/6761 reserve these names: no real mailbox can exist under them,
  // so any subdomain (alpha.example.invalid) is synthetic too.
  if (/(^|\.)(invalid|test|example|localhost)$/.test(domain)) return true;
  for (const allowed of ALLOWED_EMAIL_DOMAINS)
    if (domain === allowed || domain.endsWith('.' + allowed)) return true;
  return false;
}

function hasPhoneNumber(line) {
  if (US_PHONE_RE.test(line)) return true;
  INTL_PHONE_RE.lastIndex = 0;
  let match;
  while ((match = INTL_PHONE_RE.exec(line)) !== null) {
    const digits = match[0].replace(/\D/g, '');
    if (digits.length >= 10 && digits.length <= 15) return true;
  }
  return false;
}

function hasJwkContext(lines, index) {
  const start = Math.max(0, index - 15);
  const end = Math.min(lines.length - 1, index + 15);
  for (let i = start; i <= end; i++) {
    if (JWK_CONTEXT_RE.test(lines[i])) return true;
  }
  return false;
}

const NAMED_ENTITIES = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
]);

function decodeHtmlEntities(value) {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (full, body) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const cp = parseInt(body.slice(2), 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : full;
    }
    if (body.startsWith('#')) {
      const cp = parseInt(body.slice(1), 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff
        ? String.fromCodePoint(cp)
        : full;
    }
    return NAMED_ENTITIES.get(body.toLowerCase()) ?? full;
  });
}

function hasDisallowedEmail(value) {
  EMAIL_RE.lastIndex = 0;
  let match;
  while ((match = EMAIL_RE.exec(value)) !== null) {
    if (!isAllowedEmail(match[1])) return true;
  }
  return false;
}

function scanScreenshotAttributes(rel, text, errors) {
  const { screenshots } = extractMdxImages(text, { includeComments: true });
  for (const tag of screenshots) {
    for (const name of ['alt', 'caption']) {
      const attr = tag.attrs[name];
      if (!attr || attr.type !== 'string') continue;
      const decoded = decodeHtmlEntities(attr.value);
      const candidates = [decoded, decoded.replace(/\s+/g, ' ')];
      if (candidates.some(hasDisallowedEmail)) {
        errors.push({ file: rel, line: attr.line, rule: 'screenshot-disallowed-email' });
      }
      if (candidates.some((c) => UUID_RE.test(c))) {
        errors.push({ file: rel, line: attr.line, rule: 'screenshot-uuid' });
      }
      if (candidates.some(hasPhoneNumber)) {
        errors.push({ file: rel, line: attr.line, rule: 'screenshot-phone-number' });
      }
      if (candidates.some((c) => SSN_RE.test(c))) {
        errors.push({ file: rel, line: attr.line, rule: 'screenshot-ssn' });
      }
    }
  }
}

export function scanText(filePath, text) {
  const rel = normalizeRepoPath(filePath);
  const errors = [];
  const warnings = [];
  const isDocsContent = rel.startsWith('content/docs/');
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNumber = i + 1;

    if (SENDGRID_RE.test(line)) {
      errors.push({ file: rel, line: lineNumber, rule: 'sendgrid-api-key' });
    }
    if (GOOGLE_API_KEY_RE.test(line)) {
      errors.push({ file: rel, line: lineNumber, rule: 'google-api-key' });
    }
    if (SUPABASE_SECRET_RE.test(line)) {
      errors.push({ file: rel, line: lineNumber, rule: 'supabase-secret-key' });
    }
    if (JWT_RE.test(line)) {
      errors.push({ file: rel, line: lineNumber, rule: 'jwt-token' });
    }
    const cfAssigned = CLOUDFLARE_ASSIGNED_RE.exec(line);
    if (
      CLOUDFLARE_PREFIXED_RE.test(line) ||
      (cfAssigned && !CLOUDFLARE_PLACEHOLDER_RE.test(cfAssigned[1]))
    ) {
      errors.push({
        file: rel,
        line: lineNumber,
        rule: 'cloudflare-api-token',
      });
    }
    if (PEM_PRIVATE_KEY_RE.test(line)) {
      errors.push({ file: rel, line: lineNumber, rule: 'pem-private-key' });
    }
    if (JWK_PRIVATE_D_RE.test(line) && hasJwkContext(lines, i)) {
      errors.push({ file: rel, line: lineNumber, rule: 'private-jwk' });
    }

    EMAIL_RE.lastIndex = 0;
    let emailMatch;
    let reportedEmailOnLine = false;
    while ((emailMatch = EMAIL_RE.exec(line)) !== null) {
      if (!isAllowedEmail(emailMatch[1]) && !reportedEmailOnLine) {
        errors.push({ file: rel, line: lineNumber, rule: 'disallowed-email' });
        reportedEmailOnLine = true;
      }
    }

    if (isDocsContent) {
      if (UUID_RE.test(line)) {
        errors.push({ file: rel, line: lineNumber, rule: 'mdx-uuid' });
      }
      if (hasPhoneNumber(line)) {
        errors.push({ file: rel, line: lineNumber, rule: 'mdx-phone-number' });
      }
      if (SSN_RE.test(line)) {
        errors.push({ file: rel, line: lineNumber, rule: 'mdx-ssn' });
      }
    }
  }

  if (rel.toLowerCase().endsWith('.mdx')) {
    scanScreenshotAttributes(rel, text, errors);
  }

  return { errors, warnings };
}

export function scanBuffer(filePath, buffer) {
  const rel = normalizeRepoPath(filePath);
  if (shouldSkipPath(rel) || isBinaryBuffer(buffer)) {
    return { errors: [], warnings: [], skipped: true };
  }

  const warnings = [];
  const hasBom =
    buffer.length >= 3 &&
    buffer[0] === 0xef &&
    buffer[1] === 0xbb &&
    buffer[2] === 0xbf;
  if (hasBom && rel.startsWith('.github/workflows/')) {
    warnings.push({ file: rel, line: 1, rule: 'workflow-utf8-bom' });
  }

  const text = (hasBom ? buffer.subarray(3) : buffer).toString('utf8');
  const result = scanText(rel, text);
  return {
    errors: result.errors,
    warnings: [...warnings, ...result.warnings],
    skipped: false,
  };
}

export function listRepoFiles(rootDir = process.cwd()) {
  const raw = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
    { cwd: rootDir },
  );
  return raw
    .toString('utf8')
    .split('\0')
    .filter(Boolean)
    .map(normalizeRepoPath);
}

export function scanRepo(rootDir = process.cwd()) {
  const files = listRepoFiles(rootDir);
  const errors = [];
  const warnings = [];
  let scannedCount = 0;

  for (const rel of files) {
    if (shouldSkipPath(rel)) continue;
    const fullPath = path.join(rootDir, rel);
    if (!existsSync(fullPath)) continue;
    const buf = readFileSync(fullPath);
    const result = scanBuffer(rel, buf);
    if (result.skipped) continue;
    scannedCount++;
    errors.push(...result.errors);
    warnings.push(...result.warnings);
  }

  return { scannedCount, errors, warnings };
}

export function formatFinding(level, finding) {
  return `${level} ${finding.file}:${finding.line} [${finding.rule}]`;
}

function main() {
  const rootDir = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();
  const { scannedCount, errors, warnings } = scanRepo(rootDir);

  for (const warning of warnings) {
    console.warn(formatFinding('WARN', warning));
  }
  for (const error of errors) {
    console.error(formatFinding('FAIL', error));
  }

  if (errors.length > 0) {
    console.error(
      `Public safety scan failed: ${errors.length} issue(s) across ${scannedCount} scanned file(s).`,
    );
    process.exit(1);
  }

  console.log(
    `Public safety scan passed (${scannedCount} files scanned, ${warnings.length} warning(s)).`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
