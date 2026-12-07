-- Operations: the owner status summary behind /admin/status and a bounded,
-- daily retention sweep. Apply to the isolated documentation project
-- (dipqlymqsddvswjvmypk) only.
--
-- Retention keeps every conversation, ticket, reply and documentation gap.
-- It removes only data that has no further use:
--   * vectors in docs_vector_cache that the current index target no longer
--     uses (a retired model or input format, or text no longer in the
--     manifest), 14 days after the sweep first saw them unused, so a Worker
--     rollback inside that window republishes without re-embedding;
--   * support_notifications delivered (accepted) or cancelled more than 90
--     days ago. Failed and unknown rows stay for operator reconciliation;
--   * docs_assistant_quota counters idle for more than 7 days;
--   * portal_sessions expired more than a day ago, as a backstop for the
--     per-request purge in portal_session_resume (same rule).
-- portal_session_resume and docs_save_index_batch already prune sessions and
-- superseded index revisions; docs_redeem_sso prunes its own redemptions.

alter table public.docs_vector_cache
  add column unused_since timestamptz;

comment on column public.docs_vector_cache.unused_since is
  'Set by docs_retention_sweep when the current index target stops using this vector; cleared if it is used again. Deleted 14 days after.';

create table public.docs_retention_runs (
  singleton boolean primary key default true check (singleton),
  ran_at timestamptz not null,
  result jsonb not null
);
alter table public.docs_retention_runs enable row level security;
revoke all on public.docs_retention_runs from public, anon, authenticated;
grant select, insert, update on public.docs_retention_runs to service_role;

create function public.docs_retention_sweep()
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  vector_grace constant interval := interval '14 days';
  notification_age constant interval := interval '90 days';
  quota_idle constant interval := interval '7 days';
  session_expired constant interval := interval '1 day';
  row_limit constant integer := 500;
  mark_limit constant integer := 5000;
  job record;
  has_job boolean := false;
  n_sessions integer := 0;
  n_marked integer := 0;
  n_restored integer := 0;
  n_vectors integer := 0;
  n_notifications integer := 0;
  n_quota integer := 0;
  summary jsonb;
begin
  delete from public.portal_sessions as d
  where d.token_hash in (
    select o.token_hash
    from public.portal_sessions as o
    where o.expires_at < now() - session_expired
    order by o.expires_at
    limit row_limit
    for update skip locked
  );
  get diagnostics n_sessions = row_count;

  -- Serialize with docs_next_index_batch / docs_save_index_batch, which take
  -- the same lock, so a vector the indexer is about to use is never removed.
  perform pg_catalog.pg_advisory_xact_lock(42180211);
  select j.model_name, j.input_format, j.manifest
    into job
    from public.docs_index_job as j
   where j.singleton;
  has_job := found and jsonb_typeof(job.manifest) = 'array';

  -- With no index target yet, nothing can be judged unused: leave vectors alone.
  if has_job then
    update public.docs_vector_cache as v
       set unused_since = null
     where v.unused_since is not null
       and v.model_name = job.model_name
       and v.input_format = job.input_format
       and v.input_hash in (
         select m.key from jsonb_to_recordset(job.manifest) as m(key text)
       );
    get diagnostics n_restored = row_count;

    update public.docs_vector_cache as v
       set unused_since = now()
     where (v.model_name, v.input_format, v.input_hash) in (
       select c.model_name, c.input_format, c.input_hash
       from public.docs_vector_cache as c
       where c.unused_since is null
         and not (
           c.model_name = job.model_name
           and c.input_format = job.input_format
           and c.input_hash in (
             select m.key from jsonb_to_recordset(job.manifest) as m(key text)
           )
         )
       limit mark_limit
     );
    get diagnostics n_marked = row_count;

    delete from public.docs_vector_cache as v
     where (v.model_name, v.input_format, v.input_hash) in (
       select c.model_name, c.input_format, c.input_hash
       from public.docs_vector_cache as c
       where c.unused_since < now() - vector_grace
         and not (
           c.model_name = job.model_name
           and c.input_format = job.input_format
           and c.input_hash in (
             select m.key from jsonb_to_recordset(job.manifest) as m(key text)
           )
         )
       limit row_limit
     );
    get diagnostics n_vectors = row_count;
  end if;

  -- There is no created_at on the outbox. next_attempt is the last time a
  -- worker touched the row (acceptance or cancellation), so it is the age.
  delete from public.support_notifications as n
  where n.id in (
    select o.id
    from public.support_notifications as o
    where o.state in ('accepted', 'cancelled')
      and o.next_attempt < now() - notification_age
    order by o.next_attempt
    limit row_limit
    for update skip locked
  );
  get diagnostics n_notifications = row_count;

  -- A counter idle for a week is past every hourly and daily window. A user
  -- returning in the same instant as the sweep can at worst get one message
  -- that is not counted.
  delete from public.docs_assistant_quota as q
  where (q.scope, q.subject) in (
    select o.scope, o.subject
    from public.docs_assistant_quota as o
    where o.window_start < now() - quota_idle
    limit row_limit
    for update skip locked
  );
  get diagnostics n_quota = row_count;

  summary := jsonb_build_object(
    'sessions', n_sessions,
    'vectors_checked', has_job,
    'vectors_marked', n_marked,
    'vectors_restored', n_restored,
    'vectors_deleted', n_vectors,
    'notifications', n_notifications,
    'assistant_quota', n_quota
  );
  insert into public.docs_retention_runs (singleton, ran_at, result)
  values (true, now(), summary)
  on conflict (singleton) do update
    set ran_at = excluded.ran_at,
        result = excluded.result;
  return summary;
end;
$$;

revoke all on function public.docs_retention_sweep() from public, anon, authenticated;
grant execute on function public.docs_retention_sweep() to service_role;

-- One read-only summary for /admin/status: counts, hashes, timestamps and
-- enumerated states only. No email address, ticket text, conversation or
-- manifest body leaves the database through it.
create function public.docs_ops_status()
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  job record;
  has_job boolean;
  st record;
  has_state boolean;
begin
  select j.last_tick,
         j.manifest_hash,
         j.model_name,
         j.input_format,
         j.published_revision,
         j.lease_until,
         j.manifest
    into job
    from public.docs_index_job as j
   where j.singleton;
  has_job := found;

  select s.revision, s.model, s.manifest_hash, s.input_format
    into st
    from public.docs_index_state as s
   where s.singleton;
  has_state := found;

  return jsonb_build_object(
    'generated_at', now(),
    'index', jsonb_build_object(
      'job', case when has_job then jsonb_build_object(
        'last_tick', job.last_tick,
        'manifest_hash', job.manifest_hash,
        'model', job.model_name,
        'input_format', job.input_format,
        'published_revision', job.published_revision,
        'lease_active', coalesce(job.lease_until > now(), false),
        'target_chunks', case when jsonb_typeof(job.manifest) = 'array'
          then jsonb_array_length(job.manifest) else 0 end,
        'cached_chunks', (
          select count(distinct m.key)
          from jsonb_to_recordset(
            case when jsonb_typeof(job.manifest) = 'array'
              then job.manifest else '[]'::jsonb end
          ) as m(key text)
          join public.docs_vector_cache as v
            on v.model_name = job.model_name
           and v.input_format = job.input_format
           and v.input_hash = m.key
        )
      ) end,
      'state', case when has_state then jsonb_build_object(
        'revision', st.revision,
        'model', st.model,
        'manifest_hash', st.manifest_hash,
        'input_format', st.input_format,
        'searchable_chunks', (
          select count(*) from public.docs_chunks as c where c.revision = st.revision
        )
      ) end,
      'vector_cache_rows', (select count(*) from public.docs_vector_cache),
      'vector_cache_unused', (
        select count(*) from public.docs_vector_cache as v where v.unused_since is not null
      )
    ),
    'outbox', jsonb_build_object(
      'by_state', coalesce((
        select jsonb_object_agg(s.state, s.total)
        from (
          select o.state, count(*) as total
          from public.support_notifications as o
          group by o.state
        ) as s
      ), '{}'::jsonb),
      'pending_due', (
        select count(*)
        from public.support_notifications as n
        where n.state = 'pending' and n.next_attempt <= now()
      ),
      'oldest_due_pending_at', (
        select min(n.next_attempt)
        from public.support_notifications as n
        where n.state = 'pending' and n.next_attempt <= now()
      ),
      'next_retry_at', (
        select min(n.next_attempt)
        from public.support_notifications as n
        where n.state = 'pending' and n.next_attempt > now()
      )
    ),
    'gaps', jsonb_build_object(
      'by_status', coalesce((
        select jsonb_object_agg(s.status, s.total)
        from (
          select g.status, count(*) as total
          from public.doc_gaps as g
          group by g.status
        ) as s
      ), '{}'::jsonb),
      'approved_unclaimed', (
        select count(*)
        from public.doc_gaps as g
        where g.status = 'open' and g.reviewed_at is not null
      ),
      'awaiting_review', (
        select count(*)
        from public.doc_gaps as g
        where g.status = 'open' and g.reviewed_at is null
      )
    ),
    'retention', (
      select jsonb_build_object('ran_at', r.ran_at, 'result', r.result)
      from public.docs_retention_runs as r
      where r.singleton
    )
  );
end;
$$;

revoke all on function public.docs_ops_status() from public, anon, authenticated;
grant execute on function public.docs_ops_status() to service_role;
