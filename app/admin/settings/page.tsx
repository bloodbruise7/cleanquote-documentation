import Link from 'next/link';
import { SignOut } from '@/components/sign-out';
import { notFound } from 'next/navigation';
import { getSupportSession } from '@/lib/auth';
import { errorText, rows, staffFor, type Staff } from '@/lib/tickets';
import { SignIn, type Query } from '../../support/workspace';
export const dynamic = 'force-dynamic';
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Query>;
}) {
  const user = await getSupportSession(),
    query = await searchParams;
  if (!user) return <SignIn staff query={{}} returnTo="/admin/settings" />;
  if ((await staffFor(user))?.role !== 'owner') notFound();
  const members = await rows<Staff>('support_staff', {
    select: 'user_id,email,role,receive_ticket_emails',
    order: 'email.asc',
  });
  const issues = await rows<{
    id: string;
    ticket_id: string;
    state: string;
    last_error: string;
  }>('support_notifications', {
    select: 'id,ticket_id,state,last_error',
    state: 'in.(failed,unknown)',
    order: 'next_attempt.desc',
    limit: '25',
  });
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
      <section className="portal-panel">
        <h2>Staff access and ticket email</h2>
        {members.map((m) => (
          <article key={m.user_id}>
            <strong>{m.email}</strong> · {m.role}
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
              {m.user_id !== user.userId && (
                <button name="action" value="remove">
                  Remove staff member
                </button>
              )}
            </form>
          </article>
        ))}
        <form method="post" action="/api/tickets" className="portal-form">
          <h2>Add or update staff</h2>
          <input type="hidden" name="view" value="staff" />
          <label>
            CleanQuote user ID
            <input name="user" required />
          </label>
          <label>
            Verified staff email
            <input name="email" type="email" required />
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
              <Link href={'/admin/tickets/' + i.ticket_id}>View ticket</Link>
              <p>
                {i.state} · {i.last_error}
              </p>
              <p>Delivery reference {i.id}</p>
            </article>
          ))}
        </section>
      )}
    </main>
  );
}
