export const EMBEDDING_INPUT_FORMAT = 'docs-input-v2';

export type EmbedInput =
  | { kind: 'document'; title: string; body: string }
  | { kind: 'query'; purpose: 'semantic' | 'assistant'; text: string };

export type EmbedEnv = {
  GEMINI_EMBEDDING_MODEL?: string;
  GEMINI_API_KEY?: string;
};

export class GeminiError extends Error {
  readonly httpStatus: number;
  readonly providerStatus?: string;

  constructor(httpStatus: number, providerStatus?: string) {
    super(
      providerStatus
        ? `Gemini request failed (${httpStatus} ${providerStatus}).`
        : `Gemini request failed (${httpStatus}).`,
    );
    this.name = 'GeminiError';
    this.httpStatus = httpStatus;
    this.providerStatus = providerStatus;
  }
}

async function readProviderStatus(response: Response): Promise<string | undefined> {
  try {
    const payload = (await response.json()) as {
      error?: { status?: unknown };
    };
    const status = payload?.error?.status;
    if (typeof status === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(status))
      return status;
  } catch {
    // Non-JSON error body; keep HTTP status only.
  }
  return undefined;
}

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
      redirect: 'error',
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
      cache: 'no-store',
    },
  );
  if (!result.ok) {
    throw new GeminiError(result.status, await readProviderStatus(result));
  }
  return result.json();
}

export function formatEmbedRequest(model: string, input: EmbedInput) {
  if (model === 'gemini-embedding-001') {
    const text =
      input.kind === 'document'
        ? `${input.title}\n${input.body}`
        : input.text;
    return {
      model: 'models/' + model,
      content: { parts: [{ text }] },
      outputDimensionality: 768,
      taskType:
        input.kind === 'document' ? 'RETRIEVAL_DOCUMENT' : 'RETRIEVAL_QUERY',
    };
  }
  const text =
    input.kind === 'document'
      ? `title: ${input.title} | text: ${input.body}`
      : input.purpose === 'assistant'
        ? `task: question answering | query: ${input.text}`
        : `task: search result | query: ${input.text}`;
  return {
    model: 'models/' + model,
    content: { parts: [{ text }] },
    outputDimensionality: 768,
  };
}

export async function embed(
  input: EmbedInput,
  env: EmbedEnv = process.env as EmbedEnv,
) {
  const model = env.GEMINI_EMBEDDING_MODEL;
  if (!model || !/^[a-zA-Z0-9._-]+$/.test(model))
    throw new Error('AI is unavailable.');
  const result = await gemini(
    model,
    'embedContent',
    formatEmbedRequest(model, input),
    env.GEMINI_API_KEY,
  );
  const vector =
    result?.embedding?.values ??
    (Array.isArray(result?.embeddings)
      ? result.embeddings[0]?.values
      : undefined);
  if (
    !Array.isArray(vector) ||
    vector.length !== 768 ||
    !vector.every((n) => typeof n === 'number' && Number.isFinite(n)) ||
    !vector.some((n) => n !== 0)
  )
    throw new Error('Invalid embedding.');
  return vector as number[];
}
