import { NextResponse } from 'next/server';
import {
  configuredOrigin,
  getSupportSession,
  isSameOrigin,
  privateHeaders,
  returnPath,
} from '@/lib/auth';
import { emailAddress, rpc, staffFor, TicketError, uuid } from '@/lib/tickets';

const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;

export async function POST(req: Request) {
  if (!isSameOrigin(req))
    return new Response('Invalid origin.', {
      status: 403,
      headers: privateHeaders,
    });
  if (
    req.headers.get('content-type')?.split(';')[0] !==
    'application/x-www-form-urlencoded'
  )
    return new Response('Unsupported content type.', {
      status: 415,
      headers: privateHeaders,
    });
  const reader = req.body?.getReader();
  if (!reader)
    return new Response('Missing form.', {
      status: 400,
      headers: privateHeaders,
    });
  const decoder = new TextDecoder();
  let decoded = '',
    bytes = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > 110000) {
      await reader.cancel();
      return new Response('Form is too large.', {
        status: 413,
        headers: privateHeaders,
      });
    }
    decoded += decoder.decode(value, { stream: true });
  }
  const form = new URLSearchParams(decoded + decoder.decode());
  const origin = configuredOrigin(process.env.DOCS_ORIGIN);
  const staff = form.get('view') === 'staff';
  const rawAction = form.get('action') ?? '';
  const rawTicket = form.get('ticket')?.trim() ?? '';
  const rawConversation = form.get('conversation')?.trim() ?? '';

  let user;
  try {
    user = await getSupportSession();
  } catch {
    const fallback = new URL(staff ? '/admin' : '/support', origin);
    if (uuid.test(rawTicket)) fallback.searchParams.set('ticket', rawTicket);
    else if (!staff && uuid.test(rawConversation))
      fallback.searchParams.set('conversation', rawConversation);
    fallback.searchParams.set('error', 'unavailable');
    return NextResponse.redirect(fallback, {
      status: 303,
      headers: privateHeaders,
    });
  }
  if (!user) {
    const candidate = staff
      ? ['notify', 'member', 'remove'].includes(rawAction)
        ? '/admin/settings'
        : rawTicket
          ? '/admin?ticket=' + rawTicket
          : '/admin'
      : rawTicket
        ? '/support?ticket=' + rawTicket
        : rawConversation
          ? '/support?conversation=' + rawConversation
          : '/support';
    const start = new URL('/auth/start', origin);
    start.searchParams.set('returnTo', returnPath(candidate));
    start.searchParams.set('session_expired', '1');
    return NextResponse.redirect(start, {
      status: 303,
      headers: privateHeaders,
    });
  }

  const text = (key: string, max: number, optional = false) => {
    const field = form.get(key);
    const value = typeof field === 'string' ? field.trim() : '';
    if ((!optional && !value) || value.length > max)
      throw new TicketError('invalid');
    return value;
  };
  const identifier = (value: string) => {
    if (!uuid.test(value)) throw new TicketError('invalid');
    return value;
  };
  const address = (value: string) => {
    if (!emailAddress.test(value) || value.length > 254)
      throw new TicketError('invalid');
    return value.toLowerCase();
  };
  const dest = new URL(staff ? '/admin' : '/support', origin);
  try {
    const member = staff ? await staffFor(user) : null;
    if (staff && !member) throw new TicketError('forbidden');
    // Customer actions need a CleanQuote business. A staff-only session
    // (platform account without one) may act only as listed staff.
    const tenant = 'tenantId' in user ? user.tenantId : null;
    if (!staff && tenant === null) throw new TicketError('forbidden');
    const action = text('action', 20);
    if (action === 'create' && !staff) {
      const request = identifier(text('request', 36));
      const subject = text('subject', 180),
        body = text('body', 8000);
      const conversation = text('conversation', 36, true);
      if (!conversation) throw new TicketError('ask_first');
      dest.searchParams.set('conversation', identifier(conversation));
      const secret = process.env.TURNSTILE_SECRET_KEY;
      if (!secret) throw new TicketError('unavailable');
      const token = text('cf-turnstile-response', 2048);
      const response = await fetch(
        'https://challenges.cloudflare.com/turnstile/v0/siteverify',
        {
          method: 'POST',
          body: new URLSearchParams({
            secret,
            response: token,
            idempotency_key: request,
          }),
          signal: AbortSignal.timeout(8000),
        },
      );
      if (!response.ok) throw new TicketError('unavailable');
      const proof = await response.json();
      if (
        proof.success !== true ||
        proof.action !== 'support_ticket' ||
        proof.hostname !== new URL(origin).hostname
      )
        throw new TicketError('captcha');
      const id = await rpc<string>('support_create', {
        p_tenant: tenant,
        p_user: user.userId,
        p_email: user.email,
        p_subject: subject,
        p_body: body,
        p_conversation: conversation || null,
        p_request: request,
      });
      dest.searchParams.delete('conversation');
      dest.searchParams.set('ticket', id);
    } else if (
      [
        'reply',
        'status',
        'assign',
        'flag',
        'priority',
        'close',
        'reopen',
      ].includes(action)
    ) {
      const id = identifier(text('ticket', 36));
      dest.searchParams.set('ticket', id);
      let value = '';
      if (action === 'reply') value = text('body', 8000);
      else if (action === 'close' || action === 'reopen') {
        if (staff) throw new TicketError('forbidden');
      } else if (!staff) throw new TicketError('forbidden');
      else if (action === 'assign') {
        value = text('value', 36, true);
        if (value) identifier(value);
      } else if (action === 'status') {
        value = text('value', 12);
        if (!['open', 'waiting', 'resolved'].includes(value))
          throw new TicketError('invalid');
      } else if (action === 'priority') {
        value = text('value', 12);
        if (!(PRIORITIES as readonly string[]).includes(value))
          throw new TicketError('invalid');
      }
      await rpc('support_update', {
        p_ticket: id,
        p_tenant: tenant,
        p_user: user.userId,
        p_staff: staff,
        p_action: action,
        p_value: value,
        p_flag: action === 'status' && form.get('flag') === 'on',
        p_resolution:
          action === 'status' && value === 'resolved'
            ? text('resolution', 8000, true) || null
            : null,
        p_request: identifier(text('request', 36)),
      });
    } else if (
      staff &&
      member?.role === 'owner' &&
      ['notify', 'member', 'remove'].includes(action)
    ) {
      dest.pathname = '/admin/settings';
      const role = action === 'member' ? text('role', 5) : null;
      if (role && !['owner', 'agent'].includes(role))
        throw new TicketError('invalid');
      await rpc('support_configure', {
        p_actor: user.userId,
        p_action: action,
        p_user: identifier(text('user', 36)),
        p_email: action === 'member' ? address(text('email', 254)) : null,
        p_role: role,
        p_notify: action === 'notify' ? form.get('enabled') === 'on' : null,
      });
    } else throw new TicketError('forbidden');
  } catch (e) {
    dest.searchParams.set(
      'error',
      e instanceof TicketError ? e.code : 'unavailable',
    );
  }
  return NextResponse.redirect(dest, { status: 303, headers: privateHeaders });
}
