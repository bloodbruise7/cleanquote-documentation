-- Durable progress for indexing the MDX corpus embedded in the deployed Worker.
-- No stage or vector cache is readable through the public Data API.
create table public.docs_index_job (
  singleton boolean primary key check (singleton),
  last_tick bigint not null, manifest_hash text not null, model_name text not null,
  manifest jsonb not null, published_revision uuid,
  lease uuid, lease_until timestamptz, leased_keys text[] not null default '{}'
);
create table public.docs_vector_cache (
  model_name text not null, input_hash text not null,
  embedding extensions.vector(768) not null,
  primary key (model_name,input_hash)
);
alter table public.docs_index_job enable row level security;
alter table public.docs_vector_cache enable row level security;
revoke all on public.docs_index_job,public.docs_vector_cache from public,anon,authenticated;
grant select,insert,update,delete on public.docs_index_job,public.docs_vector_cache to service_role;

create function public.docs_next_index_batch(p_hash text,p_model text,p_tick bigint,p_manifest jsonb)
returns jsonb language plpgsql set search_path=public,extensions as $$
declare
  job docs_index_job%rowtype;
  needed text[];
  next_lease uuid;
begin
  if p_hash is null or p_hash !~ '^[a-f0-9]{64}$'
     or p_model is null or p_model !~ '^[A-Za-z0-9._-]{1,100}$' or p_tick is null then
    raise exception 'Invalid index target';
  end if;
  perform pg_advisory_xact_lock(42180211);
  select * into job from docs_index_job where singleton;
  if job.last_tick>p_tick or (job.last_tick=p_tick and (job.manifest_hash<>p_hash or job.model_name<>p_model)) then
    return jsonb_build_object('status','superseded');
  end if;
  if job.manifest_hash is distinct from p_hash or job.model_name is distinct from p_model then
    if p_manifest is null then return jsonb_build_object('status','need_manifest'); end if;
    if jsonb_typeof(p_manifest)<>'array' or jsonb_array_length(p_manifest) not between 1 and 50000
       or exists(select from jsonb_to_recordset(p_manifest) as c(key text,title text,url text,body text)
         where c.key is null or c.key !~ '^[a-f0-9]{64}$' or c.title is null or c.title=''
         or c.url is null or c.url !~ '^/docs(/|#|$)' or coalesce(c.body,'')='') then
      raise exception 'Invalid documentation manifest';
    end if;
    insert into docs_index_job values(true,p_tick,p_hash,p_model,p_manifest,null,null,null,'{}')
      on conflict(singleton) do update set last_tick=p_tick,manifest_hash=p_hash,model_name=p_model,
      manifest=p_manifest,published_revision=null,lease=null,lease_until=null,leased_keys='{}'
      returning * into job;
  else
    update docs_index_job set last_tick=p_tick where singleton;
  end if;
  if job.published_revision is not null and exists(select from docs_index_state
      where revision=job.published_revision and model=p_model) then
    return jsonb_build_object('status','current');
  end if;
  if job.lease_until>now() then return jsonb_build_object('status','busy'); end if;
  select coalesce(array_agg(input_key),'{}') into needed from (
    select distinct c.key as input_key from jsonb_to_recordset(job.manifest) as c(key text)
    left join docs_vector_cache v on v.model_name=p_model and v.input_hash=c.key
    where v.input_hash is null order by c.key limit 6
  ) missing;
  next_lease:=gen_random_uuid();
  update docs_index_job set lease=next_lease,lease_until=now()+interval '3 minutes',leased_keys=needed where singleton;
  return jsonb_build_object('status','work','lease',next_lease,'keys',needed);
end $$;

create function public.docs_save_index_batch(p_lease uuid,p_vectors jsonb)
returns text language plpgsql set search_path=public,extensions as $$
declare job docs_index_job%rowtype;
declare next_revision uuid;
begin
  perform pg_advisory_xact_lock(42180211);
  select * into job from docs_index_job where singleton;
  if p_lease is null or job.lease is distinct from p_lease or job.lease_until<now() then return 'superseded'; end if;
  if p_vectors is null or jsonb_typeof(p_vectors)<>'array' or jsonb_array_length(p_vectors)>6 then raise exception 'Invalid index batch'; end if;
  if exists(select from jsonb_to_recordset(p_vectors) as c(key text,embedding jsonb)
      where c.key is null or not(c.key=any(job.leased_keys)) or c.embedding is null) then raise exception 'Unknown embedding'; end if;
  insert into docs_vector_cache(model_name,input_hash,embedding)
    select job.model_name,c.key,c.embedding::text::vector
    from jsonb_to_recordset(p_vectors) as c(key text,embedding jsonb) on conflict do nothing;
  update docs_index_job set lease=null,lease_until=null,leased_keys='{}' where singleton;
  if exists(select from jsonb_to_recordset(job.manifest) as c(key text)
    left join docs_vector_cache v on v.model_name=job.model_name and v.input_hash=c.key
    where v.input_hash is null) then return 'pending'; end if;

  -- Readers see either the entire previous index or the entire replacement.
  delete from docs_chunks;
  insert into docs_chunks(title,url,body,embedding)
    select c.title,c.url,c.body,v.embedding
    from jsonb_to_recordset(job.manifest) as c(key text,title text,url text,body text)
    join docs_vector_cache v on v.model_name=job.model_name and v.input_hash=c.key;
  next_revision:=gen_random_uuid();
  insert into docs_index_state values(true,next_revision,job.model_name)
    on conflict(singleton) do update set revision=excluded.revision,model=excluded.model;
  update docs_index_job set published_revision=next_revision where singleton;
  return 'published';
end $$;

revoke all on function public.docs_next_index_batch(text,text,bigint,jsonb),public.docs_save_index_batch(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.docs_next_index_batch(text,text,bigint,jsonb),public.docs_save_index_batch(uuid,jsonb) to service_role;

-- Fail closed between deployment and publication so removed instructions are never cited.
create function public.docs_match_deployed(model_name text,query_vector extensions.vector(768),content_hash text)
returns table(title text,url text,body text,score double precision)
language plpgsql stable set search_path=public,extensions as $$
begin
  if not exists(select from docs_index_job j join docs_index_state s on j.published_revision=s.revision
    where j.manifest_hash=content_hash and s.model=docs_match_deployed.model_name) then
    raise exception 'Documentation index is awaiting publication';
  end if;
  return query select m.title,m.url,m.body,m.score from docs_match(model_name,query_vector) m;
end $$;
revoke all on function public.docs_match_deployed(text,extensions.vector,text) from public,anon,authenticated;
grant execute on function public.docs_match_deployed(text,extensions.vector,text) to service_role;
