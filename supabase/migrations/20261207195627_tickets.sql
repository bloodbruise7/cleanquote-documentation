-- Private support data lives solely in the documentation project.
create table public.support_staff (
  user_id uuid primary key,
  email text not null unique,
  receive_ticket_emails boolean not null default true,
  role text not null check (role in ('owner','agent'))
);
create table public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  ticket_number bigint generated always as identity unique,
  tenant_id text not null,
  user_id text not null,
  customer_email text not null,
  subject text not null check (length(subject) between 1 and 180),
  status text not null default 'open' check (status in ('open','waiting','resolved')),
  assigned_to uuid references public.support_staff(user_id) on delete set null,
  conversation_id uuid not null,
  transcript jsonb not null default '[]',
  search_history jsonb not null default '[]',
  docs_flagged boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id,user_id,conversation_id)
);
create index support_active on public.support_tickets(tenant_id) where status <> 'resolved';
create index support_own on public.support_tickets(tenant_id,user_id,updated_at desc);
create index support_queue on public.support_tickets(updated_at desc);
create table public.support_replies (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.support_tickets on delete cascade,
  author_id text not null,
  author_role text not null check (author_role in ('customer','staff')),
  body text not null check(length(body) between 1 and 8000),
  created_at timestamptz not null default now()
);
create index support_thread on public.support_replies(ticket_id,created_at);
create table public.support_notifications (
  id uuid primary key default gen_random_uuid(),
  event_key text not null,
  recipient text not null,
  ticket_id uuid not null references public.support_tickets on delete cascade,
  ticket_number bigint not null,
  message_count integer not null,
  audience text not null check (audience in ('customer','staff')),
  state text not null default 'pending' check (state in ('pending','sending','accepted','failed','unknown','cancelled')),
  attempts integer not null default 0,
  next_attempt timestamptz not null default now(),
  claim uuid,
  last_error text,
  provider_message_id text,
  unique(event_key,recipient)
);
create index support_pending on public.support_notifications(next_attempt) where state='pending';

-- Server supplies the verified identity on every operation. Staff authority comes
-- from this project's explicit membership directory.
create function public.support_bootstrap(p_user uuid,p_email text) returns void
language sql set search_path='' as $$
 insert into public.support_staff(user_id,email,role)
 select p_user,lower(p_email),'owner'
 where lower(p_email)='brandon@thecleanquote.com' and not exists(select from public.support_staff)
 on conflict do nothing;
$$;

create function public.support_enqueue(p_ticket public.support_tickets,p_event text,p_audience text) returns void
language sql set search_path='' as $$
 insert into public.support_notifications(event_key,recipient,ticket_id,audience,ticket_number,message_count)
 select p_event,recipient,p_ticket.id,p_audience,p_ticket.ticket_number,jsonb_array_length(p_ticket.transcript)
 from unnest(case when p_audience='customer' then array[p_ticket.customer_email]
 else array(select email from public.support_staff where receive_ticket_emails) end) recipient
 on conflict do nothing;
$$;

-- Carry only controlled taxonomy and a documentation URL into gap review.
create function public.support_gap(p_ticket public.support_tickets,p_reason text)
returns void language plpgsql set search_path='' as $$
declare answer jsonb;
begin
 select value into answer from jsonb_array_elements(p_ticket.transcript) with ordinality as turn(value,ordinal)
 where value->>'role'='assistant' order by ordinal desc limit 1;
 insert into public.doc_gaps(ticket_id,conversation_id,reason,topic_url,area,intent)
 values(p_ticket.id,p_ticket.conversation_id,p_reason,
   (select c.url from public.docs_chunks c where c.url=answer->>'topic' limit 1),
   coalesce(answer->>'area','general'),coalesce(answer->>'intent','understand'))
 on conflict(ticket_id,reason) do nothing;
end; $$;

create function public.support_create(p_tenant text,p_user text,p_email text,p_subject text,p_body text,p_conversation uuid,p_request uuid)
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
 if not exists(select from public.support_staff) then raise exception 'unavailable'; end if;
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

create function public.support_update(p_ticket uuid,p_tenant text,p_user uuid,p_staff boolean,p_action text,p_value text,p_request uuid,p_flag boolean default false,p_resolution text default null)
returns void language plpgsql set search_path='' as $$
declare t public.support_tickets;
begin
 if p_staff and not exists(select from public.support_staff where user_id=p_user) then raise exception 'forbidden'; end if;
 select * into t from public.support_tickets where id=p_ticket and
 (p_staff or (tenant_id=p_tenant and user_id=p_user::text)) for update;
 if not found then raise exception 'missing'; end if;
 if p_action='reply' then
   if exists(select from public.support_replies where id=p_request and ticket_id=t.id and author_id=p_user::text) then return; end if;
   if t.status='resolved' then raise exception 'closed'; end if;
   insert into public.support_replies(id,ticket_id,author_id,author_role,body)
   values(p_request,t.id,p_user::text,case when p_staff then 'staff' else 'customer' end,p_value);
   update public.support_tickets set status=case when p_staff then 'waiting' else 'open' end,updated_at=now() where id=t.id;
   perform public.support_enqueue(t,'reply:'||p_request,case when p_staff then 'customer' else 'staff' end);
 elsif p_staff and p_action='status' then
   if p_flag and p_value<>'resolved' then raise exception 'resolve_first'; end if;
   if p_value=t.status then return; end if;
   if p_value='resolved' and nullif(trim(p_resolution),'') is not null then
     insert into public.support_replies(id,ticket_id,author_id,author_role,body) values(p_request,t.id,p_user::text,'staff',p_resolution);
   end if;
   if p_flag then
     perform public.support_gap(t,'resolved_ticket');
     update public.support_tickets set docs_flagged=true where id=t.id;
   end if;
   if p_value<>'resolved' and t.status='resolved' then
     perform pg_advisory_xact_lock(hashtextextended('support-tenant:'||t.tenant_id,0));
     if (select count(*) from public.support_tickets where tenant_id=t.tenant_id and status<>'resolved')>=5 then raise exception 'active_limit'; end if;
   end if;
   update public.support_tickets set status=p_value,updated_at=now() where id=t.id;
   perform public.support_enqueue(t,'status:'||p_request,'customer');
 elsif p_staff and p_action='assign' then
   update public.support_tickets set assigned_to=nullif(p_value,'')::uuid,updated_at=now() where id=t.id;
 elsif p_staff and p_action='flag' then
   if t.status<>'resolved' then raise exception 'resolve_first'; end if;
   perform public.support_gap(t,'resolved_ticket');
   update public.support_tickets set docs_flagged=true where id=t.id;
 else raise exception 'forbidden'; end if;
end; $$;

create function public.support_configure(p_actor uuid,p_action text,p_user uuid,p_email text,p_role text,p_notify boolean)
returns void language plpgsql set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('support-settings',0));
 if not exists(select from public.support_staff where user_id=p_actor and role='owner') then raise exception 'forbidden'; end if;
 if p_action='notify' then update public.support_staff set receive_ticket_emails=p_notify where user_id=p_user;
 elsif p_action in ('member','remove') then
  if p_user=p_actor then raise exception 'own_role'; end if;
  if p_action='remove' then delete from public.support_staff where user_id=p_user;
  else insert into public.support_staff(user_id,email,role) values(p_user,p_email,p_role) on conflict(user_id) do update set email=excluded.email,role=excluded.role; end if;
 else raise exception 'forbidden'; end if;
end; $$;

create function public.support_review_gap(p_agent uuid,p_gap uuid,p_action text,p_question text,p_refs text[],p_article text default null)
returns void language plpgsql set search_path='' as $$
begin
 if not exists(select from public.support_staff where user_id=p_agent) then raise exception 'forbidden'; end if;
 if p_action='approve' and length(p_question) between 10 and 400 and cardinality(p_refs) between 1 and 8 then
   update public.doc_gaps set reviewed_question=p_question,evidence_refs=p_refs,reviewed_at=now(),reviewed_by=p_agent
   where id=p_gap and status='open' and reviewed_at is null;
 elsif p_action='published' and p_article ~ '^/docs(/[a-zA-Z0-9_-]+)+$' then
   update public.doc_gaps set status='published',topic_url=p_article where id=p_gap and status='pr_opened' and pr_url is not null;
 elsif p_action='ignore' then
   update public.doc_gaps set status='ignored' where id=p_gap and status='open' and reviewed_at is null;
 else raise exception 'invalid'; end if;
 if not found then raise exception 'missing'; end if;
end; $$;

create function public.support_claim() returns setof public.support_notifications language plpgsql set search_path='' as $$
begin
 -- SendGrid does not expose an idempotent send operation. A lost response may
 -- have been accepted. Park expired claims for operator reconciliation.
 update public.support_notifications set state='unknown',last_error='lease expired during delivery' where state='sending' and next_attempt<=now();
 update public.support_notifications n set state='cancelled',last_error='staff subscription ended'
 where n.state='pending' and n.audience='staff' and not exists
 (select from public.support_staff s where s.email=n.recipient and s.receive_ticket_emails);
 return query
 with batch as (select id from public.support_notifications where state='pending' and next_attempt<=now()
 order by next_attempt,id limit 10 for update skip locked)
 update public.support_notifications n set state='sending',claim=gen_random_uuid(),attempts=attempts+1,next_attempt=now()+interval '10 minutes'
 from batch where n.id=batch.id returning n.*;
end; $$;

grant usage,select on sequence public.support_tickets_ticket_number_seq to service_role;

do $$
declare item text;
begin
 foreach item in array array['support_staff','support_tickets','support_replies','support_notifications'] loop
 execute format('alter table public.%I enable row level security',item);
 execute format('revoke all on table public.%I from public,anon,authenticated',item);
 execute format('grant select,insert,update,delete on table public.%I to service_role',item);
 end loop;
 for item in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname in ('support_bootstrap','support_gap','support_review_gap','support_enqueue','support_create','support_update','support_configure','support_claim') loop
 execute 'revoke all on function '||item||' from public,anon,authenticated';
 execute 'grant execute on function '||item||' to service_role';
 end loop;
end; $$;
