// Minimal stand-ins for next/link, next/script and next/navigation so ticket UI
// server components can be built and rendered under node --test.
import { createElement } from 'react';

export function Link({ href, children, prefetch: _prefetch, ...rest }) {
  return createElement('a', { href, ...rest }, children);
}

export function Script(props) {
  (globalThis.__ticketUiScripts ??= []).push(props);
  return null;
}

export function notFound() {
  throw Object.assign(new Error('NEXT_NOT_FOUND'), { digest: 'NEXT_NOT_FOUND' });
}

export function redirect(location) {
  throw Object.assign(new Error('NEXT_REDIRECT'), { location });
}
