// The public endpoints below are the only CleanQuote production integration.
export const coreOrigin = 'https://jdkwdtpcodpycloktvyy.supabase.co';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const tenantKey = /^[a-zA-Z0-9_-]{1,128}$/;
// The single list of CleanQuote account types that may hold a support session
// for their own business. lib/auth-sso.ts mirrors it for the SSO receiver;
// tests/auth-membership.test.mjs fails if the two ever accept different types.
// Platform accounts (CleanQuote's own operators, including the one
// ultimate_super_admin owner) are members of their business like anyone else.
export const tenantRoles: ReadonlySet<string> = new Set([
  'customer_admin',
  'office_assistant',
  'child_user',
  'platform_admin',
  'ultimate_super_admin',
]);
// CleanQuote lets a platform account exist without a business: the app shell
// exempts exactly these two types from business setup. Without a business they
// have no tenant here, so at most a staff-only session (see profileEligibility).
export const platformRoles: ReadonlySet<string> = new Set([
  'platform_admin',
  'ultimate_super_admin',
]);

export function publicApiKey(raw: string | undefined): string | null {
  if (!raw) return null;
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(raw)) return raw;
  try {
    const claims = JSON.parse(
      Buffer.from(raw.split('.')[1], 'base64url').toString(),
    );
    if (
      raw.split('.').length === 3 &&
      claims.role === 'anon' &&
      claims.ref === 'jdkwdtpcodpycloktvyy'
    )
      return raw;
  } catch {}
  return null;
}

// Each portal sign-in makes CleanQuote Auth create a session solely so the
// membership check can run. End exactly that session afterwards so sign-ins
// do not leave live refresh tokens behind. scope=local is mandatory: GoTrue's
// default logout scope is global and would sign the user out of CleanQuote on
// every device. Best effort; a failure never blocks or alters the sign-in.
export async function revokeCoreSession(
  token: string,
  key: string,
): Promise<void> {
  if (
    !publicApiKey(key) ||
    token.length > 16384 ||
    !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)
  )
    return;
  try {
    await fetch(new URL('/auth/v1/logout?scope=local', coreOrigin), {
      method: 'POST',
      headers: { apikey: key, Authorization: 'Bearer ' + token },
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
  } catch {}
}

export type Membership = {
  userId: string;
  tenantId: string;
  email: string;
  accountType: string;
};
// Only a definitive answer about this token's identity denies a sign-in: 401
// (invalid token) or 403 session_not_found / user_not_found (the session or
// user is gone). Every other refusal, such as 403 no_authorization, a rate
// limit or an unexpected 4xx, means CleanQuote Auth could not answer, so the
// caller reports "temporarily unavailable" rather than "not eligible". Reads
// both the legacy (error_code) and 2024-01-01 (code) GoTrue error bodies.
async function identityRejected(response: Response): Promise<boolean> {
  if (response.status === 401) return true;
  if (response.status !== 403) return false;
  const body = await response.json().catch(() => null);
  const code =
    typeof body?.error_code === 'string' ? body.error_code : body?.code;
  return code === 'session_not_found' || code === 'user_not_found';
}
/** A platform account with no business: a candidate for a staff-only session only. */
export type StaffOnlyMembership = {
  userId: string;
  tenantId: null;
  email: string;
  accountType: string;
};
export type ProfileEligibility = {
  tenantId: string | null;
  accountType: string;
};

/**
 * Decides eligibility from the caller-scoped profiles response. A listed role
 * with a valid business gets that business as its tenant. A platform account
 * whose business is null or empty gets tenantId null, which only the password
 * callback accepts, and only for the support directory (enforced in the
 * documentation database). Anything else, including a malformed business, is
 * refused.
 */
export function profileEligibility(
  rows: unknown,
  userId: string,
): ProfileEligibility | null {
  const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  if (
    !row ||
    typeof row !== 'object' ||
    row.id !== userId ||
    typeof row.account_type !== 'string'
  )
    return null;
  if (typeof row.business_id === 'string' && tenantKey.test(row.business_id))
    return tenantRoles.has(row.account_type)
      ? { tenantId: row.business_id, accountType: row.account_type }
      : null;
  if (
    (row.business_id === null || row.business_id === '') &&
    platformRoles.has(row.account_type)
  )
    return { tenantId: null, accountType: row.account_type };
  return null;
}

export async function verifiedMembership(
  token: string,
  key: string,
): Promise<Membership | null>;
export async function verifiedMembership(
  token: string,
  key: string,
  options: { staffOnly: true },
): Promise<Membership | StaffOnlyMembership | null>;
export async function verifiedMembership(
  token: string,
  key: string,
  options?: { staffOnly?: boolean },
): Promise<Membership | StaffOnlyMembership | null> {
  if (
    !publicApiKey(key) ||
    token.length > 16384 ||
    !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)
  )
    return null;
  const headers = { apikey: key, Authorization: 'Bearer ' + token };
  const get = (url: URL) =>
    fetch(url, {
      headers,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
  const auth = await get(new URL('/auth/v1/user', coreOrigin));
  if (!auth.ok) {
    if (await identityRejected(auth)) return null;
    throw new Error('Identity service unavailable.');
  }
  const user = await auth.json();
  if (
    typeof user.id !== 'string' ||
    !uuid.test(user.id) ||
    !user.email_confirmed_at ||
    user.is_anonymous ||
    typeof user.email !== 'string' ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email)
  )
    return null;
  // The Auth endpoint has already verified this exact token. Never accept an
  // AAL1 session when the account has a verified second factor.
  const claims = JSON.parse(
    Buffer.from(token.split('.')[1], 'base64url').toString(),
  );
  if (
    claims.sub !== user.id ||
    claims.role !== 'authenticated' ||
    (user.factors?.some((f: { status: string }) => f.status === 'verified') &&
      claims.aal !== 'aal2')
  )
    return null;
  return profileMembership(get, user, options?.staffOnly === true);
}

// OAuth 2.1 server access tokens (the app-origin SSO bridge, sso/worker.mjs).
// CleanQuote Auth serves /auth/v1/user to OAuth-client tokens only as a
// temporary exception, so this path asks the standard OIDC userinfo endpoint,
// which verifies the token, and takes role, is_anonymous and client_id from
// the claims of that same verified token. OAuth-server tokens are always aal1,
// so this path cannot see second factors. The issuer (sso/worker.mjs,
// secondFactorVerified) refuses an account with a verified factor after this
// check, failing closed (see docs/portal-sign-in.md).
export async function verifiedOAuthMembership(
  token: string,
  key: string,
  clientId: string,
): Promise<Membership | null> {
  if (
    !publicApiKey(key) ||
    !uuid.test(clientId) ||
    token.length > 16384 ||
    !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)
  )
    return null;
  let claims;
  try {
    claims = JSON.parse(
      Buffer.from(token.split('.')[1], 'base64url').toString(),
    );
  } catch {
    return null;
  }
  if (
    claims?.client_id !== clientId ||
    claims.role !== 'authenticated' ||
    claims.is_anonymous === true ||
    typeof claims.sub !== 'string' ||
    !uuid.test(claims.sub)
  )
    return null;
  const headers = { apikey: key, Authorization: 'Bearer ' + token };
  const get = (url: URL) =>
    fetch(url, {
      headers,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
  const info = await get(new URL('/auth/v1/oauth/userinfo', coreOrigin));
  if (!info.ok) {
    if (await identityRejected(info)) return null;
    throw new Error('Identity service unavailable.');
  }
  const user = await info.json();
  if (
    user?.sub !== claims.sub ||
    user.email_verified !== true ||
    typeof user.email !== 'string' ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email)
  )
    return null;
  // The SSO bridge never creates a staff-only session.
  const member = await profileMembership(
    get,
    { id: claims.sub, email: user.email },
    false,
  );
  return member && member.tenantId !== null ? member : null;
}

// The caller-scoped business membership read shared by both sign-in paths.
async function profileMembership(
  get: (url: URL) => Promise<Response>,
  user: { id: string; email: string },
  staffOnly: boolean,
): Promise<Membership | StaffOnlyMembership | null> {
  const url = new URL('/rest/v1/profiles', coreOrigin);
  url.search = new URLSearchParams({
    select: 'id,business_id,account_type',
    id: 'eq.' + user.id,
    limit: '1',
  }).toString();
  const response = await get(url);
  if (!response.ok) throw new Error('Membership service unavailable.');
  const eligible = profileEligibility(await response.json(), user.id);
  if (!eligible) return null;
  const member = {
    userId: user.id,
    email: user.email,
    accountType: eligible.accountType,
  };
  if (eligible.tenantId !== null)
    return { ...member, tenantId: eligible.tenantId };
  // Only a caller that opts in (the password callback) receives a staff-only
  // candidate; the SSO issuer and every other caller get null, as before.
  return staffOnly ? { ...member, tenantId: null } : null;
}
