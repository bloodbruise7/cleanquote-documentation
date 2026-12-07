'use client';
import Script from 'next/script';
import { useEffect, useRef, useState } from 'react';

type WidgetOptions = {
  sitekey: string;
  action: string;
  theme: string;
  callback?: (token: string) => void;
  'expired-callback'?: () => void;
  'error-callback'?: () => void;
  'timeout-callback'?: () => void;
  'unsupported-callback'?: () => void;
};
type Widget = {
  render(node: HTMLElement, settings: WidgetOptions): string;
  remove(id: string): void;
};

export function Verification({
  siteKey,
  submitLabel = 'Submit ticket',
}: {
  siteKey: string;
  submitLabel?: string;
}) {
  const node = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [verified, setVerified] = useState(false);
  const [widgetError, setWidgetError] = useState(false);

  useEffect(() => {
    if ((window as typeof window & { turnstile?: Widget }).turnstile) {
      setReady(true);
    }
  }, []);

  useEffect(() => {
    const api = (window as typeof window & { turnstile?: Widget }).turnstile;
    if (!ready || !node.current || !api) return;
    setVerified(false);
    setWidgetError(false);
    const id = api.render(node.current, {
      sitekey: siteKey,
      action: 'support_ticket',
      theme: 'auto',
      callback: (token: string) => {
        setVerified(Boolean(token));
        setWidgetError(false);
      },
      'expired-callback': () => {
        setVerified(false);
      },
      'timeout-callback': () => {
        setVerified(false);
      },
      'error-callback': () => {
        setVerified(false);
        setWidgetError(true);
      },
      'unsupported-callback': () => {
        setVerified(false);
        setWidgetError(true);
      },
    });
    return () => {
      setVerified(false);
      api.remove(id);
    };
  }, [ready, siteKey]);

  return (
    <>
      <Script
        src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
        onReady={() => setReady(true)}
        // A blocked or failed script never calls any widget callback; without
        // this the submit button stays disabled with no explanation.
        onError={() => setWidgetError(true)}
      />
      <div ref={node} />
      {widgetError && (
        <p role="alert">
          Verification could not load. Refresh the page and try again.
        </p>
      )}
      <button type="submit" disabled={!verified}>
        {submitLabel}
      </button>
    </>
  );
}
