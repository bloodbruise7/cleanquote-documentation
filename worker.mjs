import app from './.open-next/worker.js';
import manifest from './.open-next/docs-index.json';
import { runScheduledIndex } from './lib/brain-index-worker.mjs';
import { decorate, gate, isStaged } from './lib/launch-gate.mjs';
import { isRetentionSlot, runScheduledRetention } from './lib/ops-retention.mjs';

export default {
  // The launch gate and security headers live in lib/launch-gate.mjs.
  async fetch(request, env, context) {
    const staged = isStaged(env);
    const admitted = await gate(request, env, manifest.hash, {
      build: manifest.build?.commit,
    });
    const response =
      admitted instanceof Response
        ? admitted
        : await app.fetch(admitted, env, context);
    return decorate(response, staged, new URL(request.url).pathname);
  },
  async scheduled(event, env, context) {
    context.waitUntil(
      runScheduledIndex(env, manifest, event.scheduledTime, undefined, (entry) =>
        console.log(JSON.stringify(entry)),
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
