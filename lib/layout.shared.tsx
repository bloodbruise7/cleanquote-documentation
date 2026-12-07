import type { BaseLayoutProps } from 'fumadocs-ui/layouts/shared';

export function baseOptions(): BaseLayoutProps {
  return {
    nav: { title: 'Help guides', url: '/docs' },
    themeSwitch: { enabled: false },
  };
}
