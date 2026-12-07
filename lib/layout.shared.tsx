import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';
export function baseOptions(): BaseLayoutProps {
  return {
    nav: { title: 'Getting started', url: '/docs' },
    links: [{ text: 'Support', url: '/support' }],
  };
}
