import Link from 'next/link';
import { notFound } from 'next/navigation';
import { SignOut } from '@/components/sign-out';
import { getSupportSession } from '@/lib/auth';
import {
  buildGapHref,
  buildGapListQuery,
  firstUserMessagePreview,
  formatClaimAge,
  formatScore,
  GAP_DECLINE_KINDS,
  GAP_REASONS,
  GAP_SELECT_FIELDS,
  GAP_STAGES,
  parseDeclineKind,
  parsePage,
  parseReason,
  parseStage,
  stageLabelForGap,
  type GapRow,
} from '@/lib/doc-gaps';
import { fetchStageCounts, isBoundOwner } from '@/lib/gap-access';
import { formatGapError } from '@/lib/gap-sanitize';
import { rows, staffFor, uuid, type Context, type Staff } from '@/lib/tickets';
import { SignIn, type Query } from '../../support/workspace';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Documentation gaps',
  robots: { index: false, follow: false },
};

function formatUtc(timestamp: string | null): string | null {
  if (!timestamp) return null;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString('en-US', { timeZone: 'UTC' }) + ' UTC';
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Query>;
}) {
  const user = await getSupportSession();
  const query = await searchParams;
  if (!user) return <SignIn staff query={{}} returnTo="/admin/doc-gaps" />;
  const staff = await staffFor(user);
  if (!staff) notFound();

  const id = typeof query.gap === 'string' ? query.gap : '';
  if (id && !uuid.test(id)) notFound();

  const stage = parseStage(query.stage);
  const reason = parseReason(query.reason);
  const declineKind = parseDeclineKind(query.decline_kind);
  const page = parsePage(query.page);

  const errorMessage = formatGapError(
    typeof query.error === 'string' ? query.error : undefined,
    typeof query.category === 'string' ? query.category : undefined,
  );

  if (id) {
    const [g] = await rows<GapRow>('doc_gaps', {
      select: GAP_SELECT_FIELDS,
      id: 'eq.' + id,
      limit: '1',
    });
    if (!g) notFound();

    const [owner, conversationRows, relatedGaps, staffDirectory] =
      await Promise.all([
        isBoundOwner(staff),
        g.conversation_id
          ? rows<{ messages: Context['transcript'] }>('docs_conversations', {
              id: 'eq.' + g.conversation_id,
              select: 'messages',
              limit: '1',
            })
          : Promise.resolve([]),
        g.conversation_id
          ? rows<
              Pick<
                GapRow,
                | 'id'
                | 'reason'
                | 'status'
                | 'reviewed_at'
                | 'area'
                | 'intent'
                | 'created_at'
              >
            >('doc_gaps', {
              conversation_id: 'eq.' + g.conversation_id,
              id: 'neq.' + g.id,
              select: 'id,reason,status,reviewed_at,area,intent,created_at',
              order: 'created_at.desc,id.desc',
              limit: '50',
            })
          : Promise.resolve([]),
        rows<Pick<Staff, 'user_id' | 'email'>>('support_staff', {
          select: 'user_id,email',
        }),
      ]);

    const source = conversationRows[0] ?? null;
    const staffEmailById = new Map(
      staffDirectory.map((member) => [member.user_id, member.email]),
    );
    const reviewerLabel = g.reviewed_by
      ? (staffEmailById.get(g.reviewed_by) ?? 'Staff member')
      : null;
    const triageAuthorLabel = g.triage_notes_by
      ? (staffEmailById.get(g.triage_notes_by) ?? 'Staff member')
      : null;
    const claimAge = g.status === 'claimed' ? formatClaimAge(g.claimed_at) : null;
    const scoreText = formatScore(g.top_score);
    const unreviewedRelatedCount = relatedGaps.filter(
      (item) => item.status === 'open' && !item.reviewed_at,
    ).length;
    const backHref = buildGapHref({ stage, reason, declineKind });

    return (
      <main className="portal-wrap">
        <nav>
          <Link href="/admin">Support dashboard</Link>
          <SignOut />
        </nav>
        <h1>Documentation gaps</h1>
        {errorMessage && <p role="alert">{errorMessage}</p>}
        <p>
          <Link href={backHref}>← Back to documentation gaps</Link>
        </p>

        <section className="portal-panel">
          <h2>
            {g.area} · {g.intent}
          </h2>
          <p className="portal-meta">
            <span className="portal-badge">{stageLabelForGap(g)}</span>
            <span className="portal-badge">{g.reason}</span>
            {g.decline_kind && (
              <span className="portal-badge">{g.decline_kind}</span>
            )}
            {scoreText !== null && (
              <span className="portal-badge">score {scoreText}</span>
            )}
          </p>

          <dl className="portal-details">
            <div>
              <dt>Created</dt>
              <dd>{formatUtc(g.created_at)}</dd>
            </div>
            {g.status_changed_at && (
              <div>
                <dt>Last state change</dt>
                <dd>{formatUtc(g.status_changed_at)}</dd>
              </div>
            )}
            {g.reviewed_at && (
              <div>
                <dt>Approved</dt>
                <dd>
                  {formatUtc(g.reviewed_at)}
                  {reviewerLabel ? ` by ${reviewerLabel}` : ''}
                </dd>
              </div>
            )}
            {claimAge && (
              <div>
                <dt>Claim age</dt>
                <dd>{claimAge} (abandoned leases release after 2 hours)</dd>
              </div>
            )}
            {g.pr_opened_at && (
              <div>
                <dt>PR opened</dt>
                <dd>{formatUtc(g.pr_opened_at)}</dd>
              </div>
            )}
            {g.published_at && (
              <div>
                <dt>Published</dt>
                <dd>{formatUtc(g.published_at)}</dd>
              </div>
            )}
            {g.ignored_at && (
              <div>
                <dt>Dismissed</dt>
                <dd>{formatUtc(g.ignored_at)}</dd>
              </div>
            )}
          </dl>

          {g.topic_url && (
            <p>
              <Link href={g.topic_url}>
                {g.status === 'published'
                  ? 'Published documentation'
                  : 'Related public guide'}
                : {g.topic_url}
              </Link>
            </p>
          )}
          {g.pr_url && (
            <p>
              <a href={g.pr_url}>Documentation pull request</a>
            </p>
          )}
          {g.ticket_id && (
            <p>
              <Link href={'/admin/tickets/' + g.ticket_id}>
                Review linked ticket and staff resolution
              </Link>
            </p>
          )}

          {g.reviewed_question && (
            <div className="portal-section">
              <h3>Approved question for agent</h3>
              <p>{g.reviewed_question}</p>
            </div>
          )}
          {g.reviewed_notes && (
            <div className="portal-section">
              <h3>Sanitized notes for agent</h3>
              <p>{g.reviewed_notes}</p>
            </div>
          )}
          {Array.isArray(g.evidence_refs) && g.evidence_refs.length > 0 && (
            <div className="portal-section">
              <h3>Verified evidence references</h3>
              <ul className="portal-refs">
                {g.evidence_refs.map((ref) => (
                  <li key={ref}>
                    <code>{ref}</code>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {source && (
            <details className="portal-section">
              <summary>Private assistant conversation</summary>
              {source.messages.map((m, i) => (
                <article key={i}>
                  <strong>{m.role}</strong>
                  <p>{m.content}</p>
                </article>
              ))}
            </details>
          )}

          {relatedGaps.length > 0 && (
            <div className="portal-section">
              <h3>Related items from this conversation ({relatedGaps.length})</h3>
              <ul>
                {relatedGaps.map((rel) => (
                  <li key={rel.id}>
                    <Link href={buildGapHref({ gap: rel.id, stage, reason, declineKind })}>
                      {rel.area} · {rel.intent}
                    </Link>{' '}
                    · {rel.reason} · {stageLabelForGap(rel)}
                  </li>
                ))}
              </ul>
              {unreviewedRelatedCount > 0 && (
                <form
                  method="post"
                  action="/api/tickets/gaps"
                  className="portal-form"
                >
                  <input name="gap" type="hidden" value={g.id} />
                  <button name="action" value="ignore_related">
                    Dismiss related open items ({unreviewedRelatedCount})
                  </button>
                </form>
              )}
            </div>
          )}

          {['open', 'claimed', 'pr_opened'].includes(g.status) && (
            <div className="portal-section">
              <h3>Private staff triage notes</h3>
              <p>
                Internal staff context only. These notes are never sent to the
                documentation agent.
              </p>
              {g.triage_notes_at && (
                <p>
                  <time>
                    Updated {formatUtc(g.triage_notes_at)}
                    {triageAuthorLabel ? ` by ${triageAuthorLabel}` : ''}
                  </time>
                </p>
              )}
              <form
                method="post"
                action="/api/tickets/gaps"
                className="portal-form"
              >
                <input name="gap" type="hidden" value={g.id} />
                <label>
                  Staff triage notes
                  <textarea
                    name="triage_notes"
                    defaultValue={g.triage_notes ?? ''}
                    maxLength={2000}
                    rows={3}
                  />
                </label>
                <button name="action" value="note">
                  Save triage notes
                </button>
              </form>
            </div>
          )}

          {g.status === 'open' && !g.reviewed_at && (
            <div className="portal-section">
              {owner ? (
                <form
                  method="post"
                  action="/api/tickets/gaps"
                  className="portal-form"
                >
                  <input name="gap" type="hidden" value={g.id} />
                  <label>
                    Product question for documentation
                    <textarea
                      name="question"
                      required
                      minLength={10}
                      maxLength={400}
                      rows={3}
                    />
                  </label>
                  <label>
                    Sanitized notes for documentation agent (optional, max 1200 chars)
                    <textarea
                      name="notes"
                      maxLength={1200}
                      rows={3}
                      placeholder="General product context or staff resolution rewritten without customer or account details."
                    />
                  </label>
                  <label>
                    Verified code references, one per line
                    <textarea
                      name="refs"
                      required
                      rows={3}
                      placeholder="40-character commit SHA:path/to/file.ts"
                    />
                  </label>
                  <label>
                    <input name="reviewed" type="checkbox" required /> I checked
                    the cited source and removed private customer, account, and
                    conversation details.
                  </label>
                  <button name="action" value="approve">
                    Approve for documentation
                  </button>
                </form>
              ) : (
                <p>
                  Only the bound support owner can approve a gap for the
                  documentation agent. Staff can triage, save internal notes,
                  and dismiss gaps.
                </p>
              )}
              <form method="post" action="/api/tickets/gaps">
                <input name="gap" type="hidden" value={g.id} />
                <button name="action" value="ignore">
                  Dismiss gap
                </button>
              </form>
            </div>
          )}

          {g.status === 'open' && g.reviewed_at && (
            <div className="portal-section">
              {owner && (
                <form
                  method="post"
                  action="/api/tickets/gaps"
                  className="portal-form"
                >
                  <input name="gap" type="hidden" value={g.id} />
                  <button name="action" value="revoke">
                    Revoke approval
                  </button>
                </form>
              )}
              <form method="post" action="/api/tickets/gaps">
                <input name="gap" type="hidden" value={g.id} />
                <button name="action" value="ignore">
                  Dismiss gap
                </button>
              </form>
            </div>
          )}

          {g.status === 'pr_opened' && (
            <div className="portal-section">
              <form
                method="post"
                action="/api/tickets/gaps"
                className="portal-form"
              >
                <input name="gap" value={g.id} type="hidden" />
                <label>
                  Published documentation path
                  <input name="article" placeholder="/docs/article" required />
                </label>
                <label>
                  <input name="confirmed" type="checkbox" required /> I verified
                  the published article answers this question.
                </label>
                <button name="action" value="published">
                  Confirm publication
                </button>
              </form>

              {owner && (
                <form
                  method="post"
                  action="/api/tickets/gaps"
                  className="portal-form"
                >
                  <input name="gap" value={g.id} type="hidden" />
                  <label>
                    <input name="confirmed" type="checkbox" required /> PR was
                    closed without merging — return this approved gap to the
                    agent queue and invalidate the old lease.
                  </label>
                  <button name="action" value="reopen">
                    Reopen for agent
                  </button>
                </form>
              )}

              <form method="post" action="/api/tickets/gaps">
                <input name="gap" type="hidden" value={g.id} />
                <button name="action" value="ignore">
                  Dismiss gap
                </button>
              </form>
            </div>
          )}
        </section>
      </main>
    );
  }

  // List view: stage counts + filtered page + first-user-message previews + related counts
  const [counts, gaps] = await Promise.all([
    fetchStageCounts(),
    rows<GapRow>(
      'doc_gaps',
      buildGapListQuery({ stage, page, reason, declineKind }),
    ),
  ]);

  const visibleGaps = gaps.slice(0, 25);
  const conversationIds = [
    ...new Set(
      visibleGaps
        .map((row) => row.conversation_id)
        .filter((cid): cid is string => typeof cid === 'string' && uuid.test(cid)),
    ),
  ];

  const [conversationList, relatedList] =
    conversationIds.length > 0
      ? await Promise.all([
          rows<{ id: string; messages: Context['transcript'] }>(
            'docs_conversations',
            {
              id: `in.(${conversationIds.join(',')})`,
              select: 'id,messages',
              limit: String(conversationIds.length),
            },
          ),
          rows<{ id: string; conversation_id: string | null }>('doc_gaps', {
            conversation_id: `in.(${conversationIds.join(',')})`,
            select: 'id,conversation_id',
            limit: '500',
          }),
        ])
      : [[], []];

  const previewByConversation = new Map<string, string>();
  for (const conv of conversationList) {
    const preview = firstUserMessagePreview(conv.messages, 140);
    if (preview) previewByConversation.set(conv.id, preview);
  }

  const countByConversation = new Map<string, number>();
  for (const item of relatedList) {
    if (!item.conversation_id) continue;
    countByConversation.set(
      item.conversation_id,
      (countByConversation.get(item.conversation_id) ?? 0) + 1,
    );
  }

  return (
    <main className="portal-wrap">
      <nav>
        <Link href="/admin">Support dashboard</Link>
        <SignOut />
      </nav>
      <h1>Documentation gaps</h1>
      {errorMessage && <p role="alert">{errorMessage}</p>}

      <nav className="portal-tabs" aria-label="Documentation gap stages">
        {GAP_STAGES.map((tab) => {
          const active = tab.id === stage;
          return (
            <Link
              key={tab.id}
              href={buildGapHref({ stage: tab.id, reason, declineKind })}
              className={active ? 'portal-tab portal-tab-active' : 'portal-tab'}
              aria-current={active ? 'page' : undefined}
            >
              <span>{tab.label}</span>
              <span className="portal-tab-count">{counts[tab.id]}</span>
            </Link>
          );
        })}
      </nav>

      <section className="portal-panel">
        <form className="portal-filter" method="get" action="/admin/doc-gaps">
          {stage !== 'needs_review' && (
            <input type="hidden" name="stage" value={stage} />
          )}
          <label>
            Reason
            <select name="reason" defaultValue={reason}>
              <option value="">All reasons</option>
              {GAP_REASONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Decline kind
            <select name="decline_kind" defaultValue={declineKind}>
              <option value="">All decline kinds</option>
              {GAP_DECLINE_KINDS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <button>Filter</button>
        </form>

        {visibleGaps.length === 0 ? (
          <p>No documentation gaps match this stage and filter.</p>
        ) : (
          <ul>
            {visibleGaps.map((row) => {
              const preview = row.conversation_id
                ? previewByConversation.get(row.conversation_id)
                : null;
              const relatedCount = row.conversation_id
                ? Math.max(0, (countByConversation.get(row.conversation_id) ?? 1) - 1)
                : 0;
              const scoreText = formatScore(row.top_score);
              return (
                <li key={row.id}>
                  <div>
                    <Link
                      href={buildGapHref({
                        gap: row.id,
                        stage,
                        reason,
                        declineKind,
                      })}
                    >
                      {row.area} · {row.intent}
                    </Link>
                  </div>
                  <p className="portal-meta">
                    <span className="portal-badge">{row.reason}</span>
                    {row.decline_kind && (
                      <span className="portal-badge">{row.decline_kind}</span>
                    )}
                    {scoreText !== null && (
                      <span className="portal-badge">score {scoreText}</span>
                    )}
                    {relatedCount > 0 && (
                      <span className="portal-badge portal-badge-related">
                        {relatedCount} related
                      </span>
                    )}
                    <time>{formatUtc(row.created_at)}</time>
                  </p>
                  {preview && <p className="portal-preview">{preview}</p>}
                </li>
              );
            })}
          </ul>
        )}

        <nav>
          {page > 0 && (
            <Link
              href={buildGapHref({
                stage,
                page: page - 1,
                reason,
                declineKind,
              })}
            >
              Previous page
            </Link>
          )}
          {gaps.length > 25 && (
            <Link
              href={buildGapHref({
                stage,
                page: page + 1,
                reason,
                declineKind,
              })}
            >
              Next page
            </Link>
          )}
        </nav>
      </section>
    </main>
  );
}
