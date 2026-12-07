import { timingSafeEqual } from 'node:crypto';
import { configuredOrigin, privateHeaders } from '@/lib/auth';
import { docsDb } from '@/lib/db';
import { emailAddress, rpc } from '@/lib/tickets';

type Job = {
  id: string;
  claim: string;
  attempts: number;
  ticket_id: string;
  ticket_number: number;
  message_count: number;
  recipient: string;
  audience: 'staff' | 'customer';
};
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
async function assistantSummary(job: Job) {
  const count =
    'The assistant conversation contains ' +
    Number(job.message_count) +
    ' messages.';
  const filters = new URLSearchParams({
    ticket_id: 'eq.' + job.ticket_id,
    reason: 'eq.ticket_escalation',
    select: 'area,intent',
    limit: '1',
  });
  try {
    const res = await docsDb('doc_gaps?' + filters);
    if (!res.ok) return count;
    const [gap] = await res.json();
    // Only database-enumerated categories may appear in email. Keep raw
    // assistant responses and the customer's original request in the portal.
    if (
      !gap ||
      !/^[a-z-]{1,30}$/.test(gap.area) ||
      !/^[a-z-]{1,30}$/.test(gap.intent)
    )
      return count;
    return (
      'Documentation area: ' +
      gap.area +
      '. Customer goal: ' +
      gap.intent +
      '. ' +
      count
    );
  } catch {
    return count;
  }
}
async function deliver(
  job: Job,
  config: { key: string; from: string; replyTo: string | null; origin: string },
) {
  let state = 'unknown',
    error: string | null = null;
  let providerMessageId: string | null = null;
  let delay = Math.min(3600, Math.pow(2, job.attempts) * 30);
  try {
    const href = new URL(
      job.audience === 'staff' ? '/admin/tickets/' + job.ticket_id : '/support',
      config.origin,
    );
    if (job.audience === 'customer')
      href.searchParams.set('ticket', job.ticket_id);
    const title = 'CleanQuote support ticket #' + Number(job.ticket_number);
    const context =
      job.audience === 'staff'
        ? (await assistantSummary(job)) +
          ' The customer request and conversation are available in the staff portal.'
        : 'Sign in to read your ticket update.';
    const result = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: {
        Authorization: 'Bearer ' + config.key,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: { email: config.from, name: 'CleanQuote Support' },
        // The sender is on an authenticated sending subdomain without a
        // mailbox. Replies go to the configured support inbox instead.
        ...(config.replyTo ? { reply_to: { email: config.replyTo } } : {}),
        personalizations: [
          {
            to: [{ email: job.recipient }],
            custom_args: { support_delivery: job.id },
          },
        ],
        subject: title,
        content: [
          {
            type: 'text/plain',
            value: title + '\n' + context + '\n' + href.href,
          },
          {
            type: 'text/html',
            value:
              '<h2>' +
              title +
              '</h2><p>' +
              context +
              '</p><p><a href="' +
              href.href +
              '">Open ticket</a></p>',
          },
        ],
      }),
    });
    if (result.status === 202) {
      state = 'accepted';
      providerMessageId = result.headers.get('x-message-id');
    } else {
      error = 'SendGrid HTTP ' + result.status;
      if (result.status === 429 || result.status >= 500) {
        state = job.attempts < 8 ? 'pending' : 'failed';
        const retryAfter = Number(result.headers.get('retry-after'));
        if (Number.isFinite(retryAfter))
          delay = Math.max(delay, Math.min(86400, retryAfter));
      } else state = 'failed';
    }
  } catch {
    error = 'Provider receipt unavailable';
  }
  const filters = new URLSearchParams({
    id: 'eq.' + job.id,
    claim: 'eq.' + job.claim,
    state: 'eq.sending',
    select: 'id',
  });
  const res = await docsDb('support_notifications?' + filters, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      state,
      claim: null,
      last_error: error,
      provider_message_id: providerMessageId,
      next_attempt: new Date(Date.now() + delay * 1000).toISOString(),
    }),
  });
  if (!res.ok || (await res.json()).length !== 1)
    throw new Error('Delivery receipt could not be recorded.');
  return state;
}
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const expected = Buffer.from('Bearer ' + (secret ?? ''));
  const supplied = Buffer.from(req.headers.get('authorization') ?? '');
  if (
    !secret ||
    supplied.length !== expected.length ||
    !timingSafeEqual(supplied, expected)
  )
    return new Response('Forbidden', { status: 403, headers: privateHeaders });
  try {
    const origin = configuredOrigin(process.env.DOCS_ORIGIN),
      key = process.env.SENDGRID_API_KEY,
      from = process.env.SUPPORT_FROM_EMAIL,
      replyTo = process.env.SUPPORT_REPLY_TO_EMAIL || null;
    if (
      !key ||
      !from ||
      !emailAddress.test(from) ||
      (replyTo !== null && !emailAddress.test(replyTo))
    )
      throw new Error('Missing provider configuration');
    const jobs = await rpc<Job[]>('support_claim', {});
    const results = await Promise.allSettled(
      jobs.map((job) => deliver(job, { origin, key, from, replyTo })),
    );
    const needsReview = results.filter(
      (r) =>
        r.status === 'rejected' ||
        r.value === 'unknown' ||
        r.value === 'failed',
    ).length;
    return Response.json(
      { claimed: jobs.length, needsReview },
      { status: needsReview ? 503 : 200, headers: privateHeaders },
    );
  } catch {
    return new Response('Notification processing unavailable.', {
      status: 503,
      headers: privateHeaders,
    });
  }
}
export const POST = GET;
