import { timingSafeEqual } from 'node:crypto';
import { configuredOrigin, privateHeaders } from '@/lib/auth';
import { docsDb } from '@/lib/db';
import {
  renderNotification,
  resolveEventType,
  type CustomerReceipt,
  type NotificationContext,
  type NotificationJob,
} from '@/lib/ticket-email';
import { emailAddress, rpc, uuid } from '@/lib/tickets';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

async function fetchJsonRow<T>(path: string): Promise<T | null> {
  try {
    const res = await docsDb(path);
    if (!res.ok) return null;
    const rows = await res.json();
    return Array.isArray(rows) && rows.length > 0 ? (rows[0] as T) : null;
  } catch {
    return null;
  }
}

async function loadReplyPreview(
  job: NotificationJob,
  eventType: string,
): Promise<string | null> {
  if (eventType === 'reply' && typeof job.event_key === 'string') {
    const replyId = job.event_key.slice('reply:'.length);
    if (uuid.test(replyId)) {
      const exact = await fetchJsonRow<{ body?: string }>(
        'support_replies?' +
          new URLSearchParams({
            id: 'eq.' + replyId,
            ticket_id: 'eq.' + job.ticket_id,
            select: 'body',
            limit: '1',
          }),
      );
      if (exact?.body) return exact.body;
    }
  }

  const order =
    eventType === 'created' ? 'created_at.asc,id.asc' : 'created_at.desc,id.desc';
  const row = await fetchJsonRow<{ body?: string }>(
    'support_replies?' +
      new URLSearchParams({
        ticket_id: 'eq.' + job.ticket_id,
        select: 'body',
        order,
        limit: '1',
      }),
  );
  return row?.body ?? null;
}

// The "received" receipt echoes the customer's own subject and first message.
// It is loaded only when the ticket's customer_email (the signed-in address
// that opened it) is this notification's recipient; anything else gets the
// content-free email.
async function loadCustomerReceipt(job: NotificationJob): Promise<CustomerReceipt | null> {
  const [ticket, first] = await Promise.all([
    fetchJsonRow<{
      subject?: string;
      status?: string;
      created_at?: string;
      customer_email?: string;
    }>(
      'support_tickets?' +
        new URLSearchParams({
          id: 'eq.' + job.ticket_id,
          select: 'subject,status,created_at,customer_email',
          limit: '1',
        }),
    ),
    fetchJsonRow<{ body?: string }>(
      'support_replies?' +
        new URLSearchParams({
          ticket_id: 'eq.' + job.ticket_id,
          author_role: 'eq.customer',
          select: 'body',
          order: 'created_at.asc,id.asc',
          limit: '1',
        }),
    ),
  ]);
  if (
    !ticket ||
    typeof ticket.customer_email !== 'string' ||
    typeof job.recipient !== 'string' ||
    ticket.customer_email.trim().toLowerCase() !== job.recipient.trim().toLowerCase()
  )
    return null;
  return {
    subject: ticket.subject ?? null,
    status: ticket.status ?? null,
    submittedAt: ticket.created_at ?? null,
    messageText: first?.body ?? null,
  };
}

async function loadContext(job: NotificationJob): Promise<NotificationContext> {
  const eventType = resolveEventType(job);

  // Customer emails never include the business ID, the assistant transcript or
  // the documentation taxonomy, and never anyone else's text. The one exception
  // to "no ticket text" is the "received" receipt above, which shows customers
  // their own subject and message. Status events fetch only the status enum.
  if (job.audience === 'customer') {
    if (eventType === 'received') return { receipt: await loadCustomerReceipt(job) };
    if (eventType !== 'status') return {};
    const ticket = await fetchJsonRow<{ status?: string }>(
      'support_tickets?' +
        new URLSearchParams({
          id: 'eq.' + job.ticket_id,
          select: 'status',
          limit: '1',
        }),
    );
    return { ticketStatus: ticket?.status ?? null };
  }

  const [ticket, messageText, gap] = await Promise.all([
    fetchJsonRow<{ subject?: string; tenant_id?: string; status?: string }>(
      'support_tickets?' +
        new URLSearchParams({
          id: 'eq.' + job.ticket_id,
          select: 'subject,tenant_id,status',
          limit: '1',
        }),
    ),
    loadReplyPreview(job, eventType),
    fetchJsonRow<{ area?: string; intent?: string }>(
      'doc_gaps?' +
        new URLSearchParams({
          ticket_id: 'eq.' + job.ticket_id,
          reason: 'eq.ticket_escalation',
          select: 'area,intent',
          limit: '1',
        }),
    ),
  ]);

  return {
    subject: ticket?.subject ?? null,
    tenantId: ticket?.tenant_id ?? null,
    ticketStatus: ticket?.status ?? null,
    messageText,
    area: gap?.area ?? null,
    intent: gap?.intent ?? null,
  };
}

async function deliver(
  job: NotificationJob,
  config: { key: string; from: string; replyTo: string | null; origin: string },
) {
  let state = 'unknown',
    error: string | null = null;
  let providerMessageId: string | null = null;
  let delay = Math.min(3600, Math.pow(2, job.attempts) * 30);
  try {
    const context = await loadContext(job);
    const rendered = renderNotification(job, context, config.origin);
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
        subject: rendered.subject,
        content: [
          {
            type: 'text/plain',
            value: rendered.text,
          },
          {
            type: 'text/html',
            value: rendered.html,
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
        const rawRetryAfter = result.headers.get('retry-after');
        const retryAfter =
          rawRetryAfter !== null && rawRetryAfter.trim() !== ''
            ? Number(rawRetryAfter)
            : NaN;
        if (Number.isFinite(retryAfter) && retryAfter > 0)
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
  const record = () =>
    docsDb('support_notifications?' + filters, {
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
  let res = await record();
  if (res.status === 409 && state === 'pending') {
    // A newer pending notification for the same ticket, recipient and
    // audience was queued while this one was sending, so this retry would
    // break the one-pending-row rule (support_notifications_pending_coalesce).
    // The newer row carries the latest state of the ticket and will deliver;
    // retire this one instead of leaving it stuck in 'sending'. The
    // coalesce-retry trigger folds this row's 'assigned' event and update
    // count into the newer row (20261208090400_review_assistant_email.sql).
    state = 'cancelled';
    error = (error ? error + '; ' : '') + 'superseded by newer pending notification';
    res = await record();
  }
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
    const jobs = await rpc<NotificationJob[]>('support_claim', {});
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
