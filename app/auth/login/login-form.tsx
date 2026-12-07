'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  authFailure,
  callbackFailure,
  forgotPasswordUrl,
  hasVerifiedFactor,
  readRestart,
  restartLocation,
} from '@/lib/auth-login';

type Mode = 'password' | 'request-code' | 'verify-code';

const authEndpoint = 'https://jdkwdtpcodpycloktvyy.supabase.co/auth/v1';
const unavailable =
  'CleanQuote sign-in is temporarily unavailable. Try again in a few minutes.';
const errorId = 'cq-login-error';

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export function LoginForm({
  apiKey,
  destination,
  emailCodeEnabled,
}: {
  apiKey: string;
  destination: string;
  emailCodeEnabled: boolean;
}) {
  const [mode, setMode] = useState<Mode>('password');
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const errorRef = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    // A restart carries the typed address in the URL fragment, which no
    // server sees. Read it once, then drop it from the address bar.
    if (!window.location.hash) return;
    const restart = readRestart(window.location.hash);
    window.history.replaceState(
      null,
      '',
      window.location.pathname + window.location.search,
    );
    if (restart.email) setEmail(restart.email);
    if (restart.restarted)
      setNotice(
        'This sign-in page had expired, so it was refreshed. Enter your password again.',
      );
  }, []);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const input = event.currentTarget.elements.namedItem(
      'cq-secret',
    ) as HTMLInputElement | null;
    const address = email.trim();
    const path =
      mode === 'password'
        ? '/token?grant_type=password'
        : mode === 'request-code'
          ? '/otp'
          : '/verify';
    const payload =
      mode === 'password'
        ? { email: address, password: input?.value }
        : mode === 'request-code'
          ? { email: address, create_user: false }
          : { email: address, token: input?.value.trim(), type: 'email' };
    let leaving = false;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      // Send credentials directly to CleanQuote Auth. The portal does not
      // persist a Supabase session or receive a password or refresh token.
      const pending = fetch(authEndpoint + path, {
        method: 'POST',
        headers: { apikey: apiKey, 'Content-Type': 'application/json' },
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify(payload),
      });
      if (input) input.value = '';
      const auth = await pending;
      if (mode === 'request-code') {
        if (auth.status === 429)
          throw new Error(
            'Please wait a minute before requesting another code.',
          );
        if (auth.status >= 500)
          throw new Error('Email sign-in is temporarily unavailable.');
        // Identical UI for an unknown address and an existing account.
        setMode('verify-code');
        return;
      }
      if (!auth.ok) {
        const outcome = authFailure(
          auth.status,
          await readJson(auth),
          mode === 'verify-code' ? 'code' : 'password',
        );
        setError(outcome.message);
        return;
      }
      const grant = await readJson(auth);
      const twoStep = hasVerifiedFactor(grant);
      const accessToken = (grant as { access_token?: unknown } | null)
        ?.access_token;
      if (typeof accessToken !== 'string')
        throw new Error('CleanQuote sign-in did not complete. Try again.');
      const response = await fetch(
        '/auth/callback?returnTo=' + encodeURIComponent(destination),
        {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + accessToken },
          cache: 'no-store',
          redirect: 'error',
          referrerPolicy: 'same-origin',
          signal: AbortSignal.timeout(20000),
        },
      );
      const result = await readJson(response);
      if (!response.ok) {
        const outcome = callbackFailure(response.status, result, twoStep);
        if (outcome.action === 'restart') {
          // The state cookie expired or was already used. Get a fresh one and
          // come back to this form with the typed email (never the password).
          leaving = true;
          setNotice(outcome.message);
          window.location.replace(restartLocation(destination, address));
          return;
        }
        setError(outcome.message);
        return;
      }
      const next = (result as { destination?: unknown } | null)?.destination;
      leaving = true;
      window.location.replace(
        typeof next === 'string' && /^\/(?![/\\])/.test(next) ? next : '/docs',
      );
    } catch (failure) {
      setError(
        failure instanceof Error && failure.name === 'Error'
          ? failure.message
          : unavailable,
      );
    } finally {
      if (!leaving) setBusy(false);
    }
  }

  const describedBy = error ? errorId : undefined;
  return (
    <form
      onSubmit={submit}
      method="post"
      className="portal-form cq-login-form"
      aria-busy={busy}
    >
      {notice && (
        <p className="cq-login-notice" role="status">
          {notice}
        </p>
      )}
      <label htmlFor="cq-email">
        CleanQuote email
        <input
          id="cq-email"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          readOnly={mode === 'verify-code'}
          aria-describedby={describedBy}
        />
      </label>
      {mode === 'password' && (
        <label htmlFor="cq-secret">
          Password
          <input
            key="password"
            id="cq-secret"
            type="password"
            autoComplete="current-password"
            required
            aria-describedby={describedBy}
          />
        </label>
      )}
      {mode === 'verify-code' && (
        <label htmlFor="cq-secret">
          Enter the code sent to your account email
          <input
            key="otp"
            id="cq-secret"
            autoComplete="one-time-code"
            inputMode="numeric"
            pattern="[0-9]{6,10}"
            required
            aria-describedby={describedBy}
          />
        </label>
      )}
      {error && (
        <p id={errorId} role="alert" tabIndex={-1} ref={errorRef}>
          {error}
        </p>
      )}
      <button disabled={busy}>
        {busy
          ? mode === 'request-code'
            ? 'Sending code...'
            : 'Signing in...'
          : mode === 'request-code'
            ? 'Email me a code'
            : 'Sign in'}
      </button>
      {mode === 'password' && (
        <p className="cq-login-forgot">
          <a href={forgotPasswordUrl}>Forgot password?</a>
        </p>
      )}
      {emailCodeEnabled && (
        <button
          disabled={busy}
          type="button"
          className="cq-login-link"
          onClick={() => {
            setMode(mode === 'password' ? 'request-code' : 'password');
            setError('');
          }}
        >
          {mode === 'password'
            ? 'Use an email code instead'
            : 'Use a password instead'}
        </button>
      )}
    </form>
  );
}
