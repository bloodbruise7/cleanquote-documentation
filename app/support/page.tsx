import Link from 'next/link';
import { SignOut } from '@/components/sign-out';
import { getSupportSession } from '@/lib/auth';
import {
  SignIn,
  SignInUnavailable,
  Workspace,
  type Query,
} from './workspace';
export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'My support tickets',
  robots: { index: false, follow: false },
};
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Query>;
}) {
  const query = await searchParams;
  let session;
  try {
    session = await getSupportSession();
  } catch {
    return <SignInUnavailable heading="CleanQuote support" />;
  }
  if (!session) return <SignIn query={query} />;
  if ('staffOnly' in session) {
    return (
      <main className="portal-wrap portal-entry">
        <Link href="/docs">Documentation</Link>
        <h1>CleanQuote support</h1>
        <p>
          You&rsquo;re signed in with a CleanQuote staff account that isn&rsquo;t
          linked to a cleaning business. Use the support admin queue instead, or
          sign out to switch to a business account.
        </p>
        <Link className="portal-cta" href="/admin">
          Open support admin
        </Link>
        <SignOut />
      </main>
    );
  }
  return <Workspace user={session} query={query} />;
}
