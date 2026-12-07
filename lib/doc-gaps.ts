export type GapStage =
  | 'needs_review'
  | 'approved'
  | 'claimed'
  | 'pr_opened'
  | 'published'
  | 'ignored';

export type GapReason =
  | 'low_confidence'
  | 'thumbs_down'
  | 'ticket_escalation'
  | 'resolved_ticket';

export type GapDeclineKind = 'no_match' | 'model_declined';

export type GapRow = {
  id: string;
  reason: GapReason | string;
  created_at: string;
  status: string;
  area: string;
  intent: string;
  ticket_id: string | null;
  conversation_id: string | null;
  reviewed_at: string | null;
  reviewed_by: string | null;
  reviewed_question: string | null;
  reviewed_notes: string | null;
  triage_notes: string | null;
  triage_notes_by: string | null;
  triage_notes_at: string | null;
  evidence_refs: string[];
  pr_url: string | null;
  pr_opened_at: string | null;
  topic_url: string | null;
  claimed_at: string | null;
  status_changed_at: string | null;
  published_at: string | null;
  ignored_at: string | null;
  top_score: number | null;
  decline_kind: GapDeclineKind | null;
};

export const GAP_SELECT_FIELDS =
  'id,reason,created_at,status,area,intent,ticket_id,conversation_id,reviewed_at,reviewed_by,reviewed_question,reviewed_notes,triage_notes,triage_notes_by,triage_notes_at,evidence_refs,pr_url,pr_opened_at,topic_url,claimed_at,status_changed_at,published_at,ignored_at,top_score,decline_kind';

export const GAP_STAGES: readonly { id: GapStage; label: string }[] = [
  { id: 'needs_review', label: 'Needs review' },
  { id: 'approved', label: 'Approved (waiting for agent)' },
  { id: 'claimed', label: 'Claimed' },
  { id: 'pr_opened', label: 'PR open' },
  { id: 'published', label: 'Published' },
  { id: 'ignored', label: 'Dismissed' },
];

export const GAP_REASONS: readonly { id: GapReason; label: string }[] = [
  { id: 'low_confidence', label: 'Low confidence' },
  { id: 'thumbs_down', label: 'Thumbs down' },
  { id: 'ticket_escalation', label: 'Ticket escalation' },
  { id: 'resolved_ticket', label: 'Resolved ticket' },
];

export const GAP_DECLINE_KINDS: readonly { id: GapDeclineKind; label: string }[] = [
  { id: 'no_match', label: 'No match' },
  { id: 'model_declined', label: 'Model declined' },
];

export const PINNED_REF_RE =
  /^[a-f0-9]{40}:(?:[A-Za-z0-9_@()[\]-]+\/)*[A-Za-z0-9_@()[\]-]+(?:\.[A-Za-z0-9_-]+)+$/;

const VALID_STAGES = new Set<string>(GAP_STAGES.map((s) => s.id));
const VALID_REASONS = new Set<string>(GAP_REASONS.map((r) => r.id));
const VALID_DECLINE_KINDS = new Set<string>(GAP_DECLINE_KINDS.map((d) => d.id));

export function parseStage(value: unknown): GapStage {
  return typeof value === 'string' && VALID_STAGES.has(value)
    ? (value as GapStage)
    : 'needs_review';
}

export function parseReason(value: unknown): GapReason | '' {
  return typeof value === 'string' && VALID_REASONS.has(value)
    ? (value as GapReason)
    : '';
}

export function parseDeclineKind(value: unknown): GapDeclineKind | '' {
  return typeof value === 'string' && VALID_DECLINE_KINDS.has(value)
    ? (value as GapDeclineKind)
    : '';
}

export function parsePage(value: unknown): number {
  return typeof value === 'string' && /^\d{1,6}$/.test(value)
    ? Number(value)
    : 0;
}

export function buildStageFilter(stage: GapStage): Record<string, string> {
  switch (stage) {
    case 'needs_review':
      return { status: 'eq.open', reviewed_at: 'is.null' };
    case 'approved':
      return { status: 'eq.open', reviewed_at: 'not.is.null' };
    case 'claimed':
      return { status: 'eq.claimed' };
    case 'pr_opened':
      return { status: 'eq.pr_opened' };
    case 'published':
      return { status: 'eq.published' };
    case 'ignored':
      return { status: 'eq.ignored' };
  }
}

export function buildStageCountQuery(stage: GapStage): Record<string, string> {
  return {
    select: 'id',
    ...buildStageFilter(stage),
    limit: '1',
  };
}

export function buildGapListQuery(options: {
  stage?: GapStage;
  page?: number;
  reason?: GapReason | '';
  declineKind?: GapDeclineKind | '';
} = {}): Record<string, string> {
  const stage = options.stage ?? 'needs_review';
  const page =
    typeof options.page === 'number' &&
    Number.isInteger(options.page) &&
    options.page >= 0
      ? options.page
      : 0;
  const query: Record<string, string> = {
    select: GAP_SELECT_FIELDS,
    ...buildStageFilter(stage),
    order: 'created_at.desc,id.desc',
    offset: String(page * 25),
    limit: '26',
  };
  if (options.reason) query.reason = 'eq.' + options.reason;
  if (options.declineKind) query.decline_kind = 'eq.' + options.declineKind;
  return query;
}

export function parseContentRangeCount(header: string | null): number {
  if (!header) return 0;
  const slash = header.lastIndexOf('/');
  if (slash === -1) return 0;
  const total = Number(header.slice(slash + 1));
  return Number.isFinite(total) && total >= 0 ? total : 0;
}

export function stageLabelForGap(gap: Pick<GapRow, 'status' | 'reviewed_at'>): string {
  if (gap.status === 'open') {
    return gap.reviewed_at ? 'Approved (waiting for agent)' : 'Needs review';
  }
  switch (gap.status) {
    case 'claimed':
      return 'Claimed';
    case 'pr_opened':
      return 'PR open';
    case 'published':
      return 'Published';
    case 'ignored':
      return 'Dismissed';
    default:
      return gap.status;
  }
}

export function firstUserMessagePreview(
  messages: readonly { role?: string; content?: string }[] | null | undefined,
  maxLen = 140,
): string | null {
  if (!Array.isArray(messages)) return null;
  const firstUser = messages.find(
    (m) => m?.role === 'user' && typeof m.content === 'string' && m.content.trim(),
  );
  if (!firstUser?.content) return null;
  const normalized = firstUser.content.replace(/\s+/g, ' ').trim();
  if (!normalized) return null;
  if (normalized.length <= maxLen) return normalized;
  return normalized.slice(0, maxLen - 1).trimEnd() + '\u2026';
}

export function formatClaimAge(
  claimedAt: string | null,
  nowMs: number = Date.now(),
): string | null {
  if (!claimedAt) return null;
  const parsed = Date.parse(claimedAt);
  if (!Number.isFinite(parsed)) return null;
  const elapsedMs = Math.max(0, nowMs - parsed);
  const totalMinutes = Math.floor(elapsedMs / 60_000);
  const expired = elapsedMs >= 2 * 60 * 60 * 1000;
  let age: string;
  if (totalMinutes < 1) {
    age = 'just now';
  } else if (totalMinutes < 60) {
    age = `${totalMinutes}m ago`;
  } else {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    age = minutes > 0 ? `${hours}h ${minutes}m ago` : `${hours}h ago`;
  }
  return expired ? `${age} (lease expired)` : age;
}

export function formatScore(score: number | null): string | null {
  if (typeof score !== 'number' || !Number.isFinite(score)) return null;
  return score.toFixed(2);
}

export function buildGapHref(params: {
  stage?: GapStage;
  page?: number;
  gap?: string;
  reason?: GapReason | '';
  declineKind?: GapDeclineKind | '';
}): string {
  const sp = new URLSearchParams();
  if (params.gap) sp.set('gap', params.gap);
  if (params.stage && params.stage !== 'needs_review') {
    sp.set('stage', params.stage);
  }
  if (params.reason) sp.set('reason', params.reason);
  if (params.declineKind) sp.set('decline_kind', params.declineKind);
  if (params.page && params.page > 0) sp.set('page', String(params.page));
  const qs = sp.toString();
  return qs ? `/admin/doc-gaps?${qs}` : '/admin/doc-gaps';
}
