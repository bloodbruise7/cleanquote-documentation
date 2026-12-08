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

/**
 * The customer's own ticket, for the "received" receipt only. The drain loads it
 * only after confirming the ticket's customer_email is this notification's
 * recipient, so a customer is only ever shown what they wrote themselves.
 */
export type CustomerReceipt = {
  subject?: string | null;
  messageText?: string | null;
  /** ISO timestamp of ticket creation. */
  submittedAt?: string | null;
  /** Controlled status enum ('open' | 'waiting' | 'resolved'). */
  status?: string | null;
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
  /** Customer "received" email only; ignored for every other event and for staff. */
  receipt?: CustomerReceipt | null;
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

export const MAX_CUSTOMER_RECEIPT_CHARS = 2000;
const MAX_RECEIPT_SUBJECT_IN_HEADER = 80;

/** The response time the owner commits to (docs/decisions.md, the receipt email). */
export const CUSTOMER_REPLY_EXPECTATION = 'We usually reply within 1 business day.';

export const CUSTOMER_RECEIPT_INTRO =
  "Thanks for contacting CleanQuote support. Here's a summary of what you sent. " +
  CUSTOMER_REPLY_EXPECTATION +
  " Our reply will be in the help center, and we'll email you when it's there.";

/**
 * The receipt shows only the submission date, in US Eastern time, where
 * CleanQuote support works. A UTC date would read as the next day for a ticket
 * opened on a US evening.
 */
export const RECEIPT_DATE_TIME_ZONE = 'America/New_York';

// Matches statusLabel(status, 'customer') in lib/ticket-view.ts.
const CUSTOMER_STATUS_LABELS: Record<string, string> = {
  open: 'Open',
  waiting: 'Waiting on you',
  resolved: 'Resolved',
};

// CleanQuote brand navy and orange (the app's tailwind brand colors). Text on
// the orange button is ink, not white: white on #FF8C00 fails contrast.
const EMAIL = {
  navy: '#003366',
  orange: '#FF8C00',
  ink: '#16233a',
  muted: '#5b6b82',
  border: '#e3e8ef',
  page: '#f4f7fb',
  tint: '#FFF2E2',
  font: "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif",
};

function formatSubmitted(value: string | null | undefined): string | null {
  if (typeof value !== 'string' || !value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: RECEIPT_DATE_TIME_ZONE,
  }).format(date);
}

type ReceiptDetails = {
  subject: string | null;
  message: string | null;
  status: string | null;
  submitted: string | null;
};

function receiptDetails(receipt: CustomerReceipt | null | undefined): ReceiptDetails | null {
  if (!receipt) return null;
  const subject =
    typeof receipt.subject === 'string' && receipt.subject.trim()
      ? sanitizeHeaderSegment(receipt.subject, 180)
      : null;
  const message =
    typeof receipt.messageText === 'string' && receipt.messageText.trim()
      ? truncatePlainText(receipt.messageText, MAX_CUSTOMER_RECEIPT_CHARS)
      : null;
  if (!subject && !message) return null;
  const status =
    typeof receipt.status === 'string' && Object.hasOwn(CUSTOMER_STATUS_LABELS, receipt.status)
      ? CUSTOMER_STATUS_LABELS[receipt.status]
      : null;
  return { subject, message, status, submitted: formatSubmitted(receipt.submittedAt) };
}

/**
 * The branded, email-client-safe wrapper every help-center email uses (staff
 * and customer): table layout and inline styles only. Every argument except
 * bodyHtml is plain text and is escaped here; bodyHtml must already be escaped
 * by the caller.
 */
function brandedLayout(options: {
  title: string;
  preheader: string;
  headline: string;
  bodyHtml: string;
  href: string;
  cta: string;
  footer: string[];
}): string {
  const f = EMAIL.font;
  const href = escapeHtml(options.href);
  return [
    '<!doctype html>',
    '<html lang="en"><head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="light">',
    '<meta name="supported-color-schemes" content="light">',
    `<title>${escapeHtml(options.title)}</title>`,
    '</head>',
    `<body style="margin:0;padding:0;background:${EMAIL.page};">`,
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;font-size:1px;line-height:1px;color:${EMAIL.page};">${escapeHtml(options.preheader)}</div>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${EMAIL.page};">`,
    '<tr><td align="center" style="padding:24px 12px;">',
    // Desktop Outlook for Windows ignores max-width, so it gets a fixed 600px
    // wrapper of its own. Every other client skips these conditional comments.
    '<!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->',
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border:1px solid ${EMAIL.border};border-radius:8px;border-collapse:separate;overflow:hidden;">`,
    `<tr><td style="background:${EMAIL.navy};border-bottom:4px solid ${EMAIL.orange};padding:20px 28px;font-family:${f};">`,
    `<span style="font-size:22px;font-weight:700;color:#ffffff;letter-spacing:-0.01em;">Clean<span style="color:${EMAIL.orange};">Quote</span></span>`,
    `<span style="font-size:14px;color:#c9d6e8;">&nbsp;&nbsp;Help Center</span>`,
    '</td></tr>',
    `<tr><td style="padding:28px;font-family:${f};font-size:16px;line-height:1.55;color:${EMAIL.ink};">`,
    `<h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;font-weight:700;color:${EMAIL.navy};">${escapeHtml(options.headline)}</h1>`,
    options.bodyHtml,
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0 12px;">',
    `<tr><td align="center" bgcolor="${EMAIL.orange}" style="border-radius:6px;background:${EMAIL.orange};mso-padding-alt:13px 26px;">`,
    // Outlook ignores padding on links; mso-padding-alt pads the cell instead.
    `<a href="${href}" style="display:inline-block;padding:13px 26px;font-family:${f};font-size:16px;font-weight:700;color:${EMAIL.ink};text-decoration:none;border-radius:6px;">${escapeHtml(options.cta)}</a>`,
    '</td></tr></table>',
    `<p style="margin:0;font-size:13px;color:${EMAIL.muted};">Or open this link: <a href="${href}" style="color:${EMAIL.navy};word-break:break-all;">${href}</a></p>`,
    '</td></tr>',
    `<tr><td style="background:${EMAIL.page};border-top:1px solid ${EMAIL.border};padding:16px 28px;font-family:${f};font-size:12px;line-height:1.5;color:${EMAIL.muted};">`,
    ...options.footer.map(
      (line, i) =>
        `<p style="margin:${i < options.footer.length - 1 ? '0 0 6px' : '0'};">${escapeHtml(line)}</p>`,
    ),
    '</td></tr>',
    '</table>',
    '<!--[if mso]></td></tr></table><![endif]-->',
    '</td></tr></table>',
    '</body></html>',
  ].join('');
}

/** A label/value summary table. Labels and values are plain text. */
function detailsTable(rows: [string, string][]): string {
  if (rows.length === 0) return '';
  return [
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 0;border:1px solid ${EMAIL.border};border-radius:6px;border-collapse:separate;">`,
    ...rows.map(([label, value], i) => {
      const divider = i < rows.length - 1 ? `border-bottom:1px solid ${EMAIL.border};` : '';
      const cell = `padding:10px 14px;vertical-align:top;${divider}`;
      return (
        `<tr><td style="${cell}width:110px;background:${EMAIL.page};font-size:13px;font-weight:600;color:${EMAIL.muted};">${escapeHtml(label)}</td>` +
        `<td style="${cell}font-size:15px;color:${EMAIL.ink};word-break:break-word;">${escapeHtml(value)}</td></tr>`
      );
    }),
    '</table>',
  ].join('');
}

/** A labeled message excerpt with the orange accent bar. Both are plain text. */
function messageBlock(label: string, text: string): string {
  return (
    `<p style="margin:24px 0 8px;font-size:13px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:${EMAIL.muted};">${escapeHtml(label)}</p>` +
    `<div style="margin:0;padding:14px 16px;background:${EMAIL.tint};border-left:4px solid ${EMAIL.orange};border-radius:4px;font-size:15px;line-height:1.55;color:${EMAIL.ink};white-space:pre-wrap;word-break:break-word;">${escapeHtml(text)}</div>`
  );
}

function receiptHtml(num: number, details: ReceiptDetails): string {
  const rows: [string, string][] = [['Ticket', `#${num}`]];
  if (details.subject) rows.push(['Subject', details.subject]);
  if (details.status) rows.push(['Status', details.status]);
  if (details.submitted) rows.push(['Submitted', details.submitted]);
  const message = details.message ? messageBlock('Your message', details.message) : '';
  return `<p style="margin:0;">${escapeHtml(CUSTOMER_RECEIPT_INTRO)}</p>${detailsTable(rows)}${message}`;
}

const CUSTOMER_FOOTER = [
  CUSTOMER_REPLY_NOTICE,
  'You are receiving this because you have a support ticket in the CleanQuote Help Center.',
];

export const STAFF_FOOTER = [
  'You are receiving this because you are on the CleanQuote Help Center support team.',
  'Owners choose who gets ticket emails under Support settings in the staff portal.',
];

function receiptText(num: number, details: ReceiptDetails): string[] {
  const lines = [CUSTOMER_RECEIPT_INTRO];
  const summary = [`Ticket: #${num}`];
  if (details.subject) summary.push(`Subject: ${details.subject}`);
  if (details.status) summary.push(`Status: ${details.status}`);
  if (details.submitted) summary.push(`Submitted: ${details.submitted}`);
  lines.push(summary.join('\n'));
  if (details.message) lines.push(`Your message:\n${details.message}`);
  return lines;
}

function renderCustomerEmail(
  job: NotificationJob,
  eventType: NotificationEventType,
  coalescedCount: number,
  ticketStatus: string | null | undefined,
  receipt: CustomerReceipt | null | undefined,
  href: string,
): RenderedNotification {
  const num = Number(job.ticket_number);
  let subject: string;
  let headline: string;
  // Only the "received" email echoes the customer's own ticket back to them.
  const details = eventType === 'received' ? receiptDetails(receipt) : null;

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
  if (details?.subject) {
    subject += `: ${sanitizeHeaderSegment(details.subject, MAX_RECEIPT_SUBJECT_IN_HEADER)}`;
  }

  const textLines = [
    headline,
    ...(coalescedLine ? [coalescedLine] : []),
    ...(details ? receiptText(num, details) : []),
    ...(eventType === 'received' && !details ? [CUSTOMER_REPLY_EXPECTATION] : []),
    `Sign in to view your ticket: ${href}`,
    CUSTOMER_REPLY_NOTICE,
  ];

  const bodyHtml = [
    ...(coalescedLine ? [`<p style="margin:0 0 12px;">${escapeHtml(coalescedLine)}</p>`] : []),
    details
      ? receiptHtml(num, details)
      : `<p style="margin:0;">${eventType === 'received' ? `${escapeHtml(CUSTOMER_REPLY_EXPECTATION)} ` : ''}Sign in to the CleanQuote Help Center to see the details and reply.</p>`,
  ].join('');

  const html = brandedLayout({
    title: subject,
    preheader: details
      ? `Ticket #${num} is in our queue. Here's a copy of what you sent.`
      : `${headline} Sign in to the help center to see it.`,
    headline,
    bodyHtml,
    href,
    cta: `View ticket #${num}`,
    footer: CUSTOMER_FOOTER,
  });

  return {
    subject,
    text: textLines.join('\n\n'),
    html,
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

  const rows: [string, string][] = [['Ticket', `#${num}`]];
  if (ticketSubject) rows.push(['Subject', ticketSubject]);
  if (businessId) rows.push(['Business ID', businessId]);
  if (area && intent) {
    rows.push(['Docs area', area]);
    rows.push(['Customer goal', intent]);
  }
  rows.push(['Assistant chat', `${Number(job.message_count)} messages`]);

  const bodyHtml = [
    ...(coalescedLine ? [`<p style="margin:0 0 12px;">${escapeHtml(coalescedLine)}</p>`] : []),
    detailsTable(rows),
    ...(messagePreview ? [messageBlock('Latest message', messagePreview)] : []),
  ].join('');

  const html = brandedLayout({
    title: subject,
    preheader: ticketSubject ? `${headline} ${ticketSubject}` : headline,
    headline,
    bodyHtml,
    href,
    cta: `Open ticket #${num} in the staff portal`,
    footer: STAFF_FOOTER,
  });

  return {
    subject,
    text: textLines.join('\n\n'),
    html,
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
      context.receipt,
      url.href,
    );
  }
  return renderStaffEmail(job, eventType, coalescedCount, context, url.href);
}
