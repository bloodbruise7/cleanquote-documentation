'use client';

import { useState, type SyntheticEvent } from 'react';
import { AskConversation } from '@/app/ask/ask-form';

type PanelStatus = 'idle' | 'loading' | 'signed_in' | 'signed_out' | 'staff_only' | 'error';

export function AskPanel({
  articleTitle,
  articleUrl,
}: {
  articleTitle: string;
  articleUrl: string;
}) {
  const [status, setStatus] = useState<PanelStatus>('idle');

  async function checkSession() {
    setStatus('loading');
    try {
      const response = await fetch('/api/ai', {
        method: 'GET',
        cache: 'no-store',
      });
      if (!response.ok) {
        setStatus('error');
        return;
      }
      const data = (await response.json()) as {
        signedIn?: unknown;
        staffOnly?: unknown;
      };
      if (data.signedIn === true) {
        setStatus('signed_in');
      } else if (data.staffOnly === true) {
        setStatus('staff_only');
      } else {
        setStatus('signed_out');
      }
    } catch {
      setStatus('error');
    }
  }

  function handleToggle(event: SyntheticEvent<HTMLDetailsElement>) {
    if (event.currentTarget.open && (status === 'idle' || status === 'error')) {
      void checkSession();
    }
  }

  return (
    <details
      className="mt-6 rounded-2xl border border-[#dce5ef] bg-[#f6f8fb] p-4"
      onToggle={handleToggle}
    >
      <summary className="cursor-pointer font-semibold text-[#003366]">
        Ask about this guide
      </summary>
      <div className="mt-4">
        {(status === 'idle' || status === 'loading') && (
          <p role="status" className="text-sm text-[#4c5871] m-0">
            Checking sign-in status…
          </p>
        )}
        {status === 'signed_in' && (
          <AskConversation
            initialQuery=""
            placeholder={`Ask a question about ${articleTitle}…`}
            returnToPath={articleUrl}
            compact
          />
        )}
        {status === 'signed_out' && (
          <div className="grid gap-3">
            <p className="text-sm text-[#4c5871] m-0">
              Sign in with your CleanQuote account to ask questions about this
              guide and keep your support conversation private.
            </p>
            <a
              className="cq-btn-navy justify-self-start"
              href={`/auth/start?returnTo=${encodeURIComponent(articleUrl)}`}
            >
              Sign in with CleanQuote
            </a>
          </div>
        )}
        {status === 'staff_only' && (
          <div className="grid gap-3">
            <p className="text-sm text-[#4c5871] m-0">
              You’re signed in with a CleanQuote staff account that isn’t linked
              to a cleaning business.
            </p>
            <a className="cq-btn-navy justify-self-start" href="/admin">
              Open support admin
            </a>
          </div>
        )}
        {status === 'error' && (
          <p role="alert" className="text-sm text-[#693100] m-0">
            Sign-in check is temporarily unavailable.{' '}
            <a className="underline text-[#003366]" href="/ask">
              Open CleanQuote AI
            </a>
          </p>
        )}
      </div>
    </details>
  );
}
