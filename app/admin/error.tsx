'use client';
import Link from 'next/link';

export default function AdminError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="portal-wrap portal-entry">
      <h1>Support administration is temporarily unavailable</h1>
      <p>
        We couldn&rsquo;t load the support queue right now. Please try again in
        a moment.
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
