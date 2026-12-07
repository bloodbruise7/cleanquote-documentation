'use client';
import { useEffect, useState, type FormEvent } from 'react';
import type { Turn } from '@/lib/brain';
import { readPendingQuestion } from '@/lib/auth-navigation';

const pendingQueryKey = 'cleanquote-docs.pending-search';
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
export function AskSignIn({ query }: { query: string }) {
  return (
    <a
      className="portal-cta"
      href="/auth/start?returnTo=%2Fask"
      onClick={() => {
        try {
          if (query)
            sessionStorage.setItem(
              pendingQueryKey,
              JSON.stringify({
                question: query,
                expiresAt: Date.now() + 300000,
              }),
            );
          else sessionStorage.removeItem(pendingQueryKey);
        } catch {
          /* The sign-in flow also works with storage disabled. */
        }
      }}
    >
      Sign in with CleanQuote
    </a>
  );
}
export function AskForm({ initialQuery }: { initialQuery: string }) {
  const [question, setQuestion] = useState(initialQuery),
    [history, setHistory] = useState<Turn[]>([]);
  const [cid, setCid] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [firstSearch, setFirstSearch] = useState(initialQuery);
  useEffect(() => {
    try {
      const pending = readPendingQuestion(
        sessionStorage.getItem(pendingQueryKey),
        Date.now(),
      );
      sessionStorage.removeItem(pendingQueryKey);
      if (!initialQuery && pending) {
        setQuestion(pending);
        setFirstSearch(pending);
      }
    } catch {
      /* The current URL still supplies the search when available. */
    }
  }, [initialQuery]);
  const [negative, setNegative] = useState<string[]>([]);
  const [preview, setPreview] = useState<NonNullable<Turn['citations']>>([]);
  const [progress, setProgress] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!question.trim() || busy) return;
    setBusy(true);
    setError('');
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
      setHistory([
        ...history,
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
  async function down(id: string) {
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          feedback: 'down',
          conversationId: cid,
          turnId: id,
        }),
      });
      if (!res.ok) throw new Error();
      setNegative([...negative, id]);
    } catch {
      setError('Feedback could not be saved. Please try again.');
    } finally {
      setPreview([]);
      setProgress('');
      setBusy(false);
    }
  }
  return (
    <div className="portal-assistant">
      <p>
        Ask how a feature works. The assistant uses published documentation.
        Leave out passwords and customer details.
      </p>
      {preview.map((c, i) => (
        <p key={i}>
          {c.passage}{' '}
          <a className="underline" href={c.url}>
            {c.title}
          </a>
        </p>
      ))}
      {progress && <p role="status">{progress}</p>}
      <div aria-live="polite" className="portal-history">
        {history.map((m, i) => (
          <section
            key={m.id ?? i}
            className={'portal-panel portal-turn portal-turn-' + m.role}
          >
            <h2 className="font-semibold">
              {m.role === 'user' ? 'You' : 'CleanQuote documentation'}
            </h2>
            {!m.citations?.some((c) => c.passage) && (
              <p className="whitespace-pre-wrap">{m.content}</p>
            )}
            {m.citations?.map((c, n) => (
              <div key={n}>
                {c.passage && (
                  <p className="whitespace-pre-wrap">{c.passage}</p>
                )}
                <a className="underline" href={c.url}>
                  {c.title}
                </a>
              </div>
            ))}
            {m.id && m.supported && !negative.includes(m.id) && (
              <button
                type="button"
                className="underline"
                disabled={busy}
                onClick={() => down(m.id!)}
              >
                This didn’t help
              </button>
            )}
            {m.id && (!m.supported || negative.includes(m.id)) && (
              <a className="underline" href={'/support?conversation=' + cid}>
                Open a support ticket with this conversation
              </a>
            )}
          </section>
        ))}
      </div>
      {history.length < 40 && (
        <form onSubmit={submit} className="portal-panel portal-form">
          <label htmlFor="question">Your question</label>
          <textarea
            rows={4}
            required
            id="question"
            maxLength={1800}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
          <button disabled={busy || !question.trim()}>
            {busy ? 'Working…' : 'Ask question'}
          </button>
        </form>
      )}
      {error && (
        <p role="alert">
          {error}{' '}
          <a
            className="underline"
            href={'/support' + (cid ? '?conversation=' + cid : '')}
          >
            Contact support
          </a>
        </p>
      )}
    </div>
  );
}
