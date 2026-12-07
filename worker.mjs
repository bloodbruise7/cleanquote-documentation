import app from './.open-next/worker.js';
import manifest from './.open-next/docs-index.json';
import { runScheduledIndex } from './lib/brain-index-worker.mjs';

function maintenance() {
  return new Response('CleanQuote Help Center is being prepared for launch.', {
    status: 503,
    headers: {
      'Cache-Control': 'no-store',
      'Retry-After': '3600',
      'X-Robots-Tag': 'noindex',
    },
  });
}

export default {
  async fetch(request, env, context) {
    const staged = env.PORTAL_LIVE !== 'true';
    if (
      staged &&
      (!env.DOCS_PREVIEW_SECRET ||
        request.headers.get('X-Docs-Preview') !== env.DOCS_PREVIEW_SECRET)
    )
      return maintenance();
    const forwarded = new Request(request);
    forwarded.headers.delete('X-Docs-Preview');
    forwarded.headers.set('X-Docs-Manifest', manifest.hash);
    const response = await app.fetch(forwarded, env, context);
    if (!staged) return response;
    const privateResponse = new Response(response.body, response);
    privateResponse.headers.set('Cache-Control', 'private, no-store');
    privateResponse.headers.set('X-Robots-Tag', 'noindex');
    return privateResponse;
  },
  async scheduled(event, env, context) {
    context.waitUntil(
      runScheduledIndex(env, manifest, event.scheduledTime, undefined, (entry) =>
        console.log(JSON.stringify(entry)),
      ),
    );
    if (!env.CRON_SECRET || !env.SENDGRID_API_KEY || env.PORTAL_LIVE !== 'true')
      return;
    const request = new Request(env.DOCS_ORIGIN + '/api/tickets/drain', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.CRON_SECRET },
    });
    const result = await app.fetch(request, env, context);
    if (!result.ok)
      throw new Error('Ticket email dispatch failed: ' + result.status);
  },
};
