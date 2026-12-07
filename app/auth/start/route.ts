import { ssoKey } from '@/lib/auth-sso';
import { NextResponse } from 'next/server';
import {
  configuredOrigin,
  nonceCookie,
  privateHeaders,
  randomToken,
  returnPath,
} from '@/lib/auth';
import { publicApiKey } from '@/lib/auth-membership';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const origin = configuredOrigin(process.env.DOCS_ORIGIN);
    const url = new URL(request.url);
    if (
      url.origin !== origin ||
      (!publicApiKey(process.env.CLEANQUOTE_PUBLISHABLE_KEY) && !ssoKey())
    )
      throw new Error();
    const login = new URL('/auth/login', origin);
    login.searchParams.set(
      'returnTo',
      returnPath(url.searchParams.get('returnTo')),
    );
    // Loop guard: if the browser drops the state cookie, /auth/login sees this
    // recent marker without a cookie and explains instead of redirecting back.
    login.searchParams.set('started', String(Math.floor(Date.now() / 1000)));
    // A form post whose session ran out sends people here with this flag so the
    // login page can say why (it carries no form data).
    if (url.searchParams.get('session_expired') === '1')
      login.searchParams.set('session_expired', '1');
    const response = NextResponse.redirect(login, {
      status: 303,
      headers: privateHeaders,
    });
    response.cookies.set(nonceCookie, randomToken(), {
      secure: true,
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 600,
    });
    return response;
  } catch {
    return new Response('CleanQuote sign-in is unavailable.', {
      status: 503,
      headers: privateHeaders,
    });
  }
}
