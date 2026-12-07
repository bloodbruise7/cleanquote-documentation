export type NotificationEventType =
  | 'created'
  | 'received'
  | 'reply'
  | 'status'
  | 'assigned'
  | 'closed'
  | 'reopened'
  | 'update';

export type NotificationJob = {
  id: string;
  claim: string;
  attempts: number;
  ticket_id: string;
  ticket_number: number;
  message_count: number;
  recipient: string;
  audience: 'staff' | 'customer';
  event_key?: string;
  event_type?: string;
  coalesced_count?: number;
};

export type NotificationContext = {
  /** Staff-only fields; always ignored when rendering customer email. */
  subject?: string | null;
  tenantId?: string | null;
  messageText?: string | null;
  area?: string | null;
  intent?: string | null;
  /** Controlled status enum ('open' | 'waiting' | 'resolved'). */
  ticketStatus?: string | null;
};

export type RenderedNotification = {
  subject: string;
  text: string;
  html: string;
  href: string;
};

export const MAX_STAFF_MESSAGE_CHARS = 1000;
const MAX_HEADER_SUBJECT_CHARS = 100;
const TAXONOMY_RE = /^[a-z-]{1,30}$/;

const EVENT_TYPE_MAP: Record<string, NotificationEventType> = {
  created: 'created',
  received: 'received',
  reply: 'reply',
  status: 'status',
  assigned: 'assigned',
  closed: 'closed',
  close: 'closed',
  reopened: 'reopened',
  reopen: 'reopened',
  update: 'update',
};

export const CUSTOMER_REPLY_NOTICE =
  'Replying to this email reaches the support inbox, but does not add to the ticket. Sign in to the help center to reply.';

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function resolveEventType(
  job: Pick<NotificationJob, 'event_type' | 'event_key'>,
): NotificationEventType {
  if (typeof job.event_type === 'string' && Object.hasOwn(EVENT_TYPE_MAP, job.event_type)) {
    return EVENT_TYPE_MAP[job.event_type];
  }
  if (typeof job.event_key === 'string') {
    const prefix = job.event_key.split(':', 1)[0];
    if (Object.hasOwn(EVENT_TYPE_MAP, prefix)) {
      return EVENT_TYPE_MAP[prefix];
    }
  }
  return 'update';
}

export function normalizeCoalescedCount(value: unknown): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

export function sanitizeTaxonomy(value: string | null | undefined): string | null {
  return typeof value === 'string' && TAXONOMY_RE.test(value) ? value : null;
}

export function truncatePlainText(
  value: string,
  maxLength = MAX_STAFF_MESSAGE_CHARS,
): string {
  const cleaned = value
    .replace(/\r\n?/g, '\n')
    // Strip ASCII control characters other than tab and newline.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  if (cleaned.length <= maxLength) return cleaned;
  return cleaned.slice(0, Math.max(1, maxLength - 1)).trimEnd() + '…';
}

function sanitizeHeaderSegment(value: string, maxLength = MAX_HEADER_SUBJECT_CHARS): string {
  const oneLine = value.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (oneLine.length <= maxLength) return oneLine;
  return oneLine.slice(0, Math.max(1, maxLength - 1)).trimEnd() + '…';
}

function renderCustomerEmail(
  job: NotificationJob,
  eventType: NotificationEventType,
  coalescedCount: number,
  ticketStatus: string | null | undefined,
  href: string,
): RenderedNotification {
  const num = Number(job.ticket_number);
  let subject: string;
  let headline: string;

  switch (eventType) {
    case 'received':
      subject = `We received your CleanQuote ticket #${num}`;
      headline = `We received your ticket #${num}.`;
      break;
    case 'reply':
      subject = `Support replied to CleanQuote ticket #${num}`;
      headline = `Support replied to ticket #${num}.`;
      break;
    case 'status':
      if (ticketStatus === 'resolved') {
        subject = `CleanQuote ticket #${num} was resolved`;
        headline = `Ticket #${num} was resolved.`;
      } else {
        subject = `Status updated on CleanQuote ticket #${num}`;
        headline = `The status of ticket #${num} was updated.`;
      }
      break;
    case 'closed':
      subject = `CleanQuote ticket #${num} was closed`;
      headline = `Ticket #${num} was closed.`;
      break;
    case 'reopened':
      subject = `CleanQuote ticket #${num} was reopened`;
      headline = `Ticket #${num} was reopened.`;
      break;
    case 'created':
      subject = `CleanQuote support ticket #${num} created`;
      headline = `Your support ticket #${num} was created.`;
      break;
    case 'assigned':
      subject = `CleanQuote support ticket #${num} assigned`;
      headline = `Ticket #${num} was assigned to support.`;
      break;
    case 'update':
    default:
      subject = `Update on CleanQuote support ticket #${num}`;
      headline = `There is an update on ticket #${num}.`;
      break;
  }

  const coalescedLine =
    coalescedCount > 1
      ? `There are ${coalescedCount} new updates on this ticket.`
      : null;
  if (coalescedCount > 1) {
    subject += ` (${coalescedCount} new updates)`;
  }

  const textLines = [
    headline,
    ...(coalescedLine ? [coalescedLine] : []),
    `Sign in to view your ticket: ${href}`,
    CUSTOMER_REPLY_NOTICE,
  ];

  const htmlParts = [
    `<h2>${escapeHtml(headline)}</h2>`,
    ...(coalescedLine ? [`<p>${escapeHtml(coalescedLine)}</p>`] : []),
    `<p><a href="${escapeHtml(href)}">Sign in to view ticket #${escapeHtml(String(num))}</a></p>`,
    `<p>${escapeHtml(CUSTOMER_REPLY_NOTICE)}</p>`,
  ];

  return {
    subject,
    text: textLines.join('\n\n'),
    html: htmlParts.join(''),
    href,
  };
}

function renderStaffEmail(
  job: NotificationJob,
  eventType: NotificationEventType,
  coalescedCount: number,
  context: NotificationContext,
  href: string,
): RenderedNotification {
  const num = Number(job.ticket_number);
  let subjectPrefix: string;
  let headline: string;

  switch (eventType) {
    case 'created':
      subjectPrefix = `New ticket #${num}`;
      headline = `New support ticket #${num} was created.`;
      break;
    case 'received':
      subjectPrefix = `Ticket #${num} received`;
      headline = `Support ticket #${num} was received.`;
      break;
    case 'reply':
      subjectPrefix = `New reply on ticket #${num}`;
      headline = `A customer replied to ticket #${num}.`;
      break;
    case 'status':
      subjectPrefix = `Status updated on ticket #${num}`;
      headline = `Ticket #${num} status was updated.`;
      break;
    case 'assigned':
      subjectPrefix = `Ticket #${num} assigned to you`;
      headline = `Ticket #${num} was assigned to you.`;
      break;
    case 'closed':
      subjectPrefix = `Ticket #${num} closed`;
      headline = `Ticket #${num} was closed by the customer.`;
      break;
    case 'reopened':
      subjectPrefix = `Ticket #${num} reopened`;
      headline = `Ticket #${num} was reopened by the customer.`;
      break;
    case 'update':
    default:
      subjectPrefix = `Update on ticket #${num}`;
      headline = `Ticket #${num} has a new update.`;
      break;
  }

  const ticketSubject =
    typeof context.subject === 'string' && context.subject.trim()
      ? sanitizeHeaderSegment(context.subject, 180)
      : null;
  const businessId =
    typeof context.tenantId === 'string' && context.tenantId.trim()
      ? sanitizeHeaderSegment(context.tenantId, 128)
      : null;
  const messagePreview =
    typeof context.messageText === 'string' && context.messageText.trim()
      ? truncatePlainText(context.messageText, MAX_STAFF_MESSAGE_CHARS)
      : null;

  const area = sanitizeTaxonomy(context.area);
  const intent = sanitizeTaxonomy(context.intent);
  const countText = `The assistant conversation contains ${Number(job.message_count)} messages.`;
  const assistantLine =
    area && intent
      ? `Documentation area: ${area}. Customer goal: ${intent}. ${countText}`
      : countText;

  const coalescedLine =
    coalescedCount > 1
      ? `There are ${coalescedCount} new updates on this ticket.`
      : null;

  let subject = `[CleanQuote Support] ${subjectPrefix}`;
  if (coalescedCount > 1) subject += ` (${coalescedCount} new updates)`;
  if (ticketSubject) {
    subject += `: ${sanitizeHeaderSegment(ticketSubject, MAX_HEADER_SUBJECT_CHARS)}`;
  }

  const textLines: string[] = [headline];
  if (coalescedLine) textLines.push(coalescedLine);
  if (ticketSubject) textLines.push(`Subject: ${ticketSubject}`);
  if (businessId) textLines.push(`Business ID: ${businessId}`);
  if (messagePreview) textLines.push(`Latest message:\n${messagePreview}`);
  textLines.push(assistantLine);
  textLines.push(`Open in staff portal: ${href}`);

  const htmlParts: string[] = [`<h2>${escapeHtml(headline)}</h2>`];
  if (coalescedLine) htmlParts.push(`<p>${escapeHtml(coalescedLine)}</p>`);
  if (ticketSubject) {
    htmlParts.push(`<p><strong>Subject:</strong> ${escapeHtml(ticketSubject)}</p>`);
  }
  if (businessId) {
    htmlParts.push(`<p><strong>Business ID:</strong> ${escapeHtml(businessId)}</p>`);
  }
  if (messagePreview) {
    htmlParts.push(
      `<p><strong>Latest message:</strong></p><blockquote style="white-space:pre-wrap">${escapeHtml(messagePreview)}</blockquote>`,
    );
  }
  htmlParts.push(`<p>${escapeHtml(assistantLine)}</p>`);
  htmlParts.push(
    `<p><a href="${escapeHtml(href)}">Open ticket #${escapeHtml(String(num))} in staff portal</a></p>`,
  );

  return {
    subject,
    text: textLines.join('\n\n'),
    html: htmlParts.join(''),
    href,
  };
}

export function renderNotification(
  job: NotificationJob,
  context: NotificationContext,
  origin: string,
): RenderedNotification {
  const eventType = resolveEventType(job);
  const coalescedCount = normalizeCoalescedCount(job.coalesced_count);
  const url = new URL(job.audience === 'staff' ? '/admin' : '/support', origin);
  url.searchParams.set('ticket', job.ticket_id);

  if (job.audience === 'customer') {
    return renderCustomerEmail(
      job,
      eventType,
      coalescedCount,
      context.ticketStatus,
      url.href,
    );
  }
  return renderStaffEmail(job, eventType, coalescedCount, context, url.href);
}
