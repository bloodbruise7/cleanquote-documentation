import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import {
  APP_ORIGIN,
  FOOTER_LEGAL_LINKS,
  HEADER_EXTERNAL_LINKS,
  HEADER_HELP_LINKS,
  MARKETING_ORIGIN,
  SITE_ORIGIN,
} from '../lib/site-links.ts';

test('site navigation links match orchestrator decisions with no Free Trial CTA', () => {
  assert.deepEqual(
    HEADER_HELP_LINKS.map(({ label, href }) => ({ label, href })),
    [
      { label: 'Guides', href: '/docs' },
      { label: 'Ask CleanQuote AI', href: '/ask' },
      { label: 'My support tickets', href: '/support' },
    ],
  );
  assert.deepEqual(
    HEADER_EXTERNAL_LINKS.map(({ label, href }) => ({ label, href })),
    [
      { label: 'Back to CleanQuote', href: 'https://thecleanquote.com' },
      { label: 'Log in to CleanQuote', href: 'https://app.thecleanquote.com' },
    ],
  );
  const allLabels = [
    ...HEADER_HELP_LINKS,
    ...HEADER_EXTERNAL_LINKS,
    ...FOOTER_LEGAL_LINKS,
  ].map((l) => l.label.toLowerCase());
  assert.ok(!allLabels.some((label) => label.includes('free trial')));
  assert.ok(!allLabels.some((label) => label.includes('signup')));
});

test('footer legal links point to exact thecleanquote.com URLs', () => {
  assert.equal(SITE_ORIGIN, 'https://documentation.thecleanquote.com');
  assert.equal(MARKETING_ORIGIN, 'https://thecleanquote.com');
  assert.equal(APP_ORIGIN, 'https://app.thecleanquote.com');
  assert.deepEqual(
    FOOTER_LEGAL_LINKS.map(({ label, href }) => ({ label, href })),
    [
      {
        label: 'Privacy Policy',
        href: 'https://thecleanquote.com/privacy-policy/',
      },
      {
        label: 'Terms of Service',
        href: 'https://thecleanquote.com/terms-and-conditions/',
      },
      {
        label: 'SMS Consent',
        href: 'https://thecleanquote.com/sms-consent/',
      },
    ],
  );
});

test('docs layout baseOptions disables themeSwitch and avoids duplicate Getting started / Support chrome', async () => {
  const hooks = registerHooks({
    load(url, context, next) {
      if (url.endsWith('/lib/layout.shared.tsx')) {
        const src = readFileSync(new URL(url), 'utf8')
          .replace(/^import type [^\n]*\n/gm, '')
          .replace(/\):\s*BaseLayoutProps\b/, ')');
        return {
          format: 'module',
          source: src,
          shortCircuit: true,
        };
      }
      return next(url, context);
    },
  });
  try {
    const { baseOptions } = await import('../lib/layout.shared.tsx');
    const opts = baseOptions();
    assert.deepEqual(opts.themeSwitch, { enabled: false });
    assert.equal(opts.nav?.url, '/docs');
    assert.notEqual(
      String(opts.nav?.title ?? '').toLowerCase(),
      'getting started',
    );
    assert.equal(opts.links, undefined);
  } finally {
    hooks.deregister();
  }
});

test('layout loads Poppins 400/500/600/700/800, sets theme-color, text-only OG/Twitter, skip-link, header and footer', async () => {
  const layout = await readFile('app/layout.tsx', 'utf8');
  for (const weight of ['400', '500', '600', '700', '800']) {
    assert.match(
      layout,
      new RegExp(`@fontsource/poppins/latin-${weight}\\.css`),
    );
  }
  assert.match(layout, /themeColor:\s*'#003366'/);
  assert.match(layout, /openGraph:/);
  assert.match(layout, /twitter:/);
  assert.doesNotMatch(layout, /images:/);
  assert.match(layout, /className="skip-link"\s+href="#main"/);
  assert.match(layout, /id="main"/);
  assert.match(layout, /<SiteHeader\s*\/>/);
  assert.match(layout, /<SiteFooter\s*\/>/);
  // Theme switching stays off; the custom search dialog stays wired.
  assert.match(
    layout,
    /<RootProvider theme=\{\{\s*enabled:\s*false\s*\}\} search=\{\{\s*SearchDialog\s*\}\}>/,
  );
});

test('global.css matches thecleanquote.com typography, sticky header, Fumadocs tokens, strong weight, and single skip link', async () => {
  const css = await readFile('app/global.css', 'utf8');
  for (const token of [
    '--color-fd-background:',
    '--color-fd-foreground:',
    '--color-fd-primary:',
    '--color-fd-border:',
    '--color-fd-muted:',
    '--color-fd-card:',
  ]) {
    assert.ok(css.includes(token), `Missing Fumadocs token override: ${token}`);
  }
  assert.match(css, /\.cq-header\s*\{[^}]*position:\s*sticky;/s);
  assert.match(
    css,
    /\.cq-wordmark\s*\{[^}]*font-size:\s*1\.5rem;[^}]*letter-spacing:\s*-0\.03em;[^}]*font-weight:\s*800;/s,
  );
  assert.match(
    css,
    /\.cq-hero h1\s*\{[^}]*font-weight:\s*700;[^}]*color:\s*var\(--ink\);[^}]*letter-spacing:\s*-0\.045em;/s,
  );
  assert.match(css, /#nd-page \.prose strong[\s\S]*?font-weight:\s*600;/);
  assert.match(css, /#nd-docs-layout > a\[href='#nd-page'\]\s*\{\s*display:\s*none;\s*\}/);
});

test('home page sets root canonical and articles set article OpenGraph metadata without touching Ask link', async () => {
  const home = await readFile('app/page.tsx', 'utf8');
  assert.match(home, /alternates:\s*\{\s*canonical:\s*`\$\{SITE_ORIGIN\}\/`\s*\}/);

  const docsPage = await readFile('app/docs/[[...slug]]/page.tsx', 'utf8');
  assert.match(docsPage, /type:\s*'article'/);
  assert.match(docsPage, /url:\s*page\.url/);
  assert.match(docsPage, /siteName:\s*'CleanQuote Help Center'/);
  assert.doesNotMatch(docsPage, /images:/);
  assert.match(
    docsPage,
    /<Link className="cq-related" href="\/ask">Questions about this guide\? Ask CleanQuote AI<\/Link>/,
  );
});

test('not-found, error and global-error pages enforce UX, privacy and noindex contracts', async () => {
  const notFound = await readFile('app/not-found.tsx', 'utf8');
  assert.match(notFound, /title:\s*'Page not found'/);
  assert.match(notFound, /robots:\s*\{\s*index:\s*false,\s*follow:\s*false\s*\}/);
  assert.match(notFound, /<GuideSearch\s*\/>/);
  assert.match(notFound, /href="\/docs"/);
  assert.match(notFound, /href="\/ask"/);

  for (const file of ['app/error.tsx', 'app/global-error.tsx']) {
    const src = await readFile(file, 'utf8');
    assert.match(src, /^'use client';/);
    assert.match(src, /onClick=\{\(\) => reset\(\)\}/);
    assert.match(src, /Try again/);
    assert.match(src, /error\.digest/);
    assert.doesNotMatch(src, /error\.message/);
    assert.doesNotMatch(src, /error\.stack/);
  }
  const globalError = await readFile('app/global-error.tsx', 'utf8');
  assert.match(globalError, /<html lang="en">/);
  assert.match(globalError, /<body[\s>]/);
});

test('brand SVG, PNG and ICO icons exist with valid headers and expected sizes', async () => {
  const svg = await readFile('app/icon.svg', 'utf8');
  assert.match(svg, /viewBox="0 0 40 40"/);
  assert.match(svg, /#003366/);
  assert.match(svg, /#FF8C00/i);

  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  for (const [file, expectedSize] of [
    ['public/favicon-32.png', 32],
    ['public/favicon-192.png', 192],
    ['app/apple-icon.png', 180],
  ]) {
    const buf = await readFile(file);
    assert.ok(buf.subarray(0, 8).equals(pngSig), `${file} is not a valid PNG`);
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    assert.equal(width, expectedSize, `${file} width`);
    assert.equal(height, expectedSize, `${file} height`);
  }

  const ico = await readFile('public/favicon.ico');
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 1);
});

test('header mobile menu is keyboard operable, footer includes copyright, and launch gate remains intact', async () => {
  const header = await readFile('components/site-header.tsx', 'utf8');
  assert.match(header, /aria-expanded=\{open\}/);
  assert.match(header, /aria-controls="cq-mobile-nav"/);
  assert.match(header, /event\.key === 'Escape'/);
  assert.match(header, /Back to CleanQuote/);
  assert.match(header, /Log in to CleanQuote/);
  assert.doesNotMatch(header, /Free Trial/i);

  const footer = await readFile('components/site-footer.tsx', 'utf8');
  assert.match(footer, /© 2026 CleanQuote LLC\. All rights reserved\./);
  assert.match(footer, /FOOTER_LEGAL_LINKS/);
  assert.match(footer, /HEADER_EXTERNAL_LINKS/);

  // The gate moved into lib/launch-gate.mjs (tests/launch-gate.test.mjs runs it).
  const worker = await readFile('worker.mjs', 'utf8');
  assert.match(worker, /from '\.\/lib\/launch-gate\.mjs'/);
  const launchGate = await readFile('lib/launch-gate.mjs', 'utf8');
  assert.match(launchGate, /PORTAL_LIVE !== 'true'/);
  assert.match(launchGate, /'X-Robots-Tag', 'noindex'/);
});

test('search result and Ask entry text wraps long unbroken queries instead of scrolling the page sideways', async () => {
  const css = await readFile('app/global.css', 'utf8');
  for (const selector of ['.cq-ask-title', '.cq-result-title', '.cq-result-snippet']) {
    const block = css.match(
      new RegExp(`(?:^|\\n)${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`),
    );
    assert.ok(block, `${selector} rule is missing`);
    assert.match(
      block[1],
      /overflow-wrap:\s*anywhere;/,
      `${selector} must allow long words to wrap at narrow widths`,
    );
  }
});
