'use client';

import Link from 'next/link';

export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="cq-status">
      <div className="cq-width cq-status-inner">
        <p className="cq-overline">
          <span aria-hidden="true" />
          Something went wrong
        </p>
        <h1>We couldn&apos;t load this page</h1>
        <p className="cq-status-copy">
          An unexpected error occurred while loading this page. Try again, or
          head back to the Help Center.
        </p>
        {error.digest && (
          <p className="cq-status-digest">
            Error reference: <code>{error.digest}</code>
          </p>
        )}
        <div className="cq-status-actions">
          <button
            type="button"
            className="cq-btn-navy"
            onClick={() => reset()}
          >
            Try again
          </button>
          <Link href="/" className="cq-btn-outline">
            Back to Help Center home
          </Link>
        </div>
      </div>
    </main>
  );
}
