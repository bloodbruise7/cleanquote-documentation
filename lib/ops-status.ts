import 'server-only';
import { docsDb } from './db';

// Release health for the owner-only /admin/status page. Everything shown is a
// count, a hash, a timestamp, an enumerated state or a setting NAME with a
// present/missing flag. Setting values never reach this model.

export type SettingKind = 'var' | 'secret' | 'binding';
export type SettingNeed = 'required' | 'staged' | 'optional';
export type Setting = { name: string; kind: SettingKind; need: SettingNeed };

/** Runtime settings of the documentation Worker (docs/operator-release.md). */
export const SETTINGS: readonly Setting[] = [
  { name: 'DOCS_ORIGIN', kind: 'var', need: 'required' },
  { name: 'DOCS_SUPABASE_URL', kind: 'var', need: 'required' },
  { name: 'PORTAL_LIVE', kind: 'var', need: 'required' },
  { name: 'GEMINI_EMBEDDING_MODEL', kind: 'var', need: 'required' },
  { name: 'GEMINI_CHAT_MODEL', kind: 'var', need: 'required' },
  { name: 'SUPPORT_FROM_EMAIL', kind: 'var', need: 'required' },
  { name: 'SUPPORT_REPLY_TO_EMAIL', kind: 'var', need: 'required' },
  { name: 'DOCS_SUPABASE_SERVICE_ROLE_KEY', kind: 'secret', need: 'required' },
  { name: 'CLEANQUOTE_PUBLISHABLE_KEY', kind: 'secret', need: 'required' },
  { name: 'GEMINI_API_KEY', kind: 'secret', need: 'required' },
  { name: 'TURNSTILE_SITE_KEY', kind: 'secret', need: 'required' },
  { name: 'TURNSTILE_SECRET_KEY', kind: 'secret', need: 'required' },
  { name: 'SENDGRID_API_KEY', kind: 'secret', need: 'required' },
  { name: 'CRON_SECRET', kind: 'secret', need: 'required' },
  { name: 'DOCS_PREVIEW_SECRET', kind: 'secret', need: 'staged' },
  { name: 'DOCS_GAP_AGENT_TOKEN', kind: 'secret', need: 'optional' },
  { name: 'CLEANQUOTE_EMAIL_OTP_ENABLED', kind: 'secret', need: 'optional' },
  { name: 'DOCS_SSO_ENABLED', kind: 'secret', need: 'optional' },
  { name: 'DOCS_SSO_PUBLIC_JWK', kind: 'secret', need: 'optional' },
  { name: 'CF_VERSION_METADATA', kind: 'binding', need: 'required' },
  { name: 'SEMANTIC_RATE_LIMITER', kind: 'binding', need: 'required' },
  { name: 'PREVIEW_RATE_LIMITER', kind: 'binding', need: 'required' },
];

/** The jsonb returned by public.docs_ops_status() (20261208070000_ops.sql). */
export type OpsSnapshot = {
  generated_at: string;
  index: {
    job: null | {
      last_tick: number | null;
      manifest_hash: string | null;
      model: string | null;
      input_format: string | null;
      published_revision: string | null;
      lease_active: boolean;
      target_chunks: number;
      cached_chunks: number;
    };
    state: null | {
      revision: string | null;
      model: string | null;
      manifest_hash: string | null;
      input_format: string | null;
      searchable_chunks: number;
    };
    vector_cache_rows: number;
    vector_cache_unused: number;
  };
  outbox: {
    by_state: Record<string, number>;
    pending_due: number;
    oldest_due_pending_at: string | null;
    next_retry_at: string | null;
  };
  gaps: {
    by_status: Record<string, number>;
    approved_unclaimed: number;
    awaiting_review: number;
  };
  retention: null | { ran_at: string; result: Record<string, unknown> };
};

export type SnapshotResult =
  | { snapshot: OpsSnapshot; error: null }
  | { snapshot: null; error: 'not-applied' | 'unavailable' };

/** One read-only RPC; it returns counts and hashes, never row contents. */
export async function loadOpsSnapshot(): Promise<SnapshotResult> {
  try {
    const response = await docsDb('rpc/docs_ops_status', {
      method: 'POST',
      body: '{}',
    });
    if (response.status === 404) return { snapshot: null, error: 'not-applied' };
    if (!response.ok) return { snapshot: null, error: 'unavailable' };
    const body = await response.json();
    if (!body || typeof body !== 'object' || !body.index || !body.outbox || !body.gaps)
      return { snapshot: null, error: 'unavailable' };
    return { snapshot: body as OpsSnapshot, error: null };
  } catch {
    return { snapshot: null, error: 'unavailable' };
  }
}

/**
 * The bound owner (support_owner_binding), not merely a staff member whose
 * role says owner. Any failure answers false, so the page 404s.
 */
export async function isBoundOwner(userId: string): Promise<boolean> {
  try {
    const response = await docsDb(
      'support_owner_binding?' +
        new URLSearchParams({ select: 'user_id', limit: '2' }),
    );
    if (!response.ok) return false;
    const rows = await response.json();
    return (
      Array.isArray(rows) &&
      rows.length === 1 &&
      typeof rows[0]?.user_id === 'string' &&
      rows[0].user_id === userId
    );
  } catch {
    return false;
  }
}

export type IndexPhase =
  | 'unavailable'
  | 'never-ran'
  | 'unknown-deployment'
  | 'awaiting-tick'
  | 'busy'
  | 'pending'
  | 'current'
  | 'inconsistent';

export type StatusInput = {
  result: SnapshotResult;
  /** Presence only is read from these; values never leave this function. */
  env: Record<string, string | undefined>;
  bindings: Record<string, unknown>;
  /** Internal headers stamped by the Worker (lib/launch-gate.mjs). */
  stamped: { manifest: string | null; build: string | null; version: string | null };
  now: number;
};

export type StatusModel = {
  generatedAt: string;
  deployment: {
    mode: 'live' | 'staged';
    version: string | null;
    commit: string | null;
    manifest: string | null;
  };
  index: {
    phase: IndexPhase;
    meaning: string;
    servingNote: string | null;
    targetManifest: string | null;
    targetMatchesDeployment: boolean | null;
    model: string | null;
    configuredModelMatches: boolean | null;
    inputFormat: string | null;
    lastTick: string | null;
    lastTickMinutes: number | null;
    cronStale: boolean;
    publishedRevision: string | null;
    revisionMatches: boolean | null;
    servingModel: string | null;
    servingManifest: string | null;
    targetChunks: number | null;
    cachedChunks: number | null;
    searchableChunks: number | null;
    vectorRows: number | null;
    vectorUnused: number | null;
  };
  outbox: {
    byState: [string, number][];
    pendingDue: number | null;
    oldestDueMinutes: number | null;
    nextRetryAt: string | null;
    needsReview: number | null;
    note: string;
  } | null;
  gaps: {
    byStatus: [string, number][];
    approvedUnclaimed: number;
    awaitingReview: number;
  } | null;
  retention: { ranAt: string; result: [string, string][] } | null;
  snapshotError: 'not-applied' | 'unavailable' | null;
  settings: (Setting & { present: boolean })[];
  missingRequired: string[];
};

const hex64 = /^[a-f0-9]{64}$/;
const commitSha = /^[a-f0-9]{40}$/;
const versionUuid = /^[0-9a-f-]{8,64}$/i;
const safeName = /^[A-Za-z0-9._:-]{1,100}$/;
const states = ['pending', 'sending', 'accepted', 'failed', 'unknown', 'cancelled'];

function count(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : 0;
}
function name(value: unknown): string | null {
  return typeof value === 'string' && safeName.test(value) ? value : null;
}
function hash(value: unknown): string | null {
  return typeof value === 'string' && hex64.test(value) ? value : null;
}
function instant(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}
function minutesSince(iso: string | null, now: number): number | null {
  return iso === null ? null : Math.max(0, Math.floor((now - Date.parse(iso)) / 60000));
}
function counts(record: unknown, order: string[] = []): [string, number][] {
  if (!record || typeof record !== 'object') return [];
  const entries = Object.entries(record as Record<string, unknown>)
    .filter(([key]) => /^[a-z_]{1,32}$/.test(key))
    .map(([key, value]): [string, number] => [key, count(value)]);
  const rank = (key: string) => {
    const index = order.indexOf(key);
    return index === -1 ? order.length : index;
  };
  return entries.sort((a, b) => rank(a[0]) - rank(b[0]) || a[0].localeCompare(b[0]));
}
function present(value: unknown): boolean {
  return typeof value === 'string' ? value.length > 0 : value !== undefined && value !== null;
}

export function statusModel(input: StatusInput): StatusModel {
  const { result, env, bindings, stamped, now } = input;
  const snapshot = result.snapshot;
  const deployedManifest = hash(stamped.manifest);
  const live = env.PORTAL_LIVE === 'true';

  const settings = SETTINGS.map((setting) => ({
    ...setting,
    present: present(
      setting.kind === 'binding' ? bindings[setting.name] : env[setting.name],
    ),
  }));
  const missingRequired = settings
    .filter((s) => !s.present && (s.need === 'required' || (s.need === 'staged' && !live)))
    .map((s) => s.name);

  const job = snapshot?.index.job ?? null;
  const state = snapshot?.index.state ?? null;
  const targetManifest = hash(job?.manifest_hash);
  const model = name(job?.model);
  const inputFormat = name(job?.input_format);
  const publishedRevision = name(job?.published_revision);
  const servingRevision = name(state?.revision);
  const lastTick =
    typeof job?.last_tick === 'number' && job.last_tick > 0 ? instant(job.last_tick) : null;
  const lastTickMinutes = minutesSince(lastTick, now);
  const targetChunks = job ? count(job.target_chunks) : null;
  const cachedChunks = job ? count(job.cached_chunks) : null;
  const searchableChunks = state ? count(state.searchable_chunks) : null;
  const revisionMatches =
    job && state ? publishedRevision !== null && publishedRevision === servingRevision : null;
  const targetMatchesDeployment =
    deployedManifest && job ? targetManifest === deployedManifest : null;
  const configuredModelMatches =
    job && present(env.GEMINI_EMBEDDING_MODEL) ? env.GEMINI_EMBEDDING_MODEL === job.model : null;
  const servingSameSpace =
    !!state && !!job && state.model === job.model && state.input_format === job.input_format;

  let phase: IndexPhase;
  let meaning: string;
  if (!snapshot) {
    phase = 'unavailable';
    meaning =
      result.error === 'not-applied'
        ? 'The status summary function is missing. Apply supabase/migrations/20261208070000_ops.sql to the documentation project.'
        : 'The documentation database did not answer. Check DOCS_SUPABASE_SERVICE_ROLE_KEY and the project status.';
  } else if (!job) {
    phase = 'never-ran';
    meaning =
      'No scheduled tick has reached the database. Until GEMINI_API_KEY, GEMINI_EMBEDDING_MODEL and DOCS_SUPABASE_SERVICE_ROLE_KEY are all set, each tick logs {"event":"docs-index","status":"unconfigured","missing":[…]}.';
  } else if (!deployedManifest) {
    phase = 'unknown-deployment';
    meaning =
      'This request did not come through the Worker, so the deployed manifest is unknown. Open the page on the deployed hostname.';
  } else if (!targetMatchesDeployment) {
    phase = 'awaiting-tick';
    meaning =
      'The cron has not picked up this deployment’s manifest yet. The next tick logs "need_manifest" internally and then "pending" or "published". If this lasts more than 10 minutes, look for "superseded" or "error" lines, or another version still running the cron.';
  } else if (
    revisionMatches &&
    state?.manifest_hash === job.manifest_hash &&
    searchableChunks === targetChunks
  ) {
    phase = 'current';
    meaning =
      'Published for this deployment. Ticks log "published" once, then "current".';
  } else if (revisionMatches) {
    phase = 'inconsistent';
    meaning =
      'The published revision does not match the target chunk count or manifest. Compare with the read-only SQL check in docs/operator-workflows.md before retrying anything.';
  } else if (job.lease_active) {
    phase = 'busy';
    meaning =
      'A tick holds the embedding lease now. Overlapping ticks log "busy"; the holder logs "pending" or "published".';
  } else {
    phase = 'pending';
    meaning =
      'Embedding is in progress and resumes every five minutes (log status "pending"). A log line with status "error" names the provider or storage failure.';
  }
  const servingNote =
    phase === 'busy' || phase === 'pending' || phase === 'awaiting-tick'
      ? servingSameSpace && (searchableChunks ?? 0) > 0
        ? 'Readers keep using the previously published revision until the switch.'
        : 'Semantic search and the assistant stay unavailable until this publishes.'
      : null;
  const cronStale = lastTickMinutes !== null && lastTickMinutes > 15;

  const outbox = snapshot
    ? (() => {
        const byState = counts(snapshot.outbox.by_state, states);
        const oldestDue = instant(snapshot.outbox.oldest_due_pending_at);
        const get = (key: string) => byState.find(([k]) => k === key)?.[1] ?? 0;
        return {
          byState,
          pendingDue: count(snapshot.outbox.pending_due),
          oldestDueMinutes: minutesSince(oldestDue, now),
          nextRetryAt: instant(snapshot.outbox.next_retry_at),
          needsReview: get('failed') + get('unknown'),
          note: live
            ? 'The five-minute cron drains due notifications while live.'
            : 'Staged: nothing is sent. Every pending notification is sent on the first live tick, so review them before setting PORTAL_LIVE=true.',
        };
      })()
    : null;

  const gaps = snapshot
    ? {
        byStatus: counts(snapshot.gaps.by_status, [
          'open',
          'claimed',
          'pr_opened',
          'published',
          'ignored',
        ]),
        approvedUnclaimed: count(snapshot.gaps.approved_unclaimed),
        awaitingReview: count(snapshot.gaps.awaiting_review),
      }
    : null;

  const ranAt = instant(snapshot?.retention?.ran_at);
  const retention =
    snapshot?.retention && ranAt
      ? {
          ranAt,
          result: Object.entries(snapshot.retention.result ?? {})
            .filter(([key, value]) => /^[a-z_]{1,32}$/.test(key) && (typeof value === 'number' || typeof value === 'boolean'))
            .map(([key, value]): [string, string] => [key, String(value)]),
        }
      : null;

  return {
    generatedAt: new Date(now).toISOString(),
    deployment: {
      mode: live ? 'live' : 'staged',
      version: typeof stamped.version === 'string' && versionUuid.test(stamped.version) ? stamped.version : null,
      commit: typeof stamped.build === 'string' && commitSha.test(stamped.build) ? stamped.build : null,
      manifest: deployedManifest,
    },
    index: {
      phase,
      meaning,
      servingNote,
      targetManifest,
      targetMatchesDeployment,
      model,
      configuredModelMatches,
      inputFormat,
      lastTick,
      lastTickMinutes,
      cronStale,
      publishedRevision,
      revisionMatches,
      servingModel: name(state?.model),
      servingManifest: hash(state?.manifest_hash),
      targetChunks,
      cachedChunks,
      searchableChunks,
      vectorRows: snapshot ? count(snapshot.index.vector_cache_rows) : null,
      vectorUnused: snapshot ? count(snapshot.index.vector_cache_unused) : null,
    },
    outbox,
    gaps,
    retention,
    snapshotError: result.error,
    settings,
    missingRequired,
  };
}
