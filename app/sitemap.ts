import { source } from '@/lib/source';
export default function sitemap() {
  return ['/', ...source.getPages().map((page) => page.url)].map((path) => ({
    url: 'https://documentation.thecleanquote.com' + path,
  }));
}
