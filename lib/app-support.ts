import { readBoundedJson } from './brain-input.ts';
import { classifyGap } from './brain-topic.ts';
import { findPrivateContent } from './gap-sanitize.ts';

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JWT = /^[\w-]+\.[\w-]+\.[\w-]+$/;
const DOC_URL = /^\/docs(?:\/[a-zA-Z0-9._~%-]+)*(?:#[a-zA-Z0-9._~%-]+)?$/;
const PAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9 _/-]{0,79}$/;
const LIST_STATUSES = new Set(['active', 'open', 'waiting', 'resolved']);
const DECLINE_KINDS = new Set(['no_match', 'model_declined']);

export const appSupportHeaders = {
  'Cache-Control': 'private, no-store',
  'Referrer-Policy': 'no-referrer',
};

export type AppSupportMember = {
  userId: string;
  tenantId: string;
  email: string;
  accountType: string;
};

export type AppSupportTicketRow = {
  id: string;
  ticket_number: number;
  subject: string;
  status: 'open' | 'waiting' | 'resolved';
  created_at?: string;
  updated_at: string;
};

export type AppSupportReplyRow = {
  id: string;
  author_role: string;
  body: string;
  created_at: string;
};

export type AppSupportDeps = {
  verifyMember: (bearerToken: string) => Promise<AppSupportMember | null>;
  listTickets: (
    member: AppSupportMember,
    status: string,
  ) => Promise<AppSupportTicketRow[]>;
  readThread: (
    member: AppSupportMember,
    ticketId: string,
  ) => Promise<{
    ticket: AppSupportTicketRow;
    replies: AppSupportReplyRow[];
  } | null>;
  rpc: <T = unknown>(
    fn: string,
    args: Record<string, unknown>,
  ) => Promise<T>;
  /** How many questions and messages this person had stored in the last 24 hours, counted to `most` at the highest. */
  storedToday: (member: AppSupportMember, most: number) => Promise<number>;
  errorText: Record<string, string>;
  now?: () => number;
  log?: (entry: Record<string, unknown>) => void;
};

function json(value: unknown, status = 200): Response {
  return Response.json(value, { status, headers: appSupportHeaders });
}

// `made: false` tells the app that this request stored no ticket and no reply,
// so it may send the message another way. It is left out whenever that is not
// certain: an answer of the database can get lost after it stored the ticket.
function refused(error: string, code: string, status: number): Response {
  return json({ error, code, made: false }, status);
}

// Each missing-article question and each new message stores a conversation, and
// this endpoint has no captcha. Questions stop first, so that a person who
// asked a lot can still write to us.
export const MAX_GAPS_A_DAY = 40;
export const MAX_STORED_A_DAY = 60;

/** A token that is over, or that is nobody's session, never reaches the sign-in service of the app. Everything else is verified there. */
export function worthAsking(token: string, now: number): boolean {
  try {
    const claims = JSON.parse(
      Buffer.from(token.split('.')[1], 'base64url').toString(),
    );
    return (
      claims.role === 'authenticated' &&
      typeof claims.exp === 'number' &&
      claims.exp * 1000 > now
    );
  } catch {
    return false;
  }
}

export function bearerFrom(request: Request): string | null {
  const header = request.headers.get('authorization') ?? '';
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token || token.length > 16384 || !JWT.test(token)) return null;
  return token;
}

// Control characters (a NUL cannot be stored at all) and marks that turn the
// direction of a line around, so a text reads as it was written.
const UNSEEN = /[\u0000-\u0008\u000b-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

function normalizeText(value: unknown, max: number, min = 1): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/\r\n?/g, '\n').replace(UNSEEN, '').trim();
  if (clean.length < min || clean.length > max) return null;
  return clean;
}

function formatThread(
  ticket: AppSupportTicketRow,
  replies: readonly AppSupportReplyRow[],
) {
  return {
    id: ticket.id,
    ticketNumber: ticket.ticket_number,
    subject: ticket.subject,
    status: ticket.status,
    createdAt: ticket.created_at,
    updatedAt: ticket.updated_at,
    channel: 'help_center' as const,
    replies: replies.map((r) => ({
      id: r.id,
      authorRole: r.author_role === 'staff' ? 'staff' : 'customer',
      body: r.body,
      createdAt: r.created_at,
    })),
  };
}

function statusForErrorCode(code: string): number {
  switch (code) {
    case 'invalid':
    case 'private_content':
      return 400;
    case 'forbidden':
      return 403;
    case 'missing':
      return 404;
    case 'active_limit':
    case 'already_open':
    case 'closed':
    case 'reopen_expired':
      return 409;
    case 'rate_limited':
      return 429;
    default:
      return 503;
  }
}

async function authenticate(
  request: Request,
  deps: AppSupportDeps,
): Promise<AppSupportMember | Response> {
  const bearer = bearerFrom(request);
  if (!bearer || !worthAsking(bearer, (deps.now ?? Date.now)())) {
    return refused('CleanQuote sign-in is required.', 'unauthorized', 401);
  }
  try {
    const member = await deps.verifyMember(bearer);
    if (!member || !member.tenantId) {
      return refused(
        'An active CleanQuote business membership is required.',
        'forbidden',
        403,
      );
    }
    return member;
  } catch {
    return refused(
      'Support is temporarily unavailable. Please try again.',
      'unavailable',
      503,
    );
  }
}

export async function handleAppSupportGet(
  request: Request,
  deps: AppSupportDeps,
): Promise<Response> {
  const auth = await authenticate(request, deps);
  if (auth instanceof Response) return auth;
  const url = new URL(request.url);
  const ticketId = url.searchParams.get('ticket')?.trim() ?? '';
  try {
    if (ticketId) {
      if (!UUID.test(ticketId)) {
        return json(
          { error: 'Check the ticket identifier and try again.', code: 'invalid' },
          400,
        );
      }
      const found = await deps.readThread(auth, ticketId);
      if (!found) {
        return json(
          { error: 'The requested record is unavailable.', code: 'missing' },
          404,
        );
      }
      deps.log?.({ event: 'app_support', action: 'read', status: 200 });
      return json({ ticket: formatThread(found.ticket, found.replies) });
    }

    const rawStatus = url.searchParams.get('status')?.trim() ?? 'active';
    const status = LIST_STATUSES.has(rawStatus) ? rawStatus : 'active';
    const list = await deps.listTickets(auth, status);
    deps.log?.({
      event: 'app_support',
      action: 'list',
      status: 200,
      count: Math.min(list.length, 25),
    });
    return json({
      tickets: list.slice(0, 25).map((t) => formatThread(t, [])),
    });
  } catch {
    deps.log?.({ event: 'app_support', action: 'get', status: 503 });
    return json(
      {
        error: 'Support is temporarily unavailable. Please try again.',
        code: 'unavailable',
      },
      503,
    );
  }
}

export async function handleAppSupportPost(
  request: Request,
  deps: AppSupportDeps,
): Promise<Response> {
  const auth = await authenticate(request, deps);
  if (auth instanceof Response) return auth;

  let input: unknown;
  try {
    input = await readBoundedJson(request, 16_384);
  } catch (err) {
    return refused(
      err instanceof RangeError
        ? 'Request is too large.'
        : 'Invalid request.',
      'invalid',
      err instanceof RangeError ? 413 : 400,
    );
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return refused('Invalid request.', 'invalid', 400);
  }

  const data = input as Record<string, unknown>;
  const action = typeof data.action === 'string' ? data.action : '';
  const nowMs = deps.now ?? Date.now;
  const tooMany = async (most: number) => {
    if ((await deps.storedToday(auth, most)) < most) return null;
    deps.log?.({ event: 'app_support', action, status: 429, reason: 'day' });
    return refused(deps.errorText.rate_limited, 'rate_limited', 429);
  };

  try {
    if (action === 'create') {
      const requestId =
        typeof data.requestId === 'string' ? data.requestId.trim() : '';
      const subject = normalizeText(data.subject, 180, 1)?.replace(/\s+/g, ' ');
      const body = normalizeText(data.body, 7200, 1);
      const page =
        typeof data.page === 'string' && PAGE_NAME.test(data.page.trim())
          ? data.page.trim()
          : '';
      const errorText = normalizeText(data.errorText, 400, 1);
      if (!UUID.test(requestId) || !subject || !body) {
        return refused('Check the form and try again.', 'invalid', 400);
      }
      // The app gives each message one id, and the ticket carries it. Sent
      // again after a lost answer, it is the same ticket, before any limit.
      const there = await deps.readThread(auth, requestId);
      if (there) {
        deps.log?.({ event: 'app_support', action: 'create', status: 200, again: true });
        return json({
          ticketId: there.ticket.id,
          ticket: formatThread(there.ticket, there.replies),
        });
      }
      const full = await tooMany(MAX_STORED_A_DAY);
      if (full) return full;
      const contextLines: string[] = [];
      if (page) contextLines.push(`Page: ${page}`);
      if (errorText) contextLines.push(`Error shown: ${errorText}`);
      const fullBody = contextLines.length
        ? `${body}\n\n---\n${contextLines.join('\n')}`
        : body;

      // Uses the existing docs_save_turn + support_create RPCs with no schema change.
      // Using cid = requestId makes retries idempotent and leaves no orphan conversation.
      await deps.rpc('docs_save_turn', {
        cid: requestId,
        tenant: auth.tenantId,
        actor: auth.userId,
        expected_length: 0,
        question: subject,
        answer: {
          id: crypto.randomUUID(),
          role: 'assistant',
          supported: false,
          reason: 'app_escalation',
          content: 'Submitted from CleanQuote app.',
        },
        searches: [],
      });

      const ticketId = await deps.rpc<string>('support_create', {
        p_tenant: auth.tenantId,
        p_user: auth.userId,
        p_email: auth.email,
        p_subject: subject,
        p_body: fullBody.slice(0, 8000),
        p_conversation: requestId,
        p_request: requestId,
      });
      const created = await deps.readThread(auth, ticketId).catch(() => null);
      deps.log?.({ event: 'app_support', action: 'create', status: 200 });
      return json({
        ticketId,
        ...(created
          ? { ticket: formatThread(created.ticket, created.replies) }
          : {}),
      });
    }

    if (action === 'reply' || action === 'close' || action === 'reopen') {
      const ticketId =
        typeof data.ticketId === 'string' ? data.ticketId.trim() : '';
      const requestId =
        typeof data.requestId === 'string' ? data.requestId.trim() : '';
      const body = action === 'reply' ? normalizeText(data.body, 8000, 1) : '';
      if (!UUID.test(ticketId) || !UUID.test(requestId) || body === null) {
        return refused('Check the form and try again.', 'invalid', 400);
      }
      await deps.rpc('support_update', {
        p_ticket: ticketId,
        p_tenant: auth.tenantId,
        p_user: auth.userId,
        p_staff: false,
        p_action: action,
        p_value: body,
        p_flag: false,
        p_resolution: null,
        p_request: requestId,
      });
      const updated = await deps.readThread(auth, ticketId).catch(() => null);
      deps.log?.({ event: 'app_support', action, status: 200 });
      return json({
        ok: true,
        ...(updated
          ? { ticket: formatThread(updated.ticket, updated.replies) }
          : {}),
      });
    }

    if (action === 'gap') {
      const question = normalizeText(data.question, 400, 8);
      const declineKind =
        typeof data.declineKind === 'string' && DECLINE_KINDS.has(data.declineKind)
          ? data.declineKind
          : null;
      const topScore =
        typeof data.topScore === 'number' &&
        Number.isFinite(data.topScore) &&
        data.topScore >= -2 &&
        data.topScore <= 2
          ? data.topScore
          : null;
      const topicUrl =
        typeof data.topicUrl === 'string' && DOC_URL.test(data.topicUrl)
          ? data.topicUrl
          : null;
      if (!question || !declineKind) {
        return refused('Check the form and try again.', 'invalid', 400);
      }
      // Defense-in-depth: never store personal data in the documentation gap queue.
      const privacyIssues = findPrivateContent(question, [], []);
      if (privacyIssues.length > 0) {
        deps.log?.({
          event: 'app_support',
          action: 'gap',
          status: 400,
          reason: 'private_content',
        });
        return refused(
          'Remove private customer details before recording a gap.',
          'private_content',
          400,
        );
      }
      const full = await tooMany(MAX_GAPS_A_DAY);
      if (full) return full;
      const { area, intent } = classifyGap(question);
      await deps.rpc('docs_save_turn', {
        cid: crypto.randomUUID(),
        tenant: auth.tenantId,
        actor: auth.userId,
        expected_length: 0,
        question,
        answer: {
          id: crypto.randomUUID(),
          role: 'assistant',
          supported: false,
          reason: 'low_confidence',
          decline_kind: declineKind,
          top_score: topScore,
          topic: topicUrl,
          area,
          intent,
          content: 'Unanswered question from CleanQuote app.',
        },
        searches: [
          {
            query: question.slice(0, 256),
            at: new Date(nowMs()).toISOString(),
          },
        ],
      });
      deps.log?.({ event: 'app_support', action: 'gap', status: 200 });
      return json({ ok: true });
    }

    return refused('Invalid action.', 'invalid', 400);
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err && typeof err.code === 'string'
        ? err.code
        : 'unavailable';
    const status = statusForErrorCode(code);
    deps.log?.({ event: 'app_support', action, status, code });
    return json(
      {
        error:
          deps.errorText[code] ??
          'Support is temporarily unavailable. Please try again.',
        code,
        // One of our own reasons: the database refused, and stored nothing.
        ...(code !== 'unavailable' && Object.hasOwn(deps.errorText, code)
          ? { made: false }
          : {}),
      },
      status,
    );
  }
}
