import Link from 'next/link';
import { SignOut } from '@/components/sign-out';
import { notFound } from 'next/navigation';
import { getSupportSession } from '@/lib/auth';
import { errorText, rows, staffFor, uuid, type Context } from '@/lib/tickets';
import { SignIn, type Query } from '../../support/workspace';
type Gap = {
  id: string;
  reason: string;
  created_at: string;
  status: string;
  area: string;
  intent: string;
  ticket_id: string | null;
  conversation_id: string | null;
  reviewed_at: string | null;
  reviewed_question: string | null;
  pr_url: string | null;
  topic_url: string | null;
};
const fields =
  'id,reason,created_at,status,area,intent,ticket_id,conversation_id,reviewed_at,reviewed_question,pr_url,topic_url';
export const dynamic = 'force-dynamic';
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Query>;
}) {
  const user = await getSupportSession(),
    query = await searchParams;
  if (!user) return <SignIn staff query={{}} returnTo="/admin/doc-gaps" />;
  if (!(await staffFor(user))) notFound();
  const id = typeof query.gap === 'string' ? query.gap : '';
  if (id && !uuid.test(id)) notFound();
  const page =
    typeof query.page === 'string' && /^\d{1,6}$/.test(query.page)
      ? Number(query.page)
      : 0;
  const filters: Record<string, string> = id
    ? { id: 'eq.' + id }
    : {
        order: 'created_at.desc,id.desc',
        offset: String(page * 25),
        limit: '26',
      };
  const gaps = await rows<Gap>('doc_gaps', { select: fields, ...filters });
  if (id && !gaps[0]) notFound();
  const g = id ? gaps[0] : null;
  const source = g?.conversation_id
    ? (
        await rows<{ messages: Context['transcript'] }>('docs_conversations', {
          id: 'eq.' + g.conversation_id,
          select: 'messages',
        })
      )[0]
    : null;
  return (
    <main className="portal-wrap">
      <nav>
        <Link href="/admin">Support dashboard</Link>
        <SignOut />
      </nav>
      <h1>Documentation gaps</h1>
      {typeof query.error === 'string' &&
        Object.hasOwn(errorText, query.error) && (
          <p role="alert">{errorText[query.error]}</p>
        )}
      {g ? (
        <>
          <Link href="/admin/doc-gaps">All gaps</Link>
          <section className="portal-panel">
            <h2>
              {g.area} · {g.intent}
            </h2>
            <p>
              {g.reason} ·{' '}
              {g.reviewed_at && g.status === 'open' ? 'Approved' : g.status}
            </p>
            {g.ticket_id && (
              <p>
                <Link href={'/admin/tickets/' + g.ticket_id}>
                  Review ticket and staff resolution
                </Link>
              </p>
            )}
            {source && (
              <details>
                <summary>Private assistant conversation</summary>
                {source.messages.map((m, i) => (
                  <article key={i}>
                    <strong>{m.role}</strong>
                    <p>{m.content}</p>
                  </article>
                ))}
              </details>
            )}
            {g.pr_url && (
              <p>
                <a href={g.pr_url}>Documentation pull request</a>
              </p>
            )}
            {g.status === 'published' && g.topic_url && (
              <p>
                <Link href={g.topic_url}>Published documentation</Link>
              </p>
            )}
            {g.status === 'pr_opened' && (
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
            )}
            {g.reviewed_question && <p>{g.reviewed_question}</p>}
            {g.status === 'open' && !g.reviewed_at && (
              <>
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
                    />
                  </label>
                  <label>
                    Verified code references, one per line
                    <textarea
                      name="refs"
                      required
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
                <form method="post" action="/api/tickets/gaps">
                  <input name="gap" type="hidden" value={g.id} />
                  <button name="action" value="ignore">
                    Dismiss gap
                  </button>
                </form>
              </>
            )}
          </section>
        </>
      ) : (
        <section className="portal-panel">
          {gaps.length === 0 ? (
            <p>No documentation gaps are queued.</p>
          ) : (
            <ul>
              {gaps.slice(0, 25).map((row) => (
                <li key={row.id}>
                  <Link href={'/admin/doc-gaps?gap=' + row.id}>
                    {row.area} · {row.intent}
                  </Link>{' '}
                  · {row.reason} ·{' '}
                  {row.reviewed_at && row.status === 'open'
                    ? 'Approved'
                    : row.status}
                </li>
              ))}
            </ul>
          )}
          <nav>
            {page > 0 && (
              <Link href={'/admin/doc-gaps?page=' + (page - 1)}>
                Previous page
              </Link>
            )}
            {gaps.length > 25 && (
              <Link href={'/admin/doc-gaps?page=' + (page + 1)}>Next page</Link>
            )}
          </nav>
        </section>
      )}
    </main>
  );
}
