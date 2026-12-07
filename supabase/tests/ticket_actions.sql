-- Isolated database regression for 20261208100000_ticket_actions.sql. All rows roll back.
begin;
set local role service_role;
do $$
declare
  owner_id uuid := gen_random_uuid();
  agent_id uuid := gen_random_uuid();
  customer_cycle uuid := gen_random_uuid();
  customer_resolve uuid := gen_random_uuid();
  tenant_cycle text := 'biz_' || replace(gen_random_uuid()::text, '-', '');
  tenant_resolve text := 'biz_' || replace(gen_random_uuid()::text, '-', '');
  conv_cycle uuid := gen_random_uuid();
  conv_resolve uuid := gen_random_uuid();
  ticket_cycle uuid;
  ticket_resolve uuid;
  t_low uuid := gen_random_uuid();
  t_normal uuid := gen_random_uuid();
  t_high uuid := gen_random_uuid();
  t_urgent uuid := gen_random_uuid();
  res_req uuid := gen_random_uuid();
  ordered_ids uuid[];
  snapshot jsonb := '[{"role":"user","content":"synthetic question"},{"role":"assistant","content":"synthetic answer","area":"invoicing","intent":"troubleshoot"}]';
  fn text;
begin
  -- 1. Privilege lockdown stays intact.
  foreach fn in array array[
    'public.support_create(text,text,text,text,text,uuid,uuid)',
    'public.support_update(uuid,text,uuid,boolean,text,text,uuid,boolean,text)'
  ] loop
    if has_function_privilege('authenticated', fn, 'execute')
       or has_function_privilege('anon', fn, 'execute')
       or not has_function_privilege('service_role', fn, 'execute') then
      raise exception 'unexpected privileges on %', fn;
    end if;
  end loop;

  perform public.support_bootstrap(owner_id, 'brandon@thecleanquote.com');
  perform public.support_configure(owner_id, 'member', agent_id, 'agent-actions@example.invalid', 'agent', null);

  -- 2. Generated priority_rank orders urgent > high > normal > low.
  insert into public.support_tickets(id, tenant_id, user_id, customer_email, subject, conversation_id, priority)
  values
    (t_low, tenant_resolve, customer_resolve::text, 'rank@example.invalid', 'Low', gen_random_uuid(), 'low'),
    (t_normal, tenant_resolve, customer_resolve::text, 'rank@example.invalid', 'Normal', gen_random_uuid(), 'normal'),
    (t_high, tenant_resolve, customer_resolve::text, 'rank@example.invalid', 'High', gen_random_uuid(), 'high'),
    (t_urgent, tenant_resolve, customer_resolve::text, 'rank@example.invalid', 'Urgent', gen_random_uuid(), 'urgent');

  select array_agg(id order by priority_rank desc, updated_at desc, id desc)
  into ordered_ids
  from public.support_tickets
  where id in (t_low, t_normal, t_high, t_urgent);

  if ordered_ids <> array[t_urgent, t_high, t_normal, t_low] then
    raise exception 'priority_rank ordering mismatch: %', ordered_ids;
  end if;

  -- Clean up rank test rows before active-cap tests.
  delete from public.support_tickets where id in (t_low, t_normal, t_high, t_urgent);

  -- 3. Customer reopen counts toward the 20-per-rolling-hour customer throttle.
  insert into public.docs_conversations(id, user_id, tenant_id, messages, escalation_allowed)
    values (conv_cycle, customer_cycle::text, tenant_cycle, snapshot, true);
  ticket_cycle := public.support_create(
    tenant_cycle, customer_cycle::text, 'cycle@example.invalid', 'Cycle test', 'Opening message', conv_cycle, gen_random_uuid()
  );
  -- Age opening post out of the 60-minute window so exactly 20 actions fit.
  update public.support_replies
    set created_at = now() - interval '61 minutes'
    where ticket_id = ticket_cycle;

  -- 10 customer replies + 10 close/reopen cycles = 20 throttled customer actions.
  for n in 1..10 loop
    perform public.support_update(ticket_cycle, tenant_cycle, customer_cycle, false, 'reply', 'Msg ' || n, gen_random_uuid());
  end loop;
  for n in 1..10 loop
    perform public.support_update(ticket_cycle, tenant_cycle, customer_cycle, false, 'close', '', gen_random_uuid());
    perform public.support_update(ticket_cycle, tenant_cycle, customer_cycle, false, 'reopen', '', gen_random_uuid());
  end loop;

  -- 21st customer reply is blocked (reopens counted in the same bucket).
  begin
    perform public.support_update(ticket_cycle, tenant_cycle, customer_cycle, false, 'reply', 'Reply #21', gen_random_uuid());
    raise exception 'reply bypassed shared reopen throttle';
  exception when raise_exception then
    if sqlerrm <> 'rate_limited' then raise; end if;
  end;

  -- Duplicate-conversation append is also blocked by the shared bucket.
  begin
    perform public.support_create(
      tenant_cycle, customer_cycle::text, 'cycle@example.invalid', 'Ignored', 'Dup #21', conv_cycle, gen_random_uuid()
    );
    raise exception 'duplicate-conversation create bypassed shared reopen throttle';
  exception when raise_exception then
    if sqlerrm <> 'rate_limited' then raise; end if;
  end;

  -- Customer can still close their ticket even while throttled, but cannot reopen again.
  perform public.support_update(ticket_cycle, tenant_cycle, customer_cycle, false, 'close', '', gen_random_uuid());
  begin
    perform public.support_update(ticket_cycle, tenant_cycle, customer_cycle, false, 'reopen', '', gen_random_uuid());
    raise exception '21st reopen bypassed customer throttle';
  exception when raise_exception then
    if sqlerrm <> 'rate_limited' then raise; end if;
  end;

  -- Aging one reopen record past 60 minutes frees a slot so reopen succeeds.
  update public.support_replies
    set created_at = now() - interval '61 minutes'
    where id = (
      select id from public.support_replies
      where ticket_id = ticket_cycle
        and author_role = 'system'
        and body = 'Ticket reopened by customer.'
        and created_at >= now() - interval '60 minutes'
      limit 1
    );
  perform public.support_update(ticket_cycle, tenant_cycle, customer_cycle, false, 'reopen', '', gen_random_uuid());
  if (select status from public.support_tickets where id = ticket_cycle) <> 'open' then
    raise exception 'reopen did not succeed after window slide';
  end if;

  -- 4. Staff resolving an already customer-closed ticket preserves written resolution text.
  insert into public.docs_conversations(id, user_id, tenant_id, messages, escalation_allowed)
    values (conv_resolve, customer_resolve::text, tenant_resolve, snapshot, true);
  ticket_resolve := public.support_create(
    tenant_resolve, customer_resolve::text, 'resolve@example.invalid', 'Customer closed race', 'Initial issue', conv_resolve, gen_random_uuid()
  );
  perform public.support_update(ticket_resolve, tenant_resolve, customer_resolve, false, 'close', '', gen_random_uuid());

  -- Drain existing notifications so we can assert the new customer notification cleanly.
  while (select count(*) from public.support_claim()) > 0 loop null; end loop;

  -- Staff resolves with empty resolution and flag=false: pure no-op (no reply, no email).
  perform public.support_update(ticket_resolve, tenant_resolve, agent_id, true, 'status', 'resolved', gen_random_uuid(), false, '   ');
  if exists (select from public.support_replies where ticket_id = ticket_resolve and author_role = 'staff')
     or exists (select from public.support_notifications where ticket_id = ticket_resolve and state = 'pending') then
    raise exception 'empty resolution on already-resolved ticket should be a no-op';
  end if;

  -- Staff resolves with written resolution text and flag=true: reply saved, gap flagged, customer notified, closed_by preserved.
  perform public.support_update(
    ticket_resolve, tenant_resolve, agent_id, true, 'status', 'resolved', res_req, true,
    'Glad you got it sorted! Here are the invoice export steps for reference.'
  );
  if not exists (
    select from public.support_replies
    where id = res_req
      and ticket_id = ticket_resolve
      and author_role = 'staff'
      and body = 'Glad you got it sorted! Here are the invoice export steps for reference.'
  ) then
    raise exception 'staff resolution text was dropped on customer-closed ticket';
  end if;
  if not exists (
    select from public.support_tickets
    where id = ticket_resolve
      and status = 'resolved'
      and closed_by = 'customer'
      and docs_flagged = true
  ) then
    raise exception 'ticket state or docs_flagged unexpected after resolution on customer-closed ticket';
  end if;
  if (select count(*) from public.support_notifications
      where ticket_id = ticket_resolve and audience = 'customer' and state = 'pending' and event_key = 'reply:' || res_req) <> 1 then
    raise exception 'customer was not notified of staff resolution note';
  end if;

  -- Idempotent retry with same p_request does not duplicate reply or raise unique violation.
  perform public.support_update(
    ticket_resolve, tenant_resolve, agent_id, true, 'status', 'resolved', res_req, true,
    'Glad you got it sorted! Here are the invoice export steps for reference.'
  );
  if (select count(*) from public.support_replies where ticket_id = ticket_resolve and author_role = 'staff') <> 1 then
    raise exception 'idempotent retry duplicated staff resolution reply';
  end if;
end $$;
rollback;
