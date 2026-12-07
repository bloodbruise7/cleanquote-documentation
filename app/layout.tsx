import type { Metadata } from 'next';
import Link from 'next/link';
import { RootProvider } from 'fumadocs-ui/provider/next';
import { SearchDialog } from '@/components/search-dialog';
import '@fontsource/poppins/latin-400.css';
import '@fontsource/poppins/latin-600.css';
import '@fontsource/poppins/latin-800.css';
import './global.css';

export const metadata: Metadata = {
  metadataBase: new URL('https://documentation.thecleanquote.com'),
  title: {
    default: 'CleanQuote Help Center',
    template: '%s | CleanQuote Help Center',
  },
  description:
    'Guides and support for running your cleaning business with CleanQuote.',
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <header className="cq-header">
          <div className="cq-nav">
            <Link
              className="cq-wordmark"
              href="/"
              aria-label="CleanQuote Help Center home"
            >
              Clean<span>Quote</span>
            </Link>
            <nav aria-label="Main navigation">
              <Link href="/docs">Guides</Link>
              <Link className="cq-pill" href="/support">
                My support tickets
              </Link>
            </nav>
          </div>
        </header>
        <RootProvider theme={{ enabled: false }} search={{ SearchDialog }}>
          {children}
        </RootProvider>
      </body>
    </html>
  );
}
