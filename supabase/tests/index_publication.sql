-- Blue/green publication, atomic revision switch, one-tick multi-batch drain,
-- and strict embedding model/format isolation.
begin;
set local role service_role;
do $$
declare
  m1 jsonb; m2 jsonb; batch jsonb; vecs jsonb;
  v1 jsonb := to_jsonb(array_fill(0.5::real, array[768]));
  v2 jsonb := to_jsonb(array_fill(0.25::real, array[768]));
  h1 text := repeat('1', 64);
  h2 text := repeat('2', 64);
  rev1 uuid; rev2 uuid;
  check_row record;
begin
  select jsonb_agg(jsonb_build_object(
    'key', lpad(n::text, 64, '0'),
    'title', 'Guide ' || n,
    'body', 'Initial body ' || n,
    'url', '/docs/guide#' || n
  )) into m1 from generate_series(1, 23) n;

  -- Before first publication, matching must fail closed.
  begin
    perform public.docs_match_deployed('gemini-embedding-2', v1::text::extensions.vector(768), h1, 'docs-input-v2');
    raise exception 'served before first publication';
  exception when raise_exception then
    if sqlerrm <> 'Documentation index is awaiting publication' then raise; end if;
  end;

  -- Publish all 23 chunks within a single cron tick (same p_tick across 4 batches).
  if public.docs_next_index_batch(h1, 'gemini-embedding-2', 2000, null, 'docs-input-v2')->>'status' <> 'need_manifest' then
    raise exception 'expected need_manifest';
  end if;
  for i in 1..4 loop
    batch := public.docs_next_index_batch(
      h1, 'gemini-embedding-2', 2000,
      case when i = 1 then m1 else null end,
      'docs-input-v2'
    );
    if batch->>'status' <> 'work' then raise exception 'expected work on batch %', i; end if;
    select jsonb_agg(jsonb_build_object('key', k, 'embedding', v1))
      into vecs from jsonb_array_elements_text(batch->'keys') k;
    if public.docs_save_index_batch((batch->>'lease')::uuid, vecs) <> (case when i = 4 then 'published' else 'pending' end) then
      raise exception 'unexpected save status on batch %', i;
    end if;
    if i < 4 and exists(select 1 from public.docs_chunks) then
      raise exception 'exposed partial index before first publication';
    end if;
  end loop;

  select revision into rev1 from public.docs_index_state where singleton;
  if rev1 is null or (select count(*) from public.docs_chunks where revision = rev1) <> 23 then
    raise exception 'first publication incomplete';
  end if;

  -- Read-only operator check matches published state.
  select j.manifest_hash,
         j.model_name,
         jsonb_array_length(j.manifest) as target_chunks,
         s.model as published_model,
         (j.published_revision = s.revision) as revision_matches,
         (select count(*) from public.docs_chunks) as searchable_chunks
    into check_row
  from public.docs_index_job as j
  left join public.docs_index_state as s on s.singleton = j.singleton;
  if check_row.manifest_hash <> h1
     or check_row.model_name <> 'gemini-embedding-2'
     or check_row.published_model <> 'gemini-embedding-2'
     or check_row.revision_matches is not true
     or check_row.searchable_chunks <> check_row.target_chunks then
    raise exception 'operator verification query mismatch';
  end if;

  -- Deploy a new manifest m2 (same model and format) with 2 brand-new chunks.
  m2 := (m1 - 0 - 0) || jsonb_build_array(
    jsonb_build_object('key', repeat('d', 64), 'title', 'New A', 'body', 'Replacement A', 'url', '/docs/new#a'),
    jsonb_build_object('key', repeat('e', 64), 'title', 'New B', 'body', 'Replacement B', 'url', '/docs/new#b')
  );

  -- Before cron starts m2, readers keep answering from published m1 (blue).
  if not exists(
    select 1 from public.docs_match_deployed('gemini-embedding-2', v1::text::extensions.vector(768), h2, 'docs-input-v2')
    where url like '/docs/guide#%'
  ) then
    raise exception 'blue/green failed before rebuild started';
  end if;

  -- Start m2 rebuild and save only 1 of the 2 new chunks.
  batch := public.docs_next_index_batch(h2, 'gemini-embedding-2', 2001, m2, 'docs-input-v2');
  if jsonb_array_length(batch->'keys') <> 2 then raise exception 'expected 2 uncached chunks'; end if;
  if public.docs_save_index_batch(
    (batch->>'lease')::uuid,
    jsonb_build_array(jsonb_build_object('key', batch->'keys'->>0, 'embedding', v1))
  ) <> 'pending' then
    raise exception 'expected pending during partial rebuild';
  end if;

  -- While m2 is mid-rebuild, readers still see ONLY complete m1 (never m2 chunks).
  if exists(select 1 from public.docs_chunks where url like '/docs/new%') then
    raise exception 'leaked uncompleted green chunks';
  end if;
  if not exists(
    select 1 from public.docs_match_deployed('gemini-embedding-2', v1::text::extensions.vector(768), h2, 'docs-input-v2')
    where url like '/docs/guide#%'
  ) then
    raise exception 'blue/green stopped serving during rebuild';
  end if;

  -- Finish the remaining chunk of m2 -> atomic switch to green.
  batch := public.docs_next_index_batch(h2, 'gemini-embedding-2', 2001, null, 'docs-input-v2');
  if jsonb_array_length(batch->'keys') <> 1 then raise exception 'expected 1 remaining chunk'; end if;
  if public.docs_save_index_batch(
    (batch->>'lease')::uuid,
    jsonb_build_array(jsonb_build_object('key', batch->'keys'->>0, 'embedding', v1))
  ) <> 'published' then
    raise exception 'expected published on final chunk';
  end if;
  select revision into rev2 from public.docs_index_state where singleton;
  if rev2 is not distinct from rev1
     or exists(select 1 from public.docs_chunks where revision = rev1)
     or (select count(*) from public.docs_chunks where revision = rev2) <> 23
     or (select count(*) from public.docs_chunks where url like '/docs/new%') <> 2 then
    raise exception 'atomic switch to green failed';
  end if;

  -- Format switch (docs-input-v2 -> docs-input-v3, SAME model):
  -- Must NOT reuse v2 cached vectors and must NOT answer v3 queries from v2 index.
  begin
    perform public.docs_match_deployed('gemini-embedding-2', v2::text::extensions.vector(768), h2, 'docs-input-v3');
    raise exception 'mixed embedding formats at query time';
  exception when raise_exception then
    if sqlerrm <> 'Documentation index is awaiting publication' then raise; end if;
  end;

  batch := public.docs_next_index_batch(h2, 'gemini-embedding-2', 2002, m2, 'docs-input-v3');
  if jsonb_array_length(batch->'keys') <> 6 then
    raise exception 'reused cached vectors across embedding formats';
  end if;
  -- Save one batch of v3; v2 queries must still work while v3 rebuilds.
  select jsonb_agg(jsonb_build_object('key', k, 'embedding', v2))
    into vecs from jsonb_array_elements_text(batch->'keys') k;
  if public.docs_save_index_batch((batch->>'lease')::uuid, vecs) <> 'pending' then
    raise exception 'unexpected format rebuild status';
  end if;
  if not exists(
    select 1 from public.docs_match_deployed('gemini-embedding-2', v1::text::extensions.vector(768), h2, 'docs-input-v2')
  ) then
    raise exception 'v2 readers broke during v3 rebuild';
  end if;

  -- Model switch (gemini-embedding-2 -> other-model, SAME format): must fail closed for other-model.
  begin
    perform public.docs_match_deployed('other-model', v2::text::extensions.vector(768), h2, 'docs-input-v2');
    raise exception 'mixed embedding models at query time';
  exception when raise_exception then
    if sqlerrm <> 'Documentation index is awaiting publication' then raise; end if;
  end;

  -- Privilege checks: anon and authenticated have zero access.
  if has_function_privilege('anon', 'public.docs_next_index_batch(text,text,bigint,jsonb,text)', 'execute')
     or has_function_privilege('authenticated', 'public.docs_next_index_batch(text,text,bigint,jsonb,text)', 'execute')
     or has_function_privilege('anon', 'public.docs_save_index_batch(uuid,jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.docs_save_index_batch(uuid,jsonb)', 'execute')
     or has_function_privilege('anon', 'public.docs_match_deployed(text,extensions.vector,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.docs_match_deployed(text,extensions.vector,text,text)', 'execute') then
    raise exception 'non-service role granted index execute privilege';
  end if;
end $$;
rollback;
