import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import {
  EMBEDDING_INPUT_FORMAT,
  GeminiError,
  embed,
  gemini,
} from '../lib/brain-gemini.ts';

const unitVector = Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));

function withStubbedFetch(handler, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = original;
    });
}

test('gemini-embedding-2 formats document, semantic query, and assistant query with task prefixes and no taskType', async () => {
  const seen = [];
  const env = {
    GEMINI_API_KEY: 'secret-api-key-example',
    GEMINI_EMBEDDING_MODEL: 'gemini-embedding-2',
  };

  await withStubbedFetch(
    async (url, init) => {
      seen.push({ url: String(url), init, body: JSON.parse(init.body) });
      return Response.json({ embedding: { values: unitVector } });
    },
    async () => {
      await embed(
        {
          kind: 'document',
          title: 'Invoices — Late fees',
          body: 'Late fees apply after 14 days.',
        },
        env,
      );
      await embed(
        { kind: 'query', purpose: 'semantic', text: 'stripe payouts' },
        env,
      );
      await embed(
        {
          kind: 'query',
          purpose: 'assistant',
          text: 'How do I resend an invoice?',
        },
        env,
      );
    },
  );

  assert.equal(EMBEDDING_INPUT_FORMAT, 'docs-input-v2');
  assert.equal(seen.length, 3);
  const expectedTexts = [
    'title: Invoices — Late fees | text: Late fees apply after 14 days.',
    'task: search result | query: stripe payouts',
    'task: question answering | query: How do I resend an invoice?',
  ];
  for (const [i, call] of seen.entries()) {
    assert.equal(
      call.url,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:embedContent',
    );
    assert.equal(call.init.headers['x-goog-api-key'], env.GEMINI_API_KEY);
    assert.equal(call.url.includes(env.GEMINI_API_KEY), false);
    assert.equal(call.init.body.includes(env.GEMINI_API_KEY), false);
    assert.equal(call.init.redirect, 'error');
    assert.equal(call.body.model, 'models/gemini-embedding-2');
    assert.equal(call.body.outputDimensionality, 768);
    assert.equal('taskType' in call.body, false);
    assert.equal(call.body.content.parts[0].text, expectedTexts[i]);
  }
});

test('gemini-embedding-001 still sends taskType for documents and queries', async () => {
  const seen = [];
  const env = {
    GEMINI_API_KEY: 'secret-001-key',
    GEMINI_EMBEDDING_MODEL: 'gemini-embedding-001',
  };

  await withStubbedFetch(
    async (_url, init) => {
      seen.push(JSON.parse(init.body));
      return Response.json({ embedding: { values: unitVector } });
    },
    async () => {
      await embed({ kind: 'document', title: 'Setup', body: 'Step one.' }, env);
      await embed(
        { kind: 'query', purpose: 'semantic', text: 'setup steps' },
        env,
      );
    },
  );

  assert.equal(seen[0].taskType, 'RETRIEVAL_DOCUMENT');
  assert.equal(seen[0].outputDimensionality, 768);
  assert.equal(seen[1].taskType, 'RETRIEVAL_QUERY');
  assert.equal(seen[1].outputDimensionality, 768);
});

test('embed parser accepts both embedding.values and embeddings[0].values and rejects invalid vectors', async () => {
  const env = {
    GEMINI_API_KEY: 'secret-key',
    GEMINI_EMBEDDING_MODEL: 'gemini-embedding-2',
  };
  const payloads = [
    { embedding: { values: unitVector } },
    { embeddings: [{ values: unitVector }] },
    { embedding: { values: unitVector.slice(0, 767) } },
    { embedding: { values: [Number.NaN, ...unitVector.slice(1)] } },
    { embedding: { values: Array(768).fill(0) } },
  ];
  let idx = 0;

  await withStubbedFetch(
    async () => {
      const payload = payloads[idx++];
      return new Response(
        JSON.stringify(payload, (_k, v) => (Number.isNaN(v) ? '__NAN__' : v)),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    },
    async () => {
      const first = await embed(
        { kind: 'query', purpose: 'semantic', text: 'one' },
        env,
      );
      assert.equal(first.length, 768);
      const second = await embed(
        { kind: 'query', purpose: 'semantic', text: 'two' },
        env,
      );
      assert.equal(second.length, 768);
      await assert.rejects(
        embed({ kind: 'query', purpose: 'semantic', text: 'short' }, env),
        /Invalid embedding/,
      );
      await assert.rejects(
        embed({ kind: 'query', purpose: 'semantic', text: 'nan' }, env),
        /Invalid embedding/,
      );
      await assert.rejects(
        embed({ kind: 'query', purpose: 'semantic', text: 'zeros' }, env),
        /Invalid embedding/,
      );
    },
  );

  // Also test genuine NaN returned directly from response.json().
  await withStubbedFetch(
    async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        embedding: { values: [Number.NaN, ...unitVector.slice(1)] },
      }),
    }),
    async () => {
      await assert.rejects(
        embed({ kind: 'query', purpose: 'semantic', text: 'real-nan' }, env),
        /Invalid embedding/,
      );
    },
  );
});

test('gemini errors include HTTP status and provider error.status without leaking request body or key', async () => {
  const secretKey = 'super-secret-gemini-key-xyz';
  const sensitivePrompt = 'PRIVATE_DOC_BODY_SHOULD_NOT_LEAK';

  await withStubbedFetch(
    async () =>
      Response.json(
        {
          error: {
            code: 429,
            message: `Quota exceeded for ${sensitivePrompt}`,
            status: 'RESOURCE_EXHAUSTED',
          },
        },
        { status: 429 },
      ),
    async () => {
      await assert.rejects(
        gemini(
          'gemini-embedding-2',
          'embedContent',
          { content: { parts: [{ text: sensitivePrompt }] } },
          secretKey,
        ),
        (err) => {
          assert.ok(err instanceof GeminiError);
          assert.equal(err.httpStatus, 429);
          assert.equal(err.providerStatus, 'RESOURCE_EXHAUSTED');
          assert.match(err.message, /429/);
          assert.match(err.message, /RESOURCE_EXHAUSTED/);
          assert.equal(err.message.includes(secretKey), false);
          assert.equal(err.message.includes(sensitivePrompt), false);
          return true;
        },
      );
    },
  );

  await withStubbedFetch(
    async () => new Response('<html>503</html>', { status: 503 }),
    async () => {
      await assert.rejects(
        gemini('gemini-embedding-2', 'embedContent', { text: sensitivePrompt }, secretKey),
        (err) => {
          assert.ok(err instanceof GeminiError);
          assert.equal(err.httpStatus, 503);
          assert.equal(err.providerStatus, undefined);
          assert.match(err.message, /503/);
          assert.equal(err.message.includes(secretKey), false);
          assert.equal(err.message.includes(sensitivePrompt), false);
          return true;
        },
      );
    },
  );
});

test('matches() passes semantic and assistant query purposes to embed and input_format to docs_match_deployed', async () => {
  const lib = new URL('../lib/', import.meta.url);
  const manifestHash = 'a'.repeat(64);
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'server-only')
        return {
          url: 'data:text/javascript,export default {}',
          shortCircuit: true,
        };
      if (specifier === 'next/headers')
        return {
          url:
            'data:text/javascript,export async function headers(){return new Headers({"x-docs-manifest":"' +
            manifestHash +
            '"});}',
          shortCircuit: true,
        };
      if (
        specifier.startsWith('./') &&
        context.parentURL?.startsWith(lib.href)
      )
        return {
          // lib modules import siblings both as './x' and './x.ts'.
          url: new URL(
            specifier.endsWith('.ts') ? specifier : specifier + '.ts',
            lib,
          ).href,
          shortCircuit: true,
        };
      return next(specifier, context);
    },
  });

  const envPatch = {
    DOCS_SUPABASE_URL: 'https://dipqlymqsddvswjvmypk.supabase.co',
    DOCS_SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-key',
    GEMINI_API_KEY: 'fixture-gemini-key',
    GEMINI_EMBEDDING_MODEL: 'gemini-embedding-2',
  };
  const previous = Object.fromEntries(
    Object.keys(envPatch).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, envPatch);

  const embedTexts = [];
  const matchPayloads = [];
  try {
    const { matches } = await import('../lib/brain.ts');
    await withStubbedFetch(
      async (url, init) => {
        const parsed = new URL(String(url));
        const body = JSON.parse(init.body);
        if (parsed.hostname === 'generativelanguage.googleapis.com') {
          embedTexts.push(body.content.parts[0].text);
          return Response.json({ embedding: { values: unitVector } });
        }
        if (parsed.pathname.endsWith('/rpc/docs_take_budget')) {
          return Response.json(true);
        }
        if (parsed.pathname.endsWith('/rpc/docs_match_deployed')) {
          matchPayloads.push(body);
          return Response.json([
            {
              title: 'Guide — Billing',
              url: '/docs/billing#late-fees',
              body: 'Late fees apply after 14 days.',
              score: 0.82,
            },
          ]);
        }
        throw new Error('Unexpected fetch ' + url);
      },
      async () => {
        const semantic = await matches('late fees', 'semantic');
        const assistant = await matches('When do late fees apply?', 'assistant');
        assert.equal(semantic.length, 1);
        assert.equal(assistant.length, 1);
      },
    );
  } finally {
    for (const [k, v] of Object.entries(previous)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    hooks.deregister();
  }

  assert.deepEqual(embedTexts, [
    'task: search result | query: late fees',
    'task: question answering | query: When do late fees apply?',
  ]);
  assert.equal(matchPayloads.length, 2);
  for (const payload of matchPayloads) {
    assert.equal(payload.content_hash, manifestHash);
    assert.equal(payload.model_name, 'gemini-embedding-2');
    assert.equal(payload.input_format, EMBEDDING_INPUT_FORMAT);
    assert.equal(payload.query_vector.length, 768);
  }
});
