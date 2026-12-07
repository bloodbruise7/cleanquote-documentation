export type PrivateContentIssue =
  | 'email'
  | 'url'
  | 'uuid'
  | 'phone'
  | 'digits'
  | 'address'
  | 'token'
  | 'verbatim'
  | 'identifier';

export const privateContentCategoryText: Record<PrivateContentIssue, string> = {
  email:
    'Rejected: text contains an email address or @ symbol. Remove private contact details before approving.',
  url: 'Rejected: text contains a URL or domain name. Remove private links and domains before approving.',
  uuid: 'Rejected: text contains a UUID or internal identifier. Remove identifiers before approving.',
  phone:
    'Rejected: text contains a phone number. Remove private contact details before approving.',
  digits:
    'Rejected: text contains a run of 5 or more digits (such as an account, invoice, or ZIP number). Remove specific numbers before approving.',
  address:
    'Rejected: text contains a street or mailing address. Remove location details before approving.',
  token:
    'Rejected: text contains a token or credential-like string. Remove secrets and tokens before approving.',
  verbatim:
    'Rejected: text copies 6 or more consecutive words from the private conversation or ticket. Rewrite it in general product terms.',
  identifier:
    'Rejected: text contains a customer or business identifier. Remove account-specific identifiers before approving.',
};

export const gapErrorText: Record<string, string> = {
  private_content:
    'Remove private customer, account, and conversation details before approving.',
  invalid: 'Check the form and try again.',
  missing: 'The requested documentation gap cannot be updated in its current state.',
  forbidden: 'You do not have permission for that action.',
  unavailable: 'Support is temporarily unavailable. Please try again.',
};

export function formatGapError(
  code: string | undefined,
  category?: string | undefined,
): string | null {
  if (!code) return null;
  if (
    code === 'private_content' &&
    category &&
    Object.hasOwn(privateContentCategoryText, category)
  ) {
    return privateContentCategoryText[category as PrivateContentIssue];
  }
  if (Object.hasOwn(gapErrorText, code)) {
    return gapErrorText[code];
  }
  return null;
}

const EMAIL_OR_AT_RE = /@/;

const SCHEME_OR_WWW_RE =
  /\b(?:https?:\/\/|mailto:|ftp:\/\/|www\.)[^\s]+/i;

// Bare domain names (e.g. acme-cleaning.com, app.thecleanquote.com, portal.example.invalid).
// Requires a non-numeric label before the dot and a common/reserved TLD so decimals (1.5)
// and abbreviations (e.g., i.e.) do not trigger false positives.
const BARE_DOMAIN_RE =
  /(?<![A-Za-z0-9/@._-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|io|co|ai|app|dev|edu|gov|us|uk|ca|au|biz|info|me|gg|xyz|cloud|site|online|store|shop|tech|pro|services|cleaning|agency|studio|digital|solutions|company|support|help|email|invalid|test|example|localhost)(?=$|[^a-z0-9-])/i;

const UUID_RE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;

const US_PHONE_RE =
  /(?<!\d)(?:\+?1[-.\s]?)?(?:\(\d{3}\)[-.\s]?|\d{3}[-.\s])\d{3}[-.\s]\d{4}(?!\d)/;

const INTL_PHONE_RE =
  /(?<!\d)\+[1-9]\d{1,2}(?:[-.\s]?\d{2,4}){2,4}(?!\d)/g;

const PHONE_RUN_RE = /\b\d[\d ().-]{7,}\d\b/g;

const FIVE_OR_MORE_DIGITS_RE = /\d{5,}/;

const STREET_ADDRESS_RE =
  /\b\d{1,6}\s+(?:[NSEW]\.?\s+)?[A-Za-z0-9][A-Za-z0-9.'-]*(?:\s+[A-Za-z0-9.'-]+){0,3}\s+(?:St|Street|Ave|Avenue|Rd|Road|Blvd|Boulevard|Dr|Drive|Ln|Lane|Ct|Court|Cir|Circle|Way|Pkwy|Parkway|Pl|Place|Ter|Terrace|Hwy|Highway|Trl|Trail|Sq|Square)\.?(?=$|[\s,.;:#)\]])/i;

const PO_BOX_RE = /\bP\.?\s*O\.?\s*Box\s+\d+\b/i;

// Known secret/token prefixes and high-entropy token patterns.
const SECRET_PREFIX_RE =
  /\b(?:SG\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,}|sb_(?:secret|publishable)_[A-Za-z0-9_-]{10,}|sbp_[A-Za-z0-9_-]{16,}|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{12,}|whsec_[A-Za-z0-9]{12,}|(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|(?:cfat|cfut|cfrt)_[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})\b/;

const BEARER_TOKEN_RE = /\bbearer\s+[A-Za-z0-9._~+/=-]{12,}/i;
const PEM_KEY_RE = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/;
const LONG_HEX_TOKEN_RE = /\b[a-f0-9]{32,}\b/i;
const OPAQUE_TOKEN_RE =
  /\b(?=[A-Za-z0-9_-]{24,}\b)(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9_-]{24,}\b/;

function hasPhone(text: string): boolean {
  if (US_PHONE_RE.test(text)) return true;
  INTL_PHONE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INTL_PHONE_RE.exec(text)) !== null) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length >= 10 && digits.length <= 15) return true;
  }
  PHONE_RUN_RE.lastIndex = 0;
  while ((m = PHONE_RUN_RE.exec(text)) !== null) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length >= 7 && digits.length <= 15) return true;
  }
  return false;
}

function hasToken(text: string): boolean {
  return (
    SECRET_PREFIX_RE.test(text) ||
    BEARER_TOKEN_RE.test(text) ||
    PEM_KEY_RE.test(text) ||
    LONG_HEX_TOKEN_RE.test(text) ||
    OPAQUE_TOKEN_RE.test(text)
  );
}

export function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['\u2018\u2019]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function hasVerbatimOverlap(
  text: string,
  privateSources: readonly string[],
  windowSize = 6,
): boolean {
  if (!privateSources.length) return false;
  const candidateWords = normalizeWords(text);
  if (candidateWords.length < windowSize) return false;

  const sourceNgrams = new Set<string>();
  for (const src of privateSources) {
    if (!src) continue;
    const words = normalizeWords(src);
    for (let i = 0; i <= words.length - windowSize; i++) {
      sourceNgrams.add(words.slice(i, i + windowSize).join(' '));
    }
  }
  if (sourceNgrams.size === 0) return false;

  for (let i = 0; i <= candidateWords.length - windowSize; i++) {
    if (sourceNgrams.has(candidateWords.slice(i, i + windowSize).join(' '))) {
      return true;
    }
  }
  return false;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hasPrivateIdentifier(
  text: string,
  privateIdentifiers: readonly string[],
): boolean {
  if (!privateIdentifiers.length) return false;
  const lowerText = text.toLowerCase();
  for (const raw of privateIdentifiers) {
    const id = raw?.trim().toLowerCase();
    if (!id || id.length < 4) continue;
    const pattern = new RegExp(
      `(?<![a-z0-9])${escapeRegExp(id)}(?![a-z0-9])`,
      'i',
    );
    if (pattern.test(lowerText)) return true;
  }
  return false;
}

/**
 * Inspects candidate text that could leave the private staff portal for a
 * documentation agent and returns all detected private-content issue codes.
 * An empty array means no issues were found.
 */
export function findPrivateContent(
  text: string,
  privateSources: readonly string[] = [],
  privateIdentifiers: readonly string[] = [],
): PrivateContentIssue[] {
  if (!text) return [];
  const issues: PrivateContentIssue[] = [];

  if (EMAIL_OR_AT_RE.test(text)) {
    issues.push('email');
  }
  if (SCHEME_OR_WWW_RE.test(text) || BARE_DOMAIN_RE.test(text)) {
    issues.push('url');
  }
  if (UUID_RE.test(text)) {
    issues.push('uuid');
  }
  if (hasToken(text)) {
    issues.push('token');
  }
  if (hasPhone(text)) {
    issues.push('phone');
  }
  if (FIVE_OR_MORE_DIGITS_RE.test(text)) {
    issues.push('digits');
  }
  if (STREET_ADDRESS_RE.test(text) || PO_BOX_RE.test(text)) {
    issues.push('address');
  }
  if (hasVerbatimOverlap(text, privateSources)) {
    issues.push('verbatim');
  }
  if (hasPrivateIdentifier(text, privateIdentifiers)) {
    issues.push('identifier');
  }

  return issues;
}
