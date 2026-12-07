import { ssoKey } from '@/lib/auth-sso';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { nonceCookie, returnPath } from '@/lib/auth';
import { publicApiKey } from '@/lib/auth-membership';
import { LoginForm } from './login-form';
export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Sign in to CleanQuote support',
  robots: { index: false, follow: false },
  referrer: 'no-referrer' as const,
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ returnTo?: string }>;
}) {
  const dest = returnPath((await searchParams).returnTo);
  const key = publicApiKey(process.env.CLEANQUOTE_PUBLISHABLE_KEY);
  const singleSignOn = !!ssoKey();
  if (!key && !singleSignOn)
    return (
      <main className="cq-width py-12">
        <h1>Sign-in is unavailable</h1>
        <a href="/docs">Browse the guides</a>
      </main>
    );
  if (!(await cookies()).get(nonceCookie)?.value)
    redirect('/auth/start?returnTo=' + encodeURIComponent(dest));
  return (
    <main className="mx-auto max-w-md space-y-4 px-6 py-12">
      <h1 className="text-3xl font-semibold">Sign in to CleanQuote support</h1>
      {singleSignOn && (
        <a
          className="block rounded border px-4 py-3 text-center"
          href={'/auth/sso/start?returnTo=' + encodeURIComponent(dest)}
        >
          Continue with your CleanQuote account
        </a>
      )}
      {key && (
        <LoginForm
          apiKey={key}
          destination={dest}
          emailCodeEnabled={process.env.CLEANQUOTE_EMAIL_OTP_ENABLED === 'true'}
        />
      )}
    </main>
  );
}
