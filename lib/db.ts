import 'server-only';

export async function docsDb(path: string, init: RequestInit = {}): Promise<Response> {
  const url = process.env.DOCS_SUPABASE_URL ?? '';
  const key = process.env.DOCS_SUPABASE_SERVICE_ROLE_KEY;
  if (url.replace(/\/$/, '') !== 'https://dipqlymqsddvswjvmypk.supabase.co' || !key) {
    throw new Error('Isolated support storage is unavailable.');
  }
  const base = new URL('/rest/v1/', url);
  const endpoint = new URL(path, base);
  if (endpoint.origin !== base.origin || !endpoint.pathname.startsWith(base.pathname)) throw new Error('Invalid storage path.');
  const headers = new Headers(init.headers);
  headers.set('apikey', key);
  headers.set('Authorization', 'Bearer ' + key);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  return fetch(endpoint, { ...init, headers, cache: 'no-store', redirect: 'error' });
}

