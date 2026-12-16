import app from './.open-next/worker.js';
import manifestMeta from './.open-next/docs-index-meta.json';
import { runScheduledIndex } from './lib/brain-index-worker.mjs';
import { decorate, gate, isStaged } from './lib/launch-gate.mjs';
import { isRetentionSlot, runScheduledRetention } from './lib/ops-retention.mjs';
import {
  guardFetchAssets,
  isBlockedExternalRequest,
  isStaticOnlyPath,
  staticUnavailableResponse,
  stripCacheBypass,
} from './lib/worker-static.mjs';

export default {
  // The launch gate and security headers live in lib/launch-gate.mjs.
  async fetch(request, env, context) {
    const staged = isStaged(env);
    const url = new URL(request.url);
    const pathname = url.pathname;
    const admitted = await gate(request, env, manifestMeta.hash, {
      build: manifestMeta.build?.commit,
    });
    const appEnv = guardFetchAssets(env);
    let response;
    if (admitted instanceof Response) {
      response = admitted;
    } else if (isBlockedExternalRequest(url)) {
      response = new Response(admitted.method === 'HEAD' ? null : 'Not found.', {
        status: 404,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    } else if (isStaticOnlyPath(pathname)) {
      if (admitted.method !== 'GET' && admitted.method !== 'HEAD') {
        response = new Response('Method not allowed.', {
          status: 405,
          headers: {
            Allow: 'GET, HEAD',
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        });
      } else {
        try {
          const result = await app.fetch(stripCacheBypass(admitted), appEnv, context);
          if (result.status >= 500) {
            await result.body?.cancel().catch(() => {});
            response = staticUnavailableResponse(pathname, admitted.method);
          } else {
            response = result;
          }
        } catch {
          response = staticUnavailableResponse(pathname, admitted.method);
        }
      }
    } else {
      response = await app.fetch(admitted, appEnv, context);
    }
    return decorate(response, staged, pathname);
  },
  async scheduled(event, env, context) {
    context.waitUntil(
      runScheduledIndex(
        env,
        manifestMeta,
        event.scheduledTime,
        undefined,
        (entry) => console.log(JSON.stringify(entry)),
      ),
    );
    if (isRetentionSlot(event.scheduledTime))
      context.waitUntil(runScheduledRetention(env));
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
