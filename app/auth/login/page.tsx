import { ssoKey } from '@/lib/auth-sso';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { nonceCookie, returnPath } from '@/lib/auth';
import { publicApiKey } from '@/lib/auth-membership';
import {
  forgotPasswordUrl,
  loginEntry,
  profileSecurityUrl,
  teamAccountUrl,
} from '@/lib/auth-login';
import { LoginForm } from './login-form';
import '../../portal.css';
import './login.css';
export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Sign in to CleanQuote support',
  robots: { index: false, follow: false },
  referrer: 'no-referrer' as const,
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{
    returnTo?: string;
    started?: string | string[];
    session_expired?: string | string[];
  }>;
}) {
  const params = await searchParams;
  const dest = returnPath(params.returnTo);
  const sessionExpired = params.session_expired === '1';
  const restart =
    '/auth/start?returnTo=' +
    encodeURIComponent(dest) +
    (sessionExpired ? '&session_expired=1' : '');
  const key = publicApiKey(process.env.CLEANQUOTE_PUBLISHABLE_KEY);
  const singleSignOn = !!ssoKey();
  if (!key && !singleSignOn)
    return (
      <div className="cq-portal">
        <main className="portal-wrap portal-entry cq-login">
          <h1>Sign-in is unavailable</h1>
          <p>
            Help center sign-in is turned off right now. Every guide is still
            open to read.
          </p>
          <a className="portal-cta" href="/docs">
            Browse the guides
          </a>
        </main>
      </div>
    );
  const entry = loginEntry(
    !!(await cookies()).get(nonceCookie)?.value,
    params.started,
    Math.floor(Date.now() / 1000),
  );
  if (entry === 'start') redirect(restart);
  if (entry === 'cookies-blocked')
    return (
      <div className="cq-portal">
        <main className="portal-wrap portal-entry cq-login">
          <h1>Turn on cookies to sign in</h1>
          <p role="alert">
            Enable cookies for documentation.thecleanquote.com and try again.
          </p>
          <p>
            Sign-in keeps one short-lived cookie on this site to protect your
            account. Private browsing, strict tracking protection or a cookie
            blocker can stop it. Allow cookies for this site, then try again.
          </p>
          <a className="portal-cta" href={restart}>
            Try again
          </a>
          <p className="cq-login-browse">
            You can read every guide without signing in.{' '}
            <a href="/docs">Browse the guides</a>
          </p>
        </main>
      </div>
    );
  return (
    <div className="cq-portal">
      <main className="portal-wrap portal-entry cq-login">
        <p className="cq-login-overline">CleanQuote Help Center</p>
        <h1>Sign in to CleanQuote support</h1>
        {sessionExpired && (
          <p role="status" className="cq-login-notice">
            Your help center session ended. Sign in again to pick up where you
            left off — anything you were typing on this device is kept.
          </p>
        )}
        <p className="cq-login-lede">
          For people on a CleanQuote business account. Use the same email and
          password you use for CleanQuote.
        </p>
        {singleSignOn && (
          <div className="cq-login-sso">
            <a
              className="portal-cta"
              href={'/auth/sso/start?returnTo=' + encodeURIComponent(dest)}
            >
              Continue with your CleanQuote account
            </a>
            <p>
              Works with Google sign-in too. You confirm on
              app.thecleanquote.com, then come straight back here.
            </p>
          </div>
        )}
        {singleSignOn && key && (
          <p className="cq-login-divider">
            <span>or sign in with your email and password</span>
          </p>
        )}
        {key && (
          <LoginForm
            apiKey={key}
            destination={dest}
            emailCodeEnabled={process.env.CLEANQUOTE_EMAIL_OTP_ENABLED === 'true'}
          />
        )}
        {key && (
          <section className="cq-login-help" aria-labelledby="cq-login-google">
            <h2 id="cq-login-google">Google sign-in</h2>
            <p>
              <strong>Use Google to sign in to CleanQuote?</strong> Set a
              password first:{' '}
              <a href={profileSecurityUrl}>
                Settings → My Profile → Sign-in &amp; security → Set password
              </a>{' '}
              (team members:{' '}
              <a href={teamAccountUrl}>Account → Sign-in &amp; security</a>).
            </p>
            {singleSignOn ? (
              <p>
                Or skip the password: choose{' '}
                <strong>Continue with your CleanQuote account</strong> above.
              </p>
            ) : (
              <p>
                You can also set one by email: on the CleanQuote{' '}
                <a href={forgotPasswordUrl}>Forgot password?</a> page, enter
                your email and choose <strong>Send Reset Link</strong>. The
                email lets you set a new password, which then works here too.
              </p>
            )}
          </section>
        )}
        <p className="cq-login-browse">
          You can read every guide without signing in.{' '}
          <a href="/docs">Browse the guides</a>
        </p>
      </main>
    </div>
  );
}
