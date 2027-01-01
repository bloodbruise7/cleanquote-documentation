import { bearerFrom, worthAsking } from './app-support.ts';
import { publicApiKey, verifiedMembership } from './auth-membership.ts';

/**
 * The person a request of the CleanQuote app is made for, from their own
 * sign-in token and with the same check as /api/app-support. Null without a
 * token, for one that is not proven, and when the sign-in service does not
 * answer: the request then counts as anonymous. The token is not kept.
 */
export async function appPerson(request: Request): Promise<string | null> {
  const token = bearerFrom(request);
  if (!token || !worthAsking(token, Date.now())) return null;
  const key = publicApiKey(process.env.CLEANQUOTE_PUBLISHABLE_KEY);
  if (!key) return null;
  try {
    return (await verifiedMembership(token, key))?.userId ?? null;
  } catch {
    return null;
  }
}
