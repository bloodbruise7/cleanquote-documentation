import Link from 'next/link';
import { SignOut } from '@/components/sign-out';
import { notFound } from 'next/navigation';
import { getSupportSession } from '@/lib/auth';
import { NotStaffNotice } from '@/lib/staff-enrollment';
import {
  type DeliveryIssue,
  type OwnerBinding,
  type RecentSignin,
} from '@/lib/staff-settings';
import { errorText, rows, rpc, staffFor, type Staff } from '@/lib/tickets';
import { SignIn, type Query } from '../../support/workspace';

export const dynamic = 'force-dynamic';
export const metadata = {
  title: 'Support settings',
  robots: { index: false, follow: false },
};

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Query>;
}) {
  const user = await getSupportSession(),
    query = await searchParams;
  if (!user) return <SignIn staff query={{}} returnTo="/admin/settings" />;
  const member = await staffFor(user);
  if (!member) return <NotStaffNotice user={user} />;
  if (member.role !== 'owner') notFound();

  const search = typeof query.q === 'string' ? query.q.trim().slice(0, 120) : '';

  const [members, recipients, binding, issues, candidates] = await Promise.all([
    rows<Staff>('support_staff', {
      select: 'user_id,email,role,receive_ticket_emails',
      order: 'email.asc',
    }),
    rows<{ email: string }>('support_recipient_emails', {
      select: 'email',
    }),
    rows<OwnerBinding>('support_owner_binding', {
      select: 'user_id',
      limit: '1',
    }),
    rows<DeliveryIssue>('support_notifications', {
      select:
        'id,ticket_id,ticket_number,recipient,audience,event_type,state,attempts,last_error,next_attempt',
      state: 'in.(failed,unknown)',
      order: 'next_attempt.desc',
      limit: '25',
    }),
    rpc<RecentSignin[]>('support_recent_signins', {
      p_actor: user.userId,
      p_search: search || null,
    }),
  ]);

  const boundOwnerId = binding[0]?.user_id ?? null;
  const ownerCount = members.filter((m) => m.role === 'owner').length;
  const recentUsers = Array.isArray(candidates) ? candidates : [];

  return (
    <main className="portal-wrap">
      <nav>
        <Link href="/admin">Support dashboard</Link>
        <SignOut />
      </nav>
      <h1>Support settings</h1>
      {typeof query.error === 'string' &&
        Object.hasOwn(errorText, query.error) && (
          <p role="alert">{errorText[query.error]}</p>
        )}
      {recipients.length === 0 && (
        <p role="alert">
          No staff members are currently configured to receive ticket alert
          emails. Enable &ldquo;Receive ticket emails&rdquo; for at least one
          staff member so new tickets and customer replies are not missed.
        </p>
      )}
      <section className="portal-panel">
        <h2>Staff access and ticket email</h2>
        {members.map((m) => {
          const isSelf = m.user_id === user.userId;
          const isBoundOwner = boundOwnerId !== null && m.user_id === boundOwnerId;
          const isLastOwner = m.role === 'owner' && ownerCount <= 1;
          const canRemove = !isSelf && !isBoundOwner && !isLastOwner;
          return (
            <article key={m.user_id}>
              <strong>{m.email}</strong> · {m.role}
              {isBoundOwner && ' · bound owner'}
              <form method="post" action="/api/tickets" className="portal-form">
                <input type="hidden" name="view" value="staff" />
                <input type="hidden" name="user" value={m.user_id} />
                <label>
                  <input
                    type="checkbox"
                    name="enabled"
                    defaultChecked={m.receive_ticket_emails}
                  />{' '}
                  Receive ticket emails
                </label>
                <button name="action" value="notify">
                  Save preference
                </button>
              </form>
              {canRemove && (
                <form
                  method="post"
                  action="/api/tickets"
                  className="portal-form"
                >
                  <input type="hidden" name="view" value="staff" />
                  <input type="hidden" name="user" value={m.user_id} />
                  <label>
                    <input type="checkbox" name="confirm" required /> Confirm
                    removal of {m.email} from support staff
                  </label>
                  <button name="action" value="remove">
                    Remove staff member
                  </button>
                </form>
              )}
            </article>
          );
        })}
      </section>

      <section className="portal-panel">
        <h2>Enroll staff from recent portal sign-ins</h2>
        <p>
          Shows up to 50 accounts that signed in to the help center recently
          (about the last day, because expired sign-ins are cleared after a
          day) and are not yet on the support staff list. If someone is
          missing, ask them to sign in again. Verified email
          addresses are resolved from their portal session automatically.
        </p>
        <form method="get" action="/admin/settings" className="portal-filter">
          <label>
            Search by email
            <input
              type="search"
              name="q"
              defaultValue={search}
              placeholder="Filter by email"
            />
          </label>
          <button>Search</button>
          {search && <Link href="/admin/settings">Clear</Link>}
        </form>
        {recentUsers.length === 0 ? (
          <p>
            No matching recent portal sign-ins found. Ask the person to sign in
            to the CleanQuote Help Center first.
          </p>
        ) : (
          recentUsers.map((candidate) => (
            <article key={candidate.user_id}>
              <strong>{candidate.email}</strong> ·{' '}
              <time>
                Last signed in{' '}
                {new Date(candidate.last_seen).toLocaleString('en-US', {
                  timeZone: 'UTC',
                })}{' '}
                UTC
              </time>
              <form method="post" action="/api/tickets" className="portal-filter">
                <input type="hidden" name="view" value="staff" />
                <input type="hidden" name="action" value="member" />
                <input type="hidden" name="user" value={candidate.user_id} />
                <button name="role" value="agent">
                  Add as agent
                </button>
                <button name="role" value="owner">
                  Add as owner
                </button>
              </form>
            </article>
          ))
        )}
      </section>

      <section className="portal-panel">
        <h2>Add or update staff by CleanQuote user ID</h2>
        <p>
          To find a CleanQuote user ID, ask the team member to sign in to the
          CleanQuote Help Center and open <code>/admin</code> or{' '}
          <code>/admin/settings</code>. The access notice displays their
          CleanQuote user ID (Auth UUID) to share with the support owner. Their
          verified email is resolved from their portal session on the server.
        </p>
        <form method="post" action="/api/tickets" className="portal-form">
          <input type="hidden" name="view" value="staff" />
          <label>
            CleanQuote user ID
            <input name="user" required />
          </label>
          <label>
            Role
            <select name="role">
              <option value="agent">Agent</option>
              <option value="owner">Owner</option>
            </select>
          </label>
          <button name="action" value="member">
            Save staff member
          </button>
        </form>
      </section>

      {issues.length > 0 && (
        <section className="portal-panel">
          <h2>Notification deliveries requiring review</h2>
          {issues.map((i) => (
            <article key={i.id}>
              <Link href={'/admin?ticket=' + i.ticket_id}>
                Ticket #{i.ticket_number}
              </Link>
              <p>
                {i.audience} · {i.event_type} · {i.recipient} · {i.state}
                {i.last_error ? ' · ' + i.last_error : ''}
              </p>
              <p>
                Delivery reference {i.id} · Attempts: {i.attempts}
              </p>
              <form method="post" action="/api/tickets" className="portal-filter">
                <input type="hidden" name="view" value="staff" />
                <input type="hidden" name="delivery" value={i.id} />
                <button name="action" value="retry_delivery">
                  Retry delivery
                </button>
                <button name="action" value="dismiss_delivery">
                  Dismiss
                </button>
              </form>
            </article>
          ))}
        </section>
      )}
    </main>
  );
}
