import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { source } from '@/lib/source';
import { DocsBody, DocsDescription, DocsPage, DocsTitle } from 'fumadocs-ui/layouts/docs/page';
import { getMDXComponents } from '@/components/mdx';
import Link from 'next/link';

type Props = { params: Promise<{ slug?: string[] }> };

export function generateStaticParams() { return source.generateParams(); }
export async function generateMetadata({params}: Props): Promise<Metadata> {
  const page = source.getPage((await params).slug);
  if (!page) notFound();
  return {
    title: page.data.title,
    description: page.data.description,
    alternates: { canonical: page.url },
    openGraph: {
      title: page.data.title,
      description: page.data.description,
      url: page.url,
      type: 'article',
      siteName: 'CleanQuote Help Center',
    },
    twitter: {
      card: 'summary',
      title: page.data.title,
      description: page.data.description,
    },
  };
}
export default async function Article({params}: Props) {
  const page = source.getPage((await params).slug);
  if (!page) notFound();
  const {body: Body, toc} = await page.data.load();
  return <DocsPage toc={toc}><DocsTitle>{page.data.title}</DocsTitle>
    <DocsDescription>{page.data.description}</DocsDescription><DocsBody><Body components={getMDXComponents()}/></DocsBody>
    <Link className="cq-related" href={'/ask?q='+encodeURIComponent(page.data.title)}>Ask CleanQuote about this guide →</Link>
  </DocsPage>;
}
