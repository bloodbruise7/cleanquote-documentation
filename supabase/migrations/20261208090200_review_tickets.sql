-- Review fix (wave-1 review of support v2). support_update is otherwise identical to
-- 20261208010000_support_v2.sql, which stays unedited.
--
-- Lock order for ticket writes: tenant advisory lock, then the ticket row, then the
-- reply-rate lock. support_v2's support_create takes the tenant lock and then
-- locks the ticket row (duplicate-conversation append), while a customer 'reopen'
-- or a staff 'status' change back to open locked the row first and the tenant
-- second. Two such requests on the same ticket deadlocked, and Postgres aborted one
-- of them ("Support is temporarily unavailable"). support_update now takes the
-- tenant lock first for every call that can reopen a ticket.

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

  -- Lock order: tenant advisory lock, then the ticket row (support_create holds the
  -- tenant lock while it locks a ticket row). Any call that can reopen a ticket takes
  -- the tenant lock before the row lock; the in-branch lock below is then re-entrant.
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
  public.support_update(uuid, text, uuid, boolean, text, text, uuid, boolean, text)
  from public, anon, authenticated;
grant execute on function
  public.support_update(uuid, text, uuid, boolean, text, text, uuid, boolean, text)
  to service_role;
