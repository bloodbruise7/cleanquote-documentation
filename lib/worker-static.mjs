// Helpers for static-asset-backed routes handled by worker.mjs.
// Pure functions over URLs and Request/Response so unit tests can exercise them
// without the OpenNext bundle.

const DOCS_INDEX_ASSET_PATH = '/cdn-cgi/docs-index.json';
const DOCS_PAGES_ASSET_PATH = '/cdn-cgi/docs-pages.json';
const INTERNAL_ASSET_FILES = new Set([
  DOCS_INDEX_ASSET_PATH,
  DOCS_PAGES_ASSET_PATH,
]);
const INTERNAL_CACHE_PREFIX = '/cdn-cgi/_next_cache';
// This app is strictly App Router (`appType: "app"`). Blocking `/_next/data`
// prevents OpenNext's Pages Router `fixDataPage` rewrite from turning
// `/_next/data/<buildId>/cdn-cgi/docs-index.json.json` into an internal asset
// read or rewriting a static-only route past `isStaticOnlyPath`.
const NEXT_DATA_PREFIX = '/_next/data';
const NEXT_IMAGE_PATH = '/_next/image';
const CDN_CGI_IMAGE_PREFIX = '/cdn-cgi/image/';
const MAX_DECODE_PASSES = 3;

// None of the prerendered routes use Next.js Draft Mode, ISR revalidation or
// Server Actions. Stripping these headers (and the entire Cookie header, since
// static-only routes are unauthenticated and `gate()` already validated the
// preview cookie) prevents callers from making OpenNext's cache interceptor
// skip static assets and hit a stripped route stub (note OpenNext checks
// `cookie.includes('__prerender_bypass')` as a substring, not just by name).
const CACHE_BYPASS_HEADERS = [
  'next-action',
  'x-prerender-revalidate',
  'x-prerender-revalidate-if-generated',
  'x-next-revalidate-tag-token',
  'x-action-forwarded',
];

const guardedAssetsCache = new WeakMap();

function decodePath(pathname, maxPasses = 1) {
  let current = pathname;
  for (let i = 0; i < maxPasses; i++) {
    let next;
    try {
      next = decodeURIComponent(current);
    } catch {
      return null;
    }
    if (next === current) break;
    current = next;
  }
  return current;
}

// Fallback for malformed percent-encoding (e.g. `/%63dn-cgi/%ZZ`) so a bogus
// escape cannot hide an encoded internal segment behind a decodeURIComponent
// exception.
function decodePartialAscii(pathname) {
  if (typeof pathname !== 'string') return '';
  return pathname.replace(/%([0-9a-fA-F]{2})/g, (match, hex) => {
    const code = Number.parseInt(hex, 16);
    return code >= 0x20 && code <= 0x7e ? String.fromCharCode(code) : match;
  });
}

function normalizePathname(pathname, maxDecodePasses = 1) {
  if (typeof pathname !== 'string') return '';
  const decoded = decodePath(pathname, maxDecodePasses);
  if (decoded === null) return null;
  const parts = decoded.replaceAll('\\', '/').split('/');
  const resolved = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  return '/' + resolved.join('/');
}

/**
 * True for internal build artifacts stored under `.open-next/assets/cdn-cgi/`
 * that only the Worker itself may read via the ASSETS binding.
 */
export function isInternalAssetPath(pathname) {
  const normalized = normalizePathname(pathname, MAX_DECODE_PASSES);
  if (normalized === null) {
    return decodePartialAscii(pathname)
      .replaceAll('\\', '/')
      .toLowerCase()
      .includes('cdn-cgi');
  }
  const lower = normalized.toLowerCase();
  return (
    INTERNAL_ASSET_FILES.has(lower) ||
    lower === INTERNAL_CACHE_PREFIX ||
    lower.startsWith(INTERNAL_CACHE_PREFIX + '/')
  );
}

/**
 * True for Pages Router data endpoints (`/_next/data/...`), which are unused
 * in this App Router application and would otherwise trigger OpenNext's
 * `fixDataPage` path rewrite before `assetResolver` and `cacheInterceptor`.
 */
export function isNextDataPath(pathname) {
  const normalized = normalizePathname(pathname, MAX_DECODE_PASSES);
  if (normalized === null) {
    return decodePartialAscii(pathname)
      .replaceAll('\\', '/')
      .toLowerCase()
      .includes('_next/data');
  }
  const lower = normalized.toLowerCase();
  return lower === NEXT_DATA_PREFIX || lower.startsWith(NEXT_DATA_PREFIX + '/');
}

function targetsInternalAsset(rawTarget) {
  if (typeof rawTarget !== 'string' || !rawTarget) return false;
  const trimmed = rawTarget.trim();
  const schemeMatch = /^(https?):\/+([^/].*)$/i.exec(trimmed);
  if (schemeMatch || trimmed.startsWith('//')) {
    try {
      const candidateUrl = schemeMatch
        ? `${schemeMatch[1]}://${schemeMatch[2]}`
        : `https:${trimmed}`;
      const parsed = new URL(candidateUrl);
      return isInternalAssetPath(parsed.pathname) || isNextDataPath(parsed.pathname);
    } catch {
      const partial = decodePartialAscii(trimmed).replaceAll('\\', '/').toLowerCase();
      return partial.includes('cdn-cgi') || partial.includes('_next/data');
    }
  }
  const beforeQuery = trimmed.split(/[?#]/, 1)[0];
  const candidate = beforeQuery.startsWith('/') ? beforeQuery : '/' + beforeQuery;
  if (isInternalAssetPath(candidate) || isNextDataPath(candidate)) return true;
  const decoded = decodePath(candidate, MAX_DECODE_PASSES);
  if (decoded === null) return false;
  const decodedBeforeQuery = decoded.split(/[?#]/, 1)[0];
  return (
    isInternalAssetPath(decodedBeforeQuery) || isNextDataPath(decodedBeforeQuery)
  );
}

/**
 * True for external HTTP requests that target internal build artifacts
 * directly, via OpenNext's Pages Router `/_next/data` rewrite, or as the
 * source URL of `/_next/image` or `/cdn-cgi/image`.
 */
export function isBlockedExternalRequest(requestOrUrl) {
  const url =
    requestOrUrl instanceof URL
      ? requestOrUrl
      : typeof requestOrUrl === 'string'
        ? new URL(requestOrUrl, 'https://assets.local')
        : new URL(requestOrUrl.url);
  const { pathname, searchParams } = url;
  if (isInternalAssetPath(pathname) || isNextDataPath(pathname)) return true;

  const normalized = normalizePathname(pathname, MAX_DECODE_PASSES);
  if (normalized === null) {
    const partial = decodePartialAscii(pathname).replaceAll('\\', '/').toLowerCase();
    if (partial.includes('_next/image')) {
      return searchParams.getAll('url').some(targetsInternalAsset);
    }
    if (partial.includes('cdn-cgi/image')) {
      return true;
    }
    return false;
  }

  const lower = normalized.toLowerCase();
  if (lower === NEXT_IMAGE_PATH) {
    return searchParams.getAll('url').some(targetsInternalAsset);
  }
  if (lower.startsWith(CDN_CGI_IMAGE_PREFIX)) {
    const decoded = decodePath(pathname, MAX_DECODE_PASSES) ?? normalized;
    const rawMatch = /^\/+cdn-cgi\/+image\/+[^/]+\/(.+)$/i.exec(
      decoded.replaceAll('\\', '/'),
    );
    const normMatch = /^\/cdn-cgi\/image\/[^/]+\/(.+)$/i.exec(normalized);
    if (
      (rawMatch && targetsInternalAsset(rawMatch[1])) ||
      (normMatch && targetsInternalAsset(normMatch[1]))
    ) {
      return true;
    }
  }
  return false;
}

function isDocsIndexAssetPath(pathname) {
  const normalized = normalizePathname(pathname, MAX_DECODE_PASSES);
  if (normalized === null) {
    const partial = decodePartialAscii(pathname).replaceAll('\\', '/').toLowerCase();
    return partial.includes('cdn-cgi') && partial.includes('docs-index');
  }
  return normalized.toLowerCase() === DOCS_INDEX_ASSET_PATH;
}

/**
 * Wraps `env.ASSETS` during HTTP request handling so the full indexing manifest
 * (`cdn-cgi/docs-index.json`, read only by the scheduled handler) can never be
 * read from an HTTP request even if an upstream router rewrite bypasses URL
 * checks. Preserves the wrapped binding identity per isolate so in-memory
 * caches keyed on the binding (e.g. `lib/doc-pages.ts`) continue to hit.
 */
export function guardFetchAssets(env) {
  const rawAssets = env?.ASSETS;
  if (!rawAssets || typeof rawAssets.fetch !== 'function') return env;
  let guarded = guardedAssetsCache.get(rawAssets);
  if (!guarded) {
    guarded = {
      fetch: (input, init) => {
        let pathname = '';
        try {
          const rawUrl =
            typeof input === 'string'
              ? input
              : input instanceof URL
                ? input.href
                : input?.url;
          if (typeof rawUrl !== 'string') {
            return Promise.resolve(
              new Response('Not found.', {
                status: 404,
                headers: { 'Cache-Control': 'no-store' },
              }),
            );
          }
          pathname = new URL(rawUrl, 'http://assets.local').pathname;
        } catch {
          return Promise.resolve(
            new Response('Not found.', {
              status: 404,
              headers: { 'Cache-Control': 'no-store' },
            }),
          );
        }
        if (isDocsIndexAssetPath(pathname)) {
          return Promise.resolve(
            new Response('Not found.', {
              status: 404,
              headers: { 'Cache-Control': 'no-store' },
            }),
          );
        }
        return rawAssets.fetch(input, init);
      },
    };
    guardedAssetsCache.set(rawAssets, guarded);
  }
  return new Proxy(env, {
    get(target, prop) {
      if (prop === 'ASSETS') return guarded;
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * True for routes whose compiled server code is stripped from the Worker bundle
 * because every valid response is prerendered into `cdn-cgi/_next_cache`.
 * Keep in sync with `STATIC_ONLY_ROUTES` in `scripts/build-worker.mjs`.
 */
export function isStaticOnlyPath(pathname) {
  const normalized = normalizePathname(pathname);
  if (normalized === null || normalized === '') return false;
  const trimmed =
    normalized.length > 1 && normalized.endsWith('/')
      ? normalized.slice(0, -1)
      : normalized;
  return (
    trimmed === '/' ||
    trimmed === '/docs' ||
    trimmed.startsWith('/docs/') ||
    trimmed === '/api/search' ||
    trimmed === '/sitemap.xml'
  );
}

export function stripCacheBypass(request) {
  const cleaned = new Request(request);
  for (const name of CACHE_BYPASS_HEADERS) cleaned.headers.delete(name);
  cleaned.headers.delete('cookie');
  return cleaned;
}

export function staticUnavailableResponse(pathname, method = 'GET') {
  const normalized = normalizePathname(pathname) ?? '';
  const trimmed =
    normalized.length > 1 && normalized.endsWith('/')
      ? normalized.slice(0, -1)
      : normalized;
  const head = method === 'HEAD';
  if (trimmed === '/api/search') {
    return new Response(
      head ? null : JSON.stringify({ error: 'Search is temporarily unavailable.' }),
      {
        status: 503,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      },
    );
  }
  return new Response(
    head ? null : 'CleanQuote Help Center is temporarily unavailable.',
    {
      status: 503,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      },
    },
  );
}
