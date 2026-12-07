import Link from 'next/link';
import { SignOut } from '@/components/sign-out';
import { notFound } from 'next/navigation';
import { type SupportSession } from '@/lib/auth';
import {
  errorText,
  uuid,
  rows,
  thread,
  ticketList,
  type Staff,
} from '@/lib/tickets';
import { Verification } from './verification';

export type Query = Record<string, string | string[] | undefined>;
type Scope = { user: SupportSession; member: Staff | null; query: Query };
function Field({ name, value }: { name: string; value: string }) {
  return <input type="hidden" name={name} value={value} />;
}
function Operation({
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
function TicketComposer({ conversation }: { conversation: string }) {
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
          <input name="subject" required maxLength={180} />
        </label>
        <label>
          How can we help?
          <textarea name="body" required maxLength={8000} rows={5} />
        </label>
        {key ? (
          <Verification siteKey={key} />
        ) : (
          <p role="status">Ticket verification is temporarily unavailable.</p>
        )}
        <button disabled={!key}>Submit ticket</button>
      </Operation>
    </section>
  );
}
export async function Workspace({ user, member, query }: Scope) {
  const staff = Boolean(member),
    path = staff ? '/admin' : '/support';
  const members = staff
    ? await rows<Staff>('support_staff', {
        select: 'user_id,email,role',
        order: 'email.asc',
      })
    : [];
  const error =
    typeof query.error === 'string' && Object.hasOwn(errorText, query.error)
      ? errorText[query.error]
      : null;
  const head = (
    <>
      <SignOut />
      {error && (
        <p className="portal-alert" role="alert">
          {error}
        </p>
      )}
    </>
  );
  if (typeof query.ticket === 'string') {
    const data = await thread(user, staff, query.ticket);
    if (!data) notFound();
    const { ticket: t, replies } = data;
    return (
      <main className="portal-wrap">
        <Link href={path}>← {staff ? 'Support dashboard' : 'My tickets'}</Link>
        {head}
        <h1>
          #{t.ticket_number} &middot; {t.subject}
        </h1>
        <p>
          {t.status} · {t.customer_email}
        </p>
        {staff && (
          <section className="portal-panel">
            <h2>Manage ticket</h2>
            <Operation staff action="status" ticket={t.id}>
              <label>
                Status
                <select name="value" defaultValue={t.status}>
                  <option value="open">Open</option>
                  <option value="waiting">Waiting for customer</option>
                  <option value="resolved">Resolved</option>
                </select>
              </label>
              <label>
                Final resolution (when resolving)
                <textarea name="resolution" maxLength={8000} rows={3} />
              </label>
              <label>
                <input type="checkbox" name="flag" /> Flag for documentation
                when resolving
              </label>
              <button>Update status</button>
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
              <button>Save assignment</button>
            </Operation>
            {t.docs_flagged ? (
              <p>Flagged for documentation review.</p>
            ) : (
              t.status === 'resolved' && (
                <Operation staff action="flag" ticket={t.id}>
                  <button>Flag for documentation review</button>
                </Operation>
              )
            )}
          </section>
        )}
        {Boolean(t.transcript.length || t.search_history.length) && (
          <details className="portal-panel">
            <summary>Assistant conversation and searches</summary>
            {t.transcript.map((m, i) => (
              <p key={i}>
                <strong>{m.role}</strong>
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
                {r.author_role === 'staff' ? 'CleanQuote support' : 'Customer'}
              </strong>{' '}
              ·{' '}
              <time>
                {new Date(r.created_at).toLocaleString('en-US', {
                  timeZone: 'UTC',
                })}{' '}
                UTC
              </time>
              <p>{r.body}</p>
            </article>
          ))}
          {t.status !== 'resolved' && (
            <Operation action="reply" ticket={t.id} staff={staff}>
              <label>
                Reply
                <textarea name="body" required maxLength={8000} rows={4} />
              </label>
              <button>Send reply</button>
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
  const status =
    typeof query.status === 'string' &&
    ['open', 'waiting', 'resolved'].includes(query.status)
      ? query.status
      : '';
  const tickets = await ticketList(user, staff, page, status);
  const requestedConversation =
    typeof query.conversation === 'string' && !staff ? query.conversation : '';
  const eligible =
    'tenantId' in user &&
    uuid.test(requestedConversation) &&
    (
      await rows<{ id: string }>('docs_conversations', {
        select: 'id',
        id: 'eq.' + requestedConversation,
        tenant_id: 'eq.' + user.tenantId,
        user_id: 'eq.' + user.userId,
        escalation_allowed: 'eq.true',
      })
    ).length === 1;
  return (
    <main className="portal-wrap">
      <h1>{staff ? 'Support dashboard' : 'My support tickets'}</h1>
      {head}
      {!staff && (
        <p>
          <Link href="/ask">Ask the documentation assistant</Link>
        </p>
      )}
      {eligible && <TicketComposer conversation={requestedConversation} />}
      {requestedConversation && !eligible && <p>{errorText.ask_first}</p>}
      <section className="portal-panel">
        <form className="portal-filter">
          <label>
            Ticket status{' '}
            <select name="status" defaultValue={status}>
              <option value="">All statuses</option>
              <option value="open">Open</option>
              <option value="waiting">Waiting for customer</option>
              <option value="resolved">Resolved</option>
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
                <Link
                  href={
                    staff ? '/admin/tickets/' + t.id : path + '?ticket=' + t.id
                  }
                >
                  #{t.ticket_number} &middot; {t.subject}
                </Link>{' '}
                · {t.status}
                {staff && ' · ' + t.customer_email}
              </li>
            ))}
          </ul>
        )}
        <nav>
          {page > 0 && (
            <Link href={path + '?page=' + (page - 1) + '&status=' + status}>
              Previous page
            </Link>
          )}
          {tickets.length > 25 && (
            <Link href={path + '?page=' + (page + 1) + '&status=' + status}>
              Next page
            </Link>
          )}
        </nav>
      </section>

      {staff && (
        <nav>
          <Link href="/admin/doc-gaps">Documentation gaps</Link>
          {member?.role === 'owner' && (
            <Link href="/admin/settings">Support settings</Link>
          )}
        </nav>
      )}
    </main>
  );
}
