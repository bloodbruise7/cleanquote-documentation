import { mkdir, copyFile } from 'node:fs/promises';
const target = new URL('./.assets/__docs-sso/', import.meta.url);
await mkdir(target, { recursive: true });
await copyFile(
  new URL(
    '../node_modules/@supabase/supabase-js/dist/umd/supabase.js',
    import.meta.url,
  ),
  new URL('sdk.js', target),
);
await copyFile(
  new URL('./consent.js', import.meta.url),
  new URL('consent.js', target),
);
