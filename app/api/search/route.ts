import { source } from '@/lib/source';
import { createFromSource } from 'fumadocs-core/search/server';

// Keyword search is static: the route exports the whole public-guide index
// once (prerendered at build, revalidate=false) and both search UIs query it
// in the browser with Fumadocs' static client. Typing costs no Worker
// invocations; only the first search on a page downloads the index.
export const revalidate = false;
export const { staticGET: GET } = createFromSource(source);
