import 'server-only';
import { docsDb } from '@/lib/db';
import {
  buildStageCountQuery,
  GAP_STAGES,
  parseContentRangeCount,
  type GapStage,
} from '@/lib/doc-gaps';
import { rows, type Context, type Reply, type Staff } from '@/lib/tickets';

/**
 * Verifies that the authenticated staff member is the bound support owner
 * recorded in public.support_owner_binding (not merely any staff agent).
 */
export async function isBoundOwner(staff: Staff | null): Promise<boolean> {
  if (!staff || staff.role !== 'owner') return false;
  const bindings = await rows<{ user_id: string }>('support_owner_binding', {
    user_id: 'eq.' + staff.user_id,
    select: 'user_id',
    limit: '1',
  });
  return bindings[0]?.user_id === staff.user_id;
}

// Shared role mailboxes (billing@, office@...) name a job, not a person. As identifiers
// they would block ordinary product words such as "billing" in questions and in
// evidence paths like src/billing/export.ts. The full address and domain still count.
const ROLE_MAILBOXES = new Set([
  'accounting', 'accounts', 'admin', 'administrator', 'billing', 'bookings', 'booking',
  'careers', 'cleaning', 'contact', 'customerservice', 'dispatch', 'email', 'enquiries',
  'estimates', 'finance', 'frontdesk', 'hello', 'hiring', 'inbox', 'inquiries', 'invoice',
  'invoices', 'manager', 'marketing', 'noreply', 'office', 'operations', 'orders',
  'owner', 'payments', 'quotes', 'reception', 'sales', 'schedule', 'scheduling',
  'service', 'services', 'support',
]);

export type GapPrivateContext = {
  found: boolean;
  privateSources: string[];
  privateIdentifiers: string[];
};

/**
 * Loads server-side private text and account identifiers associated with a
 * doc_gaps record so the sanitization lint can block copied conversation/ticket
 * content, staff-only triage notes, or customer/business identifiers from leaving
 * for an agent. Used both when the owner approves and again at agent egress.
 */
export async function loadGapPrivateContext(
  gapId: string,
): Promise<GapPrivateContext> {
  const [gap] = await rows<{
    id: string;
    conversation_id: string | null;
    ticket_id: string | null;
    triage_notes: string | null;
  }>('doc_gaps', {
    id: 'eq.' + gapId,
    select: 'id,conversation_id,ticket_id,triage_notes',
    limit: '1',
  });
  if (!gap) {
    return { found: false, privateSources: [], privateIdentifiers: [] };
  }

  const privateSources: string[] = [];
  const privateIdentifiers: string[] = [];

  if (typeof gap.triage_notes === 'string' && gap.triage_notes.trim()) {
    privateSources.push(gap.triage_notes);
  }

  if (gap.conversation_id) {
    const [conv] = await rows<{
      tenant_id: string | null;
      user_id: string | null;
      messages: Context['transcript'] | null;
    }>('docs_conversations', {
      id: 'eq.' + gap.conversation_id,
      select: 'tenant_id,user_id,messages',
      limit: '1',
    });
    if (conv?.tenant_id) privateIdentifiers.push(conv.tenant_id);
    if (conv?.user_id) privateIdentifiers.push(conv.user_id);
    if (Array.isArray(conv?.messages)) {
      for (const msg of conv.messages) {
        if (msg?.role === 'user' && typeof msg.content === 'string' && msg.content.trim()) {
          privateSources.push(msg.content);
        }
      }
    }
  }

  if (gap.ticket_id) {
    const [ticket] = await rows<{
      subject: string | null;
      tenant_id: string | null;
      user_id: string | null;
      customer_email: string | null;
      transcript: Context['transcript'] | null;
    }>('support_tickets', {
      id: 'eq.' + gap.ticket_id,
      select: 'subject,tenant_id,user_id,customer_email,transcript',
      limit: '1',
    });
    if (ticket?.subject) privateSources.push(ticket.subject);
    if (ticket?.tenant_id) privateIdentifiers.push(ticket.tenant_id);
    if (ticket?.user_id) privateIdentifiers.push(ticket.user_id);
    if (ticket?.customer_email) {
      privateIdentifiers.push(ticket.customer_email);
      const [localPart = '', domain = ''] = ticket.customer_email.split('@');
      if (
        localPart.length >= 5 &&
        !ROLE_MAILBOXES.has(localPart.toLowerCase().replace(/[^a-z]/g, ''))
      ) {
        privateIdentifiers.push(localPart);
      }
      // The full domain (all labels, so a bare provider name such as "gmail" alone is
      // not treated as private) catches "sparkle dot example dot com" style mentions.
      if (domain.includes('.')) privateIdentifiers.push(domain);
    }
    if (Array.isArray(ticket?.transcript)) {
      for (const msg of ticket.transcript) {
        if (msg?.role === 'user' && typeof msg.content === 'string' && msg.content.trim()) {
          privateSources.push(msg.content);
        }
      }
    }

    // Staff replies are private too: they address the customer by name and restate
    // account details, and the approval form asks for the resolution to be rewritten.
    const replies = await rows<Pick<Reply, 'body'>>('support_replies', {
      ticket_id: 'eq.' + gap.ticket_id,
      author_role: 'in.(customer,staff)',
      select: 'body',
      order: 'created_at.asc,id.asc',
      limit: '200',
    });
    for (const r of replies) {
      if (typeof r?.body === 'string' && r.body.trim()) {
        privateSources.push(r.body);
      }
    }
  }

  return {
    found: true,
    privateSources,
    privateIdentifiers: [...new Set(privateIdentifiers)],
  };
}

/**
 * Fetches exact PostgREST row counts for each doc-gap lifecycle stage tab.
 */
export async function fetchStageCounts(): Promise<Record<GapStage, number>> {
  const entries = await Promise.all(
    GAP_STAGES.map(async ({ id }) => {
      const params = new URLSearchParams(buildStageCountQuery(id));
      const res = await docsDb('doc_gaps?' + params.toString(), {
        method: 'HEAD',
        headers: { Prefer: 'count=exact' },
      });
      if (!res.ok) {
        throw new Error('Support data is currently unavailable.');
      }
      return [id, parseContentRangeCount(res.headers.get('content-range'))] as const;
    }),
  );
  return Object.fromEntries(entries) as Record<GapStage, number>;
}
