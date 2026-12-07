import Link from 'next/link';
import { SignOut } from '@/components/sign-out';
import { DraftCleaner, DraftField } from '@/components/draft-field';
import { notFound } from 'next/navigation';
import { type SupportSession } from '@/lib/auth';
import {
  errorText,
  rows,
  thread,
  ticketList,
  type Staff,
} from '@/lib/tickets';
import {
  formatUtcTimestamp,
  parseQueueFilters,
  priorityLabel,
  queueHref,
  statusLabel,
  transcriptRoleLabel,
} from '@/lib/ticket-view';
import { Operation, type Query } from '../support/workspace';

export async function StaffWorkspace({
  user,
  member,
  query,
}: {
  user: SupportSession;
  member: Staff;
  query: Query;
}) {
  const path = '/admin';
  const members = await rows<Staff>('support_staff', {
    select: 'user_id,email,role',
    order: 'email.asc',
  });
  const memberById = new Map(members.map((m) => [m.user_id, m.email]));
  const error =
    typeof query.error === 'string' && Object.hasOwn(errorText, query.error)
      ? errorText[query.error]
      : null;
  const sessionExpired = Boolean(query.session_expired);
  const hasError = Boolean(error) || sessionExpired;
  const head = (
    <>
      <SignOut />
      {sessionExpired && (
        <p className="portal-alert" role="alert">
          Your session expired. Any unsent draft has been restored below.
        </p>
      )}
      {error && (
        <p className="portal-alert" role="alert">
          {error}
        </p>
      )}
    </>
  );

  if (typeof query.ticket === 'string') {
    const data = await thread(user, true, query.ticket);
    if (!data) notFound();
    const { ticket: t, replies } = data;
    const committedIds = [t.id, ...replies.map((r) => r.id)];
    // Every staff member can open every ticket, so drafts are scoped to the
    // signed-in staff user: a colleague who signs in on the same browser tab
    // must never see (or send) another staff member's unsent text.
    const draftKey = (field: 'reply' | 'resolution') =>
      `cq-draft:staff:${user.userId}:ticket:${t.id}:${field}`;
    const assigneeEmail = t.assigned_to
      ? (memberById.get(t.assigned_to) ?? t.assigned_to)
      : 'Unassigned';
    return (
      <main className="portal-wrap">
        <DraftCleaner committedIds={committedIds} disabled={hasError} />
        <Link href={path}>← Support dashboard</Link>
        {head}
        <h1>
          #{t.ticket_number} &middot; {t.subject}
        </h1>
        <p className="portal-meta">
          <span>{statusLabel(t.status, 'staff', t.closed_by)}</span>
          {' · Priority: '}
          <strong>{priorityLabel(t.priority)}</strong>
          {' · Assigned: '}
          <span>{assigneeEmail}</span>
          {t.closed_by === 'customer' && (
            <>
              {' · '}
              <strong>Closed by customer</strong>
            </>
          )}
          {t.closed_by === 'staff' && (
            <>
              {' · '}
              <span>Resolved by staff</span>
            </>
          )}
        </p>
        <dl className="portal-meta-grid">
          <div>
            <dt>Customer</dt>
            <dd>{t.customer_email}</dd>
          </div>
          {t.tenant_id && (
            <div>
              <dt>Business ID</dt>
              <dd>{t.tenant_id}</dd>
            </div>
          )}
          {t.user_id && (
            <div>
              <dt>User ID</dt>
              <dd>{t.user_id}</dd>
            </div>
          )}
          {t.created_at && (
            <div>
              <dt>Created</dt>
              <dd>
                <time dateTime={t.created_at}>
                  {formatUtcTimestamp(t.created_at)}
                </time>
              </dd>
            </div>
          )}
          <div>
            <dt>Updated</dt>
            <dd>
              <time dateTime={t.updated_at}>
                {formatUtcTimestamp(t.updated_at)}
              </time>
            </dd>
          </div>
          {t.resolved_at && (
            <div>
              <dt>Resolved</dt>
              <dd>
                <time dateTime={t.resolved_at}>
                  {formatUtcTimestamp(t.resolved_at)}
                </time>
              </dd>
            </div>
          )}
        </dl>
        <section className="portal-panel">
          <h2>Manage ticket</h2>
          <Operation staff action="priority" ticket={t.id}>
            <label>
              Priority
              <select name="value" defaultValue={t.priority ?? 'normal'}>
                <option value="low">Low</option>
                <option value="normal">Normal</option>
                <option value="high">High</option>
                <option value="urgent">Urgent</option>
              </select>
            </label>
            <button type="submit">Update priority</button>
          </Operation>
          <Operation staff action="status" ticket={t.id}>
            <label>
              Status
              <select name="value" defaultValue={t.status}>
                <option value="open">Open</option>
                <option value="waiting">Waiting on customer</option>
                <option value="resolved">Resolved</option>
              </select>
            </label>
            <label>
              Final resolution (when resolving)
              <DraftField
                as="textarea"
                name="resolution"
                storageKey={draftKey('resolution')}
                committedIds={committedIds}
                hasError={hasError}
                maxLength={8000}
                rows={3}
              />
            </label>
            <label>
              <input type="checkbox" name="flag" /> Flag for documentation when
              resolving
            </label>
            <button type="submit">Update status</button>
          </Operation>
          <Operation staff action="assign" ticket={t.id}>
            <label>
              Assigned to
              <select name="value" defaultValue={t.assigned_to ?? ''}>
                <option value="">Unassigned</option>
                {members.map((m) => (
                  <option key={m.user_id} value={m.user_id}>
                    {m.email}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit">Save assignment</button>
          </Operation>
          {t.docs_flagged ? (
            <p>Flagged for documentation review.</p>
          ) : (
            t.status === 'resolved' && (
              <Operation staff action="flag" ticket={t.id}>
                <button type="submit">Flag for documentation review</button>
              </Operation>
            )
          )}
        </section>
        {Boolean(t.transcript.length || t.search_history.length) && (
          <details className="portal-panel">
            <summary>Assistant conversation and searches</summary>
            {t.transcript.map((m, i) => (
              <p key={i}>
                <strong>{transcriptRoleLabel(m.role, 'staff')}</strong>
                <br />
                {m.content}
              </p>
            ))}
            {t.search_history.map((s, i) => (
              <p key={i}>Search · {s.query}</p>
            ))}
          </details>
        )}
        <section className="portal-panel">
          <h2>Conversation</h2>
          {replies.map((r) => (
            <article key={r.id}>
              <strong>
                {r.author_role === 'staff'
                  ? 'CleanQuote support'
                  : r.author_role === 'system'
                    ? 'System'
                    : 'Customer'}
              </strong>{' '}
              ·{' '}
              <time dateTime={r.created_at}>
                {formatUtcTimestamp(r.created_at)}
              </time>
              <p>{r.body}</p>
            </article>
          ))}
          {t.status !== 'resolved' && (
            <Operation action="reply" ticket={t.id} staff>
              <label>
                Reply
                <DraftField
                  as="textarea"
                  name="body"
                  storageKey={draftKey('reply')}
                  committedIds={committedIds}
                  hasError={hasError}
                  required
                  maxLength={8000}
                  rows={4}
                />
              </label>
              <button type="submit">Send reply</button>
            </Operation>
          )}
        </section>
      </main>
    );
  }

  const page =
    typeof query.page === 'string' && /^\d{1,6}$/.test(query.page)
      ? Number(query.page)
      : 0;
  const filters = parseQueueFilters(query);
  const tickets = await ticketList(user, true, page, filters.status, {
    assignee: filters.assignee,
    priority: filters.priority,
  });

  return (
    <main className="portal-wrap">
      <h1>Support dashboard</h1>
      {head}
      <section className="portal-panel">
        <form className="portal-filter">
          <label>
            Status{' '}
            <select name="status" defaultValue={filters.status}>
              <option value="active">Active (Open + Waiting)</option>
              <option value="open">Open</option>
              <option value="waiting">Waiting on customer</option>
              <option value="resolved">Resolved / Closed</option>
              <option value="all">All statuses</option>
            </select>
          </label>
          <label>
            Assignee{' '}
            <select name="assignee" defaultValue={filters.assignee}>
              <option value="any">Anyone</option>
              <option value="me">Assigned to me</option>
              <option value="unassigned">Unassigned</option>
            </select>
          </label>
          <label>
            Priority{' '}
            <select name="priority" defaultValue={filters.priority}>
              <option value="">Any priority</option>
              <option value="urgent">Urgent</option>
              <option value="high">High</option>
              <option value="normal">Normal</option>
              <option value="low">Low</option>
            </select>
          </label>
          <button type="submit">Filter</button>
        </form>
        {tickets.length === 0 ? (
          <p>No tickets match this view.</p>
        ) : (
          <ul>
            {tickets.slice(0, 25).map((t) => {
              const assignee = t.assigned_to
                ? (memberById.get(t.assigned_to) ?? 'Assigned')
                : 'Unassigned';
              return (
                <li key={t.id}>
                  <div>
                    <Link href={'/admin/tickets/' + t.id}>
                      #{t.ticket_number} &middot; {t.subject}
                    </Link>
                  </div>
                  <div className="portal-row-meta">
                    <span>{statusLabel(t.status, 'staff', t.closed_by)}</span>
                    {' · '}
                    <strong>{priorityLabel(t.priority)}</strong>
                    {' · '}
                    <span>{assignee}</span>
                    {t.tenant_id && (
                      <>
                        {' · Business: '}
                        <span>{t.tenant_id}</span>
                      </>
                    )}
                    {' · '}
                    <span>{t.customer_email}</span>
                    {' · '}
                    <time dateTime={t.updated_at}>
                      {formatUtcTimestamp(t.updated_at)}
                    </time>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <nav>
          {page > 0 && (
            <Link href={queueHref(filters, page - 1, path)}>
              Previous page
            </Link>
          )}
          {tickets.length > 25 && (
            <Link href={queueHref(filters, page + 1, path)}>Next page</Link>
          )}
        </nav>
      </section>

      <nav>
        <Link href="/admin/doc-gaps">Documentation gaps</Link>
        {member.role === 'owner' && (
          <>
            <Link href="/admin/settings">Support settings</Link>
            {/* The status page itself also requires the bound owner. */}
            <Link href="/admin/status">Release status</Link>
          </>
        )}
      </nav>
    </main>
  );
}
