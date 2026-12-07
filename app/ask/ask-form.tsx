'use client';
import { useEffect, useId, useState, type FormEvent } from 'react';
import type { Turn } from '@/lib/brain-answer';
import { readPendingQuestion } from '@/lib/auth-navigation';
import { tokenizePassage } from '@/lib/brain-passage';

const pendingQueryKey = 'cleanquote-docs.pending-search';
const MAX_QUESTION_CHARS = 1800;

function formatRetryAfter(seconds: number): string {
  const totalMinutes = Math.max(1, Math.ceil(seconds / 60));
  if (totalMinutes < 60) {
    return totalMinutes === 1 ? '1 minute' : `${totalMinutes} minutes`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const hourLabel = hours === 1 ? '1 hour' : `${hours} hours`;
  if (minutes === 0) return hourLabel;
  const minuteLabel = minutes === 1 ? '1 minute' : `${minutes} minutes`;
  return `${hourLabel} and ${minuteLabel}`;
}

function savePendingDraft(question: string) {
  try {
    const trimmed = question.trim();
    if (trimmed) {
      sessionStorage.setItem(
        pendingQueryKey,
        JSON.stringify({
          question: question.slice(0, MAX_QUESTION_CHARS),
          expiresAt: Date.now() + 300000,
        }),
      );
    } else {
      sessionStorage.removeItem(pendingQueryKey);
    }
  } catch {
    /* The sign-in flow also works with storage disabled. */
  }
}

export function resumeSignInHref(cid: string, returnToPath = '/ask'): string {
  const target = cid ? `/ask?conversation=${cid}` : returnToPath || '/ask';
  return `/auth/start?returnTo=${encodeURIComponent(target)}`;
}

export function PassageText({ text }: { text: string }) {
  return (
    <>
      {tokenizePassage(text).map((segment, index) =>
        segment.bold ? (
          <strong key={index}>{segment.text}</strong>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}

export function AskSignIn({
  query,
  conversationId = '',
}: {
  query: string;
  conversationId?: string;
}) {
  return (
    <a
      className="portal-cta"
      href={resumeSignInHref(conversationId, '/ask')}
      onClick={() => savePendingDraft(query)}
    >
      Sign in with CleanQuote
    </a>
  );
}

export type AskConversationProps = {
  initialQuery?: string;
  initialConversationId?: string;
  initialHistory?: Turn[];
  placeholder?: string;
  returnToPath?: string;
  compact?: boolean;
};

function initialFeedbackMap(history: Turn[]): Record<string, 'up' | 'down'> {
  const map: Record<string, 'up' | 'down'> = {};
  for (const turn of history) {
    if (
      turn.id &&
      (turn.feedback === 'up' || turn.feedback === 'down')
    ) {
      map[turn.id] = turn.feedback;
    }
  }
  return map;
}

export function AskConversation({
  initialQuery = '',
  initialConversationId = '',
  initialHistory = [],
  placeholder = '',
  returnToPath = '/ask',
  compact = false,
}: AskConversationProps) {
  const inputId = useId();
  const [question, setQuestion] = useState(initialQuery);
  const [history, setHistory] = useState<Turn[]>(initialHistory);
  const [cid, setCid] = useState(initialConversationId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sessionExpired, setSessionExpired] = useState(false);
  const [firstSearch, setFirstSearch] = useState(initialQuery);
  const [feedbackByTurn, setFeedbackByTurn] = useState<
    Record<string, 'up' | 'down'>
  >(() => initialFeedbackMap(initialHistory));
  const [preview, setPreview] = useState<NonNullable<Turn['citations']>>([]);
  const [progress, setProgress] = useState('');

  useEffect(() => {
    try {
      const pending = readPendingQuestion(
        sessionStorage.getItem(pendingQueryKey),
        Date.now(),
        MAX_QUESTION_CHARS,
      );
      sessionStorage.removeItem(pendingQueryKey);
      if (!initialQuery && pending) {
        setQuestion(pending);
        if (!initialHistory.length) {
          setFirstSearch(pending.slice(0, 256));
        }
      }
    } catch {
      /* The current URL still supplies the search when available. */
    }
  }, [initialQuery, initialHistory.length]);

  function handleExpiredSession() {
    savePendingDraft(question);
    setSessionExpired(true);
    setError('Your session expired.');
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!question.trim() || busy) return;
    setBusy(true);
    setError('');
    setSessionExpired(false);
    try {
      const res = await fetch('/api/ai', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          accept: 'application/x-ndjson',
        },
        body: JSON.stringify({
          question,
          initialQuery: firstSearch,
          conversationId: cid || undefined,
        }),
      });
      if (res.status === 401) {
        handleExpiredSession();
        return;
      }
      if (!res.headers.get('content-type')?.includes('application/x-ndjson')) {
        const data = await res.json().catch(() => null);
        if (res.status === 429) {
          const retry =
            typeof data?.retryAfter === 'number'
              ? data.retryAfter
              : Number(res.headers.get('retry-after'));
          const wait =
            Number.isFinite(retry) && retry > 0 ? formatRetryAfter(retry) : '';
          throw new Error(
            (typeof data?.error === 'string' && data.error) ||
              (wait
                ? `You’ve reached the assistant limit. Try again in ${wait}.`
                : 'You’ve reached the assistant limit. Please try again later.'),
          );
        }
        throw new Error(data?.error || 'Please try again.');
      }
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '',
        result;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        let pos;
        while ((pos = buffer.indexOf('\n')) >= 0) {
          const event = JSON.parse(buffer.slice(0, pos));
          buffer = buffer.slice(pos + 1);
          if (event.error) throw new Error(event.error);
          if (event.citation) setPreview((prev) => [...prev, event.citation]);
          if (event.status) setProgress(event.status);
          if (event.turn) result = event;
        }
      }
      if (!result) throw new Error('Connection interrupted. Please try again.');
      if (!res.ok) throw new Error(result.error);
      setCid(result.conversationId);
      setHistory((prev) => [
        ...prev,
        { role: 'user', content: question },
        result.turn,
      ]);
      setQuestion('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Please try again.');
    } finally {
      setPreview([]);
      setProgress('');
      setBusy(false);
    }
  }

  async function sendFeedback(id: string, value: 'up' | 'down') {
    setBusy(true);
    setError('');
    setSessionExpired(false);
    try {
      const res = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          feedback: value,
          conversationId: cid,
          turnId: id,
        }),
      });
      if (res.status === 401) {
        handleExpiredSession();
        return;
      }
      if (!res.ok) throw new Error();
      setFeedbackByTurn((prev) => ({ ...prev, [id]: value }));
    } catch {
      setError('Feedback could not be saved. Please try again.');
    } finally {
      setPreview([]);
      setProgress('');
      setBusy(false);
    }
  }

  const turnCardClass = compact
    ? 'rounded-xl border border-[#dce5ef] bg-white p-4'
    : 'portal-panel portal-turn';
  const userTurnExtra = compact ? ' bg-[#f2f6fa] border-[#cddce8]' : ' portal-turn-user';
  const assistantTurnExtra = compact ? '' : ' portal-turn-assistant';
  const feedbackBtnClass = compact
    ? 'inline-flex items-center rounded-md border border-[#b5c4d2] bg-white px-3 py-1.5 text-sm font-semibold text-[#003366] hover:bg-[#eff4f8] disabled:opacity-60'
    : 'underline';

  return (
    <div className={compact ? 'grid gap-3' : 'portal-assistant'}>
      <p className={compact ? 'text-sm text-[#4c5871] m-0' : undefined}>
        Ask how a feature works. The assistant uses published documentation.
        Leave out passwords and customer details.
      </p>
      {preview.map((c, i) => (
        <p key={i} className={compact ? 'text-sm text-[#16233a]' : undefined}>
          {c.passage && <PassageText text={c.passage} />}{' '}
          <a className="underline text-[#003366]" href={c.url}>
            {c.title}
          </a>
        </p>
      ))}
      {progress && (
        <p role="status" className={compact ? 'text-sm text-[#4c5871]' : undefined}>
          {progress}
        </p>
      )}
      <div
        aria-live="polite"
        className={compact ? 'grid gap-3' : 'portal-history'}
      >
        {history.map((m, i) => {
          const vote = m.id ? feedbackByTurn[m.id] : undefined;
          const citations = m.citations ?? [];
          const hasCitations = citations.length > 0;
          const joinedPassages = citations
            .map((c) => c.passage ?? '')
            .filter(Boolean)
            .join('\n\n');
          const showComposedAnswer =
            m.role === 'assistant' &&
            (!hasCitations ||
              (Boolean(m.content.trim()) &&
                m.content.trim() !== joinedPassages.trim()));

          return (
            <section
              key={m.id ?? i}
              className={
                turnCardClass +
                (m.role === 'user' ? userTurnExtra : assistantTurnExtra)
              }
            >
              <h2
                className={
                  compact
                    ? 'text-sm font-semibold text-[#003366] m-0 mb-2'
                    : 'font-semibold'
                }
              >
                {m.role === 'user' ? 'You' : 'CleanQuote documentation'}
              </h2>
              {m.role === 'user' && (
                <p className="whitespace-pre-wrap">{m.content}</p>
              )}
              {showComposedAnswer && (
                <p className="whitespace-pre-wrap">
                  <PassageText text={m.content} />
                </p>
              )}
              {hasCitations && (
                <div className="mt-3 grid gap-2">
                  {showComposedAnswer && (
                    <p className="text-xs font-semibold uppercase tracking-wide text-[#4c5871] m-0">
                      Supporting quotes from the documentation
                    </p>
                  )}
                  {citations.map((c, n) => (
                    <blockquote
                      key={n}
                      className="m-0 border-l-2 border-[#c9d9eb] pl-3"
                    >
                      {c.passage && (
                        <p className="whitespace-pre-wrap m-0">
                          <PassageText text={c.passage} />
                        </p>
                      )}
                      <a
                        className="underline text-sm text-[#003366]"
                        href={c.url}
                      >
                        {c.title}
                      </a>
                    </blockquote>
                  ))}
                </div>
              )}
              {m.id && m.supported && vote !== 'down' && (
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    className={feedbackBtnClass}
                    aria-pressed={vote === 'up'}
                    disabled={busy || vote === 'up'}
                    onClick={() => sendFeedback(m.id!, 'up')}
                  >
                    {vote === 'up' ? 'This helped ✓' : 'This helped'}
                  </button>
                  <button
                    type="button"
                    className={feedbackBtnClass}
                    aria-pressed={false}
                    disabled={busy}
                    onClick={() => sendFeedback(m.id!, 'down')}
                  >
                    This didn’t help
                  </button>
                </div>
              )}
              {m.id && (!m.supported || vote === 'down') && cid && (
                <div className="mt-3">
                  <a
                    className="underline text-[#003366]"
                    href={'/support?conversation=' + cid}
                  >
                    Open a support ticket with this conversation
                  </a>
                </div>
              )}
            </section>
          );
        })}
      </div>
      {history.length < 40 && (
        <form
          onSubmit={submit}
          className={
            compact
              ? 'grid gap-3 rounded-xl border border-[#dce5ef] bg-white p-4'
              : 'portal-panel portal-form'
          }
        >
          <label
            htmlFor={inputId}
            className={
              compact ? 'text-sm font-semibold text-[#003366]' : undefined
            }
          >
            Your question
          </label>
          <textarea
            rows={compact ? 3 : 4}
            required
            id={inputId}
            maxLength={MAX_QUESTION_CHARS}
            placeholder={placeholder || undefined}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            className={
              compact
                ? 'w-full rounded-lg border border-[#9dabba] bg-white px-3 py-2 text-base text-[#16233a]'
                : undefined
            }
          />
          <button
            disabled={busy || !question.trim()}
            className={
              compact
                ? 'justify-self-start rounded-lg bg-[#003366] px-4 py-2 text-sm font-semibold text-white hover:bg-[#002244] disabled:bg-[#e6eaf0] disabled:text-[#526276]'
                : undefined
            }
          >
            {busy ? 'Working…' : 'Ask question'}
          </button>
        </form>
      )}
      {error && (
        <p
          role="alert"
          className={
            compact
              ? 'rounded border-l-4 border-[#ab5100] bg-[#fff2e3] px-3 py-2 text-sm text-[#693100]'
              : undefined
          }
        >
          {error}{' '}
          {sessionExpired ? (
            <a
              className="underline font-semibold"
              href={resumeSignInHref(cid, returnToPath)}
              onClick={() => savePendingDraft(question)}
            >
              Sign in again
            </a>
          ) : (
            <a
              className="underline"
              href={'/support' + (cid ? '?conversation=' + cid : '')}
            >
              Contact support
            </a>
          )}
        </p>
      )}
    </div>
  );
}

export function AskForm({
  initialQuery,
  initialConversationId = '',
  initialHistory = [],
}: {
  initialQuery: string;
  initialConversationId?: string;
  initialHistory?: Turn[];
}) {
  return (
    <AskConversation
      initialQuery={initialQuery}
      initialConversationId={initialConversationId}
      initialHistory={initialHistory}
      returnToPath="/ask"
    />
  );
}
