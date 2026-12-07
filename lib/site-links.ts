export const SITE_ORIGIN = 'https://documentation.thecleanquote.com';
export const MARKETING_ORIGIN = 'https://thecleanquote.com';
export const APP_ORIGIN = 'https://app.thecleanquote.com';

export interface NavLink {
  label: string;
  href: string;
  external?: boolean;
}

export const HEADER_HELP_LINKS: readonly NavLink[] = [
  { label: 'Guides', href: '/docs' },
  { label: 'Ask CleanQuote AI', href: '/ask' },
  { label: 'My support tickets', href: '/support' },
];

export const HEADER_EXTERNAL_LINKS: readonly NavLink[] = [
  { label: 'Back to CleanQuote', href: MARKETING_ORIGIN, external: true },
  { label: 'Log in to CleanQuote', href: APP_ORIGIN, external: true },
];

export const FOOTER_LEGAL_LINKS: readonly NavLink[] = [
  {
    label: 'Privacy Policy',
    href: `${MARKETING_ORIGIN}/privacy-policy/`,
    external: true,
  },
  {
    label: 'Terms of Service',
    href: `${MARKETING_ORIGIN}/terms-and-conditions/`,
    external: true,
  },
  {
    label: 'SMS Consent',
    href: `${MARKETING_ORIGIN}/sms-consent/`,
    external: true,
  },
];
