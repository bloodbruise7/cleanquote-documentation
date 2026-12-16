import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, before, beforeEach, test } from 'node:test';

const appStubUrl =
  'data:text/javascript,' +
  encodeURIComponent(
    'export default { async fetch(req, env, ctx) { return globalThis.__workerTestAppFetch(req, env, ctx); } };',
  );

const manifestStubUrl =
  'data:text/javascript,' +
  encodeURIComponent(
    'export default { hash: "0123456789abcdef0123456789abcdef", chunks: [] };',
  );

const brainIndexStubUrl =
  'data:text/javascript,' +
  encodeURIComponent(
    'export async function runScheduledIndex(...args) { globalThis.__workerTestIndexCalls.push(args); return { status: "current" }; }',
  );

let hooks;
let worker;
let appRequests;
let appResponseFactory;

before(async () => {
  globalThis.__workerTestIndexCalls = [];
  globalThis.__workerTestAppFetch = async (req, env, ctx) => {
    appRequests.push({ req, env, ctx });
    return appResponseFactory(req);
  };

  hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === './.open-next/worker.js') {
        return { url: appStubUrl, shortCircuit: true };
      }
      if (specifier === './.open-next/docs-index-meta.json') {
        return { url: manifestStubUrl, shortCircuit: true };
      }
      if (specifier === './lib/brain-index-worker.mjs') {
        return { url: brainIndexStubUrl, shortCircuit: true };
      }
      return next(specifier, context);
    },
  });

  worker = (await import('../worker.mjs')).default;
});

after(() => {
  hooks?.deregister();
  delete globalThis.__workerTestAppFetch;
  delete globalThis.__workerTestIndexCalls;
});

beforeEach(() => {
  appRequests = [];
  globalThis.__workerTestIndexCalls = [];
  appResponseFactory = () => Response.json({ claimed: 0, needsReview: 0 }, { status: 200 });
});

function makeContext() {
  const promises = [];
  return {
    promises,
    waitUntil(promise) {
      promises.push(promise);
    },
  };
}

test('scheduled skips drain when PORTAL_LIVE is not true or secrets are missing, while still running scheduled index', async () => {
  const cases = [
    {
      label: 'PORTAL_LIVE=false',
      env: {
        PORTAL_LIVE: 'false',
        DOCS_ORIGIN: 'https://docs.example',
        CRON_SECRET: 'cron-secret',
        SENDGRID_API_KEY: 'sg-key',
      },
    },
    {
      label: 'PORTAL_LIVE omitted',
      env: {
        DOCS_ORIGIN: 'https://docs.example',
        CRON_SECRET: 'cron-secret',
        SENDGRID_API_KEY: 'sg-key',
      },
    },
    {
      label: 'missing CRON_SECRET',
      env: {
        PORTAL_LIVE: 'true',
        DOCS_ORIGIN: 'https://docs.example',
        SENDGRID_API_KEY: 'sg-key',
      },
    },
    {
      label: 'missing SENDGRID_API_KEY',
      env: {
        PORTAL_LIVE: 'true',
        DOCS_ORIGIN: 'https://docs.example',
        CRON_SECRET: 'cron-secret',
      },
    },
  ];

  for (const { label, env } of cases) {
    appRequests = [];
    globalThis.__workerTestIndexCalls = [];
    const ctx = makeContext();

    await worker.scheduled({ scheduledTime: 1765140000000 }, env, ctx);
    await Promise.all(ctx.promises);

    assert.equal(appRequests.length, 0, `Expected no drain request for ${label}`);
    assert.equal(
      globalThis.__workerTestIndexCalls.length,
      1,
      `Expected scheduled index to run for ${label}`,
    );
  }
});

test('scheduled posts once to DOCS_ORIGIN/api/tickets/drain with CRON_SECRET bearer when live and throws on non-OK response', async () => {
  const env = {
    PORTAL_LIVE: 'true',
    DOCS_ORIGIN: 'https://docs.example',
    CRON_SECRET: 'cron-live-secret',
    SENDGRID_API_KEY: 'sg-live-key',
  };

  // OK path
  const okCtx = makeContext();
  await worker.scheduled({ scheduledTime: 1765140000000 }, env, okCtx);
  await Promise.all(okCtx.promises);

  assert.equal(appRequests.length, 1);
  assert.equal(appRequests[0].req.method, 'POST');
  assert.equal(appRequests[0].req.url, 'https://docs.example/api/tickets/drain');
  assert.equal(
    appRequests[0].req.headers.get('authorization'),
    'Bearer cron-live-secret',
  );
  assert.equal(globalThis.__workerTestIndexCalls.length, 1);

  // Non-OK path throws
  appRequests = [];
  appResponseFactory = () =>
    Response.json({ claimed: 1, needsReview: 1 }, { status: 503 });
  const failCtx = makeContext();

  await assert.rejects(
    () => worker.scheduled({ scheduledTime: 1765140000000 }, env, failCtx),
    /Ticket email dispatch failed: 503/,
  );
  await Promise.all(failCtx.promises);
  assert.equal(appRequests.length, 1);
});
