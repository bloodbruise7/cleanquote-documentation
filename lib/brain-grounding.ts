export type Source = { title: string; url: string; body: string };
export type Citation = { title: string; url: string; passage: string };

const ANCHORED_DOCS_URL = /^\/docs(?:\/[^?#\s]*)?#[^\s]+$/;
const MIN_QUOTE_CHARS = 8;
// A quote must also carry real words: a run of punctuation, table rules or
// arrows that happens to occur in the excerpt is not evidence for an answer.
const MIN_QUOTE_WORD_CHARS = 4;
const WORD_CHAR = /[\p{L}\p{N}]/gu;
const MAX_CITATIONS = 3;
const MAX_COMPOSED_ANSWER_CHARS = 800;

type IndexedNormalization = {
  norm: string;
  starts: number[];
  ends: number[];
};

function mapChar(ch: string): string {
  switch (ch) {
    case '\u2018':
    case '\u2019':
    case '\u201A':
    case '\u2032':
      return "'";
    case '\u201C':
    case '\u201D':
    case '\u201E':
    case '\u2033':
      return '"';
    default:
      return ch;
  }
}

function isWhitespace(ch: string): boolean {
  return /\s/.test(ch);
}

/**
 * Match a Markdown list bullet at the start of a line (optional spaces/tabs
 * followed by `- `, `* `, `• `, or `1. ` / `1) `). Returns the end index if matched.
 */
function matchLineBullet(input: string, index: number): number {
  let i = index;
  while (i < input.length && (input[i] === ' ' || input[i] === '\t')) i++;
  if (i >= input.length) return -1;
  const ch = input[i];
  if (ch === '-' || ch === '*' || ch === '\u2022') {
    const after = i + 1;
    if (after < input.length && (input[after] === ' ' || input[after] === '\t')) {
      let end = after;
      while (end < input.length && (input[end] === ' ' || input[end] === '\t'))
        end++;
      return end;
    }
    return -1;
  }
  if (ch >= '0' && ch <= '9') {
    let j = i;
    while (j < input.length && input[j] >= '0' && input[j] <= '9') j++;
    if (
      j < input.length &&
      (input[j] === '.' || input[j] === ')') &&
      j + 1 < input.length &&
      (input[j + 1] === ' ' || input[j + 1] === '\t')
    ) {
      let end = j + 1;
      while (end < input.length && (input[end] === ' ' || input[end] === '\t'))
        end++;
      return end;
    }
  }
  return -1;
}

/**
 * Normalize text for quote verification while tracking the original character
 * range [starts[k], ends[k]) for every character in the normalized output.
 * Strips **, __, backticks, and line-leading list bullets; maps curly quotes
 * and apostrophes to straight ASCII; collapses whitespace to single spaces.
 */
function normalizeWithMap(input: string): IndexedNormalization {
  const chars: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let i = 0;
  let atLineStart = true;
  let pendingSpaceStart = -1;
  let pendingSpaceEnd = -1;

  const flushSpace = () => {
    if (pendingSpaceStart !== -1 && chars.length > 0) {
      chars.push(' ');
      starts.push(pendingSpaceStart);
      ends.push(pendingSpaceEnd);
    }
    pendingSpaceStart = -1;
    pendingSpaceEnd = -1;
  };

  while (i < input.length) {
    if (atLineStart) {
      const bulletEnd = matchLineBullet(input, i);
      if (bulletEnd !== -1) {
        if (pendingSpaceStart === -1) pendingSpaceStart = i;
        pendingSpaceEnd = bulletEnd;
        i = bulletEnd;
        atLineStart = false;
        continue;
      }
    }

    if (
      (input[i] === '*' && input[i + 1] === '*') ||
      (input[i] === '_' && input[i + 1] === '_')
    ) {
      i += 2;
      atLineStart = false;
      continue;
    }

    if (input[i] === '`') {
      i += 1;
      atLineStart = false;
      continue;
    }

    const ch = input[i];
    if (isWhitespace(ch)) {
      if (pendingSpaceStart === -1) pendingSpaceStart = i;
      pendingSpaceEnd = i + 1;
      if (ch === '\n' || ch === '\r') {
        atLineStart = true;
      }
      i += 1;
      continue;
    }

    flushSpace();
    chars.push(mapChar(ch));
    starts.push(i);
    ends.push(i + 1);
    atLineStart = false;
    i += 1;
  }

  return {
    norm: chars.join(''),
    starts,
    ends,
  };
}

export function normalizeQuoteText(input: string): string {
  return normalizeWithMap(input).norm;
}

function countMarker(text: string, marker: string): number {
  let count = 0;
  let pos = 0;
  while ((pos = text.indexOf(marker, pos)) !== -1) {
    count++;
    pos += marker.length;
  }
  return count;
}

/**
 * Expand slice boundaries to keep immediately adjacent **, __, or ` markers
 * balanced so stored passages preserve original source markup cleanly.
 */
function balanceAdjacentMarkers(
  body: string,
  start: number,
  end: number,
): [number, number] {
  let s = start;
  let e = end;
  for (const marker of ['**', '__', '`']) {
    const len = marker.length;
    const slice = body.slice(s, e);
    const count = countMarker(slice, marker);
    const hasBefore = s >= len && body.slice(s - len, s) === marker;
    const hasAfter = e + len <= body.length && body.slice(e, e + len) === marker;
    if (count % 2 === 1) {
      if (hasBefore) s -= len;
      else if (hasAfter) e += len;
    } else if (hasBefore && hasAfter) {
      s -= len;
      e += len;
    }
  }
  return [s, e];
}

/**
 * Verify model-selected quotes against source chunks after normalization.
 * Drops invalid quotes individually and deduplicates matches; returns null
 * only when no verified quotes remain. Stored passages are original substrings
 * from the source body, preserving their markup.
 */
export function verifiedCitations(
  candidate: unknown,
  sources: Source[],
): Citation[] | null {
  if (!candidate || typeof candidate !== 'object' || !('quotes' in candidate))
    return null;
  const { quotes } = candidate as { quotes?: unknown };
  if (!Array.isArray(quotes) || quotes.length === 0) return null;

  const normalizedSources = new Map<number, IndexedNormalization>();
  const seen = new Set<string>();
  const citations: Citation[] = [];

  for (const quote of quotes) {
    if (citations.length >= MAX_CITATIONS) break;
    if (!quote || typeof quote !== 'object') continue;
    const { source: sourceIdx, text } = quote as {
      source?: unknown;
      text?: unknown;
    };
    if (
      typeof sourceIdx !== 'number' ||
      !Number.isInteger(sourceIdx) ||
      typeof text !== 'string'
    )
      continue;
    const row = sources[sourceIdx];
    if (!row || !ANCHORED_DOCS_URL.test(row.url)) continue;
    if (text.trim().length < MIN_QUOTE_CHARS) continue;

    const quoteNorm = normalizeWithMap(text).norm;
    if (quoteNorm.length < MIN_QUOTE_CHARS) continue;
    if ((quoteNorm.match(WORD_CHAR)?.length ?? 0) < MIN_QUOTE_WORD_CHARS)
      continue;

    let srcNorm = normalizedSources.get(sourceIdx);
    if (!srcNorm) {
      srcNorm = normalizeWithMap(row.body);
      normalizedSources.set(sourceIdx, srcNorm);
    }

    const matchIndex = srcNorm.norm.indexOf(quoteNorm);
    if (matchIndex === -1) continue;

    const dedupeKey = `${row.url}\0${quoteNorm}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const rawStart = srcNorm.starts[matchIndex];
    const rawEnd = srcNorm.ends[matchIndex + quoteNorm.length - 1];
    const [balStart, balEnd] = balanceAdjacentMarkers(row.body, rawStart, rawEnd);
    const passage = row.body.slice(balStart, balEnd).trim();
    if (!passage) continue;

    citations.push({ title: row.title, url: row.url, passage });
  }

  return citations.length > 0 ? citations : null;
}

/**
 * Normalize and clamp a model-composed answer to at most `maxSentences`
 * plain-language sentences.
 */
export function clampComposedAnswer(value: unknown, maxSentences = 3): string {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, ' ')
    .replace(/\n/g, ' ')
    .trim();
  if (!cleaned) return '';

  const sentences = cleaned
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const capped = sentences.slice(0, maxSentences).join(' ');

  return capped.length > MAX_COMPOSED_ANSWER_CHARS
    ? capped.slice(0, MAX_COMPOSED_ANSWER_CHARS).trimEnd()
    : capped;
}
