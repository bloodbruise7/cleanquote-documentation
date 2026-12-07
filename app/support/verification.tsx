'use client';
import Script from 'next/script';
import { useEffect, useRef, useState } from 'react';

type Widget = {
  render(node: HTMLElement, settings: Record<string, string>): string;
  remove(id: string): void;
};
export function Verification({ siteKey }: { siteKey: string }) {
  const node = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const api = (window as typeof window & { turnstile?: Widget }).turnstile;
    if (!ready || !node.current || !api) return;
    const id = api.render(node.current, {
      sitekey: siteKey,
      action: 'support_ticket',
      theme: 'auto',
    });
    return () => api.remove(id);
  }, [ready, siteKey]);
  return (
    <>
      <Script
        src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
        onReady={() => setReady(true)}
      />
      <div ref={node} />
    </>
  );
}
