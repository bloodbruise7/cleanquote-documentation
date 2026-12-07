'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Menu, X } from 'lucide-react';
import {
  APP_ORIGIN,
  HEADER_HELP_LINKS,
  MARKETING_ORIGIN,
} from '@/lib/site-links';

function isActivePath(pathname: string | null, href: string): boolean {
  if (!pathname) return false;
  return pathname === href || pathname.startsWith(href + '/');
}

export function SiteHeader() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        toggleRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  return (
    <header className="cq-header">
      <nav className="cq-nav" aria-label="Primary">
        <div className="cq-nav-bar">
          <Link
            className="cq-wordmark"
            href="/"
            aria-label="CleanQuote Help Center home"
          >
            Clean<span>Quote</span>
          </Link>

          <div className="cq-nav-desktop">
            <div className="cq-nav-sections">
              {HEADER_HELP_LINKS.map((item) => {
                const active = isActivePath(pathname, item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    className={
                      active ? 'cq-nav-link cq-nav-link-active' : 'cq-nav-link'
                    }
                    aria-current={active ? 'page' : undefined}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </div>

            <div className="cq-nav-actions">
              <a className="cq-nav-link" href={MARKETING_ORIGIN}>
                Back to CleanQuote
              </a>
              <a className="cq-login-pill" href={APP_ORIGIN}>
                Log in to CleanQuote
              </a>
            </div>
          </div>

          <button
            ref={toggleRef}
            type="button"
            className="cq-menu-toggle"
            aria-expanded={open}
            aria-controls="cq-mobile-nav"
            aria-label={open ? 'Close navigation menu' : 'Open navigation menu'}
            onClick={() => setOpen((prev) => !prev)}
          >
            {open ? (
              <X size={20} aria-hidden="true" />
            ) : (
              <Menu size={20} aria-hidden="true" />
            )}
            <span>{open ? 'Close' : 'Menu'}</span>
          </button>
        </div>

        <div id="cq-mobile-nav" className="cq-mobile-nav" hidden={!open}>
          <div className="cq-mobile-group">
            {HEADER_HELP_LINKS.map((item) => {
              const active = isActivePath(pathname, item.href);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  className={
                    active
                      ? 'cq-mobile-link cq-nav-link-active'
                      : 'cq-mobile-link'
                  }
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setOpen(false)}
                >
                  {item.label}
                </Link>
              );
            })}
          </div>
          <div className="cq-mobile-group cq-mobile-actions">
            <a className="cq-mobile-link" href={MARKETING_ORIGIN}>
              Back to CleanQuote
            </a>
            <a className="cq-login-pill cq-mobile-pill" href={APP_ORIGIN}>
              Log in to CleanQuote
            </a>
          </div>
        </div>
      </nav>
    </header>
  );
}
