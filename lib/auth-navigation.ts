const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const docsArticlePath = /^\/docs(?:\/[a-z0-9][a-z0-9-]*)+$/i;

export function returnPath(value: string | undefined | null): string {
  if (
    typeof value !== 'string' ||
    value.length > 200 ||
    value.includes('#') ||
    value.includes('\\')
  )
    return '/docs';
  const qIndex = value.indexOf('?');
  const rawPath = qIndex === -1 ? value : value.slice(0, qIndex);
  const search = qIndex === -1 ? '' : value.slice(qIndex + 1);
  const path = rawPath === '/' ? '/' : rawPath.replace(/\/$/, '');
  const ticketId = path.startsWith('/admin/tickets/')
    ? path.slice('/admin/tickets/'.length)
    : null;
  if (ticketId && uuid.test(ticketId)) return '/admin?ticket=' + ticketId;
  if (docsArticlePath.test(path)) {
    return search ? '/docs' : path;
  }
  if (
    ![
      '/docs',
      '/ask',
      '/support',
      '/admin',
      '/admin/doc-gaps',
      '/admin/settings',
    ].includes(path)
  )
    return '/docs';
  const query = new URLSearchParams(search);
  const keys =
    path === '/support'
      ? ['ticket', 'conversation']
      : path === '/ask'
        ? ['conversation']
        : path === '/admin'
          ? ['ticket']
          : [];
  for (const key of keys) {
    const id = query.get(key);
    if (id && uuid.test(id)) return path + '?' + key + '=' + id;
  }
  return path;
}

export function readPendingQuestion(
  raw: string | null,
  now: number,
  maxLength = 256,
): string {
  if (!raw || raw.length > Math.max(2048, maxLength + 512)) return '';
  try {
    const { question, expiresAt } = JSON.parse(raw);
    if (
      typeof question === 'string' &&
      Number.isSafeInteger(expiresAt) &&
      expiresAt > now &&
      expiresAt <= now + 300000
    )
      return question.slice(0, maxLength);
  } catch {}
  return '';
}

export const TICKET_DRAFT_TTL_MS = 2 * 60 * 60 * 1000;
export const TICKET_DRAFT_MAX_CHARS = 8000;
export const TICKET_DRAFT_PREFIX = 'cq-draft:';

/**
 * Removes every unsent ticket draft from a tab's sessionStorage (sign-out on a
 * shared computer). Storage may be missing or throw; this never does.
 */
export function clearTicketDrafts(
  storage: Pick<Storage, 'length' | 'key' | 'removeItem'> | null | undefined,
): void {
  try {
    if (!storage) return;
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(TICKET_DRAFT_PREFIX)) keys.push(key);
    }
    for (const key of keys) storage.removeItem(key);
  } catch {
    // Storage can be disabled or revoked; sign-out must still proceed.
  }
}

export type TicketDraft = {
  value: string;
  expiresAt: number;
  requestId?: string;
};

export function readTicketDraft(
  raw: string | null,
  now: number,
  maxLength = TICKET_DRAFT_MAX_CHARS,
): TicketDraft | null {
  const limit = Math.min(Math.max(1, maxLength), TICKET_DRAFT_MAX_CHARS);
  if (!raw || raw.length > limit * 2 + 512) return null;
  try {
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.value !== 'string' ||
      !Number.isSafeInteger(parsed.expiresAt) ||
      parsed.expiresAt <= now ||
      parsed.expiresAt > now + TICKET_DRAFT_TTL_MS
    ) {
      return null;
    }
    const requestId =
      typeof parsed.requestId === 'string' && uuid.test(parsed.requestId)
        ? parsed.requestId
        : undefined;
    return {
      value: parsed.value.slice(0, limit),
      expiresAt: parsed.expiresAt,
      ...(requestId ? { requestId } : {}),
    };
  } catch {
    return null;
  }
}

export function serializeTicketDraft(
  value: string,
  now: number,
  maxLength = TICKET_DRAFT_MAX_CHARS,
  requestId?: string,
): string {
  const limit = Math.min(Math.max(1, maxLength), TICKET_DRAFT_MAX_CHARS);
  const payload: TicketDraft = {
    value: value.slice(0, limit),
    expiresAt: now + TICKET_DRAFT_TTL_MS,
  };
  if (requestId && uuid.test(requestId)) payload.requestId = requestId;
  return JSON.stringify(payload);
}
