import { appPerson } from '@/lib/app-caller';
import { matches } from '@/lib/brain';
import { takeClientSlot } from '@/lib/client-key';
import { cloudflareBinding } from '@/lib/cloudflare-env';

// Anonymous semantic fallback. Two limits apply before any Gemini call: this
// per-client one (SEMANTIC_RATE_LIMITER, keyed by a hash of the client
// network, see wrangler.jsonc) and the global database budget in matches().
// The servers of the CleanQuote app share a few networks, so a request with a
// person's own sign-in counts for that person instead.
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get('q')?.trim();
  if (!query || query.length < 3 || query.length > 256)
    return Response.json({ results: [] });
  const slot = await takeClientSlot(
    request,
    'semantic',
    cloudflareBinding('SEMANTIC_RATE_LIMITER'),
    await appPerson(request),
  );
  if (slot === 'limited')
    return Response.json(
      { results: [] },
      {
        status: 429,
        headers: { 'Cache-Control': 'no-store', 'Retry-After': '60' },
      },
    );
  if (slot === 'error')
    return Response.json(
      { results: [] },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  try {
    const rows = await matches(query);
    return Response.json(
      {
        results: rows.map(({ title, url, body }) => ({
          title,
          url,
          description: body.slice(0, 180),
        })),
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch {
    return Response.json(
      { results: [] },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
