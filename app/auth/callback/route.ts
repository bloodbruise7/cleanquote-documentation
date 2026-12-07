import { NextRequest, NextResponse } from 'next/server';
import {
  digest,
  isSameOrigin,
  nonceCookie,
  privateHeaders,
  randomToken,
  returnPath,
  SESSION_IDLE_SECONDS,
  SESSION_MAX_SECONDS,
  sessionCookie,
} from '@/lib/auth';
import {
  publicApiKey,
  revokeCoreSession,
  verifiedMembership,
} from '@/lib/auth-membership';
import { docsDb } from '@/lib/db';
export const dynamic = 'force-dynamic';

const error = (status: number, message: string) =>
  Response.json({ error: message }, { status, headers: privateHeaders });
const denied = () =>
  error(
    403,
    'An active CleanQuote business membership and completed sign-in are required.',
  );

export async function POST(request: NextRequest) {
  // A cross-origin request is refused before anything else and causes no
  // outbound call. Browsers cannot send one here with a bearer token anyway.
  if (!isSameOrigin(request)) return error(403, 'Invalid origin.');
  const bearer = /^Bearer ([\w.-]+)$/.exec(
    request.headers.get('authorization') ?? '',
  )?.[1];
  const key = publicApiKey(process.env.CLEANQUOTE_PUBLISHABLE_KEY);
  // The browser's password grant made CleanQuote Auth create a session just
  // for this sign-in. Every exit from here on ends it: success, a rejected
  // body or nonce, a failed membership check, or an exception. Once only, and
  // always scope=local (see revokeCoreSession).
  let ending: Promise<void> | undefined;
  const endCoreSession = () =>
    (ending ??=
      bearer && key ? revokeCoreSession(bearer, key) : Promise.resolve());
  try {
    return await signIn(request, bearer, key, endCoreSession);
  } finally {
    await endCoreSession();
  }
}

async function signIn(
  request: NextRequest,
  bearer: string | undefined,
  key: string | null,
  endCoreSession: () => Promise<void>,
): Promise<Response> {
  const reader = request.body?.getReader();
  if (reader && !(await reader.read()).done) {
    await reader.cancel();
    return error(400, 'Request body must be empty.');
  }
  const nonce = request.cookies.get(nonceCookie)?.value;
  if (!nonce || !/^[A-Za-z0-9_-]{43}$/.test(nonce))
    return error(403, 'Start sign-in again.');
  if (!bearer) return error(401, 'CleanQuote sign-in is required.');
  if (!key) return error(503, 'Sign-in unavailable.');
  try {
    let identity;
    try {
      // A platform account without a business comes back with tenantId null.
      // It can only become a staff-only session, which the documentation
      // database refuses unless the support directory lists the account.
      identity = await verifiedMembership(bearer, key, { staffOnly: true });
    } finally {
      // End the CleanQuote session before any documentation-side work.
      await endCoreSession();
    }
    if (!identity) return denied();
    if (identity.email.toLowerCase() === 'brandon@thecleanquote.com') {
      const owner = await docsDb('rpc/support_bootstrap', {
        method: 'POST',
        body: JSON.stringify({
          p_user: identity.userId,
          p_email: identity.email,
        }),
      });
      if (!owner.ok) throw new Error('Support staff bootstrap unavailable.');
    }
    const token = randomToken();
    const result = await docsDb('portal_sessions', {
      method: 'POST',
      body: JSON.stringify({
        nonce_hash: await digest(nonce),
        token_hash: await digest(token),
        user_id: identity.userId,
        tenant_id: identity.tenantId,
        email: identity.email,
        expires_at: new Date(
          Date.now() + SESSION_IDLE_SECONDS * 1000,
        ).toISOString(),
      }),
    });
    if (result.status === 409) return error(409, 'Start sign-in again.');
    // portal_session_tenant_guard (insufficient_privilege) refused a
    // staff-only session for an account the support directory does not list.
    if (
      identity.tenantId === null &&
      (result.status === 401 || result.status === 403)
    )
      return denied();
    if (!result.ok) throw new Error('Support storage unavailable.');
    const response = NextResponse.json(
      { destination: returnPath(request.nextUrl.searchParams.get('returnTo')) },
      { headers: privateHeaders },
    );
    response.cookies.set(nonceCookie, '', {
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 0,
    });
    // The cookie lasts for the absolute cap; the database decides, on every
    // request, whether the session is still live (idle window, sign-out).
    response.cookies.set(sessionCookie, token, {
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: SESSION_MAX_SECONDS,
    });
    return response;
  } catch {
    return error(503, 'Sign-in is temporarily unavailable.');
  }
}
