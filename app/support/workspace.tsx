import Link from 'next/link';
import { SignOut } from '@/components/sign-out';
import { DraftCleaner, DraftField } from '@/components/draft-field';
import { notFound } from 'next/navigation';
import { type PortalIdentity } from '@/lib/auth';
import {
  errorText,
  uuid,
  rows,
  thread,
  ticketList,
  type Context,
  type TicketStatus,
} from '@/lib/tickets';
import {
  formatUtcTimestamp,
  isReopenExpired,
  normalizeSubject,
  statusLabel,
  subjectFromConversation,
  transcriptRoleLabel,
} from '@/lib/ticket-view';
import { Verification } from './verification';

export type Query = Record<string, string | string[] | undefined>;

export function Field({ name, value }: { name: string; value: string }) {
  return <input type="hidden" name={name} value={value} />;
}

export function Operation({
  action,
  ticket,
  staff,
  children,
}: {
  action: string;
  ticket?: string;
  staff?: boolean;
  children: React.ReactNode;
}) {
  return (
    <form method="post" action="/api/tickets" className="portal-form">
      <Field name="action" value={action} />
      <Field name="request" value={crypto.randomUUID()} />
      {staff && <Field name="view" value="staff" />}
      {ticket && <Field name="ticket" value={ticket} />}
      {children}
    </form>
  );
}

export function SignInUnavailable({ heading }: { heading: string }) {
  return (
    <main className="portal-wrap portal-entry">
      <h1>{heading}</h1>
      <p>Sign-in is temporarily unavailable. Please try again later.</p>
      <Link href="/docs">Browse documentation</Link>
    </main>
  );
}

export function SignIn({
  returnTo: requestedPath,
  staff = false,
  query,
}: {
  staff?: boolean;
  returnTo?: '/admin/doc-gaps' | '/admin/settings';
  query: Query;
}) {
  const target = staff ? (requestedPath ?? '/admin') : '/support';
  const key =
    typeof query.ticket === 'string'
      ? 'ticket'
      : !staff && typeof query.conversation === 'string'
        ? 'conversation'
        : null;
  const returnTo = key
    ? target + '?' + new URLSearchParams({ [key]: String(query[key]) })
    : target;
  return (
    <main className="portal-wrap portal-entry">
      <h1>{staff ? 'Support administration' : 'CleanQuote support'}</h1>
      {Boolean(query.session_expired) && (
        <p className="portal-alert" role="alert">
          Your session expired. Sign in again to continue.
        </p>
      )}
      <p>
        Sign in with your CleanQuote account to{' '}
        {staff
          ? 'access the staff dashboard'
          : 'view your tickets and contact support'}
        .
      </p>
      <a
        className="portal-cta"
        href={'/auth/start?returnTo=' + encodeURIComponent(returnTo)}
      >
        Sign in with CleanQuote
      </a>
    </main>
  );
}

function TicketComposer({
  conversation,
  initialSubject,
  hasError,
}: {
  conversation: string;
  initialSubject: string;
  hasError: boolean;
}) {
  const key = process.env.TURNSTILE_SITE_KEY;
  return (
    <section className="portal-panel">
      <h2>Open a support ticket</h2>
      {conversation && (
        <p>
          Your assistant conversation and its search history will be included
          for support.
        </p>
      )}
      <Operation action="create">
        <Field name="conversation" value={conversation} />
        <label>
          Subject
          <DraftField
            as="input"
            name="subject"
            storageKey={`cq-draft:customer:create:${conversation}:subject`}
            defaultValue={initialSubject}
            required
            maxLength={180}
            hasError={hasError}
          />
        </label>
        <label>
          How can we help?
          <DraftField
            as="textarea"
            name="body"
            storageKey={`cq-draft:customer:create:${conversation}:body`}
            required
            maxLength={8000}
            rows={5}
            hasError={hasError}
          />
        </label>
        {key ? (
          <Verification siteKey={key} submitLabel="Submit ticket" />
        ) : (
          <>
            <p role="status">Ticket verification is temporarily unavailable.</p>
            <button type="submit" disabled>
              Submit ticket
            </button>
          </>
        )}
      </Operation>
    </section>
  );
}

export async function Workspace({
  user,
  query,
}: {
  user: PortalIdentity;
  query: Query;
}) {
  const path = '/support';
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
    const data = await thread(user, false, query.ticket);
    if (!data) notFound();
    const { ticket: t, replies } = data;
    const committedIds = [t.id, ...replies.map((r) => r.id)];
    const reopenExpired =
      t.status === 'resolved' && isReopenExpired(t.resolved_at, t.updated_at);
    return (
      <main className="portal-wrap">
        <DraftCleaner committedIds={committedIds} disabled={hasError} />
        <Link href={path}>← My tickets</Link>
        {head}
        <h1>
          #{t.ticket_number} &middot; {t.subject}
        </h1>
        <p className="portal-meta">
          <span>{statusLabel(t.status, 'customer', t.closed_by)}</span>
          {t.created_at && (
            <>
              {' · Opened '}
              <time dateTime={t.created_at}>
                {formatUtcTimestamp(t.created_at)}
              </time>
            </>
          )}
          {' · Updated '}
          <time dateTime={t.updated_at}>
            {formatUtcTimestamp(t.updated_at)}
          </time>
        </p>
        {Boolean(t.transcript.length || t.search_history.length) && (
          <details className="portal-panel">
            <summary>Assistant conversation and searches</summary>
            {t.transcript.map((m, i) => (
              <p key={i}>
                <strong>{transcriptRoleLabel(m.role, 'customer')}</strong>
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
                    ? 'Status update'
                    : 'You'}
              </strong>{' '}
              ·{' '}
              <time dateTime={r.created_at}>
                {formatUtcTimestamp(r.created_at)}
              </time>
              <p>{r.body}</p>
            </article>
          ))}
          {t.status !== 'resolved' ? (
            <>
              <Operation action="reply" ticket={t.id}>
                <label>
                  Reply
                  <DraftField
                    as="textarea"
                    name="body"
                    storageKey={`cq-draft:customer:ticket:${t.id}:reply`}
                    committedIds={committedIds}
                    hasError={hasError}
                    required
                    maxLength={8000}
                    rows={4}
                  />
                </label>
                <button type="submit">Send reply</button>
              </Operation>
              <Operation action="close" ticket={t.id}>
                <button type="submit" className="portal-secondary-btn">
                  Close ticket – my issue is solved
                </button>
              </Operation>
            </>
          ) : (
            <div className="portal-resolved-actions">
              <p>
                Reopening a ticket counts toward your company&rsquo;s
                5-active-ticket limit and is available for 30 days after
                resolution.
              </p>
              {reopenExpired ? (
                <p>
                  {errorText.reopen_expired}{' '}
                  <Link href="/ask">Ask the documentation assistant</Link>.
                </p>
              ) : (
                <Operation action="reopen" ticket={t.id}>
                  <button type="submit">Reopen ticket</button>
                </Operation>
              )}
            </div>
          )}
        </section>
      </main>
    );
  }

  const page =
    typeof query.page === 'string' && /^\d{1,6}$/.test(query.page)
      ? Number(query.page)
      : 0;
  const status =
    typeof query.status === 'string' &&
    ['open', 'waiting', 'resolved'].includes(query.status)
      ? query.status
      : '';
  const tickets = await ticketList(user, false, page, status);
  const requestedConversation =
    typeof query.conversation === 'string' ? query.conversation : '';

  let composerNode: React.ReactNode = null;
  if (requestedConversation) {
    const [conv] = uuid.test(requestedConversation)
      ? await rows<{
          id: string;
          messages: Context['transcript'];
          search_history: Context['search_history'];
        }>('docs_conversations', {
          select: 'id,messages,search_history',
          id: 'eq.' + requestedConversation,
          tenant_id: 'eq.' + user.tenantId,
          user_id: 'eq.' + user.userId,
          escalation_allowed: 'eq.true',
        })
      : [];

    if (!conv) {
      composerNode = (
        <p className="portal-alert" role="alert">
          {errorText.ask_first}
        </p>
      );
    } else {
      const [existing] = await rows<{
        id: string;
        ticket_number: number;
        subject: string;
        status: TicketStatus;
        closed_by: 'customer' | 'staff' | null;
      }>('support_tickets', {
        select: 'id,ticket_number,subject,status,closed_by',
        tenant_id: 'eq.' + user.tenantId,
        user_id: 'eq.' + user.userId,
        conversation_id: 'eq.' + requestedConversation,
        limit: '1',
      });

      if (existing) {
        composerNode = (
          <section className="portal-panel">
            <h2>Ticket already open for this conversation</h2>
            <p>
              This assistant conversation is already linked to{' '}
              <Link href={'/support?ticket=' + existing.id}>
                #{existing.ticket_number} &middot; {existing.subject}
              </Link>{' '}
              ({statusLabel(existing.status, 'customer', existing.closed_by)}).
            </p>
          </section>
        );
      } else {
        const activeTickets = await rows<{ id: string }>('support_tickets', {
          select: 'id',
          tenant_id: 'eq.' + user.tenantId,
          status: 'neq.resolved',
          limit: '5',
        });

        if (activeTickets.length >= 5) {
          composerNode = (
            <section className="portal-panel">
              <p className="portal-alert" role="alert">
                {errorText.active_limit}
              </p>
            </section>
          );
        } else {
          const querySubject =
            typeof query.q === 'string' ? normalizeSubject(query.q) : '';
          const initialSubject =
            querySubject ||
            subjectFromConversation(conv.search_history, conv.messages);
          composerNode = (
            <TicketComposer
              conversation={requestedConversation}
              initialSubject={initialSubject}
              hasError={hasError}
            />
          );
        }
      }
    }
  }

  return (
    <main className="portal-wrap">
      <h1>My support tickets</h1>
      {head}
      <p>
        <Link href="/ask">Ask the documentation assistant</Link>
      </p>
      {composerNode}
      <section className="portal-panel">
        <form className="portal-filter">
          <label>
            Ticket status{' '}
            <select name="status" defaultValue={status}>
              <option value="">All statuses</option>
              <option value="open">Open</option>
              <option value="waiting">Waiting on you</option>
              <option value="resolved">Resolved / Closed</option>
            </select>
          </label>{' '}
          <button>Filter</button>
        </form>
        {tickets.length === 0 ? (
          <p>No tickets match this view.</p>
        ) : (
          <ul>
            {tickets.slice(0, 25).map((t) => (
              <li key={t.id}>
                <Link href={path + '?ticket=' + t.id}>
                  #{t.ticket_number} &middot; {t.subject}
                </Link>{' '}
                · {statusLabel(t.status, 'customer', t.closed_by)} ·{' '}
                <time dateTime={t.updated_at}>
                  {formatUtcTimestamp(t.updated_at)}
                </time>
              </li>
            ))}
          </ul>
        )}
        <nav>
          {page > 0 && (
            <Link
              href={
                path +
                '?page=' +
                (page - 1) +
                (status ? '&status=' + status : '')
              }
            >
              Previous page
            </Link>
          )}
          {tickets.length > 25 && (
            <Link
              href={
                path +
                '?page=' +
                (page + 1) +
                (status ? '&status=' + status : '')
              }
            >
              Next page
            </Link>
          )}
        </nav>
      </section>
    </main>
  );
}
