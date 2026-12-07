'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Search } from 'lucide-react';

type Result = { url: string; title: string };
type Keyword = {
  url: string;
  content: string;
  type: string;
  breadcrumbs?: string[];
};
export function GuideSearch() {
  const [value, setValue] = useState('');
  const [results, setResults] = useState<Result[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const query = value.trim();
  useEffect(() => {
    if (query.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const options = { signal: controller.signal };
        const res = await fetch(
          '/api/search?query=' + encodeURIComponent(query),
          options,
        );
        if (!res.ok) throw new Error();
        const rows: Keyword[] = await res.json();
        let hits: Result[] = rows.map((row) => ({
          url: row.url,
          title:
            row.type === 'text'
              ? row.breadcrumbs?.at(-1) || row.content
              : row.content,
        }));
        if (!hits.length) {
          const semantic = await fetch(
            '/api/semantic?q=' + encodeURIComponent(query),
            options,
          );
          if (semantic.ok) hits = (await semantic.json()).results || [];
        }
        setResults(
          [
            ...new Map(
              hits
                .filter((hit) => hit.url.startsWith('/docs/') && hit.title)
                .map((hit) => [hit.url, hit]),
            ).values(),
          ].slice(0, 6),
        );
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }, 240);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);
  return (
    <div className="cq-search">
      <label htmlFor="guide-query" className="sr-only">
        Search the guides
      </label>
      <div className="cq-search-box">
        <Search aria-hidden="true" />
        <input
          id="guide-query"
          placeholder="Search the guides…"
          type="search"
          maxLength={256}
          value={value}
          onChange={(e) => {
            const next = e.target.value;
            setValue(next);
            if (next.trim() !== query) {
              setResults([]);
              setBusy(next.trim().length >= 2);
              setFailed(false);
            }
          }}
        />
      </div>
      {query.length >= 2 && (
        <div className="cq-results" aria-live="polite">
          {busy ? (
            <p>Searching…</p>
          ) : (
            <>
              {results.map((hit) => (
                <Link key={hit.url} href={hit.url}>
                  {hit.title}
                </Link>
              ))}
              {!results.length && (
                <p>
                  {failed
                    ? 'Search is unavailable. Browse the guides below.'
                    : 'No matching guides.'}
                </p>
              )}
              <Link
                className="cq-related"
                href={'/ask?q=' + encodeURIComponent(query)}
              >
                Ask CleanQuote about this question →
              </Link>
            </>
          )}
        </div>
      )}
    </div>
  );
}
