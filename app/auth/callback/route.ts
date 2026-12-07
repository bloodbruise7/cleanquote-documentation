import { NextRequest, NextResponse } from 'next/server';
import { digest, handoffConfig, nonceCookie, privateHeaders, randomToken, returnCookie, returnPath, sessionCookie, verifyAssertion } from '@/lib/auth';
import { docsDb } from '@/lib/db';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  let config;
  try { config = handoffConfig(); }
  catch { return new Response('Sign-in unavailable.', { status: 503, headers: privateHeaders }); }
  const rejected = () => new Response('Sign-in could not be verified. Start sign-in again.', { status: 403, headers: privateHeaders });
  if (request.headers.get('origin') !== config.issuer || new URL(request.url).origin !== config.audience ||
      request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') return rejected();
  const nonce = request.cookies.get(nonceCookie)?.value;
  if (!nonce) return rejected();
  let identity;
  try {
    const stream = request.body?.getReader();
    if (!stream) return rejected();
    const decoder = new TextDecoder();
    let payload = '';
    let length = 0;
    while (true) {
      const { value, done } = await stream.read();
      if (done) break;
      length += value.length;
      if (length > 10000) { await stream.cancel(); return rejected(); }
      payload += decoder.decode(value, { stream: true });
    }
    const assertions = new URLSearchParams(payload + decoder.decode()).getAll('assertion');
    if (assertions.length !== 1) return rejected();
    identity = await verifyAssertion(assertions[0], nonce, config);
  } catch { return rejected(); }
  const token = randomToken();
  const ttl = 900;
  try {
    const insert = await docsDb('portal_sessions', { method: 'POST', body: JSON.stringify({
      nonce_hash: await digest(nonce), token_hash: await digest(token), user_id: identity.userId,
      tenant_id: identity.tenantId, email: identity.email, expires_at: new Date(Date.now() + ttl * 1000).toISOString(),
    }) });
    if (insert.status === 409) return rejected();
    if (!insert.ok) throw new Error('Session creation failed.');
  } catch { return new Response('Sign-in unavailable.', { status: 503, headers: privateHeaders }); }
  const response = NextResponse.redirect(config.audience + returnPath(request.cookies.get(returnCookie)?.value), { status: 303, headers: privateHeaders });
  response.cookies.set(nonceCookie, '', { secure: true, httpOnly: true, sameSite: 'none', path: '/', maxAge: 0 });
  response.cookies.set(returnCookie, '', { secure: true, httpOnly: true, sameSite: 'none', path: '/', maxAge: 0 });
  response.cookies.set(sessionCookie, token, { secure: true, httpOnly: true, sameSite: 'lax', path: '/', maxAge: ttl });
  return response;
}

