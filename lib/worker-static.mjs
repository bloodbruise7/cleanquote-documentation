// Helpers for static-asset-backed routes handled by worker.mjs.
// Pure functions over URLs and Request/Response so unit tests can exercise them
// without the OpenNext bundle.

const INTERNAL_ASSET_FILES = new Set([
  '/cdn-cgi/docs-index.json',
  '/cdn-cgi/docs-pages.json',
]);
const INTERNAL_CACHE_PREFIX = '/cdn-cgi/_next_cache';

// None of the prerendered routes use Next.js Draft Mode, ISR revalidation or
// Server Actions. Stripping these prevents an unauthenticated caller from
// making OpenNext's cache interceptor skip static assets and hit a stripped
// route stub.
const CACHE_BYPASS_HEADERS = ['next-action', 'x-prerender-revalidate'];
const CACHE_BYPASS_COOKIES = new Set([
  '__prerender_bypass',
  '__next_preview_data',
]);

function normalizePathname(pathname) {
  if (typeof pathname !== 'string') return '';
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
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
  const normalized = normalizePathname(pathname);
  if (normalized === null) {
    return (
      typeof pathname === 'string' &&
      pathname.toLowerCase().includes('cdn-cgi')
    );
  }
  const lower = normalized.toLowerCase();
  return (
    INTERNAL_ASSET_FILES.has(lower) ||
    lower === INTERNAL_CACHE_PREFIX ||
    lower.startsWith(INTERNAL_CACHE_PREFIX + '/')
  );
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

function stripCookies(headers, blocked) {
  const header = headers.get('cookie');
  if (!header) return;
  const kept = header
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      const index = part.indexOf('=');
      const name = index > 0 ? part.slice(0, index).trim() : part;
      return part && !blocked.has(name);
    });
  if (kept.length) headers.set('cookie', kept.join('; '));
  else headers.delete('cookie');
}

export function stripCacheBypass(request) {
  const cleaned = new Request(request);
  for (const name of CACHE_BYPASS_HEADERS) cleaned.headers.delete(name);
  stripCookies(cleaned.headers, CACHE_BYPASS_COOKIES);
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
