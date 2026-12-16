// Builds the Cloudflare Worker without bundling compiled MDX guide modules or
// chunk bodies into the Worker script:
// 1. Runs `next build` so every guide, `/`, `/api/search` and `/sitemap.xml` is
//    prerendered into `.next/` and `.next/standalone/`.
// 2. Verifies those routes are fully prerendered (`dynamicParams = false` for
//    `/docs/[[...slug]]`).
// 3. Temporarily replaces those 4 static-only routes' server trace/entry files
//    with fail-closed stubs while `opennextjs-cloudflare build --skipNextBuild`
//    runs, so OpenNext bundles their prerendered outputs into `.open-next/cache`
//    without tracing or inlining MDX/frontmatter/Orama chunks into `handler.mjs`.
//    The original `.next/` files are restored in `finally`.
// 4. Copies `.open-next/cache` into `.open-next/assets/cdn-cgi/_next_cache` via
//    `opennextjs-cloudflare populateCache local` (pure local file copy) so
//    `wrangler deploy` uploads them for `staticAssetsIncrementalCache`.
// 5. Runs `scripts/brain-sync.mjs --manifest` to emit tiny metadata for
//    `worker.mjs` plus the full chunk manifest and page list under
//    `.open-next/assets/cdn-cgi/`.
// 6. Asserts zero MDX chunks leaked into the server bundle and every required
//    asset artifact exists.

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Keep in sync with `isStaticOnlyPath` in `lib/worker-static.mjs`.
export const STATIC_ONLY_ROUTES = [
  'app/page',
  'app/docs/[[...slug]]/page',
  'app/api/search/route',
  'app/sitemap.xml/route',
];

const REQUIRED_PRERENDERED_PATHS = ['/', '/api/search', '/sitemap.xml'];
const DOCS_DYNAMIC_ROUTE = '/docs/[[...slug]]';
const EMPTY_NFT = JSON.stringify({ version: 1, files: [] });
const STUB_ROUTE_JS =
  "throw new Error('Prerendered route is served from static assets and is temporarily unavailable.');\n";

function runNode(scriptPath, args, cwd) {
  execFileSync(process.execPath, [scriptPath, ...args], {
    cwd,
    stdio: 'inherit',
  });
}

function assertPrerenderManifest(rootDir) {
  const manifestPath = path.join(rootDir, '.next', 'prerender-manifest.json');
  if (!existsSync(manifestPath)) {
    throw new Error('Missing .next/prerender-manifest.json after next build.');
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const routes = manifest.routes ?? {};
  const dynamicRoutes = manifest.dynamicRoutes ?? {};

  for (const routePath of REQUIRED_PRERENDERED_PATHS) {
    if (!Object.hasOwn(routes, routePath)) {
      throw new Error(
        `Expected static route ${routePath} to be prerendered in .next/prerender-manifest.json.`,
      );
    }
  }
  const docsDynamic = dynamicRoutes[DOCS_DYNAMIC_ROUTE];
  if (!docsDynamic || docsDynamic.fallback !== false) {
    throw new Error(
      `Expected ${DOCS_DYNAMIC_ROUTE} to have fallback: false (export const dynamicParams = false).`,
    );
  }
  const docRoutes = Object.keys(routes).filter(
    (p) => p === '/docs' || p.startsWith('/docs/'),
  );
  if (docRoutes.length === 0) {
    throw new Error('Expected at least one prerendered /docs route.');
  }
  return { prerenderedCount: Object.keys(routes).length, docRouteCount: docRoutes.length };
}

export function stubStaticRoutes(rootDir) {
  const backups = [];
  const replace = (filePath, content) => {
    if (!existsSync(filePath)) {
      throw new Error(`Expected Next.js build artifact is missing: ${filePath}`);
    }
    backups.push({ filePath, original: readFileSync(filePath) });
    writeFileSync(filePath, content, 'utf8');
  };

  try {
    for (const route of STATIC_ONLY_ROUTES) {
      replace(
        path.join(rootDir, '.next', 'server', `${route}.js.nft.json`),
        EMPTY_NFT,
      );
      replace(
        path.join(
          rootDir,
          '.next',
          'standalone',
          '.next',
          'server',
          `${route}.js`,
        ),
        STUB_ROUTE_JS,
      );
    }
  } catch (err) {
    for (const { filePath, original } of backups) {
      writeFileSync(filePath, original);
    }
    throw err;
  }

  return () => {
    for (const { filePath, original } of backups) {
      writeFileSync(filePath, original);
    }
  };
}

function collectFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function assertOutputs(rootDir) {
  const chunksDir = path.join(
    rootDir,
    '.open-next',
    'server-functions',
    'default',
    '.next',
    'server',
    'chunks',
  );
  const leakedMdx = collectFiles(chunksDir).filter((f) =>
    path.basename(f).includes('_mdx_'),
  );
  if (leakedMdx.length > 0) {
    throw new Error(
      `Expected zero MDX chunks in server bundle, found ${leakedMdx.length} (e.g. ${path.basename(leakedMdx[0])}).`,
    );
  }

  for (const rel of [
    '.open-next/worker.js',
    '.open-next/docs-index-meta.json',
    '.open-next/assets/cdn-cgi/docs-index.json',
    '.open-next/assets/cdn-cgi/docs-pages.json',
  ]) {
    const full = path.join(rootDir, rel);
    if (!existsSync(full) || statSync(full).size === 0) {
      throw new Error(`Missing or empty build artifact: ${rel}`);
    }
  }

  const meta = JSON.parse(
    readFileSync(path.join(rootDir, '.open-next', 'docs-index-meta.json'), 'utf8'),
  );
  if ('chunks' in meta) {
    throw new Error('.open-next/docs-index-meta.json must not include chunk text.');
  }

  const cacheDir = path.join(
    rootDir,
    '.open-next',
    'assets',
    'cdn-cgi',
    '_next_cache',
  );
  const cacheFiles = collectFiles(cacheDir).filter((f) => f.endsWith('.cache'));
  if (cacheFiles.length === 0) {
    throw new Error('Static assets incremental cache is empty after populateCache.');
  }
  return { cacheFileCount: cacheFiles.length };
}

function main() {
  const rootDir = process.cwd();
  const skipNextBuild = process.argv.includes('--skipNextBuild');
  const nextBin = path.join(rootDir, 'node_modules', 'next', 'dist', 'bin', 'next');
  const openNextBin = path.join(
    rootDir,
    'node_modules',
    '@opennextjs',
    'cloudflare',
    'dist',
    'cli',
    'index.js',
  );
  const brainSync = path.join(rootDir, 'scripts', 'brain-sync.mjs');

  if (!skipNextBuild) {
    runNode(nextBin, ['build'], rootDir);
  }
  const { docRouteCount, prerenderedCount } = assertPrerenderManifest(rootDir);

  const restore = stubStaticRoutes(rootDir);
  try {
    runNode(openNextBin, ['build', '--skipNextBuild'], rootDir);
  } finally {
    restore();
  }

  // `staticAssetsIncrementalCache` populates purely by copying `.open-next/cache`
  // into `.open-next/assets/cdn-cgi/_next_cache` (no network or Cloudflare auth).
  runNode(openNextBin, ['populateCache', 'local'], rootDir);
  runNode(brainSync, ['--manifest'], rootDir);

  const { cacheFileCount } = assertOutputs(rootDir);
  console.log(
    `Worker build verified: ${prerenderedCount} prerendered routes (${docRouteCount} /docs), ${cacheFileCount} cache assets, 0 MDX chunks in server bundle.`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
