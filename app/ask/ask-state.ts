import type { Turn } from '../../lib/brain-answer.ts';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export type AskPageSession =
  | { userId: string; tenantId: string; email: string }
  | { userId: string; email: string; staffOnly: true };

export type AskPageState =
  | { kind: 'unavailable' }
  | { kind: 'staff_only' }
  | { kind: 'signed_out'; query: string; conversationId: string }
  | {
      kind: 'signed_in';
      query: string;
      conversationId: string;
      history: Turn[];
    };

export type AskPageDeps = {
  getSupportSession: () => Promise<AskPageSession | null>;
  loadConversation: (
    cid: string,
    tenantId: string,
    userId: string,
  ) => Promise<Turn[] | null>;
};

export async function resolveAskPageState(
  params: { q?: string; conversation?: string },
  deps: AskPageDeps,
): Promise<AskPageState> {
  const query = typeof params.q === 'string' ? params.q.slice(0, 256) : '';
  const requestedCid =
    typeof params.conversation === 'string' && uuid.test(params.conversation)
      ? params.conversation
      : '';

  let session: AskPageSession | null;
  try {
    session = await deps.getSupportSession();
  } catch {
    return { kind: 'unavailable' };
  }

  if (!session) {
    return { kind: 'signed_out', query, conversationId: requestedCid };
  }

  if ('staffOnly' in session) {
    return { kind: 'staff_only' };
  }

  if (requestedCid) {
    try {
      const loaded = await deps.loadConversation(
        requestedCid,
        session.tenantId,
        session.userId,
      );
      if (Array.isArray(loaded)) {
        return {
          kind: 'signed_in',
          query,
          conversationId: requestedCid,
          history: loaded,
        };
      }
    } catch {
      // Treat inaccessible or transiently unreadable conversations as empty and reveal nothing.
    }
  }

  return {
    kind: 'signed_in',
    query,
    conversationId: '',
    history: [],
  };
}
