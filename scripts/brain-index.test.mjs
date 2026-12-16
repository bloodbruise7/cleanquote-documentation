import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { manifestFor } from './brain-sync.mjs';
import { EMBEDDING_INPUT_FORMAT, GeminiError } from '../lib/brain-gemini.ts';
import {
  DOCS_INDEX_ASSET_URL,
  drainIndex,
  loadManifestFromAssets,
  runScheduledIndex,
} from '../lib/brain-index-worker.mjs';

const env = {
  GEMINI_API_KEY: 'fixture-gemini-secret',
  DOCS_SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-secret',
  GEMINI_EMBEDDING_MODEL: 'gemini-embedding-2',
};
const row = { url: '/docs/a#one', title: 'Example', body: 'Wait for the job.' };
const manifest = manifestFor([
  row,
  { ...row, body: 'Read your confirmation.' },
]);

function makeRows(count) {
  return Array.from({ length: count }, (_, i) => ({
    url: `/docs/guide#section-${i + 1}`,
    title: `Guide — Section ${i + 1}`,
    body: `Document body for section ${i + 1}.`,
  }));
}

function makeFakeStore() {
  const cache = new Set();
  let storedManifest = null;
  let published = false;
  let leaseCounter = 0;
  let activeLease = null;
  const calls = [];

  return {
    calls,
    cache,
    isPublished: () => published,
    async rpc(_env, name, body) {
      calls.push({ name, body });
      if (name === 'docs_next_index_batch') {
        assert.equal(body.p_format, EMBEDDING_INPUT_FORMAT);
        if (!storedManifest) {
          if (!body.p_manifest) return { status: 'need_manifest' };
          storedManifest = body.p_manifest;
        }
        if (published) return { status: 'current' };
        const missing = storedManifest
          .map((c) => c.key)
          .filter((k) => !cache.has(k))
          .slice(0, 6);
        activeLease = 'lease-' + ++leaseCounter;
        return { status: 'work', lease: activeLease, keys: missing };
      }
      if (name === 'docs_save_index_batch') {
        assert.equal(body.p_lease, activeLease);
        for (const item of body.p_vectors) cache.add(item.key);
        activeLease = null;
        const remaining = storedManifest.some((c) => !cache.has(c.key));
        if (remaining) return 'pending';
        published = true;
        return 'published';
      }
      throw new Error('Unexpected RPC ' + name);
    },
  };
}

test('manifest keys use docs-input-v2 prefix, stay stable across runs, and reuse vectors after an anchor move', () => {
  const expectedV2Key = createHash('sha256')
    .update(JSON.stringify(['docs-input-v2', row.title, row.body]), 'utf8')
    .digest('hex');
  const legacyV1Key = createHash('sha256')
    .update(JSON.stringify(['docs-input-v1', row.title, row.body]), 'utf8')
    .digest('hex');
  assert.equal(manifest.format, 'docs-input-v2');
  assert.equal(manifest.chunks[0].key, expectedV2Key);
  assert.notEqual(manifest.chunks[0].key, legacyV1Key);

  const moved = manifestFor([
    { ...row, url: '/docs/new#one' },
    { ...row, body: 'Read your confirmation.' },
  ]);
  assert.notEqual(manifest.hash, moved.hash);
  assert.equal(manifest.chunks[0].key, moved.chunks[0].key);
  assert.notEqual(manifest.chunks[0].key, manifest.chunks[1].key);
  assert.equal(
    manifest.hash,
    manifestFor([row, { ...row, body: 'Read your confirmation.' }]).hash,
  );
});

test('23-chunk manifest publishes in a single scheduled tick', async () => {
  const bigManifest = manifestFor(makeRows(23));
  const store = makeFakeStore();
  const embedInputs = [];
  const result = await drainIndex(env, bigManifest, 123, {
    rpc: store.rpc,
    async embed(input, suppliedEnv) {
      assert.equal(suppliedEnv, env);
      assert.equal(input.kind, 'document');
      assert.equal(typeof input.title, 'string');
      assert.equal(typeof input.body, 'string');
      embedInputs.push(input);
      return [0.1];
    },
  });

  assert.deepEqual(result, {
    event: 'docs-index',
    status: 'published',
    manifest: bigManifest.hash.slice(0, 12),
    model: env.GEMINI_EMBEDDING_MODEL,
    batches: 4,
    embedded: 23,
  });
  assert.equal(store.isPublished(), true);
  assert.equal(embedInputs.length, 23);
  assert.equal(embedInputs[0].title, 'Guide — Section 1');
  assert.equal(embedInputs[0].body, 'Document body for section 1.');
});

test('partial provider failure saves successful vectors and stops the loop immediately', async () => {
  const calls = [];
  let nextBatchCalls = 0;
  const deps = {
    async rpc(_env, name, body) {
      calls.push({ name, body });
      if (name === 'docs_save_index_batch') return 'pending';
      nextBatchCalls++;
      if (!body.p_manifest) return { status: 'need_manifest' };
      return {
        status: 'work',
        lease: 'fixture',
        keys: manifest.chunks.map((c) => c.key),
      };
    },
    async embed(input, suppliedEnv) {
      assert.equal(suppliedEnv, env);
      assert.equal(input.kind, 'document');
      if (input.body.includes('confirmation'))
        throw new GeminiError(429, 'RESOURCE_EXHAUSTED');
      return [0.1];
    },
  };

  await assert.rejects(drainIndex(env, manifest, 123, deps), (err) => {
    assert.match(err.message, /Saved progress/);
    assert.equal(err.indexSummary.status, 'error');
    assert.equal(err.indexSummary.httpStatus, 429);
    assert.equal(err.indexSummary.providerStatus, 'RESOURCE_EXHAUSTED');
    assert.equal(err.indexSummary.batches, 1);
    assert.equal(err.indexSummary.embedded, 1);
    return true;
  });
  // Only need_manifest + first work lease; loop must not lease a second batch after failure.
  assert.equal(nextBatchCalls, 2);
  assert.equal(calls[0].body.p_manifest, null);
  assert.deepEqual(calls[1].body.p_manifest, manifest.chunks);
  assert.deepEqual(calls[2].body.p_vectors, [
    { key: manifest.chunks[0].key, embedding: [0.1] },
  ]);
});

test('batch cap and duration cap stop draining cleanly for resume on the next tick', async () => {
  const hugeManifest = manifestFor(makeRows(25));
  const store = makeFakeStore();
  const capped = await drainIndex(env, hugeManifest, 123, {
    rpc: store.rpc,
    embed: async () => [0.2],
    maxBatches: 2,
  });
  assert.deepEqual(capped, {
    event: 'docs-index',
    status: 'pending',
    manifest: hugeManifest.hash.slice(0, 12),
    model: env.GEMINI_EMBEDDING_MODEL,
    batches: 2,
    embedded: 12,
  });
  assert.equal(store.isPublished(), false);

  // Time cap stops after batch 1 when clock advances past maxDurationMs.
  let clock = 1_000;
  const timed = await drainIndex(env, hugeManifest, 124, {
    rpc: store.rpc,
    embed: async () => {
      clock += 20_000;
      return [0.2];
    },
    now: () => clock,
    maxDurationMs: 50_000,
  });
  assert.equal(timed.status, 'pending');
  assert.equal(timed.batches, 1);
  assert.equal(timed.embedded, 6);
});

test('unconfigured env missing GEMINI_API_KEY lists missing variable names and contains no env values', async () => {
  const partialEnv = {
    DOCS_SUPABASE_URL: 'https://dipqlymqsddvswjvmypk.supabase.co',
    DOCS_SUPABASE_SERVICE_ROLE_KEY: 'super-secret-role-key-987',
    GEMINI_EMBEDDING_MODEL: 'custom-model-token-123',
  };
  let rpcCount = 0;
  const deps = {
    rpc: async () => {
      rpcCount++;
      return { status: 'current' };
    },
    embed: () => assert.fail('embedding requested'),
  };

  const result = await drainIndex(partialEnv, manifest, 123, deps);
  assert.equal(result.status, 'unconfigured');
  assert.equal(result.manifest, manifest.hash.slice(0, 12));
  assert.deepEqual(result.missing, ['GEMINI_API_KEY']);
  assert.equal(rpcCount, 0);

  const serialized = JSON.stringify(result);
  for (const value of Object.values(partialEnv)) {
    assert.equal(serialized.includes(value), false);
  }
});

test('already indexed deployment makes no model calls and reports current', async () => {
  let count = 0;
  const deps = {
    rpc: async () => {
      count++;
      return { status: 'current' };
    },
    embed: () => assert.fail('embedding requested'),
  };
  const result = await drainIndex(env, manifest, 123, deps);
  assert.deepEqual(result, {
    event: 'docs-index',
    status: 'current',
    manifest: manifest.hash.slice(0, 12),
    model: env.GEMINI_EMBEDDING_MODEL,
    batches: 0,
    embedded: 0,
  });
  assert.equal(count, 1);
});

test('runScheduledIndex logs one structured line per tick for success, unconfigured, and error without leaking secrets or document text', async () => {
  const logged = [];
  const log = (entry) => logged.push(entry);

  const ok = await runScheduledIndex(
    env,
    manifest,
    123,
    {
      rpc: async () => ({ status: 'current' }),
      embed: () => assert.fail('unexpected embed'),
    },
    log,
  );
  assert.equal(ok.status, 'current');

  const unconfiguredEnv = {
    DOCS_SUPABASE_SERVICE_ROLE_KEY: 'secret-role-do-not-log',
    GEMINI_EMBEDDING_MODEL: 'model-do-not-log',
  };
  const unconfigured = await runScheduledIndex(
    unconfiguredEnv,
    manifest,
    123,
    {
      rpc: () => assert.fail('unexpected rpc'),
      embed: () => assert.fail('unexpected embed'),
    },
    log,
  );
  assert.equal(unconfigured.status, 'unconfigured');
  assert.deepEqual(unconfigured.missing, ['GEMINI_API_KEY']);

  const failed = await runScheduledIndex(
    env,
    manifest,
    123,
    {
      rpc: async (_e, name, body) => {
        if (name === 'docs_save_index_batch') return 'pending';
        if (!body.p_manifest) return { status: 'need_manifest' };
        return { status: 'work', lease: 'l1', keys: [manifest.chunks[0].key] };
      },
      embed: async () => {
        throw new GeminiError(503, 'UNAVAILABLE');
      },
    },
    log,
  );
  assert.equal(failed.status, 'error');
  assert.equal(failed.httpStatus, 503);
  assert.equal(failed.providerStatus, 'UNAVAILABLE');

  assert.equal(logged.length, 3);
  const dump = JSON.stringify(logged);
  assert.equal(dump.includes(env.GEMINI_API_KEY), false);
  assert.equal(dump.includes(env.DOCS_SUPABASE_SERVICE_ROLE_KEY), false);
  assert.equal(dump.includes(unconfiguredEnv.DOCS_SUPABASE_SERVICE_ROLE_KEY), false);
  assert.equal(dump.includes(row.body), false);
});

test('worker.mjs scheduled() logs structured docs-index JSON inside waitUntil without secrets', async () => {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === './.open-next/worker.js')
        return {
          url: 'data:text/javascript,export default { fetch: async () => new Response("ok") }',
          shortCircuit: true,
        };
      if (specifier === './.open-next/docs-index-meta.json')
        return {
          url:
            'data:text/javascript;base64,' +
            Buffer.from('export default ' + JSON.stringify(manifest)).toString(
              'base64',
            ),
          shortCircuit: true,
        };
      return next(specifier, context);
    },
  });

  const pending = [];
  const lines = [];
  const originalLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try {
    const { default: worker } = await import('../worker.mjs');
    await worker.scheduled(
      { scheduledTime: 123 },
      { DOCS_SUPABASE_SERVICE_ROLE_KEY: 'top-secret-role-key' },
      { waitUntil: (promise) => pending.push(promise) },
    );
    await Promise.all(pending);
  } finally {
    console.log = originalLog;
    hooks.deregister();
  }

  assert.equal(pending.length, 1);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].includes('top-secret-role-key'), false);
  const entry = JSON.parse(lines[0]);
  assert.deepEqual(entry, {
    event: 'docs-index',
    status: 'unconfigured',
    manifest: manifest.hash.slice(0, 12),
    model: null,
    batches: 0,
    embedded: 0,
    missing: ['GEMINI_API_KEY', 'GEMINI_EMBEDDING_MODEL'],
  });
});

test('drainIndex loads chunks lazily from ASSETS only when needed and skips ASSETS on current ticks', async () => {
  const meta = { hash: manifest.hash, format: manifest.format, build: { commit: 'a'.repeat(40) } };
  let assetCalls = 0;
  const seenUrls = [];
  const envWithAssets = {
    ...env,
    ASSETS: {
      async fetch(url, init) {
        assetCalls++;
        seenUrls.push({ url, init });
        return Response.json(manifest);
      },
    },
  };

  // Current tick never touches ASSETS.
  const current = await drainIndex(envWithAssets, meta, 123, {
    rpc: async () => ({ status: 'current' }),
    embed: () => assert.fail('unexpected embed'),
  });
  assert.equal(current.status, 'current');
  assert.equal(assetCalls, 0);

  // Full publish loads ASSETS exactly once across need_manifest and work.
  const store = makeFakeStore();
  const published = await drainIndex(envWithAssets, meta, 124, {
    rpc: store.rpc,
    embed: async () => [0.25],
  });
  assert.equal(published.status, 'published');
  assert.equal(published.embedded, manifest.chunks.length);
  assert.equal(assetCalls, 1);
  assert.equal(seenUrls[0].url, DOCS_INDEX_ASSET_URL);
  assert.equal(seenUrls[0].init?.redirect, 'error');
  assert.ok(seenUrls[0].init?.signal instanceof AbortSignal);
});

test('loadManifestFromAssets fails closed with temporarily unavailable on missing, bad, or tampered assets', async () => {
  const tampered = {
    ...manifest,
    chunks: [{ ...manifest.chunks[0], body: 'Tampered body text.' }, manifest.chunks[1]],
  };
  const cases = [
    ['missing ASSETS binding', {}],
    ['non-OK response', { ASSETS: { fetch: async () => new Response('missing', { status: 404 }) } }],
    ['network error', { ASSETS: { fetch: async () => { throw new Error('boom'); } } }],
    ['invalid JSON', { ASSETS: { fetch: async () => new Response('{bad', { status: 200 }) } }],
    ['wrong shape', { ASSETS: { fetch: async () => Response.json({ hash: manifest.hash }) } }],
    ['mismatched hash', { ASSETS: { fetch: async () => Response.json({ ...manifest, hash: '0'.repeat(64) }) } }],
    ['tampered chunk payload', { ASSETS: { fetch: async () => Response.json(tampered) } }],
  ];
  for (const [label, badEnv] of cases) {
    await assert.rejects(
      () => loadManifestFromAssets(badEnv, manifest.hash),
      /temporarily unavailable/i,
      label,
    );
  }

  // Invalid expected hash also fails closed without fetching.
  await assert.rejects(
    () =>
      loadManifestFromAssets(
        { ASSETS: { fetch: () => assert.fail('must not fetch') } },
        'not-a-sha256',
      ),
    /temporarily unavailable/i,
  );

  // Through runScheduledIndex, a missing asset logs a structured error with temporarily unavailable.
  const meta = { hash: manifest.hash, format: manifest.format };
  const lines = [];
  const entry = await runScheduledIndex(
    { ...env, ASSETS: { fetch: async () => new Response('', { status: 404 }) } },
    meta,
    125,
    { rpc: async () => ({ status: 'need_manifest' }), embed: () => assert.fail('no embed') },
    (e) => lines.push(e),
  );
  assert.equal(entry.status, 'error');
  assert.equal(entry.httpStatus, 404);
  assert.match(entry.error, /temporarily unavailable/i);
  assert.equal(lines.length, 1);
});
