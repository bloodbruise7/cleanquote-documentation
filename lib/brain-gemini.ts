export async function gemini(
  model: string | undefined,
  method: string,
  body: unknown,
  key = process.env.GEMINI_API_KEY,
) {
  if (!key || !model || !/^[a-zA-Z0-9._-]+$/.test(model))
    throw new Error('AI is unavailable.');
  const result = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:${method}`,
    {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
      cache: 'no-store',
    },
  );
  if (!result.ok) throw new Error('AI is unavailable.');
  return result.json();
}
export async function embed(
  text: string,
  document = false,
  env: {
    GEMINI_EMBEDDING_MODEL?: string;
    GEMINI_API_KEY?: string;
  } = process.env as {
    GEMINI_EMBEDDING_MODEL?: string;
    GEMINI_API_KEY?: string;
  },
) {
  const model = env.GEMINI_EMBEDDING_MODEL;
  const result = await gemini(
    model,
    'embedContent',
    {
      model: 'models/' + model,
      content: { parts: [{ text }] },
      outputDimensionality: 768,
      ...(model === 'gemini-embedding-001'
        ? { taskType: document ? 'RETRIEVAL_DOCUMENT' : 'RETRIEVAL_QUERY' }
        : {}),
    },
    env.GEMINI_API_KEY,
  );
  const vector = result.embedding?.values;
  if (
    !Array.isArray(vector) ||
    vector.length !== 768 ||
    !vector.every(Number.isFinite) ||
    !vector.some((n) => n !== 0)
  )
    throw new Error('Invalid embedding.');
  return vector as number[];
}
