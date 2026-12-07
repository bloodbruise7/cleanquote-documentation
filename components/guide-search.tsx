'use client';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Search } from 'lucide-react';
import { staticClient } from 'fumadocs-core/search/client/orama-static';
import {
  ASK_MAX_QUERY_LENGTH,
  ASK_SIGN_IN_NOTE,
  KEYWORD_INDEX_URL,
  SEMANTIC_DEBOUNCE_MS,
  buildAskHref,
  buildAskLabel,
  countKeywordPageHits,
  defaultSemanticFetcher,
  formatSearchStatus,
  mergeSearchResults,
  normalizeKeywordResults,
  resolveSearchEnter,
  shouldFetchSemantic,
  type KeywordSearchRow,
  type NormalizedSearchResult,
} from '@/lib/search-results';

const KEYWORD_DEBOUNCE_MS = 240;
const MAX_RESULTS = 6;
// Downloads the static index from /api/search once per page, then searches
// it in the browser (the same engine and options as the server route used).
const keywordSearch = staticClient({ from: KEYWORD_INDEX_URL });

export function GuideSearch() {
  const router = useRouter();
  const listboxId = useId();
  const [value, setValue] = useState('');
  const [results, setResults] = useState<NormalizedSearchResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  // An Enter pressed before this query's results arrived; resolved when they do.
  const pendingEnterRef = useRef<string | null>(null);

  const query = value.trim();
  const showPanel = query.length >= 2;

  useEffect(() => {
    if (query.length < 2) return;
    const controller = new AbortController();
    const startedAt = Date.now();
    let semanticTimer: ReturnType<typeof setTimeout> | undefined;

    const keywordTimer = setTimeout(async () => {
      try {
        const rows = (await keywordSearch.search(query)) as KeywordSearchRow[];
        if (controller.signal.aborted) return;

        const keywordResults = normalizeKeywordResults(rows);
        const pageHits = countKeywordPageHits(rows);
        const wantsSemantic = shouldFetchSemantic(query, pageHits);
        const cachedSemantic = wantsSemantic
          ? defaultSemanticFetcher.getCached(query)
          : undefined;

        const merged = mergeSearchResults(
          keywordResults,
          cachedSemantic ?? [],
          MAX_RESULTS,
        );
        setResults(merged);
        setBusy(false);

        if (pendingEnterRef.current === query) {
          pendingEnterRef.current = null;
          const target = resolveSearchEnter(query, merged, -1, false);
          if (target.action === 'navigate') router.push(target.href);
          return;
        }

        if (wantsSemantic && cachedSemantic === undefined) {
          const remainingMs = Math.max(
            0,
            SEMANTIC_DEBOUNCE_MS - (Date.now() - startedAt),
          );
          semanticTimer = setTimeout(async () => {
            try {
              const semanticRows = await defaultSemanticFetcher.search(
                query,
                controller.signal,
              );
              if (controller.signal.aborted || !semanticRows.length) return;
              setResults(
                mergeSearchResults(keywordResults, semanticRows, MAX_RESULTS),
              );
            } catch {
              /* Keyword results and Ask link remain available if semantic fails. */
            }
          }, remainingMs);
        }
      } catch {
        if (!controller.signal.aborted) {
          setFailed(true);
          setBusy(false);
          if (pendingEnterRef.current === query) {
            pendingEnterRef.current = null;
            const target = resolveSearchEnter(query, [], -1, false);
            if (target.action === 'navigate') router.push(target.href);
          }
        }
      }
    }, KEYWORD_DEBOUNCE_MS);

    return () => {
      clearTimeout(keywordTimer);
      if (semanticTimer !== undefined) clearTimeout(semanticTimer);
      controller.abort();
    };
  }, [query]);

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' && results.length > 0) {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % results.length);
      return;
    }
    if (e.key === 'ArrowUp' && results.length > 0) {
      e.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? results.length - 1 : prev - 1));
      return;
    }
    if (e.key === 'Escape') {
      // First Escape leaves the highlighted option; the next one closes the
      // results by clearing the query (WAI-ARIA combobox pattern).
      e.preventDefault();
      if (activeIndex >= 0) {
        setActiveIndex(-1);
        return;
      }
      pendingEnterRef.current = null;
      setValue('');
      setResults([]);
      setBusy(false);
      return;
    }
    if (e.key === 'Enter' && query.length > 0) {
      e.preventDefault();
      const target = resolveSearchEnter(query, results, activeIndex, busy);
      if (target.action === 'navigate') router.push(target.href);
      else if (target.action === 'wait') pendingEnterRef.current = query;
    }
  }

  const activeOptionId =
    activeIndex >= 0 && activeIndex < results.length
      ? `${listboxId}-option-${activeIndex}`
      : undefined;

  const statusText =
    showPanel && !busy && !failed ? formatSearchStatus(results.length) : '';

  return (
    <div className="cq-search">
      <label htmlFor="guide-query" className="sr-only">
        Search the guides
      </label>
      <div className="cq-search-box">
        <Search aria-hidden="true" />
        <input
          id="guide-query"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showPanel}
          aria-controls={listboxId}
          aria-activedescendant={activeOptionId}
          placeholder="Search the guides…"
          type="search"
          maxLength={ASK_MAX_QUERY_LENGTH}
          value={value}
          onKeyDown={handleKeyDown}
          onChange={(e) => {
            const next = e.target.value;
            setValue(next);
            setActiveIndex(-1);
            pendingEnterRef.current = null;
            if (next.trim() !== query) {
              setResults([]);
              setBusy(next.trim().length >= 2);
              setFailed(false);
            }
          }}
        />
      </div>
      <p
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {statusText}
      </p>
      {showPanel && (
        <div className="cq-results">
          <div
            id={listboxId}
            role="listbox"
            aria-label="Matching guides"
            className="cq-results-list"
          >
            {!busy &&
              results.map((hit, index) => (
                <Link
                  key={hit.pageUrl}
                  id={`${listboxId}-option-${index}`}
                  role="option"
                  aria-selected={index === activeIndex}
                  className={
                    index === activeIndex
                      ? 'cq-result-item cq-result-item-active'
                      : 'cq-result-item'
                  }
                  href={hit.url}
                  onMouseEnter={() => setActiveIndex(index)}
                >
                  <span className="cq-result-title">{hit.title}</span>
                  {hit.snippet && (
                    <span className="cq-result-snippet">{hit.snippet}</span>
                  )}
                </Link>
              ))}
          </div>
          {busy ? (
            <p className="cq-results-empty">Searching…</p>
          ) : (
            <>
              {!results.length && (
                <p className="cq-results-empty">
                  {failed
                    ? 'Search is unavailable. Browse the guides below.'
                    : 'No matching guides.'}
                </p>
              )}
              <div className="cq-ask-footer">
                <Link className="cq-ask-link" href={buildAskHref(query)}>
                  <span className="cq-ask-title">{buildAskLabel(query)}</span>
                  <span className="cq-ask-note">{ASK_SIGN_IN_NOTE}</span>
                </Link>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
