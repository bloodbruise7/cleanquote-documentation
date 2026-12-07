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

// Characters that render as nothing (zero-width space/joiners, soft hyphen, word joiner,
// BOM, bidi controls, variation selectors, Hangul fillers). Copied text often carries them,
// and one inside an email, phone number, or identifier would otherwise split the pattern.
const INVISIBLE_RE = /\p{Default_Ignorable_Code_Point}/gu;
const COMBINING_MARK_RE = /\p{M}/gu;
// Unicode dashes (en/em dash, non-breaking hyphen, minus sign...) that word processors
// substitute into phone numbers and identifiers.
const DASH_RE = /[\p{Pd}\u2212]/gu;
// Ideographic full stops that NFKD leaves alone but that read as a dot in a domain name.
const DOT_LIKE_RE = /[\u3002\uFF61]/g;
// Cyrillic and Greek letters that are visually identical to Latin letters (written as
// escapes so the look-alikes stay distinguishable when reading this file).
const CONFUSABLES: Record<string, string> = {
  '\u0430': 'a', '\u0432': 'b', '\u0435': 'e', '\u043A': 'k', '\u043C': 'm', '\u043D': 'h',
  '\u043E': 'o', '\u0440': 'p', '\u0441': 'c', '\u0442': 't', '\u0443': 'y', '\u0445': 'x',
  '\u0455': 's', '\u0456': 'i', '\u0458': 'j', '\u0501': 'd', '\u051B': 'q', '\u051D': 'w',
  '\u04BB': 'h', '\u04CF': 'l', '\u0410': 'A', '\u0412': 'B', '\u0415': 'E', '\u041A': 'K',
  '\u041C': 'M', '\u041D': 'H', '\u041E': 'O', '\u0420': 'P', '\u0421': 'C', '\u0422': 'T',
  '\u0423': 'Y', '\u0425': 'X', '\u0405': 'S', '\u0406': 'I', '\u0408': 'J', '\u03B1': 'a',
  '\u03B2': 'b', '\u03B5': 'e', '\u03B9': 'i', '\u03BA': 'k', '\u03BD': 'v', '\u03BF': 'o',
  '\u03C1': 'p', '\u03C4': 't', '\u03C5': 'u', '\u03C7': 'x', '\u0391': 'A', '\u0392': 'B',
  '\u0395': 'E', '\u0396': 'Z', '\u0397': 'H', '\u0399': 'I', '\u039A': 'K', '\u039C': 'M',
  '\u039D': 'N', '\u039F': 'O', '\u03A1': 'P', '\u03A4': 'T', '\u03A5': 'Y', '\u03A7': 'X',
  '\u0131': 'i',
};
const CONFUSABLE_RE = new RegExp(`[${Object.keys(CONFUSABLES).join('')}]`, 'gu');

/**
 * Returns the comparison form of text: compatibility-normalized (full-width letters,
 * digits and the full-width at sign become ASCII), invisible characters removed, accents stripped,
 * look-alike Cyrillic/Greek letters mapped to Latin, and Unicode dashes/spaces folded
 * to '-' and ' '. Used only for matching; the stored and transmitted text is unchanged.
 */
export function canonicalizeForScan(text: string): string {
  return text
    .normalize('NFKD')
    .replace(INVISIBLE_RE, '')
    .replace(COMBINING_MARK_RE, '')
    .replace(CONFUSABLE_RE, (ch) => CONFUSABLES[ch] ?? ch)
    .replace(DASH_RE, '-')
    .replace(DOT_LIKE_RE, '.')
    .replace(/\s/gu, ' ')
    .normalize('NFC');
}

const EMAIL_OR_AT_RE = /@/;

const SCHEME_OR_WWW_RE =
  /\b(?:https?:\/\/|mailto:|ftp:\/\/|www\.)[^\s]+/i;

const TLDS =
  'com|net|org|io|co|ai|app|dev|edu|gov|us|uk|ca|au|nz|ie|za|mx|de|fr|es|it|nl|eu|biz|info|me|gg|xyz|cloud|site|online|store|shop|tech|pro|services|cleaning|agency|studio|digital|solutions|company|support|help|email|llc|inc|care|house|homes|invalid|test|example|localhost';

// Bare domain names (e.g. acme-cleaning.com, app.thecleanquote.com, portal.example.invalid).
// Requires a non-numeric label before the dot and a common/reserved TLD so decimals (1.5)
// and abbreviations (e.g., i.e.) do not trigger false positives.
const BARE_DOMAIN_RE = new RegExp(
  `(?<![A-Za-z0-9/@._-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+(?:${TLDS})(?=$|[^a-z0-9-])`,
  'i',
);

// Spelled-out addresses: "name (at) domain [dot] com" and "name at domain dot com".
// A plain "at ... dot <tld>" only counts as a whole address, so phrases such as
// "the dot com template" or "look at the dot menu" stay clean.
const BRACKETED_AT_RE = /\s*[[({<]\s*at\s*[\])}>]\s*/gi;
const BRACKETED_DOT_RE = /\s*[[({<]\s*dot\s*[\])}>]\s*/gi;
const SPELLED_EMAIL_RE = new RegExp(
  `(?<=[a-z0-9])\\s+at\\s+(?!(?:the|a|an|our|your|my|this|that|their)\\s)((?:[a-z0-9-]+(?:\\s+dot\\s+|\\.))+(?:${TLDS}))\\b`,
  'gi',
);

function deobfuscateAddresses(text: string): string {
  return text
    .replace(BRACKETED_AT_RE, '@')
    .replace(BRACKETED_DOT_RE, '.')
    .replace(
      SPELLED_EMAIL_RE,
      (_match, domain: string) => '@' + domain.replace(/\s+dot\s+/gi, '.'),
    );
}

const UUID_RE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;

const US_PHONE_RE =
  /(?<!\d)(?:\+?1[-.\s/]?)?(?:\(\d{3}\)[-.\s/]?|\d{3}[-.\s/])\d{3}[-.\s/]\d{4}(?!\d)/;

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
  return canonicalizeForScan(text)
    .toLowerCase()
    .replace(/['\u2018\u2019]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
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

// Words used to spell out an address ("jane at example dot com") are skipped when
// looking for an identifier, so the spelled-out form still matches.
const ADDRESS_FILLER_WORDS = new Set(['at', 'dot']);

/**
 * True when the identifier's letters and digits appear in the text as a run of whole
 * words, ignoring case, separators, and spacing: an identifier biz_alpha_cleaning
 * matches "biz alpha cleaning", "Biz-Alpha-Cleaning", and "bizalphacleaning".
 */
function hasPrivateIdentifier(
  text: string,
  privateIdentifiers: readonly string[],
): boolean {
  if (!privateIdentifiers.length) return false;
  const words = normalizeWords(text);
  const wordLists = [words, words.filter((w) => !ADDRESS_FILLER_WORDS.has(w))];
  for (const raw of privateIdentifiers) {
    if (typeof raw !== 'string') continue;
    const target = normalizeWords(raw).join('');
    if (target.length < 4) continue;
    for (const list of wordLists) {
      for (let i = 0; i < list.length; i++) {
        let joined = '';
        for (let j = i; j < list.length && joined.length < target.length; j++) {
          joined += list[j];
          if (joined === target) return true;
        }
      }
    }
  }
  return false;
}

const EMAIL_IN_PATH_RE = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/i;

/**
 * Checks the path part of commit-pinned evidence refs (<sha>:<path>). Paths may contain
 * '@', digits and hex for legitimate reasons, so only customer identifiers and
 * email-shaped segments are rejected here.
 */
export function findPrivateContentInRefs(
  refs: readonly string[],
  privateIdentifiers: readonly string[] = [],
): PrivateContentIssue[] {
  const issues = new Set<PrivateContentIssue>();
  for (const ref of refs) {
    if (typeof ref !== 'string') continue;
    const path = canonicalizeForScan(ref.slice(ref.indexOf(':') + 1));
    if (EMAIL_IN_PATH_RE.test(path)) issues.add('email');
    if (hasPrivateIdentifier(path, privateIdentifiers)) issues.add('identifier');
  }
  return [...issues];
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
  const scan = canonicalizeForScan(text);
  const deobfuscated = deobfuscateAddresses(scan);

  if (EMAIL_OR_AT_RE.test(deobfuscated)) {
    issues.push('email');
  }
  if (SCHEME_OR_WWW_RE.test(scan) || BARE_DOMAIN_RE.test(deobfuscated)) {
    issues.push('url');
  }
  if (UUID_RE.test(scan)) {
    issues.push('uuid');
  }
  if (hasToken(scan)) {
    issues.push('token');
  }
  if (hasPhone(scan)) {
    issues.push('phone');
  }
  if (FIVE_OR_MORE_DIGITS_RE.test(scan)) {
    issues.push('digits');
  }
  if (STREET_ADDRESS_RE.test(scan) || PO_BOX_RE.test(scan)) {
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
