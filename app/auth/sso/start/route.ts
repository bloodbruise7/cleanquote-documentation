import { NextResponse } from 'next/server';
import { randomToken, returnPath, privateHeaders } from '@/lib/auth';
import {
  ssoKey,
  ssoIssuer,
  ssoAudience,
  ssoNonce,
  ssoReturn,
} from '@/lib/auth-sso';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.origin !== ssoAudience || !ssoKey())
    return new Response('CleanQuote single sign-on is unavailable.', {
      status: 503,
      headers: privateHeaders,
    });
  const challenge = randomToken();
  const start = new URL(ssoIssuer + '/start');
  start.searchParams.set('nonce', challenge);
  const response = NextResponse.redirect(start, {
    status: 303,
    headers: privateHeaders,
  });
  const options = {
    secure: true,
    httpOnly: true,
    sameSite: 'lax' as const,
    path: '/',
    maxAge: 600,
  };
  response.cookies.set(ssoNonce, challenge, options);
  response.cookies.set(
    ssoReturn,
    returnPath(url.searchParams.get('returnTo')),
    options,
  );
  return response;
}
