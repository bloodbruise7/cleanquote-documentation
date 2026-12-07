export const ASK_MAX_QUERY_LENGTH = 256;
export const SEMANTIC_MIN_QUERY_LENGTH = 3;
export const SEMANTIC_MIN_WORDS = 3;
export const SEMANTIC_DEBOUNCE_MS = 600;
export const ASK_SIGN_IN_NOTE = 'Requires your CleanQuote account sign-in';
/** The static keyword index exported by app/api/search/route.ts. */
export const KEYWORD_INDEX_URL = '/api/search';

export type KeywordSearchRow = {
  id?: string;
  url: string;
  content: string;
  type: string;
  breadcrumbs?: string[];
};

export type SemanticSearchRow = {
  title: string;
  url: string;
  description?: string;
};

export type NormalizedSearchResult = {
  url: string;
  pageUrl: string;
  title: string;
  snippet?: string;
  source: 'keyword' | 'semantic';
};

const DOC_URL_RE = /^\/docs(?:\/[^?#\s]*)?(?:#[^\s]+)?$/;

export function isDocUrl(url: string): boolean {
  if (typeof url !== 'string' || !DOC_URL_RE.test(url)) return false;
  const path = url.split('#')[0];
  return !path.split('/').includes('..');
}

export function normalizeDocHref(url: string): string {
  const hashIndex = url.indexOf('#');
  const rawPath = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : '';
  const path =
    rawPath.length > 1 && rawPath.endsWith('/')
      ? rawPath.slice(0, -1)
      : rawPath;
  return path + hash;
}

export function canonicalPageUrl(url: string): string {
  const [withoutHash] = url.split('#');
  const [withoutQuery] = withoutHash.split('?');
  if (withoutQuery.length > 1 && withoutQuery.endsWith('/')) {
    return withoutQuery.slice(0, -1);
  }
  return withoutQuery;
}

export function stripMarkdown(value: string): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/(^|[^\w])_([^_]+)_(?!\w)/g, '$1$2')
    .replace(/\*/g, '')
    .replace(/^\s*(?:#{1,6}\s+|>\s+)/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function fallbackTitleFromPath(pageUrl: string): string {
  if (pageUrl === '/docs') return 'Getting started';
  const slug = pageUrl.split('/').filter(Boolean).at(-1) ?? '';
  if (!slug) return 'Documentation';
  const words = slug.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

type HitFragment = { url: string; snippet: string };

type PageGroup = {
  pageUrl: string;
  pageTitle?: string;
  breadcrumbTitle?: string;
  anchoredText?: HitFragment;
  plainText?: HitFragment;
  anchoredHeading?: HitFragment;
  plainHeading?: HitFragment;
};

export function normalizeKeywordResults(
  rows: readonly KeywordSearchRow[],
): NormalizedSearchResult[] {
  const groups = new Map<string, PageGroup>();

  for (const row of rows) {
    if (!row || !isDocUrl(row.url)) continue;
    const text = stripMarkdown(row.content);
    if (!text) continue;

    const href = normalizeDocHref(row.url);
    const pageUrl = canonicalPageUrl(href);
    let group = groups.get(pageUrl);
    if (!group) {
      group = { pageUrl };
      groups.set(pageUrl, group);
    }

    if (!group.breadcrumbTitle && Array.isArray(row.breadcrumbs)) {
      const crumb = stripMarkdown(row.breadcrumbs.at(-1) ?? '');
      if (crumb) group.breadcrumbTitle = crumb;
    }

    const hasAnchor = href.includes('#');

    if (row.type === 'page') {
      if (!group.pageTitle) group.pageTitle = text;
    } else if (row.type === 'text') {
      if (hasAnchor && !group.anchoredText) {
        group.anchoredText = { url: href, snippet: text };
      } else if (!hasAnchor && !group.plainText) {
        group.plainText = { url: href, snippet: text };
      }
    } else if (row.type === 'heading') {
      if (hasAnchor && !group.anchoredHeading) {
        group.anchoredHeading = { url: href, snippet: text };
      } else if (!hasAnchor && !group.plainHeading) {
        group.plainHeading = { url: href, snippet: text };
      }
    }
  }

  const normalized: NormalizedSearchResult[] = [];
  for (const group of groups.values()) {
    const title =
      group.pageTitle ||
      group.breadcrumbTitle ||
      group.anchoredHeading?.snippet ||
      group.plainHeading?.snippet ||
      fallbackTitleFromPath(group.pageUrl);
    const url =
      group.anchoredText?.url ?? group.anchoredHeading?.url ?? group.pageUrl;
    const rawSnippet =
      group.anchoredText?.snippet ??
      group.plainText?.snippet ??
      group.anchoredHeading?.snippet ??
      group.plainHeading?.snippet;
    const snippet =
      rawSnippet && rawSnippet !== title ? rawSnippet : undefined;

    normalized.push({
      url,
      pageUrl: group.pageUrl,
      title,
      ...(snippet ? { snippet } : {}),
      source: 'keyword',
    });
  }

  return normalized;
}

export function normalizeSemanticResults(
  rows: readonly SemanticSearchRow[],
): NormalizedSearchResult[] {
  const seen = new Set<string>();
  const normalized: NormalizedSearchResult[] = [];

  for (const row of rows) {
    if (!row || !isDocUrl(row.url)) continue;
    const title = stripMarkdown(row.title);
    if (!title) continue;

    const href = normalizeDocHref(row.url);
    const pageUrl = canonicalPageUrl(href);
    if (seen.has(pageUrl)) continue;
    seen.add(pageUrl);

    const rawSnippet = stripMarkdown(row.description ?? '');
    const snippet =
      rawSnippet && rawSnippet !== title ? rawSnippet : undefined;

    normalized.push({
      url: href,
      pageUrl,
      title,
      ...(snippet ? { snippet } : {}),
      source: 'semantic',
    });
  }

  return normalized;
}

export function mergeSearchResults(
  keywordResults: readonly NormalizedSearchResult[],
  semanticRows: readonly SemanticSearchRow[],
  limit?: number,
): NormalizedSearchResult[] {
  const seen = new Set<string>();
  const merged: NormalizedSearchResult[] = [];

  for (const item of keywordResults) {
    if (!item || !isDocUrl(item.url) || !item.title) continue;
    const pageUrl = canonicalPageUrl(item.pageUrl || item.url);
    if (seen.has(pageUrl)) continue;
    seen.add(pageUrl);
    merged.push({ ...item, pageUrl });
  }

  for (const item of normalizeSemanticResults(semanticRows)) {
    if (seen.has(item.pageUrl)) continue;
    seen.add(item.pageUrl);
    merged.push(item);
  }

  return typeof limit === 'number' ? merged.slice(0, limit) : merged;
}

export function countKeywordPageHits(
  rows: readonly Pick<KeywordSearchRow, 'type' | 'url'>[],
): number {
  const pages = new Set<string>();
  for (const row of rows) {
    if (row && row.type === 'page' && isDocUrl(row.url)) {
      pages.add(canonicalPageUrl(row.url));
    }
  }
  return pages.size;
}

export function countQueryWords(query: string): number {
  const trimmed = query.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

export function shouldFetchSemantic(
  query: string,
  keywordPageHits: number,
): boolean {
  const trimmed = query.trim();
  if (trimmed.length < SEMANTIC_MIN_QUERY_LENGTH) return false;
  return keywordPageHits <= 0 || countQueryWords(trimmed) >= SEMANTIC_MIN_WORDS;
}

export function normalizeSemanticQueryKey(query: string): string {
  return query
    .trim()
    .slice(0, ASK_MAX_QUERY_LENGTH)
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export type SemanticRequestFn = (
  query: string,
  signal?: AbortSignal,
) => Promise<SemanticSearchRow[]>;

export function createSemanticFetcher(request: SemanticRequestFn) {
  const cache = new Map<string, SemanticSearchRow[]>();
  const inflight = new Map<string, Promise<SemanticSearchRow[]>>();

  return {
    getCached(query: string): SemanticSearchRow[] | undefined {
      const key = normalizeSemanticQueryKey(query);
      return key.length >= SEMANTIC_MIN_QUERY_LENGTH
        ? cache.get(key)
        : undefined;
    },
    async search(
      query: string,
      signal?: AbortSignal,
    ): Promise<SemanticSearchRow[]> {
      const trimmed = query.trim().slice(0, ASK_MAX_QUERY_LENGTH);
      if (trimmed.length < SEMANTIC_MIN_QUERY_LENGTH) return [];

      const key = normalizeSemanticQueryKey(trimmed);
      const cached = cache.get(key);
      if (cached !== undefined) return cached;

      const existing = inflight.get(key);
      if (existing) return existing;

      const pending = request(trimmed, signal)
        .then((rows) => {
          const safe = Array.isArray(rows) ? rows : [];
          cache.set(key, safe);
          inflight.delete(key);
          return safe;
        })
        .catch((err) => {
          inflight.delete(key);
          throw err;
        });

      inflight.set(key, pending);
      return pending;
    },
    clear() {
      cache.clear();
      inflight.clear();
    },
  };
}

export const defaultSemanticFetcher = createSemanticFetcher(
  async (query, signal) => {
    const res = await fetch('/api/semantic?q=' + encodeURIComponent(query), {
      signal,
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { results?: SemanticSearchRow[] };
    return Array.isArray(body?.results) ? body.results : [];
  },
);

export function buildAskHref(query: string): string {
  return '/ask?q=' + encodeURIComponent(query.trim().slice(0, ASK_MAX_QUERY_LENGTH));
}

export type SearchEnterAction =
  | { action: 'navigate'; href: string }
  | { action: 'wait' }
  | { action: 'none' };

/**
 * Where Enter in the home search box goes. While results for the typed query
 * are still loading the press is held ('wait') and resolved once they arrive,
 * so a quick "stripe" + Enter opens the Stripe guide instead of the
 * sign-in-only Ask page. Only a settled search with no matches goes to Ask.
 */
export function resolveSearchEnter(
  query: string,
  results: readonly Pick<NormalizedSearchResult, 'url'>[],
  activeIndex: number,
  pending: boolean,
): SearchEnterAction {
  const trimmed = query.trim();
  if (!trimmed) return { action: 'none' };
  if (pending) return { action: 'wait' };
  if (results.length > 0) {
    const index =
      activeIndex >= 0 && activeIndex < results.length ? activeIndex : 0;
    return { action: 'navigate', href: results[index].url };
  }
  return { action: 'navigate', href: buildAskHref(trimmed) };
}

export function buildAskLabel(query: string): string {
  const trimmed = query.trim();
  return trimmed
    ? `Didn't find it? Ask CleanQuote AI about \u201c${trimmed}\u201d`
    : "Didn't find it? Ask CleanQuote AI";
}

export function formatSearchStatus(count: number): string {
  if (count <= 0) return 'No matching guides';
  return count === 1 ? '1 guide found' : `${count} guides found`;
}
