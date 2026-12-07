import { readBoundedJson } from './brain-input.ts';
import type { Turn } from './brain-answer.ts';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const privateHeaders = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
};

const reply = (
  value: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
) =>
  Response.json(value, {
    status,
    headers: extraHeaders
      ? { ...privateHeaders, ...extraHeaders }
      : privateHeaders,
  });

export type AskIdentity = {
  userId: string;
  tenantId: string;
};

export type AskStatusSession =
  | { userId: string; tenantId: string }
  | { userId: string; staffOnly: true };

export type AskStatusDeps = {
  getSupportSession: () => Promise<AskStatusSession | null>;
};

export type AskDeps = {
  isSameOrigin: (request: Request) => boolean;
  getIdentity: () => Promise<AskIdentity | null>;
  loadConversation: (
    cid: string,
    tenantId: string,
    userId: string,
  ) => Promise<Turn[] | null>;
  rpc: (name: string, payload: unknown) => Promise<unknown>;
  answer: (question: string, history: Turn[]) => Promise<Turn>;
  now?: () => number;
};

export async function handleAskStatus(deps: AskStatusDeps): Promise<Response> {
  try {
    const session = await deps.getSupportSession();
    if (!session) return reply({ signedIn: false });
    if ('staffOnly' in session && session.staffOnly) {
      return reply({ signedIn: false, staffOnly: true });
    }
    return reply({ signedIn: true });
  } catch {
    return reply({ signedIn: false }, 503);
  }
}

export function retryAfterSeconds(
  limit: 'user_limit' | 'tenant_limit',
  nowMs: number,
): number {
  const windowSeconds = limit === 'user_limit' ? 3600 : 86400;
  const elapsed = Math.floor(nowMs / 1000) % windowSeconds;
  return windowSeconds - elapsed;
}

export function formatRetryDuration(seconds: number): string {
  const totalMinutes = Math.max(1, Math.ceil(seconds / 60));
  if (totalMinutes < 60) {
    return totalMinutes === 1 ? '1 minute' : `${totalMinutes} minutes`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const hourLabel = hours === 1 ? '1 hour' : `${hours} hours`;
  if (minutes === 0) return hourLabel;
  const minuteLabel = minutes === 1 ? '1 minute' : `${minutes} minutes`;
  return `${hourLabel} and ${minuteLabel}`;
}

export async function handleAsk(
  request: Request,
  deps: AskDeps,
): Promise<Response> {
  if (!deps.isSameOrigin(request))
    return reply({ error: 'Invalid request origin.' }, 403);
  try {
    const identity = await deps.getIdentity();
    if (!identity) return reply({ error: 'Sign in to ask a question.' }, 401);
    let input: unknown;
    try {
      input = await readBoundedJson(request, 12000);
    } catch (e) {
      return reply(
        {
          error:
            e instanceof RangeError ? 'Question too long.' : 'Invalid request.',
        },
        e instanceof RangeError ? 413 : 400,
      );
    }
    if (!input || typeof input !== 'object' || Array.isArray(input))
      return reply({ error: 'Invalid request.' }, 400);
    const { conversationId, question, feedback, turnId, initialQuery } =
      input as Record<string, unknown>;
    const cid = conversationId ?? crypto.randomUUID();
    if (typeof cid !== 'string' || !uuid.test(cid))
      return reply({ error: 'Invalid conversation.' }, 400);
    let history: Turn[] = [];
    if (conversationId) {
      const existing = await deps.loadConversation(
        cid,
        identity.tenantId,
        identity.userId,
      );
      if (!existing) return reply({ error: 'Conversation unavailable.' }, 404);
      history = existing;
    }
    if (feedback !== undefined) {
      if (feedback !== 'up' && feedback !== 'down')
        return reply({ error: 'Invalid feedback.' }, 400);
      if (!conversationId)
        return reply({ error: 'Invalid conversation.' }, 400);
      if (typeof turnId !== 'string' || !uuid.test(turnId))
        return reply({ error: 'Invalid answer.' }, 400);
      const recorded = await deps.rpc('docs_record_feedback', {
        cid,
        tenant: identity.tenantId,
        actor: identity.userId,
        turn: turnId,
        value: feedback,
      });
      return recorded
        ? reply({ ok: true })
        : reply({ error: 'Answer unavailable.' }, 404);
    }
    if (
      typeof question !== 'string' ||
      !question.trim() ||
      question.length > 1800
    )
      return reply(
        { error: 'Enter a question of up to 1,800 characters.' },
        400,
      );
    if (history.length >= 40)
      return reply(
        { error: 'Start a new conversation to ask another question.' },
        409,
      );
    const now = deps.now ?? Date.now;
    const quota = await deps.rpc('docs_take_assistant_quota', {
      tenant: identity.tenantId,
      actor: identity.userId,
    });
    if (quota === 'user_limit' || quota === 'tenant_limit') {
      const retryAfter = retryAfterSeconds(quota, now());
      const retryText = formatRetryDuration(retryAfter);
      const error =
        quota === 'user_limit'
          ? `You’ve reached the hourly assistant limit. Try again in ${retryText}.`
          : `Your business has reached today’s assistant limit. Try again in ${retryText}.`;
      return reply({ error, retryAfter }, 429, {
        'Retry-After': String(retryAfter),
      });
    }
    if (quota !== 'ok') throw new Error('Assistant quota unavailable.');

    const { tenantId, userId } = identity;
    const trimmedQuestion = question.trim();
    async function respond(progress: (value: string) => void) {
      progress('Searching the documentation…');
      const turn = await deps.answer(trimmedQuestion, history);
      const queries = [
        ...new Set(
          [
            !history.length && typeof initialQuery === 'string'
              ? initialQuery.trim().slice(0, 256)
              : '',
            trimmedQuestion,
          ].filter(Boolean),
        ),
      ];
      progress('Saving your conversation…');
      const saved = await deps.rpc('docs_save_turn', {
        cid,
        tenant: tenantId,
        actor: userId,
        expected_length: history.length,
        question: trimmedQuestion,
        answer: turn,
        searches: queries.map((query) => ({
          query,
          at: new Date(now()).toISOString(),
        })),
      });
      if (!saved) throw new Error('Conversation changed. Please try again.');
      return { conversationId: cid, turn };
    }
    if (!request.headers.get('accept')?.includes('application/x-ndjson'))
      return reply(await respond(() => {}));
    let active = true;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const emit = (value: unknown) => {
          if (active)
            controller.enqueue(encoder.encode(JSON.stringify(value) + '\n'));
        };
        try {
          const result = await respond((status) => emit({ status }));
          // Expose only verified, persisted passages. Never forward unverified provider tokens.
          for (const [i, citation] of (result.turn.citations ?? []).entries()) {
            emit({ citation, position: i });
          }
          emit(result);
        } catch {
          emit({
            error: 'Your conversation could not be saved. Please try again.',
          });
        } finally {
          if (active) controller.close();
        }
      },
      cancel() {
        active = false;
      },
    });
    return new Response(stream, {
      headers: {
        ...privateHeaders,
        'Content-Type': 'application/x-ndjson; charset=utf-8',
      },
    });
  } catch {
    return reply(
      { error: 'Your conversation could not be saved. Please try again.' },
      503,
    );
  }
}
