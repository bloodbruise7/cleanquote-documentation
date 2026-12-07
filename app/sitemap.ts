import type { MetadataRoute } from 'next';
import { source } from '@/lib/source';
import { SITE_ORIGIN } from '@/lib/site-links';

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    {
      url: SITE_ORIGIN + '/',
      changeFrequency: 'weekly',
      priority: 1,
    },
    ...source.getPages().map((page) => ({
      url: SITE_ORIGIN + page.url,
      changeFrequency: 'weekly' as const,
      priority: page.url === '/docs' ? 0.9 : 0.8,
    })),
  ];
}
