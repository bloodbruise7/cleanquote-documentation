'use client';
import Link from 'next/link';

export default function SupportError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="portal-wrap portal-entry">
      <h1>Support is temporarily unavailable</h1>
      <p>
        We couldn&rsquo;t load your support tickets right now. Please try again
        in a moment.
      </p>
      <div className="portal-form">
        <button type="button" onClick={() => reset()}>
          Try again
        </button>
        <p>
          <Link href="/docs">Browse documentation</Link>
        </p>
      </div>
    </main>
  );
}
