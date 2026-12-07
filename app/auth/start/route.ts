import { NextResponse } from 'next/server';
import { handoffConfig, nonceCookie, privateHeaders, randomToken, returnCookie, returnPath } from '@/lib/auth';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const { audience, start } = handoffConfig();
    if (new URL(request.url).origin !== audience) return new Response('Incorrect support host.', { status: 400, headers: privateHeaders });
    const nonce = randomToken();
    start.searchParams.set('audience', audience);
    start.searchParams.set('nonce', nonce);
    start.searchParams.set('redirect_uri', audience + '/auth/callback');
    const response = NextResponse.redirect(start, { status: 303, headers: privateHeaders });
    response.cookies.set(nonceCookie, nonce, { secure: true, httpOnly: true, sameSite: 'none', path: '/', maxAge: 300 });
    response.cookies.set(returnCookie, returnPath(new URL(request.url).searchParams.get('returnTo')), { secure: true, httpOnly: true, sameSite: 'none', path: '/', maxAge: 300 });
    return response;
  } catch {
    return new Response('CleanQuote sign-in is unavailable.', { status: 503, headers: privateHeaders });
  }
}

