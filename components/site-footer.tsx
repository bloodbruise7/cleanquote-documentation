import Link from 'next/link';
import {
  FOOTER_LEGAL_LINKS,
  HEADER_EXTERNAL_LINKS,
  HEADER_HELP_LINKS,
} from '@/lib/site-links';

export function SiteFooter() {
  return (
    <footer className="cq-footer">
      <div className="cq-footer-grid">
        <div className="cq-footer-brand">
          <Link
            href="/"
            aria-label="CleanQuote Help Center home"
            className="cq-wordmark"
          >
            Clean<span>Quote</span>
          </Link>
          <p className="cq-footer-tagline">
            The pricing and operations system built for residential cleaning
            companies.
          </p>
        </div>

        <div>
          <p className="cq-footer-heading">Help Center</p>
          <ul className="cq-footer-list">
            {HEADER_HELP_LINKS.map((item) => (
              <li key={item.href}>
                <Link href={item.href}>{item.label}</Link>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <p className="cq-footer-heading">CleanQuote</p>
          <ul className="cq-footer-list">
            {HEADER_EXTERNAL_LINKS.map((item) => (
              <li key={item.href}>
                <a href={item.href}>{item.label}</a>
              </li>
            ))}
          </ul>
        </div>

        <div>
          <p className="cq-footer-heading">Legal</p>
          <ul className="cq-footer-list">
            {FOOTER_LEGAL_LINKS.map((item) => (
              <li key={item.href}>
                <a href={item.href}>{item.label}</a>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="cq-footer-bottom">
        <div className="cq-footer-bottom-inner">
          <span>© 2026 CleanQuote LLC. All rights reserved.</span>
          <span>Built for residential cleaning businesses.</span>
        </div>
      </div>
    </footer>
  );
}
