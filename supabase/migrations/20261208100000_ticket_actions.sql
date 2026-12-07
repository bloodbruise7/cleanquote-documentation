-- Ticket actions & queue ordering migration:
-- 1. Generated priority_rank column + index so PostgREST can order staff queues
--    by priority rank then updated_at desc.
-- 2. Customer reopen counts toward the same 20-per-rolling-hour customer throttle
--    as customer replies and duplicate-conversation appends (closing the
--    close/reopen cycling bypass), preserving lock order: tenant lock -> ticket
--    row -> reply-rate lock.
-- 3. Staff resolving an already-resolved ticket (e.g. customer closed it just
--    before staff submitted a final resolution) keeps the written resolution text
--    as a staff reply (and honors p_flag) instead of silently dropping it.

alter table public.support_tickets
  add column priority_rank smallint generated always as (
    case priority
      when 'urgent' then 4
      when 'high' then 3
      when 'normal' then 2
      when 'low' then 1
      else 0
    end
  ) stored;

create index support_queue_priority
  on public.support_tickets (priority_rank desc, updated_at desc, id desc);

create index support_replies_customer_actions_rate
  on public.support_replies (author_id, created_at desc)
  where author_role = 'customer'
     or (author_role = 'system' and body = 'Ticket reopened by customer.');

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
        where author_id = p_user
          and created_at >= now() - interval '60 minutes'
          and (
            author_role = 'customer'
            or (author_role = 'system' and body = 'Ticket reopened by customer.')
          )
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
  v_lock_tenant text;
begin
  if p_staff and not exists (select from public.support_staff where user_id = p_user) then
    raise exception 'forbidden';
  end if;

  -- Lock order: tenant advisory lock, then the ticket row, then the reply-rate
  -- lock (matching support_create). Any call that can reopen a ticket takes the
  -- tenant lock before the row lock; the in-branch lock below is then re-entrant.
  -- A ticket's tenant never changes, so reading it without a lock is safe.
  if (not p_staff and p_action = 'reopen')
     or (p_staff and p_action = 'status' and p_value in ('open', 'waiting')) then
    select s.tenant_id into v_lock_tenant
    from public.support_tickets s
    where s.id = p_ticket
      and (p_staff or (s.tenant_id = p_tenant and s.user_id = p_user::text));
    if found then
      perform pg_advisory_xact_lock(hashtextextended('support-tenant:' || v_lock_tenant, 0));
    end if;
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
        where author_id = p_user::text
          and created_at >= now() - interval '60 minutes'
          and (
            author_role = 'customer'
            or (author_role = 'system' and body = 'Ticket reopened by customer.')
          )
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
    perform pg_advisory_xact_lock(hashtextextended('support-reply-rate:' || p_user::text, 0));
    if (
      select count(*)
      from public.support_replies
      where author_id = p_user::text
        and created_at >= now() - interval '60 minutes'
        and (
          author_role = 'customer'
          or (author_role = 'system' and body = 'Ticket reopened by customer.')
        )
    ) >= 20 then
      raise exception 'rate_limited';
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
      if p_value = 'resolved' then
        if exists (
          select from public.support_replies
          where id = p_request and ticket_id = t.id and author_id = p_user::text
        ) then
          return;
        end if;
        if nullif(trim(p_resolution), '') is not null then
          insert into public.support_replies(id, ticket_id, author_id, author_role, body)
          values (p_request, t.id, p_user::text, 'staff', p_resolution);
          if p_flag then
            perform public.support_gap(t, 'resolved_ticket');
            update public.support_tickets set docs_flagged = true where id = t.id;
          end if;
          update public.support_tickets
          set updated_at = now()
          where id = t.id;
          perform public.support_enqueue(t, 'reply:' || p_request, 'customer');
        elsif p_flag then
          perform public.support_gap(t, 'resolved_ticket');
          update public.support_tickets set docs_flagged = true where id = t.id;
        end if;
      end if;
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
  public.support_create(text, text, text, text, text, uuid, uuid),
  public.support_update(uuid, text, uuid, boolean, text, text, uuid, boolean, text)
  from public, anon, authenticated;
grant execute on function
  public.support_create(text, text, text, text, text, uuid, uuid),
  public.support_update(uuid, text, uuid, boolean, text, text, uuid, boolean, text)
  to service_role;
