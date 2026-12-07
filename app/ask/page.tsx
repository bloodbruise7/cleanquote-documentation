import Link from 'next/link';
import { SignOut } from '@/components/sign-out';
import { getIdentity } from '@/lib/auth';
import { AskForm, AskSignIn } from './ask-form';

export default async function AskPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { q } = await searchParams;
  const query = typeof q === 'string' ? q.slice(0, 256) : '';
  let identity;
  try {
    identity = await getIdentity();
  } catch {
    return (
      <main className="portal-wrap portal-entry">
        <h1>Ask about CleanQuote</h1>
        <p>Sign-in is temporarily unavailable. Please try again later.</p>
        <Link href="/docs">Browse documentation</Link>
      </main>
    );
  }
  return (
    <main
      className={
        identity ? 'portal-wrap portal-ask' : 'portal-wrap portal-entry'
      }
    >
      <Link href="/docs">Documentation</Link>
      <h1>Ask about CleanQuote</h1>
      {identity ? (
        <>
          <AskForm initialQuery={query} />
          <SignOut />
        </>
      ) : (
        <>
          <p>
            Sign in to ask a question and keep your support conversation
            private.
          </p>
          <AskSignIn query={query} />
        </>
      )}
    </main>
  );
}
