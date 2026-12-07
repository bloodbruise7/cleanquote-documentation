export type Audience = 'customer' | 'staff';
export type StaffStatusFilter =
  | 'active'
  | 'open'
  | 'waiting'
  | 'resolved'
  | 'all';
export type StaffAssigneeFilter = 'any' | 'me' | 'unassigned';
export type StaffPriorityFilter = '' | 'low' | 'normal' | 'high' | 'urgent';

export type StaffQueueFilters = {
  status: StaffStatusFilter;
  assignee: StaffAssigneeFilter;
  priority: StaffPriorityFilter;
};

export const REOPEN_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

export function normalizeSubject(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, 180);
}

export function subjectFromConversation(
  searchHistory: ReadonlyArray<{ query?: unknown }> | null | undefined,
  messages:
    | ReadonlyArray<{ role?: unknown; content?: unknown }>
    | null
    | undefined,
): string {
  if (Array.isArray(searchHistory)) {
    for (const entry of searchHistory) {
      if (entry && typeof entry.query === 'string') {
        const cleaned = normalizeSubject(entry.query);
        if (cleaned) return cleaned;
      }
    }
  }
  if (Array.isArray(messages)) {
    for (const msg of messages) {
      if (msg && msg.role === 'user' && typeof msg.content === 'string') {
        const cleaned = normalizeSubject(msg.content);
        if (cleaned) return cleaned;
      }
    }
  }
  return '';
}

export function statusLabel(
  status: string,
  audience: Audience,
  closedBy?: string | null,
): string {
  if (status === 'open') return 'Open';
  if (status === 'waiting') {
    return audience === 'customer' ? 'Waiting on you' : 'Waiting on customer';
  }
  if (status === 'resolved') {
    if (closedBy === 'customer') return 'Closed';
    return 'Resolved';
  }
  return status;
}

export function transcriptRoleLabel(role: unknown, audience: Audience): string {
  if (role === 'user') return audience === 'customer' ? 'You' : 'Customer';
  if (role === 'assistant') return 'Documentation assistant';
  return 'Message';
}

export function priorityLabel(priority: string | undefined | null): string {
  switch (priority) {
    case 'urgent':
      return 'Urgent';
    case 'high':
      return 'High';
    case 'low':
      return 'Low';
    case 'normal':
    default:
      return 'Normal';
  }
}

export function parseQueueFilters(
  query: Record<string, string | string[] | undefined>,
): StaffQueueFilters {
  const rawStatus = typeof query.status === 'string' ? query.status : '';
  const status: StaffStatusFilter = (
    ['active', 'open', 'waiting', 'resolved', 'all'] as const
  ).includes(rawStatus as StaffStatusFilter)
    ? (rawStatus as StaffStatusFilter)
    : 'active';

  const rawAssignee = typeof query.assignee === 'string' ? query.assignee : '';
  const assignee: StaffAssigneeFilter = (
    ['any', 'me', 'unassigned'] as const
  ).includes(rawAssignee as StaffAssigneeFilter)
    ? (rawAssignee as StaffAssigneeFilter)
    : 'any';

  const rawPriority = typeof query.priority === 'string' ? query.priority : '';
  const priority: StaffPriorityFilter = (
    ['low', 'normal', 'high', 'urgent'] as const
  ).includes(rawPriority as Exclude<StaffPriorityFilter, ''>)
    ? (rawPriority as StaffPriorityFilter)
    : '';

  return { status, assignee, priority };
}

export function queueHref(
  filters: Partial<StaffQueueFilters>,
  page = 0,
  basePath = '/admin',
): string {
  const params = new URLSearchParams();
  const status = filters.status ?? 'active';
  const assignee = filters.assignee ?? 'any';
  const priority = filters.priority ?? '';
  if (status && status !== 'active') params.set('status', status);
  if (assignee && assignee !== 'any') params.set('assignee', assignee);
  if (priority) params.set('priority', priority);
  if (page > 0) params.set('page', String(page));
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

export function formatUtcTimestamp(iso: string | undefined | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return (
    date.toLocaleString('en-US', {
      timeZone: 'UTC',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }) + ' UTC'
  );
}

export function isReopenExpired(
  resolvedAt: string | undefined | null,
  updatedAt: string | undefined | null,
  now = Date.now(),
): boolean {
  const raw = resolvedAt || updatedAt;
  if (!raw) return false;
  const ts = Date.parse(raw);
  if (Number.isNaN(ts)) return false;
  return now - ts > REOPEN_WINDOW_MS;
}
