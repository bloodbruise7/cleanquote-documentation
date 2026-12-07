-- Isolated database regression for 20261208090300_notification_coalesce.sql. All rows roll back.
-- An "assigned" staff notification that later coalesces with another event must keep
-- event_type 'assigned' (and count the extra update); other events still take the
-- newest type.
begin;
set local role service_role;
do $$
declare
  tenant text := 'biz_' || replace(gen_random_uuid()::text, '-', '');
  customer uuid := gen_random_uuid();
  v_ticket uuid := gen_random_uuid();
  t public.support_tickets;
  n record;
begin
  insert into public.support_tickets(id, tenant_id, user_id, customer_email, subject, conversation_id)
    values (v_ticket, tenant, customer::text, 'coalesce@example.invalid', 'Coalesce', gen_random_uuid());
  select * into t from public.support_tickets where id = v_ticket;

  -- 1. assigned, then a reply for the same staff recipient: one pending row, still 'assigned'.
  perform public.support_enqueue_recipient(t, 'assigned:' || gen_random_uuid(), 'staff', 'agent@example.invalid');
  perform public.support_enqueue_recipient(t, 'reply:' || gen_random_uuid(), 'staff', 'agent@example.invalid');
  select event_type, coalesced_count into n
    from public.support_notifications
    where ticket_id = t.id and recipient = 'agent@example.invalid' and state = 'pending';
  if n.event_type is distinct from 'assigned' or n.coalesced_count <> 2 then
    raise exception 'assigned notification lost on coalesce: % / %', n.event_type, n.coalesced_count;
  end if;
  if (select count(*) from public.support_notifications
      where ticket_id = t.id and recipient = 'agent@example.invalid' and state = 'pending') <> 1 then
    raise exception 'coalescing must keep exactly one pending row';
  end if;

  -- 2. Positive control: without an assignment, the newest event type still wins.
  perform public.support_enqueue_recipient(t, 'created:' || gen_random_uuid(), 'staff', 'owner@example.invalid');
  perform public.support_enqueue_recipient(t, 'reply:' || gen_random_uuid(), 'staff', 'owner@example.invalid');
  select event_type into n
    from public.support_notifications
    where ticket_id = t.id and recipient = 'owner@example.invalid' and state = 'pending';
  if n.event_type is distinct from 'reply' then
    raise exception 'non-assigned coalescing should take the newest event, got %', n.event_type;
  end if;
end $$;
rollback;

-- Privileges stay service_role-only.
do $$
begin
  if has_function_privilege('anon', 'public.support_enqueue_recipient(public.support_tickets, text, text, text)', 'execute')
     or has_function_privilege('authenticated', 'public.support_enqueue_recipient(public.support_tickets, text, text, text)', 'execute') then
    raise exception 'support_enqueue_recipient must not be executable by anon or authenticated';
  end if;
end $$;
