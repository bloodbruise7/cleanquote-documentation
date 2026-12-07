-- Retention sweep and owner status summary (20261208070000_ops.sql).
-- Synthetic rows only; everything rolls back.
begin;
set local role service_role;
do $$
declare
  vec text := (to_jsonb(array_fill(0.5::real, array[768])))::text;
  ka text := repeat('a', 64);
  kb text := repeat('b', 64);
  kc text := repeat('c', 64);
  target_hash text := repeat('f', 64);
  rev uuid := gen_random_uuid();
  ticket uuid := gen_random_uuid();
  conv uuid := gen_random_uuid();
  reviewer uuid := gen_random_uuid();
  old_pending timestamptz := now() - interval '200 days';
  result jsonb;
  status jsonb;
  kept record;
  before_counts bigint[];
  after_counts bigint[];
  fn text;
begin
  -- 1. Privileges: service_role only, security invoker, empty search_path.
  foreach fn in array array['public.docs_retention_sweep()', 'public.docs_ops_status()'] loop
    if has_function_privilege('anon', fn, 'execute')
       or has_function_privilege('authenticated', fn, 'execute')
       or not has_function_privilege('service_role', fn, 'execute') then
      raise exception 'wrong EXECUTE grant on %', fn;
    end if;
    if exists (
      select from pg_catalog.pg_proc as p
      where p.oid = fn::regprocedure
        and (p.prosecdef or not (p.proconfig @> array['search_path=""']))
    ) then
      raise exception '% must be security invoker with an empty search_path', fn;
    end if;
  end loop;
  if has_table_privilege('anon', 'public.docs_retention_runs', 'select')
     or has_table_privilege('authenticated', 'public.docs_retention_runs', 'select')
     or not has_table_privilege('service_role', 'public.docs_retention_runs', 'select') then
    raise exception 'wrong privileges on docs_retention_runs';
  end if;

  -- 2. No index target yet: the status says so and the sweep leaves vectors alone.
  delete from public.docs_chunks;
  delete from public.docs_index_state;
  delete from public.docs_index_job;
  delete from public.docs_vector_cache;
  delete from public.support_notifications;
  delete from public.docs_assistant_quota;
  delete from public.doc_gaps;
  insert into public.docs_vector_cache(model_name, input_format, input_hash, embedding)
  values ('model-old', 'fmt-1', ka, vec::extensions.vector(768));
  status := public.docs_ops_status();
  if status->'index'->'job' is distinct from 'null'::jsonb
     or status->'index'->'state' is distinct from 'null'::jsonb
     or (status->'index'->>'vector_cache_rows')::int is distinct from 1 then
    raise exception 'empty index status wrong: %', status->'index';
  end if;
  result := public.docs_retention_sweep();
  if (result->>'vectors_checked')::boolean or (result->>'vectors_marked')::int <> 0
     or exists (select from public.docs_vector_cache where unused_since is not null) then
    raise exception 'vectors judged without an index target: %', result;
  end if;

  -- 3. Vectors: only rows outside the current target are marked, deleted after
  -- the 14-day grace, and a marked row that is used again is restored.
  insert into public.docs_vector_cache(model_name, input_format, input_hash, embedding)
  values
    ('model-1', 'fmt-1', ka, vec::extensions.vector(768)),
    ('model-1', 'fmt-1', kb, vec::extensions.vector(768)),
    ('model-1', 'fmt-1', kc, vec::extensions.vector(768)),   -- text left the manifest
    ('model-1', 'fmt-0', ka, vec::extensions.vector(768));   -- retired input format
  insert into public.docs_index_job(
    singleton, last_tick, manifest_hash, model_name, input_format, manifest,
    published_revision, lease, lease_until, leased_keys
  )
  values (
    true, 1700000000000, target_hash, 'model-1', 'fmt-1',
    jsonb_build_array(
      jsonb_build_object('key', ka, 'title', 'Guide A', 'url', '/docs/a', 'body', 'Synthetic body A'),
      jsonb_build_object('key', kb, 'title', 'Guide B', 'url', '/docs/b', 'body', 'Synthetic body B')
    ),
    rev, null, null, '{}'
  );

  result := public.docs_retention_sweep();
  if not (result->>'vectors_checked')::boolean
     or (result->>'vectors_marked')::int <> 3
     or (result->>'vectors_restored')::int <> 0
     or (result->>'vectors_deleted')::int <> 0 then
    raise exception 'first vector pass wrong: %', result;
  end if;
  if exists (
    select from public.docs_vector_cache
    where model_name = 'model-1' and input_format = 'fmt-1' and input_hash in (ka, kb)
      and unused_since is not null
  ) then
    raise exception 'an in-use vector was marked unused';
  end if;

  result := public.docs_retention_sweep();
  if (result->>'vectors_marked')::int <> 0 or (result->>'vectors_deleted')::int <> 0 then
    raise exception 'second pass re-marked or deleted inside the grace period: %', result;
  end if;

  update public.docs_vector_cache set unused_since = now() - interval '15 days'
  where (model_name, input_format, input_hash) in (('model-old', 'fmt-1', ka), ('model-1', 'fmt-1', kc));
  -- A stale mark on a vector the target uses again (a rollback) must be cleared, never deleted.
  update public.docs_vector_cache set unused_since = now() - interval '30 days'
  where model_name = 'model-1' and input_format = 'fmt-1' and input_hash = ka;

  result := public.docs_retention_sweep();
  if (result->>'vectors_restored')::int <> 1 or (result->>'vectors_deleted')::int <> 2 then
    raise exception 'grace-period pass wrong: %', result;
  end if;
  if (select count(*) from public.docs_vector_cache) <> 3
     or exists (select from public.docs_vector_cache where model_name = 'model-old')
     or exists (select from public.docs_vector_cache where input_hash = kc)
     or not exists (
       select from public.docs_vector_cache
       where model_name = 'model-1' and input_format = 'fmt-0' and unused_since is not null
     )
     or exists (
       select from public.docs_vector_cache
       where model_name = 'model-1' and input_format = 'fmt-1' and unused_since is not null
     ) then
    raise exception 'unexpected vector cache after the grace period';
  end if;

  -- 4. Outbox, sessions and quota counters. Conversations, tickets, replies and
  -- gaps are never deleted.
  insert into public.docs_conversations(id, tenant_id, user_id, messages, escalation_allowed)
  values (conv, 'biz_retention', 'retention-user', '[]', true);
  insert into public.support_tickets(id, tenant_id, user_id, customer_email, subject, conversation_id)
  values (ticket, 'biz_retention', 'retention-user', 'retention@example.invalid', 'Synthetic retention ticket', conv);
  insert into public.support_replies(ticket_id, author_id, author_role, body)
  values (ticket, 'retention-user', 'customer', 'Synthetic retention body');
  -- At most one pending row per (ticket, recipient, audience): the future
  -- retry goes to the customer audience.
  insert into public.support_notifications(event_key, recipient, ticket_id, ticket_number, message_count, audience, state, next_attempt)
  select e.key, e.recipient, ticket, t.ticket_number, 0, e.audience, e.state, e.at
  from public.support_tickets as t,
    (values
      ('old-accepted', 'staff@example.invalid', 'staff', 'accepted', now() - interval '91 days'),
      ('new-accepted', 'staff@example.invalid', 'staff', 'accepted', now() - interval '10 days'),
      ('old-cancelled', 'staff@example.invalid', 'staff', 'cancelled', now() - interval '100 days'),
      ('old-failed', 'staff@example.invalid', 'staff', 'failed', now() - interval '200 days'),
      ('old-unknown', 'staff@example.invalid', 'staff', 'unknown', now() - interval '200 days'),
      ('old-pending', 'staff@example.invalid', 'staff', 'pending', old_pending),
      ('later-pending', 'retention@example.invalid', 'customer', 'pending', now() + interval '1 hour')
    ) as e(key, recipient, audience, state, at)
  where t.id = ticket;

  insert into public.portal_sessions(token_hash, nonce_hash, user_id, tenant_id, email, expires_at, created_at)
  values
    (repeat('1', 64), repeat('4', 64), gen_random_uuid(), 'biz_retention', 'old@example.invalid', now() - interval '2 days', now() - interval '3 days'),
    (repeat('2', 64), repeat('5', 64), gen_random_uuid(), 'biz_retention', 'recent@example.invalid', now() - interval '1 hour', now() - interval '2 hours'),
    (repeat('3', 64), repeat('6', 64), gen_random_uuid(), 'biz_retention', 'live@example.invalid', now() + interval '1 hour', now());

  insert into public.docs_assistant_quota(scope, subject, window_start, used)
  values
    ('user', 'idle-user', now() - interval '8 days', 3),
    ('tenant', 'active-tenant', now() - interval '1 hour', 1);

  insert into public.doc_gaps(reason, status, reviewed_question, evidence_refs, reviewed_by, reviewed_at)
  values
    ('low_confidence', 'open', null, '{}', null, null),
    ('low_confidence', 'open', 'How do I change a synthetic setting?', array[repeat('0', 40) || ':content/docs/a.mdx'], reviewer, now()),
    ('thumbs_down', 'claimed', 'How do I find a synthetic report?', array[repeat('0', 40) || ':content/docs/b.mdx'], reviewer, now()),
    ('low_confidence', 'published', 'How do I remove a synthetic record?', array[repeat('0', 40) || ':content/docs/c.mdx'], reviewer, now());

  before_counts := array[
    (select count(*) from public.docs_conversations),
    (select count(*) from public.support_tickets),
    (select count(*) from public.support_replies),
    (select count(*) from public.doc_gaps)
  ];
  result := public.docs_retention_sweep();
  after_counts := array[
    (select count(*) from public.docs_conversations),
    (select count(*) from public.support_tickets),
    (select count(*) from public.support_replies),
    (select count(*) from public.doc_gaps)
  ];
  if before_counts <> after_counts then
    raise exception 'retention deleted kept records: % -> %', before_counts, after_counts;
  end if;
  if (result->>'notifications')::int <> 2
     or (result->>'sessions')::int <> 1
     or (result->>'assistant_quota')::int <> 1 then
    raise exception 'outbox/session/quota pass wrong: %', result;
  end if;
  if exists (select from public.support_notifications where event_key in ('old-accepted', 'old-cancelled'))
     or (select count(*) from public.support_notifications) <> 5 then
    raise exception 'wrong notifications deleted';
  end if;
  if exists (select from public.portal_sessions where token_hash = repeat('1', 64))
     or (select count(*) from public.portal_sessions where token_hash in (repeat('2', 64), repeat('3', 64))) <> 2 then
    raise exception 'wrong sessions deleted';
  end if;
  if exists (select from public.docs_assistant_quota where subject = 'idle-user')
     or not exists (select from public.docs_assistant_quota where subject = 'active-tenant') then
    raise exception 'wrong quota counters deleted';
  end if;
  select * into kept from public.docs_retention_runs where singleton;
  if not found or kept.result <> result or kept.ran_at <> now() then
    raise exception 'retention run was not recorded';
  end if;

  -- 5. Status summary: counts and enumerated states only.
  insert into public.docs_index_state(singleton, revision, model, manifest_hash, input_format)
  values (true, rev, 'model-1', target_hash, 'fmt-1');
  insert into public.docs_chunks(title, url, body, embedding, revision)
  values
    ('Guide A', '/docs/a', 'Synthetic body A', vec::extensions.vector(768), rev),
    ('Guide B', '/docs/b', 'Synthetic body B', vec::extensions.vector(768), rev);
  status := public.docs_ops_status();
  if status->'index'->'job'->>'manifest_hash' <> target_hash
     or status->'index'->'job'->>'model' <> 'model-1'
     or status->'index'->'job'->>'input_format' <> 'fmt-1'
     or (status->'index'->'job'->>'last_tick')::bigint <> 1700000000000
     or (status->'index'->'job'->>'published_revision')::uuid <> rev
     or (status->'index'->'job'->>'lease_active')::boolean
     or (status->'index'->'job'->>'target_chunks')::int <> 2
     or (status->'index'->'job'->>'cached_chunks')::int <> 2
     or (status->'index'->'state'->>'revision')::uuid <> rev
     or (status->'index'->'state'->>'searchable_chunks')::int <> 2
     or (status->'index'->>'vector_cache_rows')::int <> 3
     or (status->'index'->>'vector_cache_unused')::int <> 1 then
    raise exception 'index status wrong: %', status->'index';
  end if;
  if status->'outbox'->'by_state' <> '{"accepted": 1, "failed": 1, "unknown": 1, "pending": 2}'::jsonb
     or (status->'outbox'->>'pending_due')::int <> 1
     or (status->'outbox'->>'oldest_due_pending_at')::timestamptz <> old_pending
     or (status->'outbox'->>'next_retry_at')::timestamptz <= now() then
    raise exception 'outbox status wrong: %', status->'outbox';
  end if;
  if status->'gaps'->'by_status' <> '{"open": 2, "claimed": 1, "published": 1}'::jsonb
     or (status->'gaps'->>'approved_unclaimed')::int <> 1
     or (status->'gaps'->>'awaiting_review')::int <> 1 then
    raise exception 'gap status wrong: %', status->'gaps';
  end if;
  if (status->'retention'->>'ran_at')::timestamptz <> now()
     or status->'retention'->'result' <> result then
    raise exception 'retention status wrong: %', status->'retention';
  end if;
  if status::text ~ '@' or status::text like '%Synthetic%' then
    raise exception 'status summary leaked row contents';
  end if;
end $$;
rollback;
