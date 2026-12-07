import { getCloudflareContext } from '@opennextjs/cloudflare';

/**
 * A Worker binding (rate limiter, version metadata) seen from a Next.js route.
 * Bindings are not strings, so they never appear in process.env. Outside the
 * Worker runtime (next dev, tests without a stub) there is no context and the
 * result is undefined.
 */
export function cloudflareBinding(name: string): unknown {
  try {
    return (getCloudflareContext().env as unknown as Record<string, unknown>)[
      name
    ];
  } catch {
    return undefined;
  }
}
