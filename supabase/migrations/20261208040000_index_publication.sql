-- Blue/green index publication with strict embedding model and input-format isolation.
-- Readers keep answering from the previously published revision while a new manifest
-- rebuilds, then switch atomically once every chunk for the target model+format is ready.

alter table public.docs_chunks
  add column revision uuid;

update public.docs_chunks as c
  set revision = s.revision
  from public.docs_index_state as s
  where s.singleton and c.revision is null;

create index docs_chunks_revision_idx on public.docs_chunks(revision);

alter table public.docs_index_state
  add column manifest_hash text,
  add column input_format text not null default 'docs-input-v1';

alter table public.docs_index_job
  add column input_format text not null default 'docs-input-v1';

alter table public.docs_vector_cache
  add column input_format text not null default 'docs-input-v1';

alter table public.docs_vector_cache
  drop constraint docs_vector_cache_pkey,
  add primary key (model_name, input_format, input_hash);

create or replace function public.docs_publish_index(
  expected uuid,
  revision uuid,
  model text,
  chunks jsonb
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(42180211);
  if (select s.revision from public.docs_index_state as s where s.singleton) is distinct from expected then
    raise exception 'index changed during sync';
  end if;
  if jsonb_array_length(chunks) = 0 then
    raise exception 'empty index';
  end if;
  insert into public.docs_chunks(title, url, body, embedding, revision)
    select c.title, c.url, c.body, c.embedding::text::extensions.vector(768), docs_publish_index.revision
    from jsonb_to_recordset(chunks) as c(title text, url text, body text, embedding jsonb);
  insert into public.docs_index_state(singleton, revision, model, manifest_hash, input_format)
    values (true, docs_publish_index.revision, docs_publish_index.model, null, 'docs-input-v1')
    on conflict (singleton) do update
      set revision = excluded.revision,
          model = excluded.model,
          manifest_hash = null,
          input_format = 'docs-input-v1';
  delete from public.docs_chunks as c
    where c.revision is distinct from docs_publish_index.revision;
end $$;

revoke all on function public.docs_publish_index(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.docs_publish_index(uuid, uuid, text, jsonb) to service_role;

create or replace function public.docs_match(
  model_name text,
  query_vector extensions.vector(768)
)
returns table(title text, url text, body text, score double precision)
language sql
stable
security invoker
set search_path = ''
as $$
  select c.title, c.url, c.body, 1 - (c.embedding operator(extensions.<=>) query_vector)
  from public.docs_chunks as c
  join public.docs_index_state as s
    on s.singleton and c.revision = s.revision
  where s.model = model_name
  order by c.embedding operator(extensions.<=>) query_vector
  limit 6;
$$;

revoke all on function public.docs_match(text, extensions.vector) from public, anon, authenticated;
grant execute on function public.docs_match(text, extensions.vector) to service_role;

drop function public.docs_next_index_batch(text, text, bigint, jsonb);

create function public.docs_next_index_batch(
  p_hash text,
  p_model text,
  p_tick bigint,
  p_manifest jsonb,
  p_format text default 'docs-input-v1'
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  job public.docs_index_job%rowtype;
  needed text[];
  next_lease uuid;
begin
  if p_hash is null or p_hash !~ '^[a-f0-9]{64}$'
     or p_model is null or p_model !~ '^[A-Za-z0-9._-]{1,100}$'
     or p_format is null or p_format !~ '^[A-Za-z0-9._-]{1,64}$'
     or p_tick is null then
    raise exception 'Invalid index target';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(42180211);
  select * into job from public.docs_index_job where singleton;
  if job.last_tick > p_tick
     or (job.last_tick = p_tick and (
       job.manifest_hash <> p_hash
       or job.model_name <> p_model
       or job.input_format <> p_format
     )) then
    return jsonb_build_object('status', 'superseded');
  end if;
  if job.manifest_hash is distinct from p_hash
     or job.model_name is distinct from p_model
     or job.input_format is distinct from p_format then
    if p_manifest is null then
      return jsonb_build_object('status', 'need_manifest');
    end if;
    if jsonb_typeof(p_manifest) <> 'array'
       or jsonb_array_length(p_manifest) not between 1 and 50000
       or exists(
         select 1
         from jsonb_to_recordset(p_manifest) as c(key text, title text, url text, body text)
         where c.key is null or c.key !~ '^[a-f0-9]{64}$'
            or c.title is null or c.title = ''
            or c.url is null or c.url !~ '^/docs(/|#|$)'
            or coalesce(c.body, '') = ''
       ) then
      raise exception 'Invalid documentation manifest';
    end if;
    insert into public.docs_index_job(
      singleton, last_tick, manifest_hash, model_name, input_format,
      manifest, published_revision, lease, lease_until, leased_keys
    )
    values (
      true, p_tick, p_hash, p_model, p_format,
      p_manifest, null, null, null, '{}'
    )
    on conflict (singleton) do update
      set last_tick = p_tick,
          manifest_hash = p_hash,
          model_name = p_model,
          input_format = p_format,
          manifest = p_manifest,
          published_revision = null,
          lease = null,
          lease_until = null,
          leased_keys = '{}'
    returning * into job;
  else
    update public.docs_index_job set last_tick = p_tick where singleton;
  end if;
  if job.published_revision is not null and exists(
    select 1
    from public.docs_index_state as s
    where s.singleton
      and s.revision = job.published_revision
      and s.model = p_model
      and s.input_format = p_format
  ) then
    return jsonb_build_object('status', 'current');
  end if;
  if job.lease_until > now() then
    return jsonb_build_object('status', 'busy');
  end if;
  select coalesce(array_agg(input_key), '{}') into needed
  from (
    select distinct c.key as input_key
    from jsonb_to_recordset(job.manifest) as c(key text)
    left join public.docs_vector_cache as v
      on v.model_name = p_model
     and v.input_format = p_format
     and v.input_hash = c.key
    where v.input_hash is null
    order by c.key
    limit 6
  ) as missing;
  next_lease := gen_random_uuid();
  update public.docs_index_job
    set lease = next_lease,
        lease_until = now() + interval '3 minutes',
        leased_keys = needed
    where singleton;
  return jsonb_build_object('status', 'work', 'lease', next_lease, 'keys', needed);
end $$;

revoke all on function public.docs_next_index_batch(text, text, bigint, jsonb, text) from public, anon, authenticated;
grant execute on function public.docs_next_index_batch(text, text, bigint, jsonb, text) to service_role;

create or replace function public.docs_save_index_batch(
  p_lease uuid,
  p_vectors jsonb
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  job public.docs_index_job%rowtype;
  next_revision uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(42180211);
  select * into job from public.docs_index_job where singleton;
  if p_lease is null or job.lease is distinct from p_lease or job.lease_until < now() then
    return 'superseded';
  end if;
  if p_vectors is null
     or jsonb_typeof(p_vectors) <> 'array'
     or jsonb_array_length(p_vectors) > 6 then
    raise exception 'Invalid index batch';
  end if;
  if exists(
    select 1
    from jsonb_to_recordset(p_vectors) as c(key text, embedding jsonb)
    where c.key is null
       or not (c.key = any(job.leased_keys))
       or c.embedding is null
  ) then
    raise exception 'Unknown embedding';
  end if;
  insert into public.docs_vector_cache(model_name, input_format, input_hash, embedding)
    select job.model_name, job.input_format, c.key, c.embedding::text::extensions.vector(768)
    from jsonb_to_recordset(p_vectors) as c(key text, embedding jsonb)
    on conflict do nothing;
  update public.docs_index_job
    set lease = null,
        lease_until = null,
        leased_keys = '{}'
    where singleton;
  if exists(
    select 1
    from jsonb_to_recordset(job.manifest) as c(key text)
    left join public.docs_vector_cache as v
      on v.model_name = job.model_name
     and v.input_format = job.input_format
     and v.input_hash = c.key
    where v.input_hash is null
  ) then
    return 'pending';
  end if;

  -- Atomic blue/green switch: stage the complete replacement revision, move the
  -- active pointer, and prune the superseded revision in one transaction.
  next_revision := gen_random_uuid();
  insert into public.docs_chunks(title, url, body, embedding, revision)
    select c.title, c.url, c.body, v.embedding, next_revision
    from jsonb_to_recordset(job.manifest) as c(key text, title text, url text, body text)
    join public.docs_vector_cache as v
      on v.model_name = job.model_name
     and v.input_format = job.input_format
     and v.input_hash = c.key;
  insert into public.docs_index_state(singleton, revision, model, manifest_hash, input_format)
    values (true, next_revision, job.model_name, job.manifest_hash, job.input_format)
    on conflict (singleton) do update
      set revision = excluded.revision,
          model = excluded.model,
          manifest_hash = excluded.manifest_hash,
          input_format = excluded.input_format;
  delete from public.docs_chunks as c
    where c.revision is distinct from next_revision;
  update public.docs_index_job
    set published_revision = next_revision
    where singleton;
  return 'published';
end $$;

revoke all on function public.docs_save_index_batch(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.docs_save_index_batch(uuid, jsonb) to service_role;

drop function public.docs_match_deployed(text, extensions.vector, text);

create function public.docs_match_deployed(
  model_name text,
  query_vector extensions.vector(768),
  content_hash text,
  input_format text default 'docs-input-v1'
)
returns table(title text, url text, body text, score double precision)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  active_revision uuid;
begin
  if content_hash is null or content_hash !~ '^[a-f0-9]{64}$'
     or model_name is null or model_name !~ '^[A-Za-z0-9._-]{1,100}$'
     or input_format is null or input_format !~ '^[A-Za-z0-9._-]{1,64}$' then
    raise exception 'Invalid index target';
  end if;
  -- Blue/green: keep answering from the active published index while a newer
  -- manifest rebuilds, as long as model and embedding format match exactly.
  select s.revision into active_revision
  from public.docs_index_state as s
  where s.singleton
    and s.model = docs_match_deployed.model_name
    and s.input_format = docs_match_deployed.input_format;
  if active_revision is null or not exists(
    select 1 from public.docs_chunks as c where c.revision = active_revision
  ) then
    raise exception 'Documentation index is awaiting publication';
  end if;
  return query
    select c.title, c.url, c.body, 1 - (c.embedding operator(extensions.<=>) query_vector)
    from public.docs_chunks as c
    where c.revision = active_revision
    order by c.embedding operator(extensions.<=>) query_vector
    limit 6;
end $$;

revoke all on function public.docs_match_deployed(text, extensions.vector, text, text) from public, anon, authenticated;
grant execute on function public.docs_match_deployed(text, extensions.vector, text, text) to service_role;
