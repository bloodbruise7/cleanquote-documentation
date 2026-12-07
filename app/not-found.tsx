import type { Metadata } from 'next';
import Link from 'next/link';
import { GuideSearch } from '@/components/guide-search';

export const metadata: Metadata = {
  title: 'Page not found',
  description: 'The requested CleanQuote Help Center page could not be found.',
  robots: { index: false, follow: false },
};

export default function NotFound() {
  return (
    <main className="cq-status">
      <div className="cq-width cq-status-inner">
        <p className="cq-overline">
          <span aria-hidden="true" />
          404 — Page not found
        </p>
        <h1>We couldn&apos;t find that page</h1>
        <p className="cq-status-copy">
          The guide or page you&apos;re looking for may have moved, or the link
          might be out of date. Try searching the guides below.
        </p>
        <GuideSearch />
        <div className="cq-status-actions">
          <Link href="/docs" className="cq-btn-navy">
            Browse all guides
          </Link>
          <Link href="/ask" className="cq-btn-outline">
            Ask CleanQuote AI
          </Link>
          <Link href="/" className="cq-text-link">
            Back to Help Center home
          </Link>
        </div>
      </div>
    </main>
  );
}
