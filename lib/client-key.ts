// Per-client rate-limit keys for anonymous endpoints. The raw address never
// leaves this function: callers get a purpose-scoped SHA-256 prefix, which is
// handed to a Cloudflare rate limiter and never written to storage or logs.
// IPv6 clients are grouped by their /64 so one host cannot rotate addresses
// inside its own allocation to get a fresh budget.

const ipv4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const hexGroup = /^[0-9a-f]{1,4}$/;

/** The network a request comes from: an IPv4 address or an IPv6 /64, else ''. */
export function clientNetwork(address: string | null | undefined): string {
  const value = (address ?? '').trim().toLowerCase();
  if (!value || value.length > 64) return '';
  if (ipv4.test(value)) return value;
  if (!value.includes(':') || !/^[0-9a-f:.]+$/.test(value)) return '';
  const mapped = /^::ffff:([\d.]+)$/.exec(value);
  if (mapped) return ipv4.test(mapped[1]) ? mapped[1] : '';
  if (value.includes('.')) return '';
  const halves = value.split('::');
  if (halves.length > 2) return '';
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return '';
  const groups = [...head, ...Array(missing).fill('0'), ...tail];
  if (groups.length !== 8 || !groups.every((g) => hexGroup.test(g))) return '';
  return (
    groups
      .slice(0, 4)
      .map((g) => parseInt(g, 16).toString(16))
      .join(':') + '::/64'
  );
}

/**
 * A 32-hex-character key for one client and one purpose. Requests without a
 * usable CF-Connecting-IP share a single 'unknown' bucket. A `person` whose
 * sign-in was verified is one client, whatever network they come from.
 */
export async function clientKey(
  request: Request,
  purpose: string,
  person?: string | null,
): Promise<string> {
  const client = person
    ? 'person:' + person
    : clientNetwork(request.headers.get('cf-connecting-ip')) || 'unknown';
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode('cq-docs-rate:' + purpose + ':' + client),
  );
  return Array.from(new Uint8Array(digest).slice(0, 16), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

/** The Cloudflare Workers Rate Limiting binding API (a `ratelimits` entry). */
export type RateLimiter = {
  limit(options: { key: string }): Promise<{ success: boolean }>;
};

export function isRateLimiter(value: unknown): value is RateLimiter {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { limit?: unknown }).limit === 'function'
  );
}

/**
 * 'ok' when the client is under its limit (or no limiter is bound, so only the
 * global budget applies), 'limited' when it is over, and 'error' when the
 * limiter failed. Callers fail closed on 'error'.
 */
export async function takeClientSlot(
  request: Request,
  purpose: string,
  limiter: unknown,
  person?: string | null,
): Promise<'ok' | 'limited' | 'error'> {
  if (limiter === undefined || limiter === null) return 'ok';
  if (!isRateLimiter(limiter)) return 'error';
  try {
    const { success } = await limiter.limit({
      key: await clientKey(request, purpose, person),
    });
    return success === true ? 'ok' : 'limited';
  } catch {
    return 'error';
  }
}
