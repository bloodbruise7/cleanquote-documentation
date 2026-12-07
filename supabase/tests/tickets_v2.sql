-- Isolated database regression for support_v2. All generated rows roll back.
begin;
set local role service_role;
do $$
declare
  owner_id uuid := gen_random_uuid();
  agent_sub uuid := gen_random_uuid();
  agent_unsub uuid := gen_random_uuid();
  customer uuid := gen_random_uuid();
  other_user uuid := gen_random_uuid();
  throttled_user uuid := gen_random_uuid();
  tenant text := 'biz_' || replace(gen_random_uuid()::text, '-', '');
  other_tenant text := 'biz_' || replace(gen_random_uuid()::text, '-', '');
  conv uuid := gen_random_uuid();
  conv_throttle uuid := gen_random_uuid();
  conv_extra uuid;
  req uuid := gen_random_uuid();
  dup_req uuid := gen_random_uuid();
  assign_req uuid := gen_random_uuid();
  close_req uuid := gen_random_uuid();
  reopen_req uuid := gen_random_uuid();
  ticket uuid;
  throttle_ticket uuid;
  sending_id uuid;
  snapshot jsonb := '[{"role":"user","content":"synthetic v2 question"},{"role":"assistant","content":"synthetic answer","area":"invoicing","intent":"troubleshoot"}]';
  fn text;
begin
  -- 1. Privilege lockdown: neither authenticated nor anon may execute any new/replaced function.
  foreach fn in array array[
    'public.support_notifications_coalesce_retry()',
    'public.support_enqueue_recipient(public.support_tickets,text,text,text)',
    'public.support_enqueue(public.support_tickets,text,text)',
    'public.support_create(text,text,text,text,text,uuid,uuid)',
    'public.support_update(uuid,text,uuid,boolean,text,text,uuid,boolean,text)'
  ] loop
    if has_function_privilege('authenticated', fn, 'execute')
       or has_function_privilege('anon', fn, 'execute') then
      raise exception 'privileged function exposed: %', fn;
    end if;
  end loop;

  -- Setup staff directory: owner (subscribed), agent_sub (subscribed), agent_unsub (unsubscribed).
  perform public.support_bootstrap(owner_id, 'brandon@thecleanquote.com');
  perform public.support_configure(owner_id, 'member', agent_sub, 'agent-sub@example.invalid', 'agent', null);
  perform public.support_configure(owner_id, 'member', agent_unsub, 'agent-unsub@example.invalid', 'agent', null);
  perform public.support_configure(owner_id, 'notify', agent_unsub, null, null, false);

  -- 2. Ticket creation: default priority='normal', customer receipt email, idempotent repeat.
  insert into public.docs_conversations(id, user_id, tenant_id, messages, escalation_allowed)
    values (conv, customer::text, tenant, snapshot, true);
  ticket := public.support_create(tenant, customer::text, 'customer@example.invalid', 'V2 Subject', 'Initial body', conv, req);

  if not exists (
    select from public.support_tickets
    where id = ticket and priority = 'normal' and closed_by is null and resolved_at is null
  ) then
    raise exception 'unexpected initial ticket state';
  end if;

  if (select count(*) from public.support_notifications
      where ticket_id = ticket and audience = 'customer'
        and event_key = 'received:' || ticket and event_type = 'received'
        and recipient = 'customer@example.invalid' and coalesced_count = 1) <> 1 then
    raise exception 'missing customer receipt notification';
  end if;

  -- Idempotent repeat with same p_request enqueues nothing more and appends no reply.
  if public.support_create(tenant, customer::text, 'customer@example.invalid', 'V2 Subject', 'Initial body', conv, req) <> ticket then
    raise exception 'idempotent create returned wrong id';
  end if;
  if (select count(*) from public.support_replies where ticket_id = ticket) <> 1
     or (select count(*) from public.support_notifications where ticket_id = ticket and audience = 'customer' and coalesced_count = 1) <> 1 then
    raise exception 'idempotent create duplicated reply or receipt';
  end if;

  -- 3. Priority: staff-only, validated enum.
  perform public.support_update(ticket, tenant, agent_sub, true, 'priority', 'urgent', gen_random_uuid());
  if (select priority from public.support_tickets where id = ticket) <> 'urgent' then
    raise exception 'priority not updated';
  end if;
  perform public.support_update(ticket, tenant, agent_sub, true, 'priority', 'low', gen_random_uuid());
  if (select priority from public.support_tickets where id = ticket) <> 'low' then
    raise exception 'priority not updated to low';
  end if;
  begin
    perform public.support_update(ticket, tenant, agent_sub, true, 'priority', 'critical', gen_random_uuid());
    raise exception 'accepted invalid priority';
  exception when raise_exception then
    if sqlerrm <> 'invalid' then raise; end if;
  end;
  begin
    perform public.support_update(ticket, tenant, customer, false, 'priority', 'high', gen_random_uuid());
    raise exception 'customer changed priority';
  exception when raise_exception then
    if sqlerrm <> 'forbidden' then raise; end if;
  end;

  -- 4. Duplicate-conversation handling on active ticket: appends p_body instead of discarding.
  perform public.support_update(ticket, tenant, agent_sub, true, 'reply', 'Waiting on details', gen_random_uuid());
  if (select status from public.support_tickets where id = ticket) <> 'waiting' then
    raise exception 'expected waiting status after staff reply';
  end if;
  if public.support_create(tenant, customer::text, 'customer@example.invalid', 'Ignored subject', 'Follow-up from same chat', conv, dup_req) <> ticket then
    raise exception 'duplicate conversation returned wrong ticket';
  end if;
  -- Idempotent repeat of duplicate-conversation append:
  if public.support_create(tenant, customer::text, 'customer@example.invalid', 'Ignored subject', 'Follow-up from same chat', conv, dup_req) <> ticket then
    raise exception 'idempotent duplicate conversation failed';
  end if;
  if not exists (
    select from public.support_replies
    where id = dup_req and ticket_id = ticket and author_role = 'customer' and body = 'Follow-up from same chat'
  ) or (select status from public.support_tickets where id = ticket) <> 'open' then
    raise exception 'duplicate conversation body was dropped or status not reopened';
  end if;

  -- 5. Notification coalescing (staff & customer) + post-claim new row + retry collision safety.
  while (select count(*) from public.support_claim()) > 0 loop null; end loop;

  perform public.support_update(ticket, tenant, customer, false, 'reply', 'Burst 1', gen_random_uuid());
  perform public.support_update(ticket, tenant, customer, false, 'reply', 'Burst 2', gen_random_uuid());
  perform public.support_update(ticket, tenant, customer, false, 'reply', 'Burst 3', gen_random_uuid());

  if (select count(*) from public.support_notifications
      where ticket_id = ticket and audience = 'staff' and state = 'pending') <> 2 then
    raise exception 'expected exactly 1 pending staff notification per subscribed recipient (2 total)';
  end if;
  if (select count(*) from public.support_notifications
      where ticket_id = ticket and audience = 'staff' and state = 'pending' and coalesced_count = 3) <> 2 then
    raise exception 'expected coalesced_count = 3 on staff pending notifications';
  end if;
  if exists (select from public.support_notifications where recipient = 'agent-unsub@example.invalid') then
    raise exception 'unsubscribed agent received staff notification';
  end if;

  -- Claim moves pending rows to sending; next reply enqueues a fresh pending row per recipient.
  if (select count(*) from public.support_claim() where ticket_id = ticket and audience = 'staff') <> 2 then
    raise exception 'expected to claim 2 coalesced staff rows';
  end if;
  select id into sending_id from public.support_notifications
    where ticket_id = ticket and audience = 'staff' and recipient = 'brandon@thecleanquote.com' and state = 'sending'
    limit 1;

  perform public.support_update(ticket, tenant, customer, false, 'reply', 'After claim', gen_random_uuid());
  if (select count(*) from public.support_notifications
      where ticket_id = ticket and audience = 'staff' and state = 'pending' and coalesced_count = 1) <> 2 then
    raise exception 'expected fresh pending rows after claim';
  end if;

  -- Simulate SendGrid 429 retry PATCH on sending_id while a newer pending row exists:
  -- trigger should cancel the stale retry cleanly without unique_violation.
  update public.support_notifications
    set state = 'pending', claim = null, last_error = 'SendGrid HTTP 429'
    where id = sending_id;
  if (select state from public.support_notifications where id = sending_id) <> 'cancelled' then
    raise exception 'stale retry was not cancelled when superseded by newer pending row';
  end if;

  -- Customer-audience coalescing: 2 staff replies + 1 status change = 1 pending customer row.
  while (select count(*) from public.support_claim()) > 0 loop null; end loop;
  perform public.support_update(ticket, tenant, agent_sub, true, 'reply', 'Staff burst 1', gen_random_uuid());
  perform public.support_update(ticket, tenant, agent_sub, true, 'reply', 'Staff burst 2', gen_random_uuid());
  perform public.support_update(ticket, tenant, agent_sub, true, 'status', 'open', gen_random_uuid());
  if (select count(*) from public.support_notifications
      where ticket_id = ticket and audience = 'customer' and state = 'pending' and coalesced_count = 3) <> 1 then
    raise exception 'customer notifications did not coalesce to 1 pending row';
  end if;
  if (select count(*) from public.support_claim() where ticket_id = ticket and audience = 'customer') <> 1 then
    raise exception 'expected 1 claimed customer row';
  end if;
  perform public.support_update(ticket, tenant, agent_sub, true, 'reply', 'Staff after claim', gen_random_uuid());
  if (select count(*) from public.support_notifications
      where ticket_id = ticket and audience = 'customer' and state = 'pending' and coalesced_count = 1) <> 1 then
    raise exception 'expected new customer pending row after claim';
  end if;

  -- 6. Assignment notifications.
  while (select count(*) from public.support_claim()) > 0 loop null; end loop;

  perform public.support_update(ticket, tenant, owner_id, true, 'assign', agent_sub::text, assign_req);
  if (select count(*) from public.support_notifications
      where ticket_id = ticket and state = 'pending'
        and event_key = 'assigned:' || assign_req and event_type = 'assigned'
        and recipient = 'agent-sub@example.invalid' and audience = 'staff') <> 1
     or exists (select from public.support_notifications
                where ticket_id = ticket and state = 'pending' and recipient = 'brandon@thecleanquote.com') then
    raise exception 'assignment notification not routed exclusively to subscribed assignee';
  end if;

  -- Claim, then reassign to same person: no new notification.
  while (select count(*) from public.support_claim()) > 0 loop null; end loop;
  perform public.support_update(ticket, tenant, owner_id, true, 'assign', agent_sub::text, gen_random_uuid());
  if exists (select from public.support_notifications where ticket_id = ticket and state = 'pending') then
    raise exception 'reassigning to same person enqueued notification';
  end if;

  -- Unassign: no notification.
  perform public.support_update(ticket, tenant, owner_id, true, 'assign', '', gen_random_uuid());
  if (select assigned_to from public.support_tickets where id = ticket) is not null
     or exists (select from public.support_notifications where ticket_id = ticket and state = 'pending') then
    raise exception 'unassigning failed or enqueued notification';
  end if;

  -- Assign to unsubscribed agent: updates assigned_to, no notification.
  perform public.support_update(ticket, tenant, owner_id, true, 'assign', agent_unsub::text, gen_random_uuid());
  if (select assigned_to from public.support_tickets where id = ticket) <> agent_unsub
     or exists (select from public.support_notifications where ticket_id = ticket and state = 'pending') then
    raise exception 'assigning unsubscribed agent failed or enqueued notification';
  end if;

  -- Assign to unknown UUID raises invalid.
  begin
    perform public.support_update(ticket, tenant, owner_id, true, 'assign', gen_random_uuid()::text, gen_random_uuid());
    raise exception 'accepted nonexistent assignee';
  exception when raise_exception then
    if sqlerrm <> 'invalid' then raise; end if;
  end;

  -- 7. Customer close & reopen (with ownership checks, 30-day window, 5-active cap, duplicate-conversation on resolved).
  begin
    perform public.support_update(ticket, tenant, other_user, false, 'close', '', gen_random_uuid());
    raise exception 'foreign user closed ticket';
  exception when raise_exception then
    if sqlerrm <> 'missing' then raise; end if;
  end;
  begin
    perform public.support_update(ticket, other_tenant, customer, false, 'close', '', gen_random_uuid());
    raise exception 'foreign tenant closed ticket';
  exception when raise_exception then
    if sqlerrm <> 'missing' then raise; end if;
  end;

  perform public.support_update(ticket, tenant, customer, false, 'close', '', close_req);
  if not exists (
    select from public.support_tickets
    where id = ticket and status = 'resolved' and closed_by = 'customer' and resolved_at is not null
  ) then
    raise exception 'customer close did not set resolved/closed_by/resolved_at';
  end if;
  if not exists (
    select from public.support_replies
    where id = close_req and ticket_id = ticket and author_role = 'system'
  ) then
    raise exception 'customer close did not add system reply';
  end if;
  if (select count(*) from public.support_notifications
      where ticket_id = ticket and audience = 'staff' and state = 'pending' and event_type = 'closed') <> 2 then
    raise exception 'customer close did not enqueue staff notifications';
  end if;

  -- Duplicate-conversation support_create on a resolved ticket raises 'already_open' (never drops p_body).
  begin
    perform public.support_create(tenant, customer::text, 'customer@example.invalid', 'Again', 'Must not be dropped', conv, gen_random_uuid());
    raise exception 'accepted duplicate conversation on resolved ticket';
  exception when raise_exception then
    if sqlerrm <> 'already_open' then raise; end if;
  end;

  -- Ownership checks on customer reopen.
  begin
    perform public.support_update(ticket, tenant, other_user, false, 'reopen', '', gen_random_uuid());
    raise exception 'foreign user reopened ticket';
  exception when raise_exception then
    if sqlerrm <> 'missing' then raise; end if;
  end;
  begin
    perform public.support_update(ticket, other_tenant, customer, false, 'reopen', '', gen_random_uuid());
    raise exception 'foreign tenant reopened ticket';
  exception when raise_exception then
    if sqlerrm <> 'missing' then raise; end if;
  end;

  -- 30-day window check on customer reopen.
  update public.support_tickets set resolved_at = now() - interval '31 days' where id = ticket;
  begin
    perform public.support_update(ticket, tenant, customer, false, 'reopen', '', gen_random_uuid());
    raise exception 'reopened ticket older than 30 days';
  exception when raise_exception then
    if sqlerrm <> 'reopen_expired' then raise; end if;
  end;
  update public.support_tickets set resolved_at = now() - interval '29 days' where id = ticket;

  -- Fill 5 active slots for the tenant; customer reopen must hit active_limit.
  for n in 1..5 loop
    conv_extra := gen_random_uuid();
    insert into public.docs_conversations(id, user_id, tenant_id, messages, escalation_allowed)
      values (conv_extra, other_user::text, tenant, snapshot, true);
    perform public.support_create(tenant, other_user::text, 'other@example.invalid', 'Slot ' || n, 'Body', conv_extra, gen_random_uuid());
  end loop;
  begin
    perform public.support_update(ticket, tenant, customer, false, 'reopen', '', gen_random_uuid());
    raise exception 'customer reopen exceeded 5-active cap';
  exception when raise_exception then
    if sqlerrm <> 'active_limit' then raise; end if;
  end;

  -- Free one slot via staff resolution, then customer reopen succeeds within 30 days.
  perform public.support_update(
    (select id from public.support_tickets where tenant_id = tenant and user_id = other_user::text and status <> 'resolved' limit 1),
    tenant, agent_sub, true, 'status', 'resolved', gen_random_uuid()
  );
  perform public.support_update(ticket, tenant, customer, false, 'reopen', '', reopen_req);
  if not exists (
    select from public.support_tickets
    where id = ticket and status = 'open' and closed_by is null and resolved_at is null
  ) or not exists (
    select from public.support_replies
    where id = reopen_req and ticket_id = ticket and author_role = 'system'
  ) then
    raise exception 'customer reopen did not restore open state';
  end if;

  -- 8. Customer reply throttle: 20 per author per rolling 60 minutes; 21st raises rate_limited; staff unaffected.
  insert into public.docs_conversations(id, user_id, tenant_id, messages, escalation_allowed)
    values (conv_throttle, throttled_user::text, other_tenant, snapshot, true);
  throttle_ticket := public.support_create(
    other_tenant, throttled_user::text, 'throttled@example.invalid', 'Throttle test', 'Opening post', conv_throttle, gen_random_uuid()
  );
  -- Backdate opening post outside the 60-minute window so exactly 20 follow-up replies fit in-window.
  update public.support_replies
    set created_at = now() - interval '61 minutes'
    where ticket_id = throttle_ticket;

  for n in 1..20 loop
    perform public.support_update(throttle_ticket, other_tenant, throttled_user, false, 'reply', 'Reply #' || n, gen_random_uuid());
  end loop;

  begin
    perform public.support_update(throttle_ticket, other_tenant, throttled_user, false, 'reply', 'Reply #21', gen_random_uuid());
    raise exception '21st customer reply was not rate limited';
  exception when raise_exception then
    if sqlerrm <> 'rate_limited' then raise; end if;
  end;

  -- Duplicate-conversation append path is also throttled.
  begin
    perform public.support_create(other_tenant, throttled_user::text, 'throttled@example.invalid', 'Bypass', 'Attempt #21 via create', conv_throttle, gen_random_uuid());
    raise exception 'duplicate-conversation create bypassed reply throttle';
  exception when raise_exception then
    if sqlerrm <> 'rate_limited' then raise; end if;
  end;

  -- Staff replies are unaffected by the customer throttle.
  perform public.support_update(throttle_ticket, other_tenant, agent_sub, true, 'reply', 'Staff reply unaffected', gen_random_uuid());

  -- Aging one reply past 60 minutes frees a slot.
  update public.support_replies
    set created_at = now() - interval '61 minutes'
    where id = (
      select id from public.support_replies
      where ticket_id = throttle_ticket and author_role = 'customer' and created_at >= now() - interval '60 minutes'
      limit 1
    );
  perform public.support_update(throttle_ticket, other_tenant, throttled_user, false, 'reply', 'Reply after window slide', gen_random_uuid());
end $$;
rollback;
