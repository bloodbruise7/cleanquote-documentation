import { defineCloudflareConfig } from '@opennextjs/cloudflare';
import staticAssetsIncrementalCache from '@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache';

// Serve prerendered pages and static routes (/api/search, /sitemap.xml) from
// Workers static assets (cdn-cgi/_next_cache) populated during build:worker.
// No route in this app uses ISR revalidation.
export default defineCloudflareConfig({
  incrementalCache: staticAssetsIncrementalCache,
  enableCacheInterception: true,
});
