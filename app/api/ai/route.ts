import { readBoundedJson } from '@/lib/brain-input';
import { getIdentity, isSameOrigin, privateHeaders } from '@/lib/auth';
import { docsDb } from '@/lib/db';
import { answer, rpc, type Turn } from '@/lib/brain';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const reply = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: privateHeaders });

export async function POST(request: Request) {
  if (!isSameOrigin(request))
    return reply({ error: 'Invalid request origin.' }, 403);
  try {
    const identity = await getIdentity();
    if (!identity) return reply({ error: 'Sign in to ask a question.' }, 401);
    let input;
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
    if (!input || typeof input !== 'object')
      return reply({ error: 'Invalid request.' }, 400);
    const { conversationId, question, feedback, turnId, initialQuery } = input;
    const cid = conversationId ?? crypto.randomUUID();
    if (typeof cid !== 'string' || !uuid.test(cid))
      return reply({ error: 'Invalid conversation.' }, 400);
    let history: Turn[] = [];
    if (conversationId) {
      const params = new URLSearchParams({
        id: 'eq.' + cid,
        tenant_id: 'eq.' + identity.tenantId,
        user_id: 'eq.' + identity.userId,
        select: 'messages',
      });
      const result = await docsDb('docs_conversations?' + params);
      if (!result.ok) throw new Error();
      const [row] = await result.json();
      if (!row) return reply({ error: 'Conversation unavailable.' }, 404);
      history = row.messages;
    }
    if (feedback === 'down') {
      if (typeof turnId !== 'string' || !uuid.test(turnId))
        return reply({ error: 'Invalid answer.' }, 400);
      const recorded = await rpc('docs_negative_feedback', {
        cid,
        tenant: identity!.tenantId,
        actor: identity!.userId,
        turn: turnId,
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
    async function respond(progress: (value: string) => void) {
      progress('Searching the documentation…');
      const turn = await answer(question.trim(), history);
      const queries = [
        ...new Set(
          [
            !history.length && typeof initialQuery === 'string'
              ? initialQuery.trim().slice(0, 256)
              : '',
            question.trim(),
          ].filter(Boolean),
        ),
      ];
      progress('Saving your conversation…');
      const saved = await rpc('docs_save_turn', {
        cid,
        tenant: identity!.tenantId,
        actor: identity!.userId,
        expected_length: history.length,
        question: question.trim(),
        answer: turn,
        searches: queries.map((query) => ({
          query,
          at: new Date().toISOString(),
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
