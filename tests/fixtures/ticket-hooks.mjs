import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

const libUrl = new URL('../../lib/', import.meta.url);
const ticketsUrl = new URL('../../lib/tickets.ts', import.meta.url);
const authStubUrl = new URL('./auth-stub.mjs', import.meta.url);
const emptyModule = 'data:text/javascript,export default {}';
const docPagesStubModule =
  'data:text/javascript,' +
  encodeURIComponent(
    "export async function hasPublishedDocPage(article) { if (globalThis.__ticketTestDocPagesError) throw globalThis.__ticketTestDocPagesError; return globalThis.__ticketTestDocPages?.has(article) ?? false; }",
  );

export const TEST_DOCS_ORIGIN = 'https://docs.example';
export const TEST_DOCS_SUPABASE_URL = 'https://dipqlymqsddvswjvmypk.supabase.co';
export const TEST_SERVICE_ROLE_KEY = 'fixture-server-only';

export function registerTicketHooks() {
  return registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'server-only') {
        return { url: emptyModule, shortCircuit: true };
      }
      if (specifier === '@/lib/auth') {
        return { url: authStubUrl.href, shortCircuit: true };
      }
      if (specifier === '@/lib/doc-pages') {
        return { url: docPagesStubModule, shortCircuit: true };
      }
      if (specifier.startsWith('@/lib/')) {
        return {
          url: new URL(specifier.slice(6) + '.ts', libUrl).href,
          shortCircuit: true,
        };
      }
      if (context.parentURL?.startsWith(libUrl.href)) {
        if (specifier === './auth') {
          return { url: authStubUrl.href, shortCircuit: true };
        }
        if (['./auth-navigation', './db'].includes(specifier)) {
          return {
            url: new URL(specifier + '.ts', libUrl).href,
            shortCircuit: true,
          };
        }
      }
      if (specifier === 'next/server' || specifier === 'next/headers') {
        return next(specifier + '.js', context);
      }
      return next(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === ticketsUrl.href) {
        // lib/tickets.ts uses a TS parameter property (`constructor(public code: string)`),
        // which Node's strip-only TypeScript mode rejects without altering product code.
        const source = readFileSync(fileURLToPath(url), 'utf8').replace(
          /constructor\(\s*public\s+(\w+)\s*:\s*([^)]+)\)\s*\{\s*super\(([^)]*)\);/,
          '$1: $2;\n  constructor($1: $2) {\n    super($3);\n    this.$1 = $1;',
        );
        return {
          format: 'module-typescript',
          source,
          shortCircuit: true,
        };
      }
      return nextLoad(url, context);
    },
  });
}

export function withTestEnv(overrides = {}) {
  const target = {
    DOCS_ORIGIN: TEST_DOCS_ORIGIN,
    DOCS_SUPABASE_URL: TEST_DOCS_SUPABASE_URL,
    DOCS_SUPABASE_SERVICE_ROLE_KEY: TEST_SERVICE_ROLE_KEY,
    ...overrides,
  };
  const previous = Object.fromEntries(
    Object.keys(target).map((k) => [k, process.env[k]]),
  );
  for (const [k, v] of Object.entries(target)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return () => {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}
