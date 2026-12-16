import { EMBEDDING_INPUT_FORMAT, embed } from './brain-gemini.ts';

export const DOCS_INDEX_ASSET_URL = 'http://assets.local/cdn-cgi/docs-index.json';
const ASSETS_FETCH_TIMEOUT_MS = 10_000;

const origin = 'https://dipqlymqsddvswjvmypk.supabase.co';
const hex64 = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();
const maxBatch = 6;
const defaultMaxBatches = 10;
const defaultMaxDurationMs = 55_000;
const requiredEnvVars = [
  'GEMINI_API_KEY',
  'GEMINI_EMBEDDING_MODEL',
  'DOCS_SUPABASE_SERVICE_ROLE_KEY',
];
const manifestUnavailableMessage =
  'Documentation index manifest is temporarily unavailable.';

function safeError(message, extra = {}) {
  const err = new Error(message);
  err.safeMessage = true;
  Object.assign(err, extra);
  return err;
}

function safeModelName(env) {
  const value = env?.GEMINI_EMBEDDING_MODEL;
  return typeof value === 'string' && /^[a-zA-Z0-9._-]{1,100}$/.test(value)
    ? value
    : null;
}

function safeErrorFields(err) {
  const out = {};
  if (typeof err?.httpStatus === 'number') out.httpStatus = err.httpStatus;
  if (
    typeof err?.providerStatus === 'string' &&
    /^[A-Za-z0-9_.-]{1,64}$/.test(err.providerStatus)
  )
    out.providerStatus = err.providerStatus;
  if (typeof err?.name === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(err.name))
    out.errorName = err.name;
  if (typeof err?.code === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(err.code))
    out.errorCode = err.code;
  if (err?.name === 'GeminiError' || err?.safeMessage === true)
    out.error = String(err.message).slice(0, 200);
  return out;
}

async function rpc(env, name, body) {
  if (env.DOCS_SUPABASE_URL?.replace(/\/$/, '') !== origin)
    throw safeError('Dedicated documentation storage is required.');
  const key = env.DOCS_SUPABASE_SERVICE_ROLE_KEY;
  const result = await fetch(origin + '/rest/v1/rpc/' + name, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: {
      apikey: key,
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!result.ok)
    throw safeError(
      'Documentation index storage returned ' + result.status + '.',
      { httpStatus: result.status },
    );
  return result.json();
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

/**
 * Loads the full chunk manifest from the Worker's ASSETS binding and verifies
 * its SHA-256 hash matches the bundled metadata hash. Fails closed if missing,
 * malformed, or mismatched.
 */
export async function loadManifestFromAssets(env, expectedHash) {
  if (typeof expectedHash !== 'string' || !hex64.test(expectedHash))
    throw safeError(manifestUnavailableMessage);
  const assets = env?.ASSETS;
  if (!assets || typeof assets.fetch !== 'function')
    throw safeError(manifestUnavailableMessage);
  let response;
  try {
    response = await assets.fetch(DOCS_INDEX_ASSET_URL, {
      redirect: 'error',
      signal: AbortSignal.timeout(ASSETS_FETCH_TIMEOUT_MS),
    });
  } catch {
    throw safeError(manifestUnavailableMessage);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw safeError(manifestUnavailableMessage, {
      httpStatus: response.status,
    });
  }
  let loaded;
  try {
    loaded = await response.json();
  } catch {
    throw safeError(manifestUnavailableMessage);
  }
  if (
    !loaded ||
    typeof loaded !== 'object' ||
    loaded.hash !== expectedHash ||
    !Array.isArray(loaded.chunks)
  )
    throw safeError(manifestUnavailableMessage);
  const computed = await sha256Hex(
    JSON.stringify(['docs-manifest-v1', loaded.chunks]),
  );
  if (computed !== expectedHash) throw safeError(manifestUnavailableMessage);
  return loaded;
}

// Called by Cloudflare's scheduled handler. No public endpoint accepts a manifest.
export async function drainIndex(env, manifest, scheduledTime, deps = {}) {
  const manifestPrefix =
    typeof manifest?.hash === 'string' ? manifest.hash.slice(0, 12) : null;
  const missing = requiredEnvVars.filter((name) => !env?.[name]);
  if (missing.length) {
    return {
      event: 'docs-index',
      status: 'unconfigured',
      manifest: manifestPrefix,
      model: null,
      batches: 0,
      embedded: 0,
      missing,
    };
  }
  if (!Number.isSafeInteger(scheduledTime) || scheduledTime <= 0)
    throw safeError('Invalid scheduled event.');

  const {
    rpc: runRpc = rpc,
    embed: runEmbed = embed,
    loadManifest = () => loadManifestFromAssets(env, manifest?.hash),
    now = Date.now,
    maxBatches = defaultMaxBatches,
    maxDurationMs = defaultMaxDurationMs,
  } = deps;

  const model = safeModelName(env);
  const startedAt = now();
  let loadedChunks = Array.isArray(manifest?.chunks) ? manifest.chunks : null;
  let lookup = loadedChunks ? new Map(loadedChunks.map((c) => [c.key, c])) : null;
  const ensureChunks = async () => {
    if (loadedChunks && lookup) return { chunks: loadedChunks, lookup };
    const loaded = await loadManifest(env, manifest?.hash);
    if (!loaded || !Array.isArray(loaded.chunks))
      throw safeError(manifestUnavailableMessage);
    loadedChunks = loaded.chunks;
    lookup = new Map(loadedChunks.map((c) => [c.key, c]));
    return { chunks: loadedChunks, lookup };
  };
  const target = {
    p_tick: scheduledTime,
    p_hash: manifest.hash,
    p_model: env.GEMINI_EMBEDDING_MODEL,
    p_format: manifest.format ?? EMBEDDING_INPUT_FORMAT,
  };
  const next = (chunks) =>
    runRpc(env, 'docs_next_index_batch', { ...target, p_manifest: chunks });

  let batches = 0;
  let embedded = 0;
  let status = 'pending';

  while (batches < maxBatches) {
    if (batches > 0 && now() - startedAt >= maxDurationMs) break;

    let job = await next(null);
    if (job.status === 'need_manifest') {
      const loaded = await ensureChunks();
      job = await next(loaded.chunks);
    }
    if (job.status !== 'work') {
      status = job.status;
      break;
    }
    if (!Array.isArray(job.keys) || job.keys.length > maxBatch)
      throw safeError('Invalid batch size.');

    const { lookup: activeLookup } = await ensureChunks();
    const vectors = [];
    let failure = null;
    // Two simultaneous embeddings cap resource use and still allow progress after a transient error.
    for (let i = 0; i < job.keys.length; i += 2) {
      const results = await Promise.allSettled(
        job.keys.slice(i, i + 2).map(async (key) => {
          const row = activeLookup.get(key);
          if (!row) throw safeError('Unknown chunk in index job.');
          return {
            key,
            embedding: await runEmbed(
              { kind: 'document', title: row.title, body: row.body },
              env,
            ),
          };
        }),
      );
      for (const result of results) {
        if (result.status === 'fulfilled') vectors.push(result.value);
        else if (!failure) failure = result.reason;
      }
      if (failure) break;
    }

    status = await runRpc(env, 'docs_save_index_batch', {
      p_lease: job.lease,
      p_vectors: vectors,
    });
    batches++;
    embedded += vectors.length;

    if (failure && status !== 'superseded') {
      const err = new Error(
        'Documentation embedding unavailable. Saved progress will resume on the next scheduled event.',
        { cause: failure },
      );
      err.indexSummary = {
        event: 'docs-index',
        status: 'error',
        manifest: manifestPrefix,
        model,
        batches,
        embedded,
        ...safeErrorFields(failure),
      };
      throw err;
    }

    if (status !== 'pending') break;
  }

  return {
    event: 'docs-index',
    status,
    manifest: manifestPrefix,
    model,
    batches,
    embedded,
  };
}

export async function runScheduledIndex(
  env,
  manifest,
  scheduledTime,
  deps = {},
  log = (entry) => console.log(JSON.stringify(entry)),
) {
  try {
    const result = await drainIndex(env, manifest, scheduledTime, deps);
    log(result);
    return result;
  } catch (err) {
    const entry = err?.indexSummary ?? {
      event: 'docs-index',
      status: 'error',
      manifest:
        typeof manifest?.hash === 'string' ? manifest.hash.slice(0, 12) : null,
      model: safeModelName(env),
      batches: 0,
      embedded: 0,
      ...safeErrorFields(err),
    };
    log(entry);
    return entry;
  }
}
