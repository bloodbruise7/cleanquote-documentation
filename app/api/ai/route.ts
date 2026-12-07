import { getIdentity, getSupportSession, isSameOrigin } from '@/lib/auth';
import { answer, loadConversation, rpc } from '@/lib/brain';
import { handleAsk, handleAskStatus } from '@/lib/ai-handler';

export async function GET() {
  return handleAskStatus({ getSupportSession });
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
