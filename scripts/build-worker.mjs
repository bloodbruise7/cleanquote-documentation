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
const SCOPED_CACHE_KEY_RE =
  /^route-cache\/(?:PAGES|APP_PAGE|APP_ROUTE)\/[0-9a-f]{64}\/\$(\/.*)\.cache$/;
const HEX64_RE = /^[a-f0-9]{64}$/;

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
  const docRoutes = Object.keys(routes)
    .filter((p) => p === '/docs' || p.startsWith('/docs/'))
    .sort((a, b) => a.localeCompare(b));
  if (docRoutes.length === 0) {
    throw new Error('Expected at least one prerendered /docs route.');
  }

  const routesManifestPath = path.join(rootDir, '.next', 'routes-manifest.json');
  if (!existsSync(routesManifestPath)) {
    throw new Error('Missing .next/routes-manifest.json after next build.');
  }
  const routesManifest = JSON.parse(readFileSync(routesManifestPath, 'utf8'));
  if (routesManifest.appType !== 'app') {
    throw new Error(
      `Expected App Router-only build (appType: "app"), got ${JSON.stringify(routesManifest.appType)}. worker.mjs blocks /_next/data/*.`,
    );
  }
  const beforeFiles = routesManifest.rewrites?.beforeFiles ?? [];
  if (beforeFiles.length > 0) {
    throw new Error(
      `Unexpected beforeFiles rewrites (${beforeFiles.length}); review beforeFiles against OpenNext assetResolver and worker.mjs internal-asset guards.`,
    );
  }

  const prerenderedRoutes = Object.keys(routes).sort((a, b) => a.localeCompare(b));
  return {
    prerenderedCount: prerenderedRoutes.length,
    docRouteCount: docRoutes.length,
    prerenderedRoutes,
    docRoutes,
  };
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

  const restore = () => {
    let firstError = null;
    for (const { filePath, original } of backups) {
      try {
        writeFileSync(filePath, original);
      } catch (err) {
        if (!firstError) firstError = err;
      }
    }
    if (firstError) throw firstError;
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
    try {
      restore();
    } catch {
      // Preserve the original stubbing error after restoring every possible file.
    }
    throw err;
  }

  return restore;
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

function denormalizePagePath(page) {
  if (page === '/index') return '/';
  if (page.startsWith('/index/')) return page.slice('/index'.length);
  return page;
}

function cachedRouteFromPath(buildCacheDir, filePath) {
  const rel = path.relative(buildCacheDir, filePath).replaceAll('\\', '/');
  const scoped = SCOPED_CACHE_KEY_RE.exec(rel);
  if (scoped) return denormalizePagePath(scoped[1]);
  if (rel.endsWith('.cache')) return denormalizePagePath('/' + rel.slice(0, -'.cache'.length));
  return null;
}

function assertOutputs(rootDir, { prerenderedRoutes, docRoutes }) {
  const chunksDir = path.join(
    rootDir,
    '.open-next',
    'server-functions',
    'default',
    '.next',
    'server',
    'chunks',
  );
  const leakedMdx = collectFiles(chunksDir).filter((f) => {
    const base = path.basename(f);
    return base.includes('_mdx_') || base.includes('lib_source_ts_');
  });
  if (leakedMdx.length > 0) {
    throw new Error(
      `Expected zero MDX/source chunks in server bundle, found ${leakedMdx.length} (e.g. ${path.basename(leakedMdx[0])}).`,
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
  if (typeof meta.hash !== 'string' || !HEX64_RE.test(meta.hash)) {
    throw new Error('.open-next/docs-index-meta.json must contain a 64-hex SHA-256 hash.');
  }

  const writtenPages = JSON.parse(
    readFileSync(
      path.join(rootDir, '.open-next', 'assets', 'cdn-cgi', 'docs-pages.json'),
      'utf8',
    ),
  );
  const writtenSet = new Set(writtenPages);
  const docSet = new Set(docRoutes);
  const missingFromPages = docRoutes.filter((r) => !writtenSet.has(r));
  const extraInPages = writtenPages.filter((r) => !docSet.has(r));
  if (missingFromPages.length > 0 || extraInPages.length > 0) {
    throw new Error(
      `docs-pages.json diverged from prerender-manifest.json (missing: ${missingFromPages.slice(0, 3).join(', ') || 'none'}; extra: ${extraInPages.slice(0, 3).join(', ') || 'none'}).`,
    );
  }

  const buildIdPath = path.join(rootDir, '.next', 'BUILD_ID');
  if (!existsSync(buildIdPath)) {
    throw new Error('Missing .next/BUILD_ID.');
  }
  const buildId = readFileSync(buildIdPath, 'utf8').trim();
  const cacheDir = path.join(
    rootDir,
    '.open-next',
    'assets',
    'cdn-cgi',
    '_next_cache',
  );
  const buildCacheDir = path.join(cacheDir, buildId);
  const cacheFiles = collectFiles(buildCacheDir).filter((f) => f.endsWith('.cache'));
  if (cacheFiles.length === 0) {
    throw new Error('Static assets incremental cache is empty after populateCache.');
  }
  const cachedRoutes = new Set();
  for (const filePath of cacheFiles) {
    if (statSync(filePath).size === 0) {
      throw new Error(`Empty cache asset: ${path.relative(rootDir, filePath)}`);
    }
    const route = cachedRouteFromPath(buildCacheDir, filePath);
    if (route !== null) cachedRoutes.add(route);
  }
  const missingCache = prerenderedRoutes.filter((r) => !cachedRoutes.has(r));
  if (missingCache.length > 0) {
    throw new Error(
      `Missing static cache assets for ${missingCache.length} prerendered route(s) (e.g. ${missingCache.slice(0, 5).join(', ')}).`,
    );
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
  const { docRouteCount, prerenderedCount, prerenderedRoutes, docRoutes } =
    assertPrerenderManifest(rootDir);

  const restore = stubStaticRoutes(rootDir);
  try {
    runNode(openNextBin, ['build', '--skipNextBuild'], rootDir);
  } finally {
    restore();
  }

  // `staticAssetsIncrementalCache` populates by running OpenNext's CLI
  // (which loads local Wrangler config via `getPlatformProxy`, no network or
  // Cloudflare auth) to copy `.open-next/cache` into
  // `.open-next/assets/cdn-cgi/_next_cache`.
  runNode(openNextBin, ['populateCache', 'local'], rootDir);
  runNode(brainSync, ['--manifest'], rootDir);

  const { cacheFileCount } = assertOutputs(rootDir, {
    prerenderedRoutes,
    docRoutes,
  });
  console.log(
    `Worker build verified: ${prerenderedCount} prerendered routes (${docRouteCount} /docs), ${cacheFileCount} cache assets, 0 MDX chunks in server bundle.`,
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main();
}
