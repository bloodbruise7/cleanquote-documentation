import { NextRequest, NextResponse } from 'next/server';
import { docsDb } from '@/lib/db';
import {
  digest,
  privateHeaders,
  randomToken,
  returnPath,
  SESSION_MAX_SECONDS,
  sessionCookie,
} from '@/lib/auth';
import {
  ssoKey,
  ssoAudience,
  ssoNonce,
  ssoReturn,
  issuerOrigin,
  verifyHandoff,
} from '@/lib/auth-sso';

export const dynamic = 'force-dynamic';
const fail = (status: number) =>
  new Response(
    'Sign-in could not be completed. Return to the Help Center to start again.',
    { status, headers: privateHeaders },
  );
export async function POST(request: NextRequest) {
  if (
    request.nextUrl.origin !== ssoAudience ||
    request.headers.get('origin') !== issuerOrigin
  )
    return fail(403);
  const key = ssoKey();
  if (!key) return fail(503);
  if (
    request.headers.get('content-type')?.split(';')[0] !==
    'application/x-www-form-urlencoded'
  )
    return fail(415);
  const nonce = request.cookies.get(ssoNonce)?.value;
  if (!nonce || !/^[A-Za-z0-9_-]{43}$/.test(nonce)) return fail(403);
  let identity;
  try {
    if (Number(request.headers.get('content-length')) > 7000 || !request.body)
      return fail(413);
    const reader = request.body.getReader(),
      decoder = new TextDecoder();
    let text = '',
      bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 7000) {
          await reader.cancel();
          return fail(413);
        }
        text += decoder.decode(value, { stream: true });
      }
    } finally {
      reader.releaseLock();
    }
    const form = new URLSearchParams(text + decoder.decode());
    if (form.size !== 1 || !form.has('assertion')) return fail(400);
    identity = await verifyHandoff(form.get('assertion')!, nonce, key);
  } catch {
    return fail(403);
  }
  try {
    const opaque = randomToken();
    const result = await docsDb('rpc/docs_redeem_sso', {
      method: 'POST',
      body: JSON.stringify({
        p_nonce: await digest(nonce),
        p_jti: identity.jti,
        p_assertion_expires: new Date(identity.expiresAt * 1000).toISOString(),
        p_token: await digest(opaque),
        p_user: identity.userId,
        p_business: identity.tenantId,
        p_email: identity.email,
      }),
    });
    if (!result.ok) return fail(503);
    if ((await result.json()) !== true) return fail(409);
    const destination = new URL(
      returnPath(request.cookies.get(ssoReturn)?.value),
      ssoAudience,
    );
    const response = NextResponse.redirect(destination, {
      status: 303,
      headers: privateHeaders,
    });
    const options = {
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'lax' as const,
    };
    response.cookies.set(ssoNonce, '', { ...options, maxAge: 0 });
    response.cookies.set(ssoReturn, '', { ...options, maxAge: 0 });
    // docs_redeem_sso started the session with the idle window; the cookie
    // lasts for the absolute cap and the database decides liveness.
    response.cookies.set(sessionCookie, opaque, {
      ...options,
      maxAge: SESSION_MAX_SECONDS,
    });
    return response;
  } catch {
    return fail(503);
  }
}
