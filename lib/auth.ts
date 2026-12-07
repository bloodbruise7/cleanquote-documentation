import 'server-only';
import { cookies } from 'next/headers';
import { docsDb } from './db';

export type PortalIdentity = { userId: string; tenantId: string; email: string };
export const sessionCookie = '__Host-cq-support';
export const nonceCookie = '__Host-cq-support-state';
export const returnCookie = '__Host-cq-support-return';
export { returnPath } from './auth-navigation';
export const privateHeaders = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };
export function configuredOrigin(value: string | undefined): string {
  if (!value || new URL(value).protocol !== 'https:' || new URL(value).origin !== value) throw new Error('Invalid origin configuration.');
  return value;
}
export function isSameOrigin(request: Request): boolean {
  try {
    const origin = configuredOrigin(process.env.DOCS_ORIGIN);
    return request.headers.get('origin') === origin && new URL(request.url).origin === origin;
  } catch { return false; }
}
export function randomToken() {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
}
export async function digest(token: string) {
  return Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex');
}
export async function getIdentity(): Promise<PortalIdentity | null> {
  const token = (await cookies()).get(sessionCookie)?.value;
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const params = new URLSearchParams({
    token_hash: 'eq.' + await digest(token), expires_at: 'gt.' + new Date().toISOString(),
    select: 'user_id,tenant_id,email', limit: '1',
  });
  const response = await docsDb('portal_sessions?' + params);
  if (!response.ok) throw new Error('Support session lookup unavailable.');
  const [row] = await response.json();
  return row ? { userId: row.user_id, tenantId: row.tenant_id, email: row.email } : null;
}
export function handoffConfig() {
  const audience = configuredOrigin(process.env.DOCS_ORIGIN);
  const issuer = configuredOrigin(process.env.DOCS_AUTH_ISSUER);
  const start = new URL(process.env.DOCS_AUTH_START_URL ?? '');
  const jwk = JSON.parse(process.env.DOCS_AUTH_PUBLIC_JWK ?? '') as JsonWebKey;
  if (start.origin !== issuer || start.username || start.password || jwk.kty !== 'EC' || jwk.crv !== 'P-256' || jwk.d || !jwk.x || !jwk.y) throw new Error('Invalid support sign-in configuration.');
  return { audience, issuer, start, jwk };
}
export { verifyAssertion } from './auth-assertion';



