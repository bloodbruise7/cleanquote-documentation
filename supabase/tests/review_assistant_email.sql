-- Isolated regression for 20261208090400_review_assistant_email.sql. All rows roll back.
-- A staff "assigned" notification that is folded into a newer pending notification for
-- the same (ticket, recipient, audience) must hand 'assigned' and its update count to
-- that pending row on every fold path, not only when a new event coalesces:
--   1. the drain retries a 'sending' row to 'pending' after HTTP 429/5xx and the
--      coalesce-retry trigger supersedes it;
--   2. that retry loses the race with a concurrent enqueue (PostgREST 409) and the
--      drain cancels the 'sending' row itself;
--   3. the owner retries a failed row from settings while a pending row exists.
begin;
set local role service_role;
do $$
declare
  owner_id uuid := gen_random_uuid();
  tenant text := 'biz_' || replace(gen_random_uuid()::text, '-', '');
  v_ticket uuid := gen_random_uuid();
  t public.support_tickets;
  r_old uuid;
  r_newer uuid;
  n record;
  agent text;
  scenario integer;
  failures text[] := '{}';
begin
  insert into public.support_staff(user_id, email, role)
    values (owner_id, 'review-owner@example.invalid', 'owner');
  insert into public.support_tickets(id, tenant_id, user_id, customer_email, subject, conversation_id)
    values (v_ticket, tenant, gen_random_uuid()::text, 'review-customer@example.invalid', 'Review', gen_random_uuid());
  select * into t from public.support_tickets where id = v_ticket;

  for scenario in 1..3 loop
    agent := 'review-agent-' || scenario || '@example.invalid';
    perform public.support_enqueue_recipient(t, 'assigned:' || gen_random_uuid(), 'staff', agent);
    select id into r_old from public.support_notifications
      where ticket_id = t.id and recipient = agent and state = 'pending';
    -- The drain claims the assignment notice ...
    update public.support_notifications
      set state = 'sending', claim = gen_random_uuid(), attempts = attempts + 1,
          next_attempt = now() + interval '10 minutes'
      where id = r_old;
    -- ... and a customer reply is queued for the same recipient while it is sending.
    perform public.support_enqueue_recipient(t, 'reply:' || gen_random_uuid(), 'staff', agent);
    select id into r_newer from public.support_notifications
      where ticket_id = t.id and recipient = agent and state = 'pending';
    if r_newer is null or r_newer = r_old then
      raise exception 'scenario %: expected a separate pending reply row', scenario;
    end if;

    if scenario = 1 then
      -- SendGrid 503: the drain writes the row back to pending.
      update public.support_notifications
        set state = 'pending', claim = null, last_error = 'SendGrid HTTP 503'
        where id = r_old and state = 'sending';
    elsif scenario = 2 then
      -- The pending write hit the unique index (409): the drain retires the row itself.
      update public.support_notifications
        set state = 'cancelled', claim = null,
            last_error = 'SendGrid HTTP 503; superseded by newer pending notification'
        where id = r_old and state = 'sending';
    else
      -- SendGrid 400: failed; the owner retries it from settings.
      update public.support_notifications
        set state = 'failed', claim = null, last_error = 'SendGrid HTTP 400'
        where id = r_old and state = 'sending';
      perform public.support_review_delivery(owner_id, r_old, 'retry');
    end if;

    if (select state from public.support_notifications where id = r_old) <> 'cancelled' then
      failures := failures || format('scenario %s: folded row was not cancelled', scenario);
    end if;
    select event_type, coalesced_count into n from public.support_notifications where id = r_newer;
    if n.event_type is distinct from 'assigned' or n.coalesced_count <> 2 then
      failures := failures || format(
        'scenario %s: pending row is %s / count %s, expected assigned / 2',
        scenario, n.event_type, n.coalesced_count);
    end if;
    if (select count(*) from public.support_notifications
        where ticket_id = t.id and recipient = agent and state = 'pending') <> 1 then
      failures := failures || format('scenario %s: expected exactly one pending row', scenario);
    end if;
  end loop;

  if cardinality(failures) > 0 then
    raise exception 'assigned notification lost on a fold path: %', array_to_string(failures, '; ');
  end if;

  -- Controls. (a) A non-assigned row folded into a pending row keeps the newer event
  -- type and adds its count.
  agent := 'review-control-a@example.invalid';
  perform public.support_enqueue_recipient(t, 'created:' || gen_random_uuid(), 'staff', agent);
  select id into r_old from public.support_notifications
    where ticket_id = t.id and recipient = agent and state = 'pending';
  update public.support_notifications set state = 'sending', claim = gen_random_uuid() where id = r_old;
  perform public.support_enqueue_recipient(t, 'reply:' || gen_random_uuid(), 'staff', agent);
  select id into r_newer from public.support_notifications
    where ticket_id = t.id and recipient = agent and state = 'pending';
  update public.support_notifications set state = 'pending', claim = null where id = r_old;
  select event_type, coalesced_count into n from public.support_notifications where id = r_newer;
  if n.event_type is distinct from 'reply' or n.coalesced_count <> 2
     or (select state from public.support_notifications where id = r_old) <> 'cancelled' then
    raise exception 'control a: non-assigned fold should keep reply and count 2, got % / %',
      n.event_type, n.coalesced_count;
  end if;

  -- (b) A retry with no pending sibling simply goes back to pending.
  agent := 'review-control-b@example.invalid';
  perform public.support_enqueue_recipient(t, 'assigned:' || gen_random_uuid(), 'staff', agent);
  select id into r_old from public.support_notifications
    where ticket_id = t.id and recipient = agent and state = 'pending';
  update public.support_notifications set state = 'sending', claim = gen_random_uuid() where id = r_old;
  update public.support_notifications set state = 'pending', claim = null where id = r_old;
  if (select state from public.support_notifications where id = r_old) <> 'pending' then
    raise exception 'control b: a lone retry must stay pending';
  end if;

  -- (c) A successful send never touches the newer pending row.
  agent := 'review-control-c@example.invalid';
  perform public.support_enqueue_recipient(t, 'assigned:' || gen_random_uuid(), 'staff', agent);
  select id into r_old from public.support_notifications
    where ticket_id = t.id and recipient = agent and state = 'pending';
  update public.support_notifications set state = 'sending', claim = gen_random_uuid() where id = r_old;
  perform public.support_enqueue_recipient(t, 'reply:' || gen_random_uuid(), 'staff', agent);
  select id into r_newer from public.support_notifications
    where ticket_id = t.id and recipient = agent and state = 'pending';
  update public.support_notifications set state = 'accepted', claim = null where id = r_old;
  select event_type, coalesced_count into n from public.support_notifications where id = r_newer;
  if n.event_type is distinct from 'reply' or n.coalesced_count <> 1 then
    raise exception 'control c: an accepted send must not fold, got % / %', n.event_type, n.coalesced_count;
  end if;
end $$;
rollback;

-- The trigger function stays out of reach of anon and authenticated.
do $$
begin
  if has_function_privilege('anon', 'public.support_notifications_coalesce_retry()', 'execute')
     or has_function_privilege('authenticated', 'public.support_notifications_coalesce_retry()', 'execute')
     or has_function_privilege('anon', 'public.support_review_delivery(uuid, uuid, text)', 'execute')
     or has_function_privilege('authenticated', 'public.support_review_delivery(uuid, uuid, text)', 'execute') then
    raise exception 'notification fold functions must not be executable by anon or authenticated';
  end if;
end $$;
