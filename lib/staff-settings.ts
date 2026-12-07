import 'server-only';
import { type SupportSession } from '@/lib/auth';
import { emailAddress, rows, rpc, TicketError, uuid } from '@/lib/tickets';

export type RecentSignin = {
  user_id: string;
  email: string;
  last_seen: string;
};

export type DeliveryIssue = {
  id: string;
  ticket_id: string;
  ticket_number: number;
  recipient: string;
  audience: 'staff' | 'customer';
  event_type: string;
  state: 'failed' | 'unknown';
  attempts: number;
  last_error: string | null;
  next_attempt: string;
};

export type OwnerBinding = {
  user_id: string;
};

const STAFF_SETTINGS_ACTIONS = new Set([
  'notify',
  'member',
  'remove',
  'retry_delivery',
  'dismiss_delivery',
]);

export function isStaffSettingsAction(action: string): boolean {
  return STAFF_SETTINGS_ACTIONS.has(action);
}

function readUuid(form: URLSearchParams, key: string): string {
  const raw = form.get(key);
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!uuid.test(value)) throw new TicketError('invalid');
  return value;
}

/**
 * Resolve a staff member's verified email server-side from portal_sessions
 * (falling back to an existing support_staff row for role updates). Form-supplied
 * email fields are intentionally ignored so typos or mismatches cannot create
 * unusable staff records.
 */
export async function resolveStaffEmail(userId: string): Promise<string> {
  const sessions = await rows<{ email: string }>('portal_sessions', {
    user_id: 'eq.' + userId,
    select: 'email',
    order: 'created_at.desc',
    limit: '1',
  });
  const fromSession = sessions[0]?.email?.trim().toLowerCase() ?? '';
  if (
    fromSession &&
    fromSession.length <= 254 &&
    emailAddress.test(fromSession)
  ) {
    return fromSession;
  }

  const existing = await rows<{ email: string }>('support_staff', {
    user_id: 'eq.' + userId,
    select: 'email',
    limit: '1',
  });
  const fromStaff = existing[0]?.email?.trim().toLowerCase() ?? '';
  if (fromStaff && fromStaff.length <= 254 && emailAddress.test(fromStaff)) {
    return fromStaff;
  }

  throw new TicketError('missing');
}

export async function handleStaffSettingsAction({
  action,
  form,
  user,
  dest,
}: {
  action: string;
  form: URLSearchParams;
  user: SupportSession;
  dest: URL;
}): Promise<void> {
  dest.pathname = '/admin/settings';

  if (action === 'notify') {
    const targetUser = readUuid(form, 'user');
    await rpc('support_configure', {
      p_actor: user.userId,
      p_action: 'notify',
      p_user: targetUser,
      p_email: null,
      p_role: null,
      p_notify: form.get('enabled') === 'on',
    });
    return;
  }

  if (action === 'member') {
    const roleRaw = form.get('role');
    const role = typeof roleRaw === 'string' ? roleRaw.trim() : '';
    if (!['owner', 'agent'].includes(role)) throw new TicketError('invalid');
    const targetUser = readUuid(form, 'user');
    const resolvedEmail = await resolveStaffEmail(targetUser);
    await rpc('support_configure', {
      p_actor: user.userId,
      p_action: 'member',
      p_user: targetUser,
      p_email: resolvedEmail,
      p_role: role,
      p_notify: null,
    });
    return;
  }

  if (action === 'remove') {
    const targetUser = readUuid(form, 'user');
    if (form.get('confirm') !== 'on') throw new TicketError('invalid');
    await rpc('support_configure', {
      p_actor: user.userId,
      p_action: 'remove',
      p_user: targetUser,
      p_email: null,
      p_role: null,
      p_notify: null,
    });
    return;
  }

  if (action === 'retry_delivery' || action === 'dismiss_delivery') {
    const deliveryId = readUuid(form, 'delivery');
    await rpc('support_review_delivery', {
      p_actor: user.userId,
      p_id: deliveryId,
      p_action: action === 'retry_delivery' ? 'retry' : 'dismiss',
    });
    return;
  }

  throw new TicketError('forbidden');
}
