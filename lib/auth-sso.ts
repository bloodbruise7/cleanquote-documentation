export const ssoIssuer = 'https://app.thecleanquote.com/__docs-sso';
export const issuerOrigin = 'https://app.thecleanquote.com';
export const ssoAudience = 'https://documentation.thecleanquote.com';
export const ssoNonce = '__Host-cq-docs-sso-state';
export const ssoReturn = '__Host-cq-docs-sso-return';
const token = /^[A-Za-z0-9_-]{43}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
// Mirrors tenantRoles in lib/auth-membership.ts (kept import-free so the
// receiver loads without the module hooks); tests/auth-membership.test.mjs
// fails if the two accept different account types. SSO always carries a
// business, so there is no staff-only path here.
export const roles: ReadonlySet<string> = new Set([
  'customer_admin',
  'office_assistant',
  'child_user',
  'platform_admin',
  'ultimate_super_admin',
]);
export function ssoKey(): JsonWebKey | null {
  if (
    process.env.DOCS_SSO_ENABLED !== 'true' ||
    process.env.DOCS_ORIGIN !== ssoAudience
  )
    return null;
  try {
    const k = JSON.parse(process.env.DOCS_SSO_PUBLIC_JWK ?? '');
    if (
      k.kty !== 'EC' ||
      k.crv !== 'P-256' ||
      !token.test(k.x) ||
      !token.test(k.y) ||
      'd' in k
    )
      return null;
    return { kty: 'EC', crv: 'P-256', x: k.x, y: k.y };
  } catch {
    return null;
  }
}
export async function verifyHandoff(
  assertion: string,
  nonce: string,
  key: JsonWebKey,
  now = Math.floor(Date.now() / 1000),
) {
  if (!token.test(nonce) || assertion.length > 6000)
    throw new Error('Invalid assertion.');
  const pieces = assertion.split('.');
  if (pieces.length !== 3 || pieces.some((p) => !/^[A-Za-z0-9_-]+$/.test(p)))
    throw new Error('Invalid assertion.');
  const [header, payload, signature] = pieces;
  const decode = (p: string) =>
    JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
  const h = decode(header);
  if (
    h.alg !== 'ES256' ||
    h.typ !== 'cq-docs+jwt' ||
    h.crit !== undefined ||
    h.b64 !== undefined
  )
    throw new Error('Invalid assertion.');
  const pub = await crypto.subtle.importKey(
    'jwk',
    key,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  const valid = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    pub,
    new Uint8Array(Buffer.from(signature, 'base64url')),
    new TextEncoder().encode(header + '.' + payload),
  );
  if (!valid) throw new Error('Invalid signature.');
  const c = decode(payload);
  if (
    c.iss !== ssoIssuer ||
    c.aud !== ssoAudience ||
    c.purpose !== 'docs_support_signin' ||
    c.nonce !== nonce ||
    !Number.isSafeInteger(c.iat) ||
    !Number.isSafeInteger(c.exp) ||
    c.iat > now ||
    c.exp <= now ||
    c.exp <= c.iat ||
    c.exp - c.iat > 60 ||
    (c.nbf !== undefined && (!Number.isSafeInteger(c.nbf) || c.nbf > now)) ||
    typeof c.sub !== 'string' ||
    !uuid.test(c.sub) ||
    typeof c.jti !== 'string' ||
    !uuid.test(c.jti) ||
    typeof c.tenant_id !== 'string' ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(c.tenant_id) ||
    c.email_verified !== true ||
    c.active_member !== true ||
    !roles.has(c.account_type) ||
    typeof c.email !== 'string' ||
    c.email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email)
  )
    throw new Error('Invalid handoff claims.');
  return {
    userId: c.sub as string,
    tenantId: c.tenant_id as string,
    email: c.email as string,
    jti: c.jti as string,
    expiresAt: c.exp as number,
  };
}
