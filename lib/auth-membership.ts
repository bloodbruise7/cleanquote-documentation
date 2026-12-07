// The public endpoints below are the only CleanQuote production integration.
export const coreOrigin = 'https://jdkwdtpcodpycloktvyy.supabase.co';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const tenantKey = /^[a-zA-Z0-9_-]{1,128}$/;
const tenantRoles = new Set([
  'customer_admin',
  'office_assistant',
  'child_user',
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
export async function verifiedMembership(
  token: string,
  key: string,
): Promise<Membership | null> {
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
  if (auth.status === 401 || auth.status === 403) return null;
  if (!auth.ok) throw new Error('Identity service unavailable.');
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
  const url = new URL('/rest/v1/profiles', coreOrigin);
  url.search = new URLSearchParams({
    select: 'id,business_id,account_type',
    id: 'eq.' + user.id,
    limit: '1',
  }).toString();
  const response = await get(url);
  if (!response.ok) throw new Error('Membership service unavailable.');
  const rows = await response.json();
  const row = Array.isArray(rows) && rows.length === 1 && rows[0];
  if (
    !row ||
    row.id !== user.id ||
    !tenantRoles.has(row.account_type) ||
    typeof row.business_id !== 'string' ||
    !tenantKey.test(row.business_id)
  )
    return null;
  return {
    userId: user.id,
    tenantId: row.business_id,
    email: user.email,
    accountType: row.account_type,
  };
}
