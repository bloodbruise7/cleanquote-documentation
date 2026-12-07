import { NextRequest, NextResponse } from 'next/server';
import {
  digest,
  isSameOrigin,
  nonceCookie,
  privateHeaders,
  randomToken,
  returnPath,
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

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) return error(403, 'Invalid origin.');
  const reader = request.body?.getReader();
  if (reader && !(await reader.read()).done) {
    await reader.cancel();
    return error(400, 'Request body must be empty.');
  }
  const nonce = request.cookies.get(nonceCookie)?.value;
  const match = /^Bearer ([\w.-]+)$/.exec(
    request.headers.get('authorization') ?? '',
  );
  if (!nonce || !/^[A-Za-z0-9_-]{43}$/.test(nonce)) {
    // The password grant already created a CleanQuote session for this
    // token. End it (scope=local) before asking the browser to start again.
    const key = publicApiKey(process.env.CLEANQUOTE_PUBLISHABLE_KEY);
    if (match && key) await revokeCoreSession(match[1], key);
    return error(403, 'Start sign-in again.');
  }
  if (!match) return error(401, 'CleanQuote sign-in is required.');
  const key = publicApiKey(process.env.CLEANQUOTE_PUBLISHABLE_KEY);
  if (!key) return error(503, 'Sign-in unavailable.');
  try {
    let identity;
    try {
      identity = await verifiedMembership(match[1], key);
    } finally {
      await revokeCoreSession(match[1], key);
    }
    if (!identity)
      return error(
        403,
        'An active CleanQuote business membership and completed sign-in are required.',
      );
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
    const ttl = 900;
    const result = await docsDb('portal_sessions', {
      method: 'POST',
      body: JSON.stringify({
        nonce_hash: await digest(nonce),
        token_hash: await digest(token),
        user_id: identity.userId,
        tenant_id: identity.tenantId,
        email: identity.email,
        expires_at: new Date(Date.now() + ttl * 1000).toISOString(),
      }),
    });
    if (result.status === 409) return error(409, 'Start sign-in again.');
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
    response.cookies.set(sessionCookie, token, {
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: ttl,
    });
    return response;
  } catch {
    return error(503, 'Sign-in is temporarily unavailable.');
  }
}
