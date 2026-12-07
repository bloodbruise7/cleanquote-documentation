'use client';
import { useState, type FormEvent } from 'react';

type Mode = 'password' | 'request-code' | 'verify-code';

const authEndpoint = 'https://jdkwdtpcodpycloktvyy.supabase.co/auth/v1';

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
  const [busy, setBusy] = useState(false);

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
    setBusy(true);
    setError('');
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
      if (!auth.ok)
        throw new Error('CleanQuote could not confirm those sign-in details.');
      const { access_token } = await auth.json();
      if (typeof access_token !== 'string')
        throw new Error('CleanQuote sign-in did not complete.');
      const response = await fetch(
        '/auth/callback?returnTo=' + encodeURIComponent(destination),
        {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + access_token },
          cache: 'no-store',
          redirect: 'error',
          referrerPolicy: 'same-origin',
          signal: AbortSignal.timeout(20000),
        },
      );
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Sign-in unavailable.');
      window.location.replace(result.destination);
    } catch (failure) {
      const message =
        failure instanceof Error && failure.name === 'Error'
          ? failure.message
          : 'Sign-in is temporarily unavailable.';
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} method="post" className="space-y-4">
      <label htmlFor="cq-email" className="block">
        CleanQuote email
        <input
          id="cq-email"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          readOnly={mode === 'verify-code'}
          className="block w-full rounded border p-3"
        />
      </label>
      {mode === 'password' && (
        <label htmlFor="cq-secret" className="block">
          Password
          <input
            key="password"
            id="cq-secret"
            type="password"
            autoComplete="current-password"
            required
            className="block w-full rounded border p-3"
          />
        </label>
      )}
      {mode === 'verify-code' && (
        <label htmlFor="cq-secret" className="block">
          Enter the code sent to your account email
          <input
            key="otp"
            id="cq-secret"
            autoComplete="one-time-code"
            inputMode="numeric"
            pattern="[0-9]{6,10}"
            required
            className="block w-full rounded border p-3"
          />
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      <button disabled={busy} className="rounded border px-4 py-2">
        {busy
          ? 'Please wait...'
          : mode === 'request-code'
            ? 'Email me a code'
            : 'Sign in'}
      </button>
      {emailCodeEnabled && (
        <button
          disabled={busy}
          type="button"
          className="block underline"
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
