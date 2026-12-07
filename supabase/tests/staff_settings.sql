-- Isolated database regression for staff settings, recent sign-ins, safe
-- removal, and delivery reconciliation. All generated rows roll back.
begin;
set local role service_role;
do $$
declare
  bound_owner uuid := gen_random_uuid();
  second_owner uuid := gen_random_uuid();
  agent_id uuid := gen_random_uuid();
  customer_id uuid := gen_random_uuid();
  candidate_a uuid := gen_random_uuid();
  candidate_b uuid := gen_random_uuid();
  old_candidate uuid := gen_random_uuid();
  conv_id uuid := gen_random_uuid();
  v_ticket_id uuid;
  failed_id uuid := gen_random_uuid();
  unknown_id uuid := gen_random_uuid();
  dismiss_failed_id uuid := gen_random_uuid();
  dismiss_unknown_id uuid := gen_random_uuid();
  pending_id uuid := gen_random_uuid();
  sending_id uuid := gen_random_uuid();
  accepted_id uuid := gen_random_uuid();
  coalesce_pending_id uuid := gen_random_uuid();
  coalesce_failed_id uuid := gen_random_uuid();
  tenant text := 'biz_' || replace(gen_random_uuid()::text, '-', '');
  fn text;
  i integer;
  tok text;
  nonce text;
  recent_count integer;
begin
  -- 1. Privilege lockdown: anon/authenticated cannot execute; service_role can.
  foreach fn in array array[
    'public.support_configure(uuid,text,uuid,text,text,boolean)',
    'public.support_recent_signins(uuid,text)',
    'public.support_review_delivery(uuid,uuid,text)'
  ] loop
    if has_function_privilege('authenticated', fn, 'execute')
       or has_function_privilege('anon', fn, 'execute') then
      raise exception 'privileged function exposed: %', fn;
    end if;
    if not has_function_privilege('service_role', fn, 'execute') then
      raise exception 'service_role missing execute on %', fn;
    end if;
  end loop;

  -- 2. Bootstrap bound owner, add second owner and agent.
  perform public.support_bootstrap(bound_owner, 'brandon@thecleanquote.com');
  perform public.support_configure(bound_owner, 'member', second_owner, 'Owner2@Example.Invalid', 'owner', null);
  perform public.support_configure(bound_owner, 'member', agent_id, 'agent@example.invalid', 'agent', null);

  if (select email from public.support_staff where user_id = second_owner) <> 'owner2@example.invalid' then
    raise exception 'member email was not lowercased';
  end if;

  -- Agent cannot configure staff or read recent sign-ins.
  begin
    perform public.support_configure(agent_id, 'remove', second_owner, null, null, null);
    raise exception 'agent removed staff member';
  exception when raise_exception then
    if sqlerrm <> 'forbidden' then raise; end if;
  end;

  begin
    perform * from public.support_recent_signins(agent_id, null);
    raise exception 'agent listed recent sign-ins';
  exception when raise_exception then
    if sqlerrm <> 'forbidden' then raise; end if;
  end;

  -- 3. Safe removal: cannot remove self, cannot remove or demote bound owner.
  begin
    perform public.support_configure(bound_owner, 'remove', bound_owner, null, null, null);
    raise exception 'owner removed self';
  exception when raise_exception then
    if sqlerrm <> 'own_role' then raise; end if;
  end;

  begin
    perform public.support_configure(second_owner, 'remove', bound_owner, null, null, null);
    raise exception 'second owner removed bound owner';
  exception when raise_exception then
    if sqlerrm <> 'forbidden' then raise; end if;
  end;

  begin
    perform public.support_configure(second_owner, 'member', bound_owner, 'brandon@thecleanquote.com', 'agent', null);
    raise exception 'second owner demoted bound owner';
  exception when raise_exception then
    if sqlerrm <> 'forbidden' then raise; end if;
  end;

  if not exists (select from public.support_owner_binding where user_id = bound_owner)
     or not exists (select from public.support_staff where user_id = bound_owner and role = 'owner') then
    raise exception 'bound owner or binding was altered';
  end if;

  -- Owner can remove an agent and a non-bound second owner.
  perform public.support_configure(bound_owner, 'remove', second_owner, null, null, null);
  if exists (select from public.support_staff where user_id = second_owner) then
    raise exception 'non-bound second owner was not removed';
  end if;

  -- 4. Recent sign-ins: distinct (user_id, email) in last 30 days, excluding staff, searchable, capped at 50.
  -- Insert duplicate sessions for candidate_a, one for candidate_b, one for existing staff (agent_id), one older than 30 days.
  insert into public.portal_sessions (token_hash, nonce_hash, user_id, tenant_id, email, expires_at, created_at)
  values
    (repeat('a', 64), repeat('1', 64), candidate_a, tenant, 'Alice@Alpha.Example.Invalid', now() + interval '1 hour', now() - interval '2 days'),
    (repeat('b', 64), repeat('2', 64), candidate_a, tenant, 'alice@alpha.example.invalid', now() + interval '1 hour', now() - interval '1 hour'),
    (repeat('c', 64), repeat('3', 64), candidate_b, tenant, 'bob_percent%user@beta.example.invalid', now() + interval '1 hour', now() - interval '3 hours'),
    (repeat('d', 64), repeat('4', 64), agent_id, tenant, 'agent@example.invalid', now() + interval '1 hour', now() - interval '10 minutes'),
    (repeat('e', 64), repeat('5', 64), old_candidate, tenant, 'stale@alpha.example.invalid', now() - interval '29 days', now() - interval '31 days');

  if (select count(*) from public.support_recent_signins(bound_owner, null)) <> 2 then
    raise exception 'expected exactly 2 distinct recent non-staff sign-ins';
  end if;

  if exists (select from public.support_recent_signins(bound_owner, null) where user_id in (agent_id, old_candidate)) then
    raise exception 'existing staff or >30d session appeared in recent sign-ins';
  end if;

  -- Search is case-insensitive and treats % literally (no LIKE wildcard blowup).
  if (select count(*) from public.support_recent_signins(bound_owner, 'ALICE@alpha')) <> 1 then
    raise exception 'case-insensitive email search failed';
  end if;
  if (select count(*) from public.support_recent_signins(bound_owner, '%user')) <> 1 then
    raise exception 'literal percent search failed';
  end if;

  -- 50-row cap: insert 55 additional distinct users in the last 30 days.
  for i in 1..55 loop
    tok := lpad(to_hex(i + 1000), 64, '0');
    nonce := lpad(to_hex(i + 2000), 64, '0');
    insert into public.portal_sessions (token_hash, nonce_hash, user_id, tenant_id, email, expires_at, created_at)
    values (tok, nonce, gen_random_uuid(), tenant, 'bulk-' || i || '@example.invalid', now() + interval '1 hour', now() - make_interval(mins => i));
  end loop;
  select count(*) into recent_count from public.support_recent_signins(bound_owner, null);
  if recent_count <> 50 then
    raise exception 'expected 50-row cap on support_recent_signins, got %', recent_count;
  end if;

  -- 5. Delivery reconciliation: support_review_delivery(p_actor, p_id, p_action).
  insert into public.docs_conversations (id, user_id, tenant_id, messages, escalation_allowed)
    values (conv_id, customer_id::text, tenant, '[{"role":"user","content":"synthetic"}]'::jsonb, true);
  v_ticket_id := public.support_create(tenant, customer_id::text, 'cust@example.invalid', 'Delivery review', 'Body', conv_id, gen_random_uuid());
  -- Drain/clear auto-enqueued rows so fixture states are isolated.
  delete from public.support_notifications where ticket_id = v_ticket_id;

  insert into public.support_notifications (id, event_key, event_type, recipient, ticket_id, audience, ticket_number, message_count, state, attempts, next_attempt, last_error)
  values
    (failed_id, 'reply:failed-1', 'reply', 'r1@example.invalid', v_ticket_id, 'staff', 1, 1, 'failed', 8, now() + interval '1 hour', 'SendGrid HTTP 400'),
    (unknown_id, 'reply:unknown-1', 'reply', 'r2@example.invalid', v_ticket_id, 'staff', 1, 1, 'unknown', 2, now() + interval '1 hour', 'Provider receipt unavailable'),
    (dismiss_failed_id, 'reply:df-1', 'reply', 'r3@example.invalid', v_ticket_id, 'staff', 1, 1, 'failed', 8, now() + interval '1 hour', 'SendGrid HTTP 400'),
    (dismiss_unknown_id, 'reply:du-1', 'reply', 'r4@example.invalid', v_ticket_id, 'staff', 1, 1, 'unknown', 1, now() + interval '1 hour', 'lease expired during delivery'),
    (pending_id, 'reply:pending-1', 'reply', 'r5@example.invalid', v_ticket_id, 'staff', 1, 1, 'pending', 0, now() + interval '30 minutes', 'earlier transient'),
    (sending_id, 'reply:sending-1', 'reply', 'r6@example.invalid', v_ticket_id, 'staff', 1, 1, 'sending', 1, now() + interval '10 minutes', null),
    (accepted_id, 'reply:accepted-1', 'reply', 'r7@example.invalid', v_ticket_id, 'staff', 1, 1, 'accepted', 1, now(), null);

  -- Agent raises forbidden.
  begin
    perform public.support_review_delivery(agent_id, failed_id, 'retry');
    raise exception 'agent retried delivery';
  exception when raise_exception then
    if sqlerrm <> 'forbidden' then raise; end if;
  end;

  -- Invalid action raises invalid.
  begin
    perform public.support_review_delivery(bound_owner, failed_id, 'delete');
    raise exception 'accepted invalid delivery review action';
  exception when raise_exception then
    if sqlerrm <> 'invalid' then raise; end if;
  end;

  -- Missing id raises missing.
  begin
    perform public.support_review_delivery(bound_owner, gen_random_uuid(), 'retry');
    raise exception 'accepted nonexistent delivery id';
  exception when raise_exception then
    if sqlerrm <> 'missing' then raise; end if;
  end;

  -- Retry moves failed and unknown rows to pending with next_attempt <= now(), attempts = 0, last_error = null.
  perform public.support_review_delivery(bound_owner, failed_id, 'retry');
  perform public.support_review_delivery(bound_owner, unknown_id, 'retry');

  if not exists (
    select from public.support_notifications
    where id = failed_id and state = 'pending' and attempts = 0 and last_error is null and claim is null
      and next_attempt <= now() + interval '5 seconds'
  ) then
    raise exception 'retry did not move failed row to pending';
  end if;

  if not exists (
    select from public.support_notifications
    where id = unknown_id and state = 'pending' and attempts = 0 and last_error is null and claim is null
      and next_attempt <= now() + interval '5 seconds'
  ) then
    raise exception 'retry did not move unknown row to pending';
  end if;

  -- Dismiss moves failed and unknown rows to cancelled with last_error = 'reconciled by owner'.
  perform public.support_review_delivery(bound_owner, dismiss_failed_id, 'dismiss');
  perform public.support_review_delivery(bound_owner, dismiss_unknown_id, 'dismiss');

  if not exists (
    select from public.support_notifications
    where id = dismiss_failed_id and state = 'cancelled' and last_error = 'reconciled by owner'
  ) then
    raise exception 'dismiss did not cancel failed row';
  end if;

  if not exists (
    select from public.support_notifications
    where id = dismiss_unknown_id and state = 'cancelled' and last_error = 'reconciled by owner'
  ) then
    raise exception 'dismiss did not cancel unknown row';
  end if;

  -- Pending, sending, and accepted rows are untouched by both retry and dismiss.
  perform public.support_review_delivery(bound_owner, pending_id, 'retry');
  perform public.support_review_delivery(bound_owner, pending_id, 'dismiss');
  perform public.support_review_delivery(bound_owner, sending_id, 'retry');
  perform public.support_review_delivery(bound_owner, sending_id, 'dismiss');
  perform public.support_review_delivery(bound_owner, accepted_id, 'retry');
  perform public.support_review_delivery(bound_owner, accepted_id, 'dismiss');

  if not exists (select from public.support_notifications where id = pending_id and state = 'pending' and last_error = 'earlier transient')
     or not exists (select from public.support_notifications where id = sending_id and state = 'sending')
     or not exists (select from public.support_notifications where id = accepted_id and state = 'accepted') then
    raise exception 'pending, sending, or accepted row was unexpectedly modified';
  end if;

  -- Retrying a failed row when another pending row exists for the same (ticket_id, recipient, audience) merges cleanly without unique_violation.
  insert into public.support_notifications (id, event_key, event_type, recipient, ticket_id, audience, ticket_number, message_count, state, attempts, next_attempt, coalesced_count, last_error)
  values
    (coalesce_pending_id, 'reply:cp-1', 'reply', 'r8@example.invalid', v_ticket_id, 'staff', 1, 1, 'pending', 0, now() + interval '20 minutes', 1, null),
    (coalesce_failed_id, 'reply:cf-1', 'reply', 'r8@example.invalid', v_ticket_id, 'staff', 1, 1, 'failed', 8, now(), 2, 'SendGrid HTTP 500');

  perform public.support_review_delivery(bound_owner, coalesce_failed_id, 'retry');

  if not exists (
    select from public.support_notifications
    where id = coalesce_pending_id and state = 'pending' and coalesced_count = 3 and next_attempt <= now() + interval '5 seconds'
  ) or not exists (
    select from public.support_notifications
    where id = coalesce_failed_id and state = 'cancelled'
  ) then
    raise exception 'retry with existing pending row did not merge cleanly';
  end if;
end $$;
rollback;
