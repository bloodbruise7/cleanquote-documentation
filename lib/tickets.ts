import 'server-only';
import { type SupportSession } from './auth';
import { docsDb } from './db';

export const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const emailAddress = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
export type Staff = {
  user_id: string;
  email: string;
  receive_ticket_emails: boolean;
  role: 'owner' | 'agent';
};
export type TicketPriority = 'low' | 'normal' | 'high' | 'urgent';
export type TicketStatus = 'open' | 'waiting' | 'resolved';
export type Ticket = {
  id: string;
  ticket_number: number;
  subject: string;
  status: TicketStatus;
  customer_email: string;
  closed_by?: 'customer' | 'staff' | null;
  resolved_at?: string | null;
  created_at?: string;
  updated_at: string;
  priority?: TicketPriority;
  tenant_id?: string;
  user_id?: string;
  assigned_to?: string | null;
  docs_flagged?: boolean;
};
export type TicketListFilters = {
  assignee?: string;
  priority?: string;
};
export type Context = {
  transcript: { role: string; content: string }[];
  search_history: { query: string; at: string }[];
};
export type Reply = {
  id: string;
  author_role: string;
  body: string;
  created_at: string;
};
export async function rows<T>(
  table: string,
  filters: Record<string, string>,
): Promise<T[]> {
  const res = await docsDb(table + '?' + new URLSearchParams(filters));
  if (!res.ok) throw new Error('Support data is currently unavailable.');
  return res.json();
}
export class TicketError extends Error {
  // A plain field, not a parameter property, so node --test can load this
  // module with type stripping.
  code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}
export const errorText: Record<string, string> = {
  ask_first:
    'Ask the documentation assistant first. If its answer does not solve your issue, select the option to contact support.',
  invalid: 'Check the form and try again.',
  active_limit:
    'Your company already has five active tickets. Reply to an existing ticket or wait for a resolution.',
  closed: 'This ticket has been resolved.',
  resolve_first: 'Resolve the ticket before flagging it for documentation.',
  missing: 'The requested record is unavailable.',
  forbidden: 'You do not have permission for that action.',
  own_role: 'Another owner must make changes to your membership.',
  captcha: 'Please complete the verification and try again.',
  rate_limited:
    "You've sent a lot of messages in the last hour. Please wait a bit and try again.",
  already_open:
    'This conversation already has a support ticket. Open it from your ticket list to view or reopen it.',
  reopen_expired:
    'This ticket was closed more than 30 days ago. Please open a new ticket.',
  unavailable: 'Support is temporarily unavailable. Please try again.',
};
export async function rpc<T>(
  fn: string,
  args: Record<string, unknown>,
): Promise<T> {
  const res = await docsDb('rpc/' + fn, {
    method: 'POST',
    body: JSON.stringify(args),
  });
  if (!res.ok) {
    const details = await res.json().catch(() => null);
    throw new TicketError(
      Object.hasOwn(errorText, details?.message)
        ? details.message
        : 'unavailable',
    );
  }
  const body = await res.text();
  return JSON.parse(body || 'null');
}
export async function staffFor(user: SupportSession): Promise<Staff | null> {
  const filters = {
    user_id: 'eq.' + user.userId,
    select: 'user_id,email,role,receive_ticket_emails',
    limit: '1',
  };
  const [existing] = await rows<Staff>('support_staff', filters);
  return existing?.email.toLowerCase() === user.email.toLowerCase() ? existing : null;
}
const customerFields =
  'id,ticket_number,subject,status,customer_email,closed_by,resolved_at,created_at,updated_at';
const staffFields =
  'id,ticket_number,subject,status,priority,tenant_id,user_id,customer_email,assigned_to,docs_flagged,closed_by,resolved_at,created_at,updated_at';
const priorities = new Set(['low', 'normal', 'high', 'urgent']);
// A customer sees only their own tickets in their own business. A staff-only
// session (platform account without a business) owns no customer tickets.
function ownTickets(user: SupportSession): Record<string, string> | null {
  return 'tenantId' in user
    ? { tenant_id: 'eq.' + user.tenantId, user_id: 'eq.' + user.userId }
    : null;
}
export async function ticketList(
  user: SupportSession,
  staff: boolean,
  page: number,
  status: string,
  filters: TicketListFilters = {},
) {
  const query: Record<string, string> = {
    select: staff ? staffFields : customerFields,
    order: staff
      ? 'priority_rank.desc,updated_at.desc,id.desc'
      : 'updated_at.desc,id.desc',
    limit: '26',
    offset: String(page * 25),
  };
  if (!staff) {
    const own = ownTickets(user);
    if (!own) return [];
    Object.assign(query, own);
    if (['open', 'waiting', 'resolved'].includes(status))
      query.status = 'eq.' + status;
    else if (status === 'active') query.status = 'in.(open,waiting)';
    return rows<Ticket>('support_tickets', query);
  }
  if (['open', 'waiting', 'resolved'].includes(status))
    query.status = 'eq.' + status;
  else if (status !== 'all') query.status = 'in.(open,waiting)';
  if (filters.assignee === 'me') query.assigned_to = 'eq.' + user.userId;
  else if (filters.assignee === 'unassigned') query.assigned_to = 'is.null';
  if (filters.priority && priorities.has(filters.priority))
    query.priority = 'eq.' + filters.priority;
  return rows<Ticket>('support_tickets', query);
}
export async function thread(user: SupportSession, staff: boolean, id: string) {
  if (!uuid.test(id)) return null;
  const filters: Record<string, string> = {
    id: 'eq.' + id,
    select: (staff ? staffFields : customerFields) + ',transcript,search_history',
  };
  if (!staff) {
    const own = ownTickets(user);
    if (!own) return null;
    Object.assign(filters, own);
  }
  const [ticket] = await rows<Ticket & Context>('support_tickets', filters);
  if (!ticket) return null;
  const replies: Reply[] = [];
  for (;;) {
    const batch = await rows<Reply>('support_replies', {
      ticket_id: 'eq.' + id,
      select: 'id,author_role,body,created_at',
      order: 'created_at.asc,id.asc',
      offset: String(replies.length),
      limit: '200',
    });
    replies.push(...batch);
    if (batch.length < 200) break;
  }
  return { ticket, replies };
}
