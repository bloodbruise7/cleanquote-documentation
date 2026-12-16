// The launch gate in front of every documentation Worker request. Pure
// functions over Request/Response, so tests can exercise them without the
// OpenNext bundle; worker.mjs only wires them together.
//
// While PORTAL_LIVE is anything but the exact string 'true' the site is
// staged: every route, asset and API answers with a no-index 503 unless the
// request proves it knows DOCS_PREVIEW_SECRET, either with the X-Docs-Preview
// header or with the preview cookie issued by POST /__preview.
import { clientKey } from './client-key.ts';

export const PREVIEW_HEADER = 'X-Docs-Preview';
export const PREVIEW_COOKIE = '__Host-docs-preview';
export const PREVIEW_PATH = '/__preview';
export const PREVIEW_EXIT_PATH = '/__preview/exit';
/** Lifetime of a preview cookie. Never more than 12 hours. */
export const PREVIEW_COOKIE_SECONDS = 8 * 60 * 60;
const MAX_PREVIEW_COOKIE_SECONDS = 12 * 60 * 60;
/** The browser form is only offered for a secret at least this long. */
export const MIN_FORM_SECRET_LENGTH = 32;
/** A wrong secret (header or form) is answered only after this delay. */
export const WRONG_GUESS_DELAY_MS = 1000;
const MAX_FORM_BYTES = 4096;
/** Internal request headers that only the Worker may set. */
export const INTERNAL_HEADERS = ['X-Docs-Manifest', 'X-Docs-Build', 'X-Docs-Version'];

const encoder = new TextEncoder();
const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function isStaged(env) {
  return env?.PORTAL_LIVE !== 'true';
}

export function maintenance() {
  return new Response('CleanQuote Help Center is being prepared for launch.', {
    status: 503,
    headers: {
      'Cache-Control': 'no-store',
      'Retry-After': '3600',
      'X-Robots-Tag': 'noindex',
    },
  });
}

async function sha256(value) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}

function equalBytes(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

/**
 * Constant-time secret check: both sides are hashed to fixed-length SHA-256
 * digests first, so neither the length nor the first differing byte leaks.
 */
export async function secretMatches(supplied, secret) {
  if (typeof supplied !== 'string' || typeof secret !== 'string' || !secret)
    return false;
  const [a, b] = await Promise.all([sha256(supplied), sha256(secret)]);
  return equalBytes(a, b);
}

function base64url(bytes) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// The cookie never contains the secret: it is an expiry plus an HMAC, keyed by
// the secret, over that expiry. Rotating DOCS_PREVIEW_SECRET revokes every
// outstanding cookie.
async function cookieMac(secret, expires) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode('docs-preview.v1.' + expires),
  );
  return base64url(new Uint8Array(mac));
}

export async function issuePreviewCookie(secret, nowMs) {
  const expires = Math.floor(nowMs / 1000) + PREVIEW_COOKIE_SECONDS;
  return 'v1.' + expires + '.' + (await cookieMac(secret, expires));
}

/** The cookie's expiry (seconds since epoch) when it is authentic and live, else null. */
export async function previewCookieExpiry(value, secret, nowMs) {
  if (typeof secret !== 'string' || !secret || typeof value !== 'string')
    return null;
  const match = /^v1\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!match) return null;
  const expires = Number(match[1]);
  const now = Math.floor(nowMs / 1000);
  if (
    !Number.isSafeInteger(expires) ||
    expires <= now ||
    expires > now + MAX_PREVIEW_COOKIE_SECONDS
  )
    return null;
  const expected = await cookieMac(secret, expires);
  return equalBytes(encoder.encode(match[2]), encoder.encode(expected))
    ? expires
    : null;
}

function cookieValues(request, name) {
  const header = request.headers.get('cookie');
  if (!header) return [];
  const values = [];
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name)
      values.push(part.slice(index + 1).trim());
  }
  return values;
}

/** The browser form (and the cookie it issues) exist only while staged with a long secret. */
export function previewFormEnabled(env) {
  return (
    isStaged(env) &&
    typeof env?.DOCS_PREVIEW_SECRET === 'string' &&
    env.DOCS_PREVIEW_SECRET.length >= MIN_FORM_SECRET_LENGTH
  );
}

async function validCookieExpiry(request, env, nowMs) {
  if (!previewFormEnabled(env)) return null;
  // Any authentic copy admits; at most a few are checked.
  for (const value of cookieValues(request, PREVIEW_COOKIE).slice(0, 4)) {
    const expires = await previewCookieExpiry(value, env.DOCS_PREVIEW_SECRET, nowMs);
    if (expires !== null) return expires;
  }
  return null;
}

async function admitted(request, env, now, sleep) {
  const secret = env?.DOCS_PREVIEW_SECRET;
  if (typeof secret !== 'string' || !secret) return false;
  if ((await validCookieExpiry(request, env, now())) !== null) return true;
  const supplied = request.headers.get(PREVIEW_HEADER);
  if (supplied === null) return false;
  if (await secretMatches(supplied, secret)) return true;
  // A wrong header costs the guesser a second of wall time and us no CPU.
  await sleep(WRONG_GUESS_DELAY_MS);
  return false;
}

function stripPreviewCookie(headers) {
  const header = headers.get('cookie');
  if (!header) return;
  const kept = header
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      const index = part.indexOf('=');
      const name = index > 0 ? part.slice(0, index).trim() : part;
      return part && name !== PREVIEW_COOKIE;
    });
  if (kept.length) headers.set('cookie', kept.join('; '));
  else headers.delete('cookie');
}

function versionId(env) {
  const id = env?.CF_VERSION_METADATA?.id;
  return typeof id === 'string' && /^[0-9a-f-]{8,64}$/i.test(id) ? id : null;
}

function buildCommit(value) {
  return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value) ? value : null;
}

function forward(request, env, manifestHash, build) {
  const forwarded = new Request(request);
  forwarded.headers.delete(PREVIEW_HEADER);
  stripPreviewCookie(forwarded.headers);
  // Overwrite whatever the client sent: the app trusts these.
  for (const name of INTERNAL_HEADERS) forwarded.headers.delete(name);
  forwarded.headers.set('X-Docs-Manifest', manifestHash);
  const commit = buildCommit(build);
  if (commit) forwarded.headers.set('X-Docs-Build', commit);
  const version = versionId(env);
  if (version) forwarded.headers.set('X-Docs-Version', version);
  return forwarded;
}

const pageHeaders = {
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex',
  'Referrer-Policy': 'no-referrer',
  // The preview pages are served by the Worker itself, so they can carry a
  // complete policy: no scripts at all, forms only to this origin.
  'Content-Security-Policy':
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

function plain(status, body, extra = {}) {
  return new Response(body, {
    status,
    headers: { ...pageHeaders, 'Content-Type': 'text/plain; charset=utf-8', ...extra },
  });
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function previewPage({ activeUntil = null, error = false } = {}) {
  const until =
    activeUntil === null
      ? ''
      : new Date(activeUntil * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const body =
    activeUntil !== null
      ? `<p>Private preview is active in this browser until ${escapeHtml(until)}.</p>
<p><a href="/">Continue to the Help Center</a></p>
<form method="post" action="${PREVIEW_EXIT_PATH}"><button>Leave preview</button></form>`
      : `${error ? '<p role="alert">That preview secret is not valid.</p>' : ''}
<p>Enter the preview secret to browse the staged Help Center in this browser for ${PREVIEW_COOKIE_SECONDS / 3600} hours. Sign-in and staff checks still apply.</p>
<form method="post" action="${PREVIEW_PATH}">
<label>Preview secret <input type="password" name="secret" autocomplete="off" required maxlength="1024"></label>
<button>Start preview</button>
</form>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Private preview · CleanQuote Help Center</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;color:#1f2937}input{display:block;width:100%;margin:.25rem 0 1rem;padding:.5rem;font:inherit}button{padding:.5rem 1rem;font:inherit}</style>
</head><body><main><h1>Private preview</h1>
${body}
</main></body></html>`;
}

function html(status, markup, extra = {}) {
  return new Response(markup, {
    status,
    headers: { ...pageHeaders, 'Content-Type': 'text/html; charset=utf-8', ...extra },
  });
}

function cookieHeader(value, maxAge) {
  return (
    PREVIEW_COOKIE + '=' + value + '; Max-Age=' + maxAge + '; Path=/; Secure; HttpOnly; SameSite=Lax'
  );
}

function seeOther(location, cookie) {
  return new Response(null, {
    status: 303,
    headers: { ...pageHeaders, Location: location, 'Set-Cookie': cookie },
  });
}

// Browsers send Origin on every form POST; anything else is refused.
function sameOrigin(request, url) {
  return request.headers.get('origin') === url.origin;
}

async function readForm(request) {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (!Number.isFinite(declared) || declared > MAX_FORM_BYTES) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_FORM_BYTES) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

// Every form submission counts against PREVIEW_RATE_LIMITER (when bound)
// before the secret is even compared, so guessing through the form is
// bounded per client network. An unbound limiter leaves only the delay.
async function takeFormAttempt(request, env) {
  const limiter = env?.PREVIEW_RATE_LIMITER;
  if (!limiter) return true;
  try {
    const { success } = await limiter.limit({
      key: await clientKey(request, 'preview-form'),
    });
    return success === true;
  } catch {
    return false;
  }
}

async function previewRoute(request, env, url, now, sleep) {
  if (!previewFormEnabled(env)) return plain(404, 'Not found.');
  // The secret is only ever accepted in a POST body.
  if (url.search) return plain(400, 'This address does not take a query string.');
  if (url.pathname === PREVIEW_EXIT_PATH) {
    if (request.method !== 'POST') return plain(405, 'Use the Leave preview button.', { Allow: 'POST' });
    if (!sameOrigin(request, url)) return plain(403, 'Forbidden.');
    return seeOther(PREVIEW_PATH, cookieHeader('', 0));
  }
  if (request.method === 'GET' || request.method === 'HEAD') {
    const activeUntil = await validCookieExpiry(request, env, now());
    return html(200, previewPage({ activeUntil }));
  }
  if (request.method !== 'POST') return plain(405, 'Method not allowed.', { Allow: 'GET, POST' });
  if (!sameOrigin(request, url)) return plain(403, 'Forbidden.');
  const type = (request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') return plain(415, 'Unsupported form encoding.');
  if (!(await takeFormAttempt(request, env)))
    return plain(429, 'Too many attempts. Try again in a minute.', { 'Retry-After': '60' });
  const form = await readForm(request);
  if (form === null) return plain(413, 'Form too large.');
  const supplied = new URLSearchParams(form).get('secret') ?? '';
  if (!(await secretMatches(supplied, env.DOCS_PREVIEW_SECRET))) {
    await sleep(WRONG_GUESS_DELAY_MS);
    return html(403, previewPage({ error: true }));
  }
  const value = await issuePreviewCookie(env.DOCS_PREVIEW_SECRET, now());
  return seeOther('/', cookieHeader(value, PREVIEW_COOKIE_SECONDS));
}

/**
 * Returns a Response to send as-is (maintenance page or a preview route), or
 * the Request to forward to the app. The forwarded request never carries the
 * preview header or cookie, and always carries the Worker's own
 * X-Docs-Manifest (plus X-Docs-Build / X-Docs-Version when known).
 */
export async function gate(request, env, manifestHash, options = {}) {
  const { build = null, now = Date.now, sleep = defaultSleep } = options;
  if (isStaged(env)) {
    const url = new URL(request.url);
    if (url.pathname === PREVIEW_PATH || url.pathname === PREVIEW_EXIT_PATH)
      return previewRoute(request, env, url, now, sleep);
    if (!(await admitted(request, env, now, sleep))) return maintenance();
  }
  return forward(request, env, manifestHash, build);
}

// Baseline headers for every response. A header a route already set on
// purpose (privateHeaders' no-referrer, the SSO handoff's policy) is kept.
// Only frame-ancestors is set for CSP: a full policy would break Turnstile,
// Fumadocs and Next's inline scripts.
export const SECURITY_HEADERS = [
  ['Strict-Transport-Security', 'max-age=31536000'],
  ['X-Content-Type-Options', 'nosniff'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['X-Frame-Options', 'DENY'],
  ['Content-Security-Policy', "frame-ancestors 'none'"],
];

export const DOCS_IMAGES_PREFIX = '/docs-images/';
// Screenshots use stable semantic paths (replaced in place when re-taken), so
// cache them for a week with stale-while-revalidate rather than immutable.
export const DOCS_IMAGE_CACHE_CONTROL =
  'public, max-age=604800, stale-while-revalidate=604800';

function isDocsWebpPath(pathname) {
  if (typeof pathname !== 'string' || !pathname.startsWith(DOCS_IMAGES_PREFIX))
    return false;
  return pathname.toLowerCase().endsWith('.webp');
}

export function decorate(response, staged, pathname = '') {
  const decorated = new Response(response.body, response);
  for (const [name, value] of SECURITY_HEADERS)
    if (!decorated.headers.has(name)) decorated.headers.set(name, value);
  if (!staged && isDocsWebpPath(pathname)) {
    if (decorated.status === 200 || decorated.status === 206) {
      const type = (decorated.headers.get('content-type') ?? '')
        .split(';')[0]
        .trim()
        .toLowerCase();
      if (!type || type === 'application/octet-stream')
        decorated.headers.set('Content-Type', 'image/webp');
      decorated.headers.set('Cache-Control', DOCS_IMAGE_CACHE_CONTROL);
    } else if (decorated.status === 304) {
      decorated.headers.set('Cache-Control', DOCS_IMAGE_CACHE_CONTROL);
    }
  }
  if (staged) {
    decorated.headers.set('Cache-Control', 'private, no-store');
    decorated.headers.set('X-Robots-Tag', 'noindex');
  }
  return decorated;
}
