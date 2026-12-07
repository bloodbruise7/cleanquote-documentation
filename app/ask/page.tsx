import Link from 'next/link';
import { SignOut } from '@/components/sign-out';
import { getSupportSession } from '@/lib/auth';
import { loadConversation } from '@/lib/brain';
import { AskForm, AskSignIn } from './ask-form';
import { resolveAskPageState } from './ask-state';

export default async function AskPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; conversation?: string }>;
}) {
  const state = await resolveAskPageState(await searchParams, {
    getSupportSession,
    loadConversation,
  });

  if (state.kind === 'unavailable') {
    return (
      <main className="portal-wrap portal-entry">
        <h1>Ask about CleanQuote</h1>
        <p>Sign-in is temporarily unavailable. Please try again later.</p>
        <Link href="/docs">Browse documentation</Link>
      </main>
    );
  }

  if (state.kind === 'staff_only') {
    return (
      <main className="portal-wrap portal-entry">
        <Link href="/docs">Documentation</Link>
        <h1>Ask about CleanQuote</h1>
        <p>
          You’re signed in with a CleanQuote staff account that isn’t linked to
          a cleaning business. Use the support admin queue instead, or sign out
          to switch to a business account.
        </p>
        <Link className="portal-cta" href="/admin">
          Open support admin
        </Link>
        <SignOut />
      </main>
    );
  }

  return (
    <main
      className={
        state.kind === 'signed_in'
          ? 'portal-wrap portal-ask'
          : 'portal-wrap portal-entry'
      }
    >
      <Link href="/docs">Documentation</Link>
      <h1>Ask about CleanQuote</h1>
      {state.kind === 'signed_in' ? (
        <>
          <AskForm
            initialQuery={state.query}
            initialConversationId={state.conversationId}
            initialHistory={state.history}
          />
          <SignOut />
        </>
      ) : (
        <>
          <p>
            Sign in to ask a question and keep your support conversation
            private.
          </p>
          <AskSignIn
            query={state.query}
            conversationId={state.conversationId}
          />
        </>
      )}
    </main>
  );
}
