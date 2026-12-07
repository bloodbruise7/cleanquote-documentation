import { getIdentity, isSameOrigin } from '@/lib/auth';
import { docsDb } from '@/lib/db';
import { answer, rpc, type Turn } from '@/lib/brain';
import { handleAsk } from '@/lib/ai-handler';

async function loadConversation(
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
  if (!result.ok) throw new Error();
  const [row] = await result.json();
  return row ? (row.messages as Turn[]) : null;
}

export async function POST(request: Request) {
  return handleAsk(request, {
    isSameOrigin,
    getIdentity,
    loadConversation,
    rpc,
    answer,
  });
}
