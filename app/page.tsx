import Link from 'next/link';
import {
  BookOpen,
  Users,
  MapPin,
  CreditCard,
  FileSpreadsheet,
  ArrowUpRight,
} from 'lucide-react';
import { source } from '@/lib/source';
import { GuideSearch } from '@/components/guide-search';

const icons = {
  quickstart: BookOpen,
  'import-customers': FileSpreadsheet,
  'service-area-and-hours': MapPin,
  'invite-staff': Users,
  'connect-stripe': CreditCard,
};
export default function Home() {
  return (
    <main className="cq-home">
      <div className="cq-hero">
        <div className="cq-width">
          <p className="cq-overline">CleanQuote Help Center</p>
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
