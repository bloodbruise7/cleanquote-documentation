import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import {
  DOCS_IMAGE_CACHE_CONTROL,
  INTERNAL_HEADERS,
  PREVIEW_COOKIE,
  PREVIEW_COOKIE_SECONDS,
  WRONG_GUESS_DELAY_MS,
  decorate,
  gate,
  issuePreviewCookie,
  previewCookieExpiry,
  secretMatches,
} from '../lib/launch-gate.mjs';
import { clientKey, clientNetwork } from '../lib/client-key.ts';

const origin = 'https://docs.example';
const secret = 'fixture-preview-secret-0123456789abcdef';
const manifestHash = 'a'.repeat(64);
const commit = 'b'.repeat(40);
const versionId = '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0';
const staged = {
  PORTAL_LIVE: 'false',
  DOCS_PREVIEW_SECRET: secret,
  CF_VERSION_METADATA: { id: versionId },
};
const live = { ...staged, PORTAL_LIVE: 'true' };
const t0 = 1_800_000_000_000;

// A recorded clock and sleep: wrong guesses must wait, right ones must not.
function deps(now = t0) {
  const slept = [];
  return {
    slept,
    options: {
      build: commit,
      now: () => now,
      sleep: async (ms) => {
        slept.push(ms);
      },
    },
  };
}
const request = (path = '/docs/quickstart', init = {}) =>
  new Request(origin + path, init);

async function assertMaintenance(response) {
  assert.ok(response instanceof Response);
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('retry-after'), '3600');
  assert.equal(response.headers.get('x-robots-tag'), 'noindex');
}

test('staged: no credential, a wrong header, or an unset secret gives the no-index 503', async () => {
  for (const env of [staged, { PORTAL_LIVE: 'false' }, {}]) {
    const { options, slept } = deps();
    await assertMaintenance(await gate(request(), env, manifestHash, options));
    assert.deepEqual(slept, [], 'no delay without a guess');
  }
  // (Header values are whitespace-trimmed by HTTP itself, so ' ' + secret is the secret.)
  for (const guess of ['wrong', secret + 'x', secret.slice(0, -1), '', 'x' + secret]) {
    const { options, slept } = deps();
    const response = await gate(
      request('/docs', { headers: { 'X-Docs-Preview': guess } }),
      staged,
      manifestHash,
      options,
    );
    await assertMaintenance(response);
    assert.deepEqual(slept, [WRONG_GUESS_DELAY_MS], 'a wrong guess is slowed down');
  }
  // With no secret configured, even an empty header cannot match.
  const { options } = deps();
  await assertMaintenance(
    await gate(
      request('/', { headers: { 'X-Docs-Preview': '' } }),
      { PORTAL_LIVE: 'false', DOCS_PREVIEW_SECRET: '' },
      manifestHash,
      options,
    ),
  );
  // Anything but the exact string 'true' stays staged.
  for (const value of ['TRUE', 'true ', '1', 'yes', undefined]) {
    const { options: o } = deps();
    await assertMaintenance(
      await gate(request(), { ...staged, PORTAL_LIVE: value }, manifestHash, o),
    );
  }
});

test('staged: the correct header forwards without the header and with Worker-stamped internal headers', async () => {
  const { options, slept } = deps();
  const forwarded = await gate(
    request('/api/ai?x=1', {
      method: 'POST',
      headers: {
        'X-Docs-Preview': secret,
        'X-Docs-Manifest': 'c'.repeat(64),
        'X-Docs-Build': 'd'.repeat(40),
        'X-Docs-Version': 'spoofed-version',
        cookie: 'a=1; ' + PREVIEW_COOKIE + '=junk; b=2',
        'content-type': 'application/json',
      },
      body: '{"q":1}',
    }),
    staged,
    manifestHash,
    options,
  );
  assert.ok(forwarded instanceof Request);
  assert.deepEqual(slept, []);
  assert.equal(forwarded.url, origin + '/api/ai?x=1');
  assert.equal(forwarded.method, 'POST');
  assert.equal(await forwarded.text(), '{"q":1}');
  assert.equal(forwarded.headers.get('x-docs-preview'), null);
  assert.equal(forwarded.headers.get('x-docs-manifest'), manifestHash);
  assert.equal(forwarded.headers.get('x-docs-build'), commit);
  assert.equal(forwarded.headers.get('x-docs-version'), versionId);
  assert.equal(forwarded.headers.get('cookie'), 'a=1; b=2');
});

test('client-supplied internal headers are dropped even when the Worker has no value to stamp', async () => {
  const forwarded = await gate(
    request('/docs', {
      headers: {
        'X-Docs-Manifest': 'c'.repeat(64),
        'X-Docs-Build': 'd'.repeat(40),
        'X-Docs-Version': 'spoofed',
        cookie: PREVIEW_COOKIE + '=x',
      },
    }),
    { PORTAL_LIVE: 'true' },
    manifestHash,
    { build: 'not-a-commit' },
  );
  assert.ok(forwarded instanceof Request);
  assert.equal(forwarded.headers.get('x-docs-manifest'), manifestHash);
  assert.equal(forwarded.headers.get('x-docs-build'), null);
  assert.equal(forwarded.headers.get('x-docs-version'), null);
  assert.equal(forwarded.headers.get('cookie'), null);
  assert.deepEqual(INTERNAL_HEADERS, ['X-Docs-Manifest', 'X-Docs-Build', 'X-Docs-Version']);
});

test('live: every request is forwarded without a credential and the preview routes are not served by the gate', async () => {
  for (const path of ['/', '/docs/quickstart', '/api/search', '/__preview', '/__preview/exit']) {
    const forwarded = await gate(request(path), live, manifestHash, deps().options);
    assert.ok(forwarded instanceof Request, path);
    assert.equal(new URL(forwarded.url).pathname, path);
  }
});

test('the secret comparison is exact and works on digests', async () => {
  assert.equal(await secretMatches(secret, secret), true);
  assert.equal(await secretMatches(secret.toUpperCase(), secret), false);
  assert.equal(await secretMatches('', ''), false);
  assert.equal(await secretMatches(secret, undefined), false);
  assert.equal(await secretMatches(undefined, secret), false);
  assert.equal(await secretMatches('x'.repeat(100_000), secret), false);
});

test('decorate: staged responses are private, no-store and no-index, with the security baseline', async () => {
  const app = new Response('page', {
    headers: { 'Cache-Control': 'public, max-age=600', 'Set-Cookie': 'a=1' },
  });
  const response = decorate(app, true);
  assert.equal(await response.text(), 'page');
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('x-robots-tag'), 'noindex');
  assert.equal(response.headers.get('set-cookie'), 'a=1');
  assert.equal(response.headers.get('strict-transport-security'), 'max-age=31536000');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');

  const maintenance = decorate(
    await gate(request(), staged, manifestHash, deps().options),
    true,
  );
  assert.equal(maintenance.status, 503);
  assert.match(maintenance.headers.get('cache-control'), /no-store/);
  assert.equal(maintenance.headers.get('x-robots-tag'), 'noindex');
  assert.equal(maintenance.headers.get('x-content-type-options'), 'nosniff');
});

test('decorate: live responses pass through with HSTS, nosniff, frame denial and a referrer policy', async () => {
  const app = new Response('{"ok":true}', {
    status: 201,
    headers: { 'Cache-Control': 'public, max-age=600', 'Content-Type': 'application/json' },
  });
  const response = decorate(app, false);
  assert.equal(response.status, 201);
  assert.equal(await response.text(), '{"ok":true}');
  assert.equal(response.headers.get('cache-control'), 'public, max-age=600');
  assert.equal(response.headers.get('x-robots-tag'), null);
  const hsts = response.headers.get('strict-transport-security');
  assert.match(hsts, /^max-age=(\d+)$/);
  assert.ok(Number(hsts.slice(8)) >= 31536000, 'at least one year');
  assert.doesNotMatch(hsts, /preload/);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('content-security-policy'), "frame-ancestors 'none'");
  assert.equal(response.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
});

test('decorate keeps headers a route set on purpose', async () => {
  const privateRoute = new Response(null, {
    status: 303,
    headers: {
      Location: '/support',
      'Cache-Control': 'private, no-store',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    },
  });
  const response = decorate(privateRoute, false);
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/support');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(
    response.headers.get('content-security-policy'),
    "default-src 'none'; frame-ancestors 'none'",
  );
  // Immutable provider responses (Response.redirect) are copied, not mutated.
  const redirect = decorate(Response.redirect(origin + '/docs', 307), false);
  assert.equal(redirect.status, 307);
  assert.equal(redirect.headers.get('x-frame-options'), 'DENY');
});

test('decorate caches live /docs-images/*.webp with image/webp while keeping staged and 404 responses uncached', () => {
  const shotPath = '/docs-images/getting-started/home/save-btn.webp';

  const liveMissingType = decorate(new Response(new Uint8Array([1, 2, 3]), { status: 200 }), false, shotPath);
  assert.equal(liveMissingType.headers.get('cache-control'), DOCS_IMAGE_CACHE_CONTROL);
  assert.equal(liveMissingType.headers.get('content-type'), 'image/webp');
  assert.equal(liveMissingType.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(liveMissingType.headers.get('content-security-policy'), "frame-ancestors 'none'");

  const liveOctet = decorate(
    new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'public, max-age=0' },
    }),
    false,
    shotPath,
  );
  assert.equal(liveOctet.headers.get('content-type'), 'image/webp');
  assert.equal(liveOctet.headers.get('cache-control'), DOCS_IMAGE_CACHE_CONTROL);

  const liveWebp = decorate(
    new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { 'Content-Type': 'image/webp' },
    }),
    false,
    shotPath,
  );
  assert.equal(liveWebp.headers.get('content-type'), 'image/webp');
  assert.equal(liveWebp.headers.get('cache-control'), DOCS_IMAGE_CACHE_CONTROL);

  const live304 = decorate(new Response(null, { status: 304 }), false, shotPath);
  assert.equal(live304.headers.get('cache-control'), DOCS_IMAGE_CACHE_CONTROL);
  assert.equal(live304.headers.get('content-type'), null);

  const live404 = decorate(
    new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/html' } }),
    false,
    shotPath,
  );
  assert.equal(live404.headers.get('content-type'), 'text/html');
  assert.equal(live404.headers.get('cache-control'), null);

  // Staged requests must never be publicly cached or indexed.
  const stagedShot = decorate(
    new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'image/webp' } }),
    true,
    shotPath,
  );
  assert.equal(stagedShot.headers.get('cache-control'), 'private, no-store');
  assert.equal(stagedShot.headers.get('x-robots-tag'), 'noindex');
});

function form(body, { path = '/__preview', from = origin, type = 'application/x-www-form-urlencoded', headers = {} } = {}) {
  return request(path, {
    method: 'POST',
    headers: { origin: from, 'content-type': type, ...headers },
    body,
  });
}
const cookieOf = (response) =>
  /^__Host-docs-preview=([^;]*);/.exec(response.headers.get('set-cookie') ?? '')?.[1];

test('preview cookie round trip: POST form sets a host-only HMAC cookie that admits, exit clears it', async () => {
  const page = await gate(request('/__preview'), staged, manifestHash, deps().options);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<form method="post" action="\/__preview">/);
  assert.match(html, /type="password" name="secret"/);
  assert.equal(page.headers.get('x-robots-tag'), 'noindex');
  assert.equal(page.headers.get('cache-control'), 'no-store');

  const { options, slept } = deps();
  const issued = await gate(
    form(new URLSearchParams({ secret }).toString()),
    staged,
    manifestHash,
    options,
  );
  assert.equal(issued.status, 303);
  assert.equal(issued.headers.get('location'), '/');
  assert.deepEqual(slept, []);
  const setCookie = issued.headers.get('set-cookie');
  assert.match(
    setCookie,
    new RegExp(
      '^__Host-docs-preview=v1\\.\\d+\\.[A-Za-z0-9_-]{43}; Max-Age=' +
        PREVIEW_COOKIE_SECONDS +
        '; Path=/; Secure; HttpOnly; SameSite=Lax$',
    ),
  );
  assert.ok(PREVIEW_COOKIE_SECONDS <= 12 * 3600);
  assert.doesNotMatch(setCookie, /Domain=/i);
  const value = cookieOf(issued);
  assert.equal(value.includes(secret), false, 'the cookie never carries the secret');
  assert.equal(Number(value.split('.')[1]), t0 / 1000 + PREVIEW_COOKIE_SECONDS);

  // The cookie admits like the header, and is stripped before the app sees it.
  const forwarded = await gate(
    request('/support', { headers: { cookie: 'theme=dark; ' + PREVIEW_COOKIE + '=' + value } }),
    staged,
    manifestHash,
    deps(t0 + 60_000).options,
  );
  assert.ok(forwarded instanceof Request);
  assert.equal(forwarded.headers.get('cookie'), 'theme=dark');
  assert.equal(forwarded.headers.get('x-docs-manifest'), manifestHash);

  const active = await gate(
    request('/__preview', { headers: { cookie: PREVIEW_COOKIE + '=' + value } }),
    staged,
    manifestHash,
    deps().options,
  );
  const activeHtml = await active.text();
  assert.match(activeHtml, /Private preview is active/);
  assert.match(activeHtml, /<form method="post" action="\/__preview\/exit"><button>Leave preview<\/button><\/form>/);

  const exit = await gate(
    form('', { path: '/__preview/exit' }),
    staged,
    manifestHash,
    deps().options,
  );
  assert.equal(exit.status, 303);
  assert.equal(exit.headers.get('location'), '/__preview');
  assert.equal(
    exit.headers.get('set-cookie'),
    '__Host-docs-preview=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax',
  );
});

test('expired, far-future, forged, re-keyed and malformed cookies are rejected', async () => {
  const value = await issuePreviewCookie(secret, t0);
  const expires = t0 / 1000 + PREVIEW_COOKIE_SECONDS;
  assert.equal(await previewCookieExpiry(value, secret, t0), expires);
  assert.equal(await previewCookieExpiry(value, secret, expires * 1000 - 1000), expires);
  assert.equal(await previewCookieExpiry(value, secret, expires * 1000), null, 'expired');
  assert.equal(
    await previewCookieExpiry(value, secret + '-rotated', t0),
    null,
    'rotating the secret revokes cookies',
  );
  const [, , mac] = value.split('.');
  const extended = 'v1.' + (expires + 3600) + '.' + mac;
  assert.equal(await previewCookieExpiry(extended, secret, t0), null, 'expiry is signed');
  const farFuture = await issuePreviewCookie(secret, t0 + 13 * 3600 * 1000);
  assert.equal(await previewCookieExpiry(farFuture, secret, t0), null, 'never more than 12 hours out');
  const flipped = value.slice(0, -1) + (value.endsWith('A') ? 'B' : 'A');
  for (const bad of [flipped, 'v2' + value.slice(2), value + '.x', '', 'v1..', secret]) {
    assert.equal(await previewCookieExpiry(bad, secret, t0), null, bad);
    const response = await gate(
      request('/docs', { headers: { cookie: PREVIEW_COOKIE + '=' + bad } }),
      staged,
      manifestHash,
      deps().options,
    );
    await assertMaintenance(response);
  }
  const after = await gate(
    request('/docs', { headers: { cookie: PREVIEW_COOKIE + '=' + value } }),
    staged,
    manifestHash,
    deps(expires * 1000 + 1).options,
  );
  await assertMaintenance(after);
  // Live: a leftover cookie is harmless and still stripped.
  const forwarded = await gate(
    request('/docs', { headers: { cookie: PREVIEW_COOKIE + '=' + value } }),
    live,
    manifestHash,
    deps().options,
  );
  assert.equal(forwarded.headers.get('cookie'), null);
});

test('the preview form refuses query strings, other origins, wrong types, oversize bodies and wrong secrets', async () => {
  const body = new URLSearchParams({ secret }).toString();
  const cases = [
    [form(body, { path: '/__preview?secret=' + secret }), 400],
    [request('/__preview?secret=' + secret), 400],
    [form(body, { from: 'https://attacker.example' }), 403],
    [form(body, { from: 'null' }), 403],
    [request('/__preview', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body }), 403],
    [form(JSON.stringify({ secret }), { type: 'application/json' }), 415],
    [form('secret=' + 'x'.repeat(5000)), 413],
    [request('/__preview', { method: 'PUT', headers: { origin }, body }), 405],
    [request('/__preview/exit'), 405],
    [form('', { path: '/__preview/exit', from: 'https://attacker.example' }), 403],
  ];
  for (const [input, status] of cases) {
    const { options, slept } = deps();
    const response = await gate(input, staged, manifestHash, options);
    assert.equal(response.status, status, input.method + ' ' + input.url);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.deepEqual(slept, []);
  }
  const { options, slept } = deps();
  const wrong = await gate(form('secret=not-it'), staged, manifestHash, options);
  assert.equal(wrong.status, 403);
  assert.equal(wrong.headers.get('set-cookie'), null);
  assert.match(await wrong.text(), /not valid/);
  assert.deepEqual(slept, [WRONG_GUESS_DELAY_MS]);
});

test('the preview routes 404 when the secret is unset or too short for the form', async () => {
  for (const env of [
    { PORTAL_LIVE: 'false' },
    { PORTAL_LIVE: 'false', DOCS_PREVIEW_SECRET: 'short-secret' },
  ]) {
    for (const input of [
      request('/__preview'),
      form('secret=short-secret'),
      form('', { path: '/__preview/exit' }),
    ]) {
      const response = await gate(input, env, manifestHash, deps().options);
      assert.equal(response.status, 404);
      assert.equal(response.headers.get('set-cookie'), null);
    }
  }
  // A short secret still works through the header, but never via a cookie.
  const shortEnv = { PORTAL_LIVE: 'false', DOCS_PREVIEW_SECRET: 'short-secret' };
  const viaHeader = await gate(
    request('/docs', { headers: { 'X-Docs-Preview': 'short-secret' } }),
    shortEnv,
    manifestHash,
    deps().options,
  );
  assert.ok(viaHeader instanceof Request);
  const forged = await issuePreviewCookie('short-secret', t0);
  await assertMaintenance(
    await gate(
      request('/docs', { headers: { cookie: PREVIEW_COOKIE + '=' + forged } }),
      shortEnv,
      manifestHash,
      deps().options,
    ),
  );
});

test('form attempts are rate-limited per hashed client network before the secret is compared', async () => {
  const seen = [];
  let allow = true;
  const env = {
    ...staged,
    PREVIEW_RATE_LIMITER: {
      async limit({ key }) {
        seen.push(key);
        return { success: allow };
      },
    },
  };
  const attempt = (ip, secretValue = secret) =>
    form(new URLSearchParams({ secret: secretValue }).toString(), {
      headers: { 'cf-connecting-ip': ip },
    });
  assert.equal((await gate(attempt('203.0.113.7'), env, manifestHash, deps().options)).status, 303);
  allow = false;
  const limited = await gate(attempt('203.0.113.7'), env, manifestHash, deps().options);
  assert.equal(limited.status, 429, 'even the right secret is refused while limited');
  assert.equal(limited.headers.get('retry-after'), '60');
  assert.equal(limited.headers.get('set-cookie'), null);
  assert.equal(seen.length, 2);
  assert.equal(seen[0], seen[1]);
  assert.match(seen[0], /^[a-f0-9]{32}$/);
  assert.equal(seen[0].includes('203'), false, 'the raw address is never used as the key');
  assert.equal(seen[0], await clientKey(attempt('203.0.113.7'), 'preview-form'));

  const failing = {
    ...staged,
    PREVIEW_RATE_LIMITER: { limit: async () => { throw new Error('down'); } },
  };
  assert.equal(
    (await gate(attempt('203.0.113.7'), failing, manifestHash, deps().options)).status,
    429,
    'a failing limiter fails closed',
  );
});

test('client networks: IPv4 as is, IPv6 grouped by /64, junk shares one bucket', async () => {
  assert.equal(clientNetwork('203.0.113.7'), '203.0.113.7');
  assert.equal(clientNetwork(' 203.0.113.7 '), '203.0.113.7');
  assert.equal(clientNetwork('::ffff:203.0.113.7'), '203.0.113.7');
  assert.equal(clientNetwork('2001:db8:85a3:0:1:2:3:4'), '2001:db8:85a3:0::/64');
  assert.equal(clientNetwork('2001:DB8:85A3::8a2e:370:7334'), '2001:db8:85a3:0::/64');
  assert.equal(clientNetwork('2001:0db8:85a3:0000::1'), '2001:db8:85a3:0::/64');
  assert.equal(clientNetwork('::1'), '0:0:0:0::/64');
  for (const bad of ['', null, undefined, '999.1.1.1', 'not-an-ip', '1::2::3', '1:2:3:4:5:6:7:8:9', '1:2:3:4:5:6:7:8::', 'fe80::1%eth0', '::ffff:999.1.1.1'])
    assert.equal(clientNetwork(bad), '', String(bad));
  const key = async (ip) =>
    clientKey(new Request(origin, ip ? { headers: { 'cf-connecting-ip': ip } } : {}), 'semantic');
  assert.equal(await key('2001:db8:85a3:0:1:2:3:4'), await key('2001:db8:85a3:0:ffff::9'));
  assert.notEqual(await key('2001:db8:85a3:1::1'), await key('2001:db8:85a3:0::1'));
  assert.notEqual(await key('203.0.113.7'), await key('203.0.113.8'));
  assert.equal(await key(undefined), await key('garbage'));
  assert.notEqual(
    await clientKey(new Request(origin, { headers: { 'cf-connecting-ip': '203.0.113.7' } }), 'semantic'),
    await clientKey(new Request(origin, { headers: { 'cf-connecting-ip': '203.0.113.7' } }), 'preview-form'),
    'keys are scoped to their purpose',
  );
});

test('worker.mjs gates fetch, stamps the manifest and decorates every response', async () => {
  const seen = [];
  globalThis.__launchGateApp = async (req) => {
    seen.push(req);
    return new Response('from app', { headers: { 'Cache-Control': 'public, max-age=60' } });
  };
  const manifest = { hash: manifestHash, format: 'docs-input-v2', chunks: [], build: { commit } };
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === './.open-next/worker.js')
        return {
          url: 'data:text/javascript,export default { fetch: (r) => globalThis.__launchGateApp(r) }',
          shortCircuit: true,
        };
      if (specifier === './.open-next/docs-index-meta.json')
        return {
          url:
            'data:text/javascript;base64,' +
            Buffer.from('export default ' + JSON.stringify(manifest)).toString('base64'),
          shortCircuit: true,
        };
      return next(specifier, context);
    },
  });
  try {
    const { default: worker } = await import('../worker.mjs?launch-gate');
    const closed = await worker.fetch(request('/docs'), { PORTAL_LIVE: 'false' }, {});
    assert.equal(closed.status, 503);
    assert.equal(closed.headers.get('x-robots-tag'), 'noindex');
    assert.equal(closed.headers.get('x-frame-options'), 'DENY');
    assert.equal(seen.length, 0, 'the app never sees a gated request');

    const preview = await worker.fetch(
      request('/docs', { headers: { 'X-Docs-Preview': secret, 'X-Docs-Manifest': 'e'.repeat(64) } }),
      staged,
      {},
    );
    assert.equal(await preview.text(), 'from app');
    assert.equal(preview.headers.get('cache-control'), 'private, no-store');
    assert.equal(preview.headers.get('x-robots-tag'), 'noindex');
    assert.equal(seen[0].headers.get('x-docs-manifest'), manifestHash);
    assert.equal(seen[0].headers.get('x-docs-build'), commit);
    assert.equal(seen[0].headers.get('x-docs-version'), versionId);
    assert.equal(seen[0].headers.get('x-docs-preview'), null);

    const open = await worker.fetch(request('/docs'), live, {});
    assert.equal(open.status, 200);
    assert.equal(open.headers.get('cache-control'), 'public, max-age=60');
    assert.equal(open.headers.get('x-robots-tag'), null);
    assert.equal(open.headers.get('strict-transport-security'), 'max-age=31536000');
    assert.equal(open.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');

    globalThis.__launchGateApp = async () => new Response(new Uint8Array([0]), { status: 200 });
    const shot = await worker.fetch(
      request('/docs-images/getting-started/home/save-btn.webp'),
      live,
      {},
    );
    assert.equal(shot.status, 200);
    assert.equal(shot.headers.get('content-type'), 'image/webp');
    assert.equal(shot.headers.get('cache-control'), DOCS_IMAGE_CACHE_CONTROL);

    const gatedShot = await worker.fetch(
      request('/docs-images/getting-started/home/save-btn.webp'),
      staged,
      {},
    );
    assert.equal(gatedShot.status, 503);
    assert.equal(gatedShot.headers.get('cache-control'), 'private, no-store');
  } finally {
    hooks.deregister();
    delete globalThis.__launchGateApp;
  }
});
