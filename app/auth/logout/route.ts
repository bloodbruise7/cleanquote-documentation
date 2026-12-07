import { ssoNonce, ssoReturn } from '@/lib/auth-sso';
import { NextRequest, NextResponse } from 'next/server';
import {
  digest,
  isSameOrigin,
  nonceCookie,
  privateHeaders,
  returnCookie,
  sessionCookie,
} from '@/lib/auth';
import { docsDb } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request))
    return new Response('Invalid origin.', {
      status: 403,
      headers: privateHeaders,
    });
  const token = request.cookies.get(sessionCookie)?.value;
  if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) {
    try {
      const revoked = await docsDb(
        'portal_sessions?token_hash=eq.' + (await digest(token)),
        {
          method: 'PATCH',
          // A fixed past instant, not this Worker's clock: a clock running
          // ahead of the database would leave the session briefly live, and
          // portal_session_resume would then slide it. The database only
          // ever refuses to revive an expiry that is already in its past.
          body: JSON.stringify({ expires_at: new Date(0).toISOString() }),
        },
      );
      if (!revoked.ok) throw new Error('Revocation unavailable.');
    } catch {
      return new Response(
        'Sign-out could not be confirmed. Go back and try again.',
        { status: 503, headers: privateHeaders },
      );
    }
  }
  const response = NextResponse.redirect(new URL('/', request.url), {
    status: 303,
    headers: privateHeaders,
  });
  for (const name of [
    sessionCookie,
    nonceCookie,
    returnCookie,
    ssoNonce,
    ssoReturn,
  ]) {
    response.cookies.set(name, '', {
      secure: true,
      httpOnly: true,
      sameSite: name === sessionCookie ? 'lax' : 'none',
      path: '/',
      maxAge: 0,
    });
  }
  return response;
}
