-- Synthetic 23-chunk deployment, changed build, concurrent/stale workers, rollback, model switch.
begin;
set local role service_role;
set local search_path=public,extensions;
do $$
declare
  a jsonb; b jsonb; batch jsonb; vecs jsonb; stale_lease uuid; cached_key text;
  vec jsonb:=to_jsonb(array_fill(0.5::real,array[768]));
  h1 text:=repeat('a',64); h2 text:=repeat('b',64); h3 text:=repeat('c',64);
  tick bigint:=1000;
begin
  select jsonb_agg(jsonb_build_object('key',lpad(n::text,64,'0'),'title','Title','body','fixture '||n,'url','/docs/fixture#'||n)) into a from generate_series(1,23) n;
  if docs_next_index_batch(h1,'alpha',tick,null)->>'status'<>'need_manifest' then raise exception 'fresh init'; end if;
  for i in 1..4 loop
    batch:=docs_next_index_batch(h1,'alpha',tick,a);
    if jsonb_array_length(batch->'keys')<>least(6,23-6*(i-1)) then raise exception 'wrong batch size'; end if;
    if docs_next_index_batch(h1,'alpha',tick,a)->>'status'<>'busy' then raise exception 'duplicate lease'; end if;
    select jsonb_agg(jsonb_build_object('key',k,'embedding',vec)) into vecs from jsonb_array_elements_text(batch->'keys') k;
    if docs_save_index_batch((batch->>'lease')::uuid,vecs)<>(case when i=4 then 'published' else 'pending' end) then raise exception 'premature publication'; end if;
    if i<4 and exists(select from docs_chunks) then raise exception 'partial index exposed'; end if;
    tick:=tick+1;
  end loop;
  if docs_next_index_batch(h1,'alpha',tick,null)->>'status'<>'current' or (select count(*) from docs_chunks)<>23 then raise exception 'index is incomplete'; end if;
  if not exists(select from docs_match_deployed('alpha',vec::text::vector,h1)) then raise exception 'deployed retrieval failed'; end if;
  if not exists(select from docs_match_deployed('alpha',vec::text::vector,h2)) then raise exception 'blue/green failed for pending manifest'; end if;
  begin
    perform docs_match_deployed('beta',vec::text::vector,h1);
    raise exception 'accepted mismatched model';
  exception when raise_exception then if sqlerrm<>'Documentation index is awaiting publication' then raise; end if; end;
  b:=(a-0)||jsonb_build_array(jsonb_build_object('key',repeat('f',64),'title','New','body','new','url','/docs/new'));
  tick:=tick+1;
  batch:=docs_next_index_batch(h2,'alpha',tick,b);
  stale_lease:=(batch->>'lease')::uuid;
  if jsonb_array_length(batch->'keys')<>1 then raise exception 'unchanged vectors regenerated'; end if;
  tick:=tick+1;
  batch:=docs_next_index_batch(h3,'alpha',tick,a);
  if jsonb_array_length(batch->'keys')<>0 then raise exception 'rollback missed cache'; end if;
  if docs_save_index_batch(stale_lease,'[]')<>'superseded' or docs_next_index_batch(h2,'alpha',tick-1,b)->>'status'<>'superseded' then raise exception 'old worker accepted'; end if;
  if docs_save_index_batch((batch->>'lease')::uuid,'[]')<>'published' then raise exception 'zero-cost rollback failed'; end if;
  tick:=tick+1;
  batch:=docs_next_index_batch(h3,'beta',tick,a);
  if jsonb_array_length(batch->'keys')<>6 then raise exception 'mixed embedding models'; end if;
  cached_key:=batch->'keys'->>0;
  if docs_save_index_batch((batch->>'lease')::uuid,jsonb_build_array(jsonb_build_object('key',cached_key,'embedding',vec)))<>'pending' then raise exception 'partial batch failure'; end if;
  if docs_next_index_batch(h3,'beta',tick+1,null)->'keys' ? cached_key then raise exception 'paid for cached result again'; end if;
  if has_function_privilege('anon','docs_next_index_batch(text,text,bigint,jsonb,text)','execute') then raise exception 'public staging available'; end if;
end $$;
rollback;
