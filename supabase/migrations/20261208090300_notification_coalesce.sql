-- Keep "assigned" when a later event coalesces into a pending staff notification.
--
-- support_enqueue_recipient (20261208010000_support_v2.sql) keeps one pending
-- notification per (ticket, recipient, audience) and overwrites its event_type with
-- the newest event. An "assigned" notice followed by a customer reply therefore
-- became a single "reply" email and the assignee never learned the ticket was
-- assigned to them. This replaces the function with the same body except that an
-- "assigned" event_type is sticky; coalesced_count still records the extra update.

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
        -- An assignment notice must survive coalescing, or the assignee is never
        -- told the ticket is theirs (the later event still raises coalesced_count).
        event_type = case when event_type = 'assigned' then 'assigned' else v_event_type end,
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

revoke all on function public.support_enqueue_recipient(public.support_tickets, text, text, text)
  from public, anon, authenticated;
grant execute on function public.support_enqueue_recipient(public.support_tickets, text, text, text)
  to service_role;
