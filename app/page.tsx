import type { Metadata } from 'next';
import Link from 'next/link';
import {
  BookOpen,
  Users,
  MapPin,
  CreditCard,
  FileSpreadsheet,
  ArrowUpRight,
  Calculator,
  Globe,
  Bot,
} from 'lucide-react';
import { source } from '@/lib/source';
import { GuideSearch } from '@/components/guide-search';
import { SITE_ORIGIN } from '@/lib/site-links';

export const metadata: Metadata = {
  alternates: { canonical: `${SITE_ORIGIN}/` },
};

const icons = {
  quickstart: BookOpen,
  'import-customers': FileSpreadsheet,
  'service-area-and-hours': MapPin,
  'invite-staff': Users,
  'connect-stripe': CreditCard,
  'residential-cleaning-rates': Calculator,
  'website-quote-widget': Globe,
  'connect-ai-mcp': Bot,
};
export default function Home() {
  return (
    <main className="cq-home">
      <div className="cq-hero">
        <div className="cq-width">
          <p className="cq-overline">
            <span aria-hidden="true" />
            CleanQuote Help Center
          </p>
          <h1>
            What can we help
            <br />
            you <em>do today?</em>
          </h1>
          <GuideSearch />
        </div>
      </div>
      <section className="cq-width cq-guides" aria-labelledby="start">
        <h2 id="start">Getting started</h2>
        <div className="cq-grid">
          {Object.entries(icons).map(([slug, Icon]) => {
            const page = source.getPage([slug]);
            if (!page) return null;
            return (
              <Link key={slug} href={page.url} className="cq-card">
                <span className="cq-card-line">
                  <Icon aria-hidden="true" />
                  <ArrowUpRight size={18} aria-hidden="true" />
                </span>
                <h3>{page.data.title}</h3>
                <p>{page.data.description}</p>
              </Link>
            );
          })}
        </div>
      </section>
    </main>
  );
}
