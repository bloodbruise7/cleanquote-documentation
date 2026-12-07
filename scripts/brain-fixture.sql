-- Synthetic rows only. Run after the migration in an isolated pgvector database.
begin;
set local role service_role;
set local search_path=public,extensions;
do $$
declare
 v vector(768) := array_fill(0.5::real,array[768])::vector;
 cid uuid := gen_random_uuid(); turn_id uuid := gen_random_uuid(); revision_id uuid := gen_random_uuid();
 claim record;
begin
 perform docs_publish_index(null,revision_id,'fixture',jsonb_build_array(jsonb_build_object(
 'title','Fixture','url','/docs/demo#fixture','body','Sample text.','embedding',v::text::jsonb)));
 if (select count(*) from docs_match('fixture',v))<>1 or exists(select from docs_match('mismatch',v)) then raise exception 'retrieval failed'; end if;
 begin
   perform docs_publish_index(null,gen_random_uuid(),'obsolete','[]');
   raise exception 'accepted stale sync';
 exception when raise_exception then
   if sqlerrm<>'index changed during sync' then raise; end if;
 end;
 if not docs_save_turn(cid,'tenant','member',0,'Test?',jsonb_build_object('role','assistant','reason','low_confidence','topic','/docs/demo#fixture','id',turn_id),'[]') then raise exception 'first turn failed'; end if;
 if docs_save_turn(cid,'tenant','other',2,'cross account','{}','[]') or docs_save_turn(cid,'tenant','member',0,'lost update','{}','[]') then raise exception 'accepted unauthorized or stale turn'; end if;
 if exists(select from docs_claim_gap()) then raise exception 'unreviewed gap escaped'; end if;
 update doc_gaps set reviewed_at=now(),reviewed_by=gen_random_uuid(), reviewed_question='How do I change a schedule?',
   evidence_refs=array[repeat('a',40)||':src/scheduling.ts'] where conversation_id=cid;
 select * into claim from docs_claim_gap();
 if claim.topic_url is distinct from '/docs/demo#fixture' or claim.question is distinct from 'How do I change a schedule?'
   or docs_finish_gap(claim.id,gen_random_uuid(),'pr_opened','https://github.com/bloodbruise7/cleanquote-documentation/pull/2')
   or not docs_finish_gap(claim.id,claim.token,'pr_opened','https://github.com/bloodbruise7/cleanquote-documentation/pull/2')
   or not docs_finish_gap(claim.id,claim.token,'pr_opened','https://github.com/bloodbruise7/cleanquote-documentation/pull/2')
   or docs_finish_gap(claim.id,claim.token,'pr_opened','https://github.com/bloodbruise7/cleanquote-documentation/pull/3')
   then raise exception 'invalid queue behavior'; end if;
 if docs_negative_feedback(cid,'tenant','wrong',turn_id) or not docs_negative_feedback(cid,'tenant','member',turn_id)
    or not docs_negative_feedback(cid,'tenant','member',turn_id) then raise exception 'feedback ownership failure'; end if;
 if (select count(*) from doc_gaps where conversation_id=cid and reason='thumbs_down')<>1
   or not (select escalation_allowed from docs_conversations where id=cid) then raise exception 'feedback or escalation persistence failure'; end if;
 if not docs_take_budget('semantic') or docs_take_budget('bogus') then raise exception 'budget failure'; end if;
 if has_function_privilege('anon','docs_match(text,vector)','execute') or has_table_privilege('authenticated','docs_conversations','select') then raise exception 'private access granted'; end if;
end $$;
rollback;

