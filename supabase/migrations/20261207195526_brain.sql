create schema if not exists extensions;
create extension if not exists vector with schema extensions;
grant usage on schema extensions,public to service_role;
set search_path = public, extensions;

create table public.docs_index_state (
  singleton boolean primary key default true check(singleton),
  revision uuid not null, model text not null
);
create table public.docs_chunks (
  id bigint generated always as identity primary key, title text not null,
  url text not null check(url like '/docs%'), body text not null, embedding vector(768) not null
);
create table public.docs_conversations (
  id uuid primary key default gen_random_uuid(), tenant_id text not null, user_id text not null,
  escalation_allowed boolean not null default false, messages jsonb not null default '[]', search_history jsonb not null default '[]',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.doc_gaps (
  id uuid primary key default gen_random_uuid(), conversation_id uuid references docs_conversations on delete set null,
  ticket_id uuid, turn_id uuid, reason text not null check(reason in ('low_confidence','thumbs_down','resolved_ticket','ticket_escalation')),
  area text not null default 'general' check(area in ('invoicing','payments','scheduling','quotes','leads','customers','communications','team-access','sign-in','reports','getting-started','general')),
  intent text not null default 'understand' check(intent in ('troubleshoot','change','remove','create','find','understand')),
  topic_url text, status text not null default 'open' check(status in ('open','claimed','pr_opened','published','ignored')),
  reviewed_question text check(length(reviewed_question) between 10 and 500 and reviewed_question !~ '@|https?://'),
  evidence_refs text[] not null default '{}', reviewed_by uuid, reviewed_at timestamptz,
  pr_url text check(pr_url ~ '^https://github[.]com/bloodbruise7/cleanquote-documentation/pull/[1-9][0-9]*$'),
  claim_token uuid, claimed_at timestamptz, created_at timestamptz not null default now(),
  unique(ticket_id,reason), unique(conversation_id,turn_id,reason)
);

-- Compare-and-swap makes publishing an all-or-nothing operation even for competing indexers.
create function public.docs_publish_index(expected uuid, revision uuid, model text, chunks jsonb)
returns void language plpgsql set search_path=public,extensions as $$
begin
  perform pg_advisory_xact_lock(42180211);
  if (select s.revision from docs_index_state s) is distinct from expected then
    raise exception 'index changed during sync';
  end if;
  if jsonb_array_length(chunks) = 0 then raise exception 'empty index'; end if;
  delete from docs_chunks;
  insert into docs_chunks(title,url,body,embedding)
    select c.title,c.url,c.body,c.embedding::text::vector from jsonb_to_recordset(chunks)
      as c(title text,url text,body text,embedding jsonb);
  insert into docs_index_state values(true,revision,model)
    on conflict(singleton) do update set revision=excluded.revision,model=excluded.model;
end $$;

create function public.docs_match(model_name text, query_vector vector(768))
returns table(title text,url text,body text,score double precision)
language sql stable set search_path=public,extensions as $$
  select c.title,c.url,c.body,1-(c.embedding <=> query_vector)
  from docs_chunks c where exists(select from docs_index_state where model=model_name)
  order by c.embedding <=> query_vector limit 6;
$$;

-- The ticket and assistant write paths share this private table. Only approved canonical URLs leave it.
create function public.docs_claim_gap()
returns table(id uuid,reason text,area text,intent text,topic_url text,question text,refs text[],token uuid) language sql set search_path=public as $$
  with candidate as (
    select g.id from doc_gaps g where g.reviewed_at is not null and g.reviewed_by is not null and g.reviewed_question is not null and cardinality(g.evidence_refs)>0 and (g.status='open'
      or (g.status='claimed' and g.claimed_at < now()-interval '2 hours'))
    order by g.created_at for update skip locked limit 1
  ) update doc_gaps g set status='claimed',claimed_at=now(),claim_token=gen_random_uuid()
    from candidate where g.id=candidate.id returning g.id,g.reason,g.area,g.intent,
    (select c.url from docs_chunks c where c.url=g.topic_url limit 1),g.reviewed_question,g.evidence_refs,g.claim_token;
$$;
create function public.docs_finish_gap(gap_id uuid,token uuid,next_status text,pull_url text)
returns boolean language plpgsql set search_path=public as $$
begin
  if next_status='pr_opened' and pull_url ~ '^https://github[.]com/bloodbruise7/cleanquote-documentation/pull/[1-9][0-9]*$' then
    update doc_gaps set status='pr_opened',pr_url=pull_url
      where id=gap_id and claim_token=token and ((status='claimed' and pr_url is null)
      or (status='pr_opened' and pr_url=pull_url));
  elsif next_status='open' and pull_url is null then
    update doc_gaps set status='open',claim_token=null,claimed_at=null
      where id=gap_id and status='claimed' and claim_token=token;
  else return false;
  end if;
  return found;
end $$;
alter table docs_chunks enable row level security;
alter table docs_index_state enable row level security;
alter table docs_conversations enable row level security;
alter table doc_gaps enable row level security;
revoke all on docs_chunks,docs_index_state,docs_conversations,doc_gaps from public,anon,authenticated;
grant all on docs_chunks,docs_index_state,docs_conversations,doc_gaps to service_role;
grant usage,select on sequence docs_chunks_id_seq to service_role;
revoke all on function docs_publish_index(uuid,uuid,text,jsonb), docs_match(text,vector),docs_claim_gap(),docs_finish_gap(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function docs_publish_index(uuid,uuid,text,jsonb), docs_match(text,vector),docs_claim_gap(),docs_finish_gap(uuid,uuid,text,text) to service_role;
create function public.docs_save_turn(cid uuid, tenant text, actor text, expected_length integer, question text, answer jsonb, searches jsonb)
returns boolean language plpgsql set search_path=public as $$
begin
  if expected_length=0 then
    insert into docs_conversations(id,tenant_id,user_id) values(cid,tenant,actor) on conflict do nothing;
  end if;
  update docs_conversations set
    escalation_allowed=escalation_allowed or coalesce((answer->>'supported')::boolean,false)=false,
    messages=messages || jsonb_build_array(jsonb_build_object('role','user','content',question),answer),
    search_history=search_history || searches, updated_at=now()
    where id=cid and tenant_id=tenant and user_id=actor and jsonb_array_length(messages)=expected_length and expected_length<40;
  if not found then return false; end if;
  if answer->>'reason'='low_confidence' then
    insert into doc_gaps(conversation_id,turn_id,reason,topic_url,area,intent)
    values(cid,(answer->>'id')::uuid,'low_confidence',answer->>'topic',coalesce(answer->>'area','general'),coalesce(answer->>'intent','understand'));
  end if;
  return true;
end $$;
revoke all on function docs_save_turn(uuid,text,text,integer,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function docs_save_turn(uuid,text,text,integer,text,jsonb,jsonb) to service_role;
-- Fixed global windows bound provider spend even when clients rotate queries or identities.
create table public.docs_ai_budget (
  purpose text primary key, window_start timestamptz not null, used integer not null
);
alter table docs_ai_budget enable row level security;
revoke all on docs_ai_budget from public, anon, authenticated;
grant all on docs_ai_budget to service_role;
create function public.docs_take_budget(purpose_name text)
returns boolean language plpgsql set search_path=public as $$
declare window_time timestamptz := date_trunc('minute', now());
declare ceiling integer := case purpose_name when 'semantic' then 90 when 'assistant' then 45 else 0 end;
begin
  if ceiling=0 then return false; end if;
  insert into docs_ai_budget as b values(purpose_name,window_time,1)
    on conflict(purpose) do update set window_start=window_time,
      used=case when b.window_start=window_time then b.used+1 else 1 end
      where b.window_start<>window_time or b.used<ceiling;
  return found;
end $$;
revoke all on function docs_take_budget(text) from public,anon,authenticated;
grant execute on function docs_take_budget(text) to service_role;

create function public.docs_negative_feedback(cid uuid,tenant text,actor text,turn uuid)
returns boolean language plpgsql set search_path=public as $$
declare msg jsonb;
begin
  select value into msg from docs_conversations c, lateral jsonb_array_elements(c.messages)
    where c.id=cid and c.tenant_id=tenant and c.user_id=actor
    and value->>'role'='assistant' and value->>'id'=turn::text;
  if not found then return false; end if;
  update docs_conversations set escalation_allowed=true, updated_at=now() where id=cid;
  insert into doc_gaps(conversation_id,turn_id,reason,topic_url,area,intent) values(cid,turn,'thumbs_down',msg->>'topic',coalesce(msg->>'area','general'),coalesce(msg->>'intent','understand'))
    on conflict(conversation_id,turn_id,reason) do nothing;
  return true;
end $$;
revoke all on function docs_negative_feedback(uuid,text,text,uuid) from public,anon,authenticated;
grant execute on function docs_negative_feedback(uuid,text,text,uuid) to service_role;


