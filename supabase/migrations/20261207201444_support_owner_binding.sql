-- Delivery is available before the first owner has signed in. Receiving
-- a notification does not grant staff access to the linked ticket.
create table public.support_owner_binding (
  singleton boolean primary key default true check(singleton),
  user_id uuid not null unique,
  bound_at timestamptz not null default now()
);
alter table public.support_owner_binding enable row level security;
revoke all on public.support_owner_binding from public, anon, authenticated, service_role;
grant select, insert on public.support_owner_binding to service_role;

-- Preserve an owner previously established through the explicit staff directory.
insert into public.support_owner_binding(user_id)
select user_id from public.support_staff
where lower(email)='brandon@thecleanquote.com' and role='owner';

create or replace function public.support_bootstrap(p_user uuid,p_email text)
returns void language plpgsql set search_path='' as $$
begin
  if p_user is null or lower(p_email) is distinct from 'brandon@thecleanquote.com' then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('support-settings',0));
  if exists(select from public.support_owner_binding) then return; end if;
  insert into public.support_owner_binding(user_id) values(p_user);
  insert into public.support_staff(user_id,email,role) values(p_user,lower(p_email),'owner')
    on conflict(user_id) do update set role='owner', email=excluded.email;
end; $$;

create view public.support_recipient_emails with (security_invoker=true) as
 select lower(email) as email from public.support_staff where receive_ticket_emails
 union
 select 'brandon@thecleanquote.com' where not exists(select from public.support_owner_binding);
revoke all on public.support_recipient_emails from public,anon,authenticated;
grant select on public.support_recipient_emails to service_role;

create or replace function public.support_enqueue(p_ticket public.support_tickets,p_event text,p_audience text)
returns void language sql set search_path='' as $$
 insert into public.support_notifications(event_key,recipient,ticket_id,audience,ticket_number,message_count)
 select p_event,recipient,p_ticket.id,p_audience,p_ticket.ticket_number,jsonb_array_length(p_ticket.transcript)
 from unnest(case when p_audience='customer' then array[p_ticket.customer_email]
 else array(select email from public.support_recipient_emails) end) recipient
 on conflict do nothing;
$$;
create or replace function public.support_create(p_tenant text,p_user text,p_email text,p_subject text,p_body text,p_conversation uuid,p_request uuid)
returns uuid language plpgsql set search_path='' as $$
declare t public.support_tickets; history jsonb='[]'; chat jsonb='[]';
begin
 perform pg_advisory_xact_lock(hashtextextended('support-tenant:'||p_tenant,0));
 select * into t from public.support_tickets where tenant_id=p_tenant and user_id=p_user and
 (id=p_request or (p_conversation is not null and conversation_id=p_conversation));
 if found then return t.id; end if;
 if (select count(*) from public.support_tickets where tenant_id=p_tenant and status<>'resolved')>=5 then
   raise exception 'active_limit';
 end if;
 if p_conversation is null then raise exception 'ask_first'; end if;

   select messages,search_history into chat,history from public.docs_conversations
   where id=p_conversation and tenant_id=p_tenant and user_id=p_user and escalation_allowed;
   if not found then raise exception 'ask_first'; end if;
 insert into public.support_tickets(id,tenant_id,user_id,customer_email,subject,conversation_id,transcript,search_history)
 values(p_request,p_tenant,p_user,p_email,p_subject,p_conversation,chat,history) returning * into t;
 insert into public.support_replies(ticket_id,author_id,author_role,body) values(t.id,p_user,'customer',p_body);
 perform public.support_gap(t,'ticket_escalation');
 perform public.support_enqueue(t,'created:'||t.id,'staff');
 return t.id;
end; $$;

create or replace function public.support_claim() returns setof public.support_notifications language plpgsql set search_path='' as $$
begin
 -- SendGrid does not expose an idempotent send operation. A lost response may
 -- have been accepted. Park expired claims for operator reconciliation.
 update public.support_notifications set state='unknown',last_error='lease expired during delivery' where state='sending' and next_attempt<=now();
 update public.support_notifications n set state='cancelled',last_error='staff subscription ended'
 where n.state='pending' and n.audience='staff' and not exists
 (select from public.support_recipient_emails s where s.email=n.recipient);
 return query
 with batch as (select id from public.support_notifications where state='pending' and next_attempt<=now()
 order by next_attempt,id limit 10 for update skip locked)
 update public.support_notifications n set state='sending',claim=gen_random_uuid(),attempts=attempts+1,next_attempt=now()+interval '10 minutes'
 from batch where n.id=batch.id returning n.*;
end; $$;

