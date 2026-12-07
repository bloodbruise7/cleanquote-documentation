import 'server-only';
import { cookies } from 'next/headers';
import { docsDb } from './db';

// Support sessions slide: each request moves expiry to now + idle, never past
// sign-in + max. The documentation database decides (portal_session_resume);
// these mirror portal_session_idle() and portal_session_max() in
// supabase/migrations/20261208020000_portal_session_sliding.sql, and
// tests/auth-session.test.mjs fails if the two drift. Change both together.
export const SESSION_IDLE_SECONDS = 60 * 60;
export const SESSION_MAX_SECONDS = 8 * 60 * 60;

/** A signed-in member of a CleanQuote business. Customer surfaces require this. */
export type PortalIdentity = {
  userId: string;
  tenantId: string;
  email: string;
};
/**
 * A CleanQuote platform account with no business, admitted only because the
 * support staff directory lists it. It deliberately has no tenantId, so
 * tenant-scoped code cannot compile against it, and getIdentity() never
 * returns it. Staff surfaces still require staffFor() on every request.
 */
export type StaffOnlyIdentity = {
  userId: string;
  email: string;
  staffOnly: true;
};
export type SupportSession = PortalIdentity | StaffOnlyIdentity;
export const sessionCookie = '__Host-cq-support';
export const nonceCookie = '__Host-cq-support-state';
export const returnCookie = '__Host-cq-support-return';
export { returnPath } from './auth-navigation';
export const privateHeaders = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
};
export function configuredOrigin(value: string | undefined): string {
  if (
    !value ||
    new URL(value).protocol !== 'https:' ||
    new URL(value).origin !== value
  )
    throw new Error('Invalid origin configuration.');
  return value;
}
export function isSameOrigin(request: Request): boolean {
  try {
    const origin = configuredOrigin(process.env.DOCS_ORIGIN);
    return (
      request.headers.get('origin') === origin &&
      new URL(request.url).origin === origin
    );
  } catch {
    return false;
  }
}
export function randomToken() {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
    'base64url',
  );
}
export async function digest(token: string) {
  return Buffer.from(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)),
  ).toString('hex');
}
// One documentation-database call per request, and none to CleanQuote: the
// database checks the session, slides it (at most once per 5 minutes) and
// never revives a signed-out one.
async function resumeSession(): Promise<SupportSession | null> {
  const token = (await cookies()).get(sessionCookie)?.value;
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const response = await docsDb('rpc/portal_session_resume', {
    method: 'POST',
    body: JSON.stringify({ p_token: await digest(token) }),
  });
  if (!response.ok) throw new Error('Support session lookup unavailable.');
  const rows = await response.json();
  const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  if (!row || typeof row.user_id !== 'string' || typeof row.email !== 'string')
    return null;
  if (row.tenant_id === null)
    return { userId: row.user_id, email: row.email, staffOnly: true };
  return typeof row.tenant_id === 'string' && row.tenant_id
    ? { userId: row.user_id, tenantId: row.tenant_id, email: row.email }
    : null;
}
/** Customer surfaces: a session bound to a CleanQuote business, else null. */
export async function getIdentity(): Promise<PortalIdentity | null> {
  const session = await resumeSession();
  return session && 'tenantId' in session ? session : null;
}
/**
 * Staff surfaces only: any live session, including a staff-only one. The
 * caller must still require staffFor() before showing or changing anything.
 */
export async function getSupportSession(): Promise<SupportSession | null> {
  return resumeSession();
}
