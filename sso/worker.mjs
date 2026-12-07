import {
  coreOrigin,
  publicApiKey,
  revokeCoreSession,
  verifiedOAuthMembership,
} from '../lib/auth-membership.ts';

const APP = 'https://app.thecleanquote.com';
const DOCS = 'https://documentation.thecleanquote.com';
const BASE = '/__docs-sso/';
const ISSUER = APP + '/__docs-sso';
const CALLBACK = APP + BASE + 'callback';
const RECEIVER = DOCS + '/auth/sso/callback';
const COOKIE = '__Secure-cq-docs-oauth';
const noncePattern = /^[A-Za-z0-9_-]{43}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const enc = new TextEncoder();
const b64 = (bytes) => Buffer.from(bytes).toString('base64url');
const json = (data) => b64(enc.encode(JSON.stringify(data)));
const clock = () => Math.floor(Date.now() / 1000);
const random = () => b64(crypto.getRandomValues(new Uint8Array(32)));

function headers(nonce) {
  return {
    'Cache-Control': 'private, no-store, max-age=0',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'X-Robots-Tag': 'noindex, nofollow',
    'Content-Security-Policy':
      "default-src 'none'; script-src " +
      (nonce ? "'nonce-" + nonce + "'" : "'none'") +
      '; connect-src ' +
      coreOrigin +
      "; style-src 'none'; form-action " +
      RECEIVER +
      "; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
}
function page(body, nonce, extra = {}) {
  return new Response(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CleanQuote support sign-in</title></head><body><main>' +
      body +
      '</main></body></html>',
    {
      headers: {
        ...headers(nonce),
        'Content-Type': 'text/html; charset=utf-8',
        ...extra,
      },
    },
  );
}
function error(status, text) {
  return new Response(text, {
    status,
    headers: { ...headers(), 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
function flowCookie(value, age) {
  return (
    COOKIE +
    '=' +
    value +
    '; Path=' +
    BASE +
    '; Secure; HttpOnly; SameSite=Lax; Max-Age=' +
    age
  );
}
function signingConfig(env) {
  const key = publicApiKey(env.CLEANQUOTE_PUBLISHABLE_KEY);
  const client = env.CLEANQUOTE_OAUTH_CLIENT_ID;
  const jwk = JSON.parse(env.DOCS_SSO_PRIVATE_JWK || 'null');
  if (
    !key ||
    !/^[A-Za-z0-9._-]+$/.test(key) ||
    !uuid.test(client || '') ||
    jwk?.kty !== 'EC' ||
    jwk.crv !== 'P-256' ||
    !jwk.d ||
    !jwk.x ||
    !jwk.y
  )
    throw Error('Unavailable');
  return { key, client, jwk };
}
async function sign(claims, typ, jwk) {
  const payload = json({ alg: 'ES256', typ }) + '.' + json(claims);
  const key = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  return (
    payload +
    '.' +
    b64(
      await crypto.subtle.sign(
        { name: 'ECDSA', hash: 'SHA-256' },
        key,
        enc.encode(payload),
      ),
    )
  );
}
async function flowFrom(request, jwk) {
  const values = (request.headers.get('cookie') || '')
    .split(';')
    .map((x) => x.trim())
    .filter((x) => x.startsWith(COOKIE + '='));
  if (values.length !== 1 || values[0].length > 2500) return null;
  const parts = values[0].slice(COOKIE.length + 1).split('.');
  if (parts.length !== 3 || !parts.every((x) => /^[A-Za-z0-9_-]+$/.test(x)))
    return null;
  try {
    const head = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    if (head.typ !== 'cq-docs-oauth-state+jwt' || head.alg !== 'ES256')
      return null;
    const pub = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y };
    const key = await crypto.subtle.importKey(
      'jwk',
      pub,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    if (
      !(await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        key,
        Buffer.from(parts[2], 'base64url'),
        enc.encode(parts[0] + '.' + parts[1]),
      ))
    )
      return null;
    const s = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    if (
      !noncePattern.test(s.state) ||
      !noncePattern.test(s.verifier) ||
      !noncePattern.test(s.nonce) ||
      !Number.isSafeInteger(s.exp) ||
      s.exp <= clock() ||
      s.exp > clock() + 600
    )
      return null;
    return s;
  } catch {
    return null;
  }
}
// OAuth-server tokens are always aal1, so an account with a verified second
// factor must never receive an assertion. consent.js refuses such accounts in
// the browser; this is the server-side rule, because anyone holding only the
// password could approve the authorization request directly. Deny-only: it
// runs after verifiedOAuthMembership accepted the account and can only refuse
// it. Anything but a 200 carrying this same user's record (refused token, rate
// limit, outage, timeout, redirect, malformed body) throws, so the caller
// fails closed with no assertion. Same pinned origin and headers as the
// membership calls; the token goes in the Authorization header only.
async function secondFactorVerified(token, key, userId) {
  const response = await fetch(new URL('/auth/v1/user', coreOrigin), {
    headers: { apikey: key, Authorization: 'Bearer ' + token },
    cache: 'no-store',
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  if (response.status !== 200) throw Error('Unavailable');
  const user = await response.json();
  const factors = user?.factors ?? [];
  if (user?.id !== userId || !Array.isArray(factors)) throw Error('Unavailable');
  return factors.some((f) => f?.status === 'verified');
}
async function handle(request, env) {
  const u = new URL(request.url);
  if (u.origin !== APP || !u.pathname.startsWith(BASE))
    return error(404, 'Not found.');
  if (request.method !== 'GET') return error(405, 'Method not allowed.');
  const route = u.pathname.slice(BASE.length);
  if (['sdk.js', 'consent.js'].includes(route)) {
    const asset = await env.SSO_ASSETS.fetch(new Request(APP + BASE + route));
    return new Response(asset.body, {
      status: asset.status,
      headers: {
        ...headers(),
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    });
  }
  if (!['start', 'consent', 'callback'].includes(route))
    return error(404, 'Not found.');
  const { key, client, jwk } = signingConfig(env);
  if (route === 'start') {
    const nonces = u.searchParams.getAll('nonce');
    if (nonces.length !== 1 || !noncePattern.test(nonces[0]))
      return error(400, 'Start sign-in from CleanQuote support.');
    const state = {
      nonce: nonces[0],
      state: random(),
      verifier: random(),
      exp: clock() + 600,
    };
    const authorize = new URL('/auth/v1/oauth/authorize', coreOrigin);
    authorize.search = new URLSearchParams({
      client_id: client,
      redirect_uri: CALLBACK,
      response_type: 'code',
      scope: 'openid email',
      state: state.state,
      code_challenge_method: 'S256',
      code_challenge: b64(
        await crypto.subtle.digest('SHA-256', enc.encode(state.verifier)),
      ),
    }).toString();
    return new Response(null, {
      status: 303,
      headers: {
        ...headers(),
        Location: authorize.href,
        'Set-Cookie': flowCookie(
          await sign(state, 'cq-docs-oauth-state+jwt', jwk),
          600,
        ),
      },
    });
  }
  const state = await flowFrom(request, jwk);
  if (!state)
    return error(
      403,
      'This sign-in expired. Start again from CleanQuote support.',
    );
  if (route === 'consent') {
    const ids = u.searchParams.getAll('authorization_id');
    if (ids.length !== 1 || !/^[A-Za-z0-9_-]{16,128}$/.test(ids[0]))
      return error(400, 'Invalid authorization request.');
    const n = random();
    // key and client are strictly validated public values; arbitrary query
    // strings and provider-supplied user info never enter HTML.
    return page(
      '<h1>Sign in to CleanQuote support</h1><p id="status" role="status">Checking your CleanQuote sign-in...</p><div id="actions"></div><div id="config" hidden data-key="' +
        key +
        '" data-client="' +
        client +
        '" data-id="' +
        ids[0] +
        '"></div><script nonce="' +
        n +
        '" src="' +
        BASE +
        'sdk.js"></script><script nonce="' +
        n +
        '" src="' +
        BASE +
        'consent.js"></script>',
      n,
    );
  }
  if (
    u.searchParams.getAll('state').length !== 1 ||
    u.searchParams.get('state') !== state.state
  )
    return error(403, 'Invalid sign-in state.');
  const code = u.searchParams.get('code');
  if (
    u.searchParams.has('error') ||
    u.searchParams.getAll('code').length !== 1 ||
    !code ||
    code.length > 2048
  )
    return error(
      403,
      'Authorization did not complete. Return to CleanQuote support to try again.',
    );
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: CALLBACK,
    code_verifier: state.verifier,
    client_id: client,
  });
  const hs = {
    'Content-Type': 'application/x-www-form-urlencoded',
    apikey: key,
  };
  if (env.CLEANQUOTE_OAUTH_CLIENT_SECRET)
    hs.Authorization =
      'Basic ' +
      Buffer.from(client + ':' + env.CLEANQUOTE_OAUTH_CLIENT_SECRET).toString(
        'base64',
      );
  const result = await fetch(new URL('/auth/v1/oauth/token', coreOrigin), {
    method: 'POST',
    headers: hs,
    body,
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!result.ok)
    return error(403, 'This authorization code could not be verified.');
  const { access_token: token } = await result.json();
  if (typeof token !== 'string' || token.length > 16384)
    return error(403, 'Invalid provider response.');
  let member,
    twoStep = false;
  try {
    // Membership comes from OIDC userinfo, never /auth/v1/user. Only then
    // may /auth/v1/user be asked, and only to refuse (second factor).
    member = await verifiedOAuthMembership(token, key, client);
    if (member) twoStep = await secondFactorVerified(token, key, member.userId);
  } finally {
    // End the client-bound session the code exchange just created, whether
    // the check accepted, rejected or could not answer. scope=local only.
    await revokeCoreSession(token, key);
  }
  if (!member)
    return error(
      403,
      'An active CleanQuote business membership and completed sign-in are required.',
    );
  if (twoStep)
    return error(
      403,
      'Your CleanQuote account uses two-step verification, which CleanQuote support single sign-on cannot check. Return to CleanQuote support.',
    );
  const now = clock(),
    n = random();
  const assertion = await sign(
    {
      iss: ISSUER,
      aud: DOCS,
      purpose: 'docs_support_signin',
      sub: member.userId,
      tenant_id: member.tenantId,
      email: member.email,
      email_verified: true,
      active_member: true,
      account_type: member.accountType,
      nonce: state.nonce,
      iat: now,
      exp: now + 60,
      jti: crypto.randomUUID(),
    },
    'cq-docs+jwt',
    jwk,
  );
  return page(
    '<h1>Continue to CleanQuote support</h1><form id="handoff" method="post" action="' +
      RECEIVER +
      '"><input type="hidden" name="assertion" value="' +
      assertion +
      '"><button>Continue</button></form><script nonce="' +
      n +
      '">document.getElementById("handoff").submit()</script>',
    n,
    { 'Set-Cookie': flowCookie('', 0), 'Referrer-Policy': 'strict-origin' },
  );
}
export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch {
      return error(
        503,
        'CleanQuote support sign-in is temporarily unavailable.',
      );
    }
  },
};
