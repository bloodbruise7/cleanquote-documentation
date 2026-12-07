import { embed } from './brain-gemini.ts';

const origin = 'https://dipqlymqsddvswjvmypk.supabase.co';
const maxBatch = 6;
async function rpc(env, name, body) {
  if (env.DOCS_SUPABASE_URL?.replace(/\/$/, '') !== origin)
    throw new Error('Dedicated documentation storage is required.');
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
    throw new Error(
      'Documentation index storage returned ' + result.status + '.',
    );
  return result.json();
}

// Called by Cloudflare's scheduled handler. No public endpoint accepts a manifest.
export async function drainIndex(
  env,
  manifest,
  scheduledTime,
  deps = { rpc, embed },
) {
  if (
    !env.GEMINI_API_KEY ||
    !env.GEMINI_EMBEDDING_MODEL ||
    !env.DOCS_SUPABASE_SERVICE_ROLE_KEY
  )
    return 'unconfigured';
  if (!Number.isSafeInteger(scheduledTime) || scheduledTime <= 0)
    throw new Error('Invalid scheduled event.');
  const target = {
    p_tick: scheduledTime,
    p_hash: manifest.hash,
    p_model: env.GEMINI_EMBEDDING_MODEL,
  };
  const next = (chunks) =>
    deps.rpc(env, 'docs_next_index_batch', { ...target, p_manifest: chunks });
  let job = await next(null);
  if (job.status === 'need_manifest') job = await next(manifest.chunks);
  if (job.status !== 'work') return job.status;
  if (!Array.isArray(job.keys) || job.keys.length > maxBatch)
    throw new Error('Invalid batch size.');
  const lookup = new Map(manifest.chunks.map((c) => [c.key, c]));
  const vectors = [];
  let failed = false;
  // Two simultaneous embeddings cap resource use and still allow progress after a transient error.
  for (let i = 0; i < job.keys.length; i += 2) {
    const results = await Promise.allSettled(
      job.keys.slice(i, i + 2).map(async (key) => {
        const row = lookup.get(key);
        if (!row) throw new Error('Unknown chunk in index job.');
        return {
          key,
          embedding: await deps.embed(row.title + '\n' + row.body, true, env),
        };
      }),
    );
    for (const result of results) {
      if (result.status === 'fulfilled') vectors.push(result.value);
      else failed = true;
    }
    if (failed) break;
  }
  const status = await deps.rpc(env, 'docs_save_index_batch', {
    p_lease: job.lease,
    p_vectors: vectors,
  });
  if (failed && status !== 'superseded')
    throw new Error(
      'Documentation embedding unavailable. Saved progress will resume on the next scheduled event.',
    );
  return status;
}
