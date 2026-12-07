type Source = { title: string; url: string; body: string };
type Citation = { title: string; url: string; passage: string };
/** Return only source-owned links and exact passages. Reject the whole answer on a bad citation. */
export function verifiedCitations(
  candidate: unknown,
  sources: Source[],
): Citation[] | null {
  if (!candidate || typeof candidate !== 'object' || !('quotes' in candidate))
    return null;
  const { quotes } = candidate;
  if (!Array.isArray(quotes) || quotes.length < 1 || quotes.length > 3)
    return null;
  const citations: Citation[] = [];
  for (const quote of quotes) {
    if (!Number.isInteger(quote?.source) || typeof quote?.text !== 'string')
      return null;
    const row = sources[quote.source];
    if (
      !row ||
      !row.url.startsWith('/docs') ||
      !row.url.includes('#') ||
      quote.text.trim().length < 8 ||
      !row.body.includes(quote.text)
    )
      return null;
    citations.push({ title: row.title, url: row.url, passage: quote.text });
  }
  return citations;
}
