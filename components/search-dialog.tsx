'use client';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  useDocsSearch,
  type SearchResultItem,
} from 'fumadocs-core/search/client';
import {
  SearchDialog as FumadocsSearchDialog,
  SearchDialogClose,
  SearchDialogContent,
  SearchDialogFooter,
  SearchDialogHeader,
  SearchDialogIcon,
  SearchDialogInput,
  SearchDialogList,
  SearchDialogOverlay,
  type SearchItemType,
  type SharedProps,
} from 'fumadocs-ui/components/dialog/search';
import {
  ASK_MAX_QUERY_LENGTH,
  ASK_SIGN_IN_NOTE,
  KEYWORD_INDEX_URL,
  SEMANTIC_DEBOUNCE_MS,
  buildAskHref,
  buildAskLabel,
  canonicalPageUrl,
  countKeywordPageHits,
  defaultSemanticFetcher,
  normalizeSemanticResults,
  shouldFetchSemantic,
  type KeywordSearchRow,
  type SemanticSearchRow,
} from '@/lib/search-results';

function collectKeywordPageUrls(items: readonly SearchResultItem[]): Set<string> {
  const pages = new Set<string>();
  for (const item of items) {
    if (item.type === 'table') {
      for (const row of item.rows) {
        pages.add(canonicalPageUrl(row.url));
      }
    } else {
      pages.add(canonicalPageUrl(item.url));
    }
  }
  return pages;
}

function toKeywordRows(
  items: readonly SearchResultItem[],
): Pick<KeywordSearchRow, 'type' | 'url'>[] {
  const rows: Pick<KeywordSearchRow, 'type' | 'url'>[] = [];
  for (const item of items) {
    if (item.type === 'table') {
      for (const row of item.rows) {
        rows.push({ type: row.type, url: row.url });
      }
    } else {
      rows.push({ type: item.type, url: item.url });
    }
  }
  return rows;
}

export function SearchDialog(props: SharedProps) {
  const router = useRouter();
  // Static: the index is downloaded once from /api/search and queried in the
  // browser, so typing does not invoke the Worker.
  const { search, onSearchChange, isLoading, data, error } = useDocsSearch({
    type: 'static',
    from: KEYWORD_INDEX_URL,
  });
  const lastChangedAtRef = useRef(0);
  const [semanticState, setSemanticState] = useState<{
    query: string;
    rows: SemanticSearchRow[];
  }>({ query: '', rows: [] });

  const handleSearchChange = useCallback(
    (next: string) => {
      lastChangedAtRef.current = Date.now();
      onSearchChange(next);
    },
    [onSearchChange],
  );

  const trimmedQuery = search.trim();

  useEffect(() => {
    if (!props.open) return;
    if (isLoading || !data || data.query !== search) return;

    const pageHits = countKeywordPageHits(toKeywordRows(data.items));
    if (!shouldFetchSemantic(search, pageHits)) return;

    const cached = defaultSemanticFetcher.getCached(search);
    if (cached !== undefined) return;

    const controller = new AbortController();
    const remainingMs = Math.max(
      0,
      SEMANTIC_DEBOUNCE_MS - (Date.now() - lastChangedAtRef.current),
    );

    const timer = setTimeout(async () => {
      try {
        const rows = await defaultSemanticFetcher.search(
          search,
          controller.signal,
        );
        if (!controller.signal.aborted) {
          setSemanticState({ query: search, rows });
        }
      } catch {
        /* Keyword results and Ask footer remain available if semantic fails. */
      }
    }, remainingMs);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [props.open, search, isLoading, data]);

  const items = useMemo<(SearchItemType | SearchResultItem)[] | null>(() => {
    if (!trimmedQuery) return null;
    const keywordItems = data?.items ?? null;
    const activeSemanticRows =
      semanticState.query === search
        ? semanticState.rows
        : (defaultSemanticFetcher.getCached(search) ?? []);
    const normalizedSemantic = normalizeSemanticResults(activeSemanticRows);

    if (!normalizedSemantic.length) return keywordItems;

    const keywordPages = keywordItems
      ? collectKeywordPageUrls(keywordItems)
      : new Set<string>();

    const extra: SearchItemType[] = [];
    for (const hit of normalizedSemantic) {
      if (keywordPages.has(hit.pageUrl)) continue;
      extra.push({
        id: `semantic:${hit.pageUrl}`,
        type: 'page',
        content: hit.title,
        url: hit.url,
      });
      if (hit.snippet) {
        extra.push({
          id: `semantic:${hit.pageUrl}:snippet`,
          type: 'text',
          content: hit.snippet,
          url: hit.url,
        });
      }
    }

    if (!keywordItems) return extra.length > 0 ? extra : null;
    return extra.length > 0 ? [...keywordItems, ...extra] : keywordItems;
  }, [trimmedQuery, data, semanticState, search]);

  const askHref = trimmedQuery ? buildAskHref(trimmedQuery) : '/ask';

  function handleInputKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (
      e.key === 'Enter' &&
      trimmedQuery.length > 0 &&
      items !== null &&
      items.length === 0
    ) {
      e.preventDefault();
      props.onOpenChange(false);
      router.push(askHref);
    }
  }

  return (
    <FumadocsSearchDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      dialogHandle={props.dialogHandle}
      search={search}
      onSearchChange={handleSearchChange}
      isLoading={isLoading}
      data={data}
      error={error}
    >
      <SearchDialogOverlay />
      <SearchDialogContent>
        <SearchDialogHeader>
          <SearchDialogIcon />
          <SearchDialogInput
            maxLength={ASK_MAX_QUERY_LENGTH}
            onKeyDown={handleInputKeyDown}
          />
          <SearchDialogClose />
        </SearchDialogHeader>
        <SearchDialogList items={items} />
        <SearchDialogFooter>
          <Link
            className="cq-ask-link"
            href={askHref}
            onClick={() => props.onOpenChange(false)}
          >
            <span className="cq-ask-title">{buildAskLabel(trimmedQuery)}</span>
            <span className="cq-ask-note">{ASK_SIGN_IN_NOTE}</span>
          </Link>
        </SearchDialogFooter>
      </SearchDialogContent>
    </FumadocsSearchDialog>
  );
}
