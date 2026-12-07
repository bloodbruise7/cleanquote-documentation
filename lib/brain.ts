import { headers } from 'next/headers';
import 'server-only';
import { docsDb } from './db';
import { EMBEDDING_INPUT_FORMAT, embed, gemini } from './brain-gemini';
import {
  SIMILARITY_CUTOFF,
  answer as runAnswer,
  type Match,
  type Turn,
} from './brain-answer';

export { SIMILARITY_CUTOFF };
export type { Match, Turn };

export async function rpc(name: string, payload: unknown) {
  const response = await docsDb('rpc/' + name, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  if (!response.ok) throw new Error('Support storage is unavailable.');
  return response.json();
}

export async function loadConversation(
  cid: string,
  tenantId: string,
  userId: string,
): Promise<Turn[] | null> {
  const params = new URLSearchParams({
    id: 'eq.' + cid,
    tenant_id: 'eq.' + tenantId,
    user_id: 'eq.' + userId,
    select: 'messages',
  });
  const result = await docsDb('docs_conversations?' + params);
  if (!result.ok) throw new Error('Support storage is unavailable.');
  const [row] = await result.json();
  return row ? (row.messages as Turn[]) : null;
}

async function rawMatches(
  query: string,
  purpose: 'assistant' | 'semantic',
): Promise<Match[]> {
  const manifestHash = (await headers()).get('x-docs-manifest');
  if (
    !manifestHash ||
    !/^[a-f0-9]{64}$/.test(manifestHash) ||
    !process.env.GEMINI_API_KEY ||
    !process.env.GEMINI_EMBEDDING_MODEL ||
    !(await rpc('docs_take_budget', { purpose_name: purpose }))
  )
    throw new Error('AI unavailable.');
  const rows: Match[] = await rpc('docs_match_deployed', {
    content_hash: manifestHash,
    model_name: process.env.GEMINI_EMBEDDING_MODEL,
    query_vector: await embed({ kind: 'query', purpose, text: query }),
    input_format: EMBEDDING_INPUT_FORMAT,
  });
  return rows.filter((row) =>
    /^\/docs(?:\/[^?#\s]*)?(?:#[^\s]+)?$/.test(row.url),
  );
}

export async function matches(
  query: string,
  purpose: 'assistant' | 'semantic' = 'semantic',
): Promise<Match[]> {
  return (await rawMatches(query, purpose)).filter(
    (row) => row.score >= SIMILARITY_CUTOFF,
  );
}

export async function answer(question: string, history: Turn[]): Promise<Turn> {
  return runAnswer(question, history, {
    matches: rawMatches,
    generate: gemini,
    chatModel: process.env.GEMINI_CHAT_MODEL,
  });
}
