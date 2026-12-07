-- Support v2: ticket priority, customer close/reopen (30-day window), notification
-- coalescing, customer reply throttle, assignment & receipt notifications, and
-- duplicate-conversation append/error handling.

alter table public.support_tickets
  add column priority text not null default 'normal'
    check (priority in ('low', 'normal', 'high', 'urgent')),
  add column closed_by text
    check (closed_by in ('customer', 'staff')),
  add column resolved_at timestamptz;

update public.support_tickets
  set resolved_at = updated_at,
      closed_by = coalesce(closed_by, 'staff')
  where status = 'resolved' and resolved_at is null;

alter table public.support_replies
  drop constraint support_replies_author_role_check,
  add constraint support_replies_author_role_check
    check (author_role in ('customer', 'staff', 'system'));

create index support_replies_customer_rate
  on public.support_replies (author_id, created_at desc)
  where author_role = 'customer';

alter table public.support_notifications
  add column event_type text not null default 'update'
    check (event_type in ('created', 'received', 'reply', 'status', 'assigned', 'closed', 'reopened', 'update')),
  add column coalesced_count integer not null default 1
    check (coalesced_count >= 1);

update public.support_notifications
  set event_type = case split_part(event_key, ':', 1)
    when 'created' then 'created'
    when 'received' then 'received'
    when 'reply' then 'reply'
    when 'status' then 'status'
    when 'assigned' then 'assigned'
    when 'closed' then 'closed'
    when 'reopened' then 'reopened'
    else 'update'
  end;

-- Deduplicate any pre-existing pending notifications for the same
-- (ticket_id, recipient, audience) before enforcing the partial unique index.
with ranked as (
  select id,
         row_number() over (
           partition by ticket_id, recipient, audience
           order by next_attempt, id
         ) as rn
  from public.support_notifications
  where state = 'pending'
)
update public.support_notifications n
  set state = 'cancelled',
      last_error = 'coalesced during v2 migration'
  from ranked r
  where n.id = r.id and r.rn > 1;

create unique index support_notifications_pending_coalesce
  on public.support_notifications (ticket_id, recipient, audience)
  where state = 'pending';

-- If a sending notification retries back to pending (e.g. HTTP 429/5xx) while a newer
-- pending notification already exists for the same (ticket_id, recipient, audience),
-- cancel the stale retry so the newer pending row delivers without a unique violation.
create or replace function public.support_notifications_coalesce_retry()
returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.state = 'pending' and old.state = 'sending' and exists (
    select from public.support_notifications
    where ticket_id = new.ticket_id
      and recipient = new.recipient
      and audience = new.audience
      and state = 'pending'
      and id <> new.id
  ) then
    new.state := 'cancelled';
    new.last_error := coalesce(new.last_error || '; ', '') || 'superseded by newer pending notification';
  end if;
  return new;
end; $$;

create trigger support_notifications_coalesce_retry_trg
  before update of state on public.support_notifications
  for each row
  when (new.state = 'pending' and old.state = 'sending')
  execute function public.support_notifications_coalesce_retry();

-- Enqueue or coalesce a notification for one recipient. Keeps at most one pending
-- notification per (ticket_id, recipient, audience) while preserving exact
-- (event_key, recipient) idempotency across all delivery states.
create or replace function public.support_enqueue_recipient(
  p_ticket public.support_tickets,
  p_event text,
  p_audience text,
  p_recipient text
) returns void
language plpgsql set search_path = '' as $$
declare
  v_recipient text := nullif(lower(trim(coalesce(p_recipient, ''))), '');
  v_event_type text;
begin
  if v_recipient is null then
    return;
  end if;
  v_event_type := case split_part(p_event, ':', 1)
    when 'created' then 'created'
    when 'received' then 'received'
    when 'reply' then 'reply'
    when 'status' then 'status'
    when 'assigned' then 'assigned'
    when 'closed' then 'closed'
    when 'reopened' then 'reopened'
    else 'update'
  end;

  if exists (
    select from public.support_notifications
    where event_key = p_event and recipient = v_recipient
  ) then
    return;
  end if;

  update public.support_notifications
    set event_key = p_event,
        event_type = v_event_type,
        message_count = jsonb_array_length(p_ticket.transcript),
        coalesced_count = coalesced_count + 1
    where ticket_id = p_ticket.id
      and recipient = v_recipient
      and audience = p_audience
      and state = 'pending';
  if found then
    return;
  end if;

  insert into public.support_notifications (
    event_key, event_type, recipient, ticket_id, audience, ticket_number, message_count
  )
  values (
    p_event, v_event_type, v_recipient, p_ticket.id, p_audience,
    p_ticket.ticket_number, jsonb_array_length(p_ticket.transcript)
  )
  on conflict do nothing;
end; $$;

create or replace function public.support_enqueue(
  p_ticket public.support_tickets,
  p_event text,
  p_audience text
) returns void
language plpgsql set search_path = '' as $$
declare
  v_recipient text;
begin
  if p_audience = 'customer' then
    perform public.support_enqueue_recipient(p_ticket, p_event, 'customer', p_ticket.customer_email);
  elsif p_audience = 'staff' then
    for v_recipient in
      select email from public.support_recipient_emails order by email
    loop
      perform public.support_enqueue_recipient(p_ticket, p_event, 'staff', v_recipient);
    end loop;
  end if;
end; $$;

create or replace function public.support_create(
  p_tenant text,
  p_user text,
  p_email text,
  p_subject text,
  p_body text,
  p_conversation uuid,
  p_request uuid
) returns uuid
language plpgsql set search_path = '' as $$
declare
  t public.support_tickets;
  history jsonb := '[]';
  chat jsonb := '[]';
begin
  perform pg_advisory_xact_lock(hashtextextended('support-tenant:' || p_tenant, 0));

  -- Exact idempotent retry of ticket creation with the same request UUID.
  select * into t
  from public.support_tickets
  where tenant_id = p_tenant and user_id = p_user and id = p_request;
  if found then
    return t.id;
  end if;

  -- Conversation was already escalated: append p_body when active, or raise
  -- 'already_open' when resolved so the message is never silently discarded.
  if p_conversation is not null then
    select * into t
    from public.support_tickets
    where tenant_id = p_tenant and user_id = p_user and conversation_id = p_conversation
    for update;
    if found then
      if exists (
        select from public.support_replies
        where id = p_request and ticket_id = t.id and author_id = p_user
      ) then
        return t.id;
      end if;
      if t.status = 'resolved' then
        raise exception 'already_open';
      end if;
      perform pg_advisory_xact_lock(hashtextextended('support-reply-rate:' || p_user, 0));
      if (
        select count(*)
        from public.support_replies
        where author_role = 'customer'
          and author_id = p_user
          and created_at >= now() - interval '60 minutes'
      ) >= 20 then
        raise exception 'rate_limited';
      end if;
      insert into public.support_replies(id, ticket_id, author_id, author_role, body)
      values (p_request, t.id, p_user, 'customer', p_body);
      update public.support_tickets
      set status = 'open', updated_at = now()
      where id = t.id;
      perform public.support_enqueue(t, 'reply:' || p_request, 'staff');
      return t.id;
    end if;
  end if;

  if (select count(*) from public.support_tickets where tenant_id = p_tenant and status <> 'resolved') >= 5 then
    raise exception 'active_limit';
  end if;
  if p_conversation is null then
    raise exception 'ask_first';
  end if;

  select messages, search_history into chat, history
  from public.docs_conversations
  where id = p_conversation and tenant_id = p_tenant and user_id = p_user and escalation_allowed;
  if not found then
    raise exception 'ask_first';
  end if;

  insert into public.support_tickets(id, tenant_id, user_id, customer_email, subject, conversation_id, transcript, search_history)
  values (p_request, p_tenant, p_user, p_email, p_subject, p_conversation, chat, history)
  returning * into t;
  insert into public.support_replies(ticket_id, author_id, author_role, body)
  values (t.id, p_user, 'customer', p_body);
  perform public.support_gap(t, 'ticket_escalation');
  perform public.support_enqueue(t, 'created:' || t.id, 'staff');
  perform public.support_enqueue(t, 'received:' || t.id, 'customer');
  return t.id;
end; $$;

create or replace function public.support_update(
  p_ticket uuid,
  p_tenant text,
  p_user uuid,
  p_staff boolean,
  p_action text,
  p_value text,
  p_request uuid,
  p_flag boolean default false,
  p_resolution text default null
) returns void
language plpgsql set search_path = '' as $$
declare
  t public.support_tickets;
  v_raw text;
  v_assignee uuid;
  v_assignee_email text;
  v_assignee_notify boolean;
begin
  if p_staff and not exists (select from public.support_staff where user_id = p_user) then
    raise exception 'forbidden';
  end if;

  select * into t
  from public.support_tickets
  where id = p_ticket
    and (p_staff or (tenant_id = p_tenant and user_id = p_user::text))
  for update;
  if not found then
    raise exception 'missing';
  end if;

  if p_action = 'reply' then
    if exists (
      select from public.support_replies
      where id = p_request and ticket_id = t.id and author_id = p_user::text
    ) then
      return;
    end if;
    if t.status = 'resolved' then
      raise exception 'closed';
    end if;
    if not p_staff then
      perform pg_advisory_xact_lock(hashtextextended('support-reply-rate:' || p_user::text, 0));
      if (
        select count(*)
        from public.support_replies
        where author_role = 'customer'
          and author_id = p_user::text
          and created_at >= now() - interval '60 minutes'
      ) >= 20 then
        raise exception 'rate_limited';
      end if;
    end if;
    insert into public.support_replies(id, ticket_id, author_id, author_role, body)
    values (p_request, t.id, p_user::text, case when p_staff then 'staff' else 'customer' end, p_value);
    update public.support_tickets
    set status = case when p_staff then 'waiting' else 'open' end,
        updated_at = now()
    where id = t.id;
    perform public.support_enqueue(t, 'reply:' || p_request, case when p_staff then 'customer' else 'staff' end);

  elsif not p_staff and p_action = 'close' then
    if exists (
      select from public.support_replies
      where id = p_request and ticket_id = t.id and author_id = p_user::text
    ) then
      return;
    end if;
    if t.status = 'resolved' then
      return;
    end if;
    insert into public.support_replies(id, ticket_id, author_id, author_role, body)
    values (p_request, t.id, p_user::text, 'system', 'Ticket closed by customer.');
    update public.support_tickets
    set status = 'resolved',
        closed_by = 'customer',
        resolved_at = now(),
        updated_at = now()
    where id = t.id;
    perform public.support_enqueue(t, 'closed:' || p_request, 'staff');

  elsif not p_staff and p_action = 'reopen' then
    if exists (
      select from public.support_replies
      where id = p_request and ticket_id = t.id and author_id = p_user::text
    ) then
      return;
    end if;
    if t.status <> 'resolved' then
      return;
    end if;
    if coalesce(t.resolved_at, t.updated_at) < now() - interval '30 days' then
      raise exception 'reopen_expired';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('support-tenant:' || t.tenant_id, 0));
    if (select count(*) from public.support_tickets where tenant_id = t.tenant_id and status <> 'resolved') >= 5 then
      raise exception 'active_limit';
    end if;
    insert into public.support_replies(id, ticket_id, author_id, author_role, body)
    values (p_request, t.id, p_user::text, 'system', 'Ticket reopened by customer.');
    update public.support_tickets
    set status = 'open',
        closed_by = null,
        resolved_at = null,
        updated_at = now()
    where id = t.id;
    perform public.support_enqueue(t, 'reopened:' || p_request, 'staff');

  elsif p_staff and p_action = 'priority' then
    if p_value is null or p_value not in ('low', 'normal', 'high', 'urgent') then
      raise exception 'invalid';
    end if;
    if p_value = t.priority then
      return;
    end if;
    update public.support_tickets
    set priority = p_value, updated_at = now()
    where id = t.id;

  elsif p_staff and p_action = 'status' then
    if p_value is null or p_value not in ('open', 'waiting', 'resolved') then
      raise exception 'invalid';
    end if;
    if p_flag and p_value <> 'resolved' then
      raise exception 'resolve_first';
    end if;
    if p_value = t.status then
      return;
    end if;
    if p_value = 'resolved' and nullif(trim(p_resolution), '') is not null then
      insert into public.support_replies(id, ticket_id, author_id, author_role, body)
      values (p_request, t.id, p_user::text, 'staff', p_resolution);
    end if;
    if p_flag then
      perform public.support_gap(t, 'resolved_ticket');
      update public.support_tickets set docs_flagged = true where id = t.id;
    end if;
    if p_value <> 'resolved' and t.status = 'resolved' then
      perform pg_advisory_xact_lock(hashtextextended('support-tenant:' || t.tenant_id, 0));
      if (select count(*) from public.support_tickets where tenant_id = t.tenant_id and status <> 'resolved') >= 5 then
        raise exception 'active_limit';
      end if;
    end if;
    update public.support_tickets
    set status = p_value,
        closed_by = case when p_value = 'resolved' then 'staff' else null end,
        resolved_at = case when p_value = 'resolved' then now() else null end,
        updated_at = now()
    where id = t.id;
    perform public.support_enqueue(t, 'status:' || p_request, 'customer');

  elsif p_staff and p_action = 'assign' then
    v_raw := trim(coalesce(p_value, ''));
    if v_raw = '' then
      v_assignee := null;
    elsif v_raw ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
      v_assignee := v_raw::uuid;
    else
      raise exception 'invalid';
    end if;
    if v_assignee is not null then
      select lower(email), receive_ticket_emails
      into v_assignee_email, v_assignee_notify
      from public.support_staff
      where user_id = v_assignee;
      if not found then
        raise exception 'invalid';
      end if;
    end if;
    if v_assignee is not distinct from t.assigned_to then
      return;
    end if;
    update public.support_tickets
    set assigned_to = v_assignee, updated_at = now()
    where id = t.id;
    if v_assignee is not null and v_assignee_notify then
      perform public.support_enqueue_recipient(t, 'assigned:' || p_request, 'staff', v_assignee_email);
    end if;

  elsif p_staff and p_action = 'flag' then
    if t.status <> 'resolved' then
      raise exception 'resolve_first';
    end if;
    perform public.support_gap(t, 'resolved_ticket');
    update public.support_tickets set docs_flagged = true where id = t.id;

  else
    raise exception 'forbidden';
  end if;
end; $$;

revoke all on function
  public.support_notifications_coalesce_retry(),
  public.support_enqueue_recipient(public.support_tickets, text, text, text),
  public.support_enqueue(public.support_tickets, text, text),
  public.support_create(text, text, text, text, text, uuid, uuid),
  public.support_update(uuid, text, uuid, boolean, text, text, uuid, boolean, text)
  from public, anon, authenticated;
grant execute on function
  public.support_notifications_coalesce_retry(),
  public.support_enqueue_recipient(public.support_tickets, text, text, text),
  public.support_enqueue(public.support_tickets, text, text),
  public.support_create(text, text, text, text, text, uuid, uuid),
  public.support_update(uuid, text, uuid, boolean, text, text, uuid, boolean, text)
  to service_role;
