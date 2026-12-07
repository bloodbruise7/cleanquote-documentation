import assert from 'node:assert/strict';
import test from 'node:test';
import { manifestFor } from './brain-sync.mjs';
import { drainIndex } from '../lib/brain-index-worker.mjs';

const env = {
  GEMINI_API_KEY: 'fixture',
  DOCS_SUPABASE_SERVICE_ROLE_KEY: 'fixture',
  GEMINI_EMBEDDING_MODEL: 'fixture',
};
const row = { url: '/docs/a#one', title: 'Example', body: 'Wait for the job.' };
const manifest = manifestFor([
  row,
  { ...row, body: 'Read your confirmation.' },
]);

test('manifest includes canonical URLs and ordered text, vectors remain reusable after a move', () => {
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
test('deployed Worker sends manifest on demand, checkpoints successful items on partial provider failure', async () => {
  const calls = [];
  const deps = {
    async rpc(_env, name, body) {
      calls.push({ name, body });
      if (name === 'docs_save_index_batch') return 'pending';
      if (!body.p_manifest) return { status: 'need_manifest' };
      return {
        status: 'work',
        lease: 'fixture',
        keys: manifest.chunks.map((c) => c.key),
      };
    },
    async embed(text, document, suppliedEnv) {
      assert.equal(suppliedEnv, env);
      assert.equal(document, true);
      if (text.includes('confirmation')) throw new Error('provider rate limit');
      return [0.1];
    },
  };
  await assert.rejects(drainIndex(env, manifest, 123, deps), /Saved progress/);
  assert.equal(calls[0].body.p_manifest, null);
  assert.deepEqual(calls[1].body.p_manifest, manifest.chunks);
  assert.deepEqual(calls[2].body.p_vectors, [
    { key: manifest.chunks[0].key, embedding: [0.1] },
  ]);
});
test('unconfigured or already indexed deployment makes no model calls', async () => {
  let count = 0;
  const deps = {
    rpc: async () => {
      count++;
      return { status: 'current' };
    },
    embed: () => assert.fail('embedding requested'),
  };
  assert.equal(await drainIndex({}, manifest, 123, deps), 'unconfigured');
  assert.equal(count, 0);
  assert.equal(await drainIndex(env, manifest, 123, deps), 'current');
  assert.equal(count, 1);
});
