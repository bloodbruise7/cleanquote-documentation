import {
  configuredOrigin,
  isSameOrigin,
  nonceCookie,
  privateHeaders,
  randomToken,
  returnPath,
} from '../../lib/auth.ts?real';

let currentIdentity = null;

export function setIdentity(identity) {
  currentIdentity = identity;
}

// Mirrors lib/auth.ts: staff surfaces get any live session, including a
// staff-only one (no tenantId); customer surfaces get only a session bound to
// a CleanQuote business.
export async function getSupportSession() {
  return typeof currentIdentity === 'function'
    ? currentIdentity()
    : currentIdentity;
}

export async function getIdentity() {
  const session = await getSupportSession();
  return session && 'tenantId' in session ? session : null;
}

export {
  configuredOrigin,
  isSameOrigin,
  nonceCookie,
  privateHeaders,
  randomToken,
  returnPath,
};
