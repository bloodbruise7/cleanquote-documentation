import { matches } from '@/lib/brain';
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get('q')?.trim();
  if (!query || query.length < 3 || query.length > 256)
    return Response.json({ results: [] });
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
