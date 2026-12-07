-- Review (assistant + ticket email): keep "assigned" and the update count when an older
-- staff notification is folded into the newer pending one on a retry path.
--
-- 20261208090300_notification_coalesce.sql made "assigned" sticky when a NEW event
-- coalesces into a pending row. Three other paths fold an older row into the pending
-- row for the same (ticket_id, recipient, audience) and still dropped it, so the
-- assignee got "A customer replied to ticket #N" and was never told the ticket is theirs:
--   1. the drain writes a 'sending' row back to 'pending' after HTTP 429/5xx while a
--      newer pending row exists; support_notifications_coalesce_retry cancels it;
--   2. that write loses the race with a concurrent enqueue, PostgREST returns 409 and
--      the drain cancels the 'sending' row itself (app/api/tickets/drain/route.ts);
--   3. the owner retries a failed/unknown row while a pending row exists
--      (support_review_delivery).
-- Paths 1 and 2 also dropped the folded row's coalesced_count. Every fold now carries
-- 'assigned' and the count into the pending row. support_review_delivery is copied
-- from 20261208080000_staff_settings.sql with only the sibling update changed.

create or replace function public.support_notifications_coalesce_retry()
returns trigger
language plpgsql set search_path = '' as $$
begin
  -- Runs only for sending -> pending (drain retry) and sending -> cancelled (drain
  -- retiring a retry that lost the race with a newer pending row).
  update public.support_notifications p
    set event_type = case when new.event_type = 'assigned' then 'assigned' else p.event_type end,
        coalesced_count = p.coalesced_count + new.coalesced_count
    where p.ticket_id = new.ticket_id
      and p.recipient = new.recipient
      and p.audience = new.audience
      and p.state = 'pending'
      and p.id <> new.id;
  if found and new.state = 'pending' then
    new.state := 'cancelled';
    new.last_error := coalesce(new.last_error || '; ', '') || 'superseded by newer pending notification';
  end if;
  return new;
end; $$;

drop trigger support_notifications_coalesce_retry_trg on public.support_notifications;
create trigger support_notifications_coalesce_retry_trg
  before update of state on public.support_notifications
  for each row
  when (old.state = 'sending' and new.state in ('pending', 'cancelled'))
  execute function public.support_notifications_coalesce_retry();

create or replace function public.support_review_delivery(
  p_actor uuid,
  p_id uuid,
  p_action text
) returns void
language plpgsql
security invoker
set search_path = '' as $$
declare
  v_row public.support_notifications;
  v_existing_pending uuid;
begin
  if not exists (
    select from public.support_staff
    where user_id = p_actor and role = 'owner'
  ) then
    raise exception 'forbidden';
  end if;

  if p_action is null or p_action not in ('retry', 'dismiss') then
    raise exception 'invalid';
  end if;

  select * into v_row
  from public.support_notifications
  where id = p_id
  for update;
  if not found then
    raise exception 'missing';
  end if;

  if v_row.state not in ('failed', 'unknown') then
    return;
  end if;

  if p_action = 'retry' then
    select id into v_existing_pending
    from public.support_notifications
    where ticket_id = v_row.ticket_id
      and recipient = v_row.recipient
      and audience = v_row.audience
      and state = 'pending'
      and id <> v_row.id
    for update;

    if found then
      update public.support_notifications
      set coalesced_count = coalesced_count + v_row.coalesced_count,
          event_type = case when v_row.event_type = 'assigned' then 'assigned' else event_type end,
          next_attempt = least(next_attempt, now())
      where id = v_existing_pending;

      update public.support_notifications
      set state = 'cancelled',
          claim = null,
          last_error = 'reconciled into pending delivery by owner'
      where id = p_id;
    else
      update public.support_notifications
      set state = 'pending',
          claim = null,
          attempts = 0,
          next_attempt = now(),
          last_error = null
      where id = p_id;
    end if;
  else
    update public.support_notifications
    set state = 'cancelled',
        claim = null,
        last_error = 'reconciled by owner'
    where id = p_id;
  end if;
end; $$;

revoke all on function
  public.support_notifications_coalesce_retry(),
  public.support_review_delivery(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function
  public.support_notifications_coalesce_retry(),
  public.support_review_delivery(uuid, uuid, text)
  to service_role;
