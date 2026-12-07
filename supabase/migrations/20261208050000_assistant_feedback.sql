-- Store retrieval similarity score and decline kind on doc_gaps, and record
-- both positive ('up') and negative ('down') feedback on assistant turns.
alter table public.doc_gaps
  add column top_score double precision
    check (top_score is null or (top_score >= -2 and top_score <= 2)),
  add column decline_kind text
    check (decline_kind is null or decline_kind in ('no_match', 'model_declined'));

create or replace function public.docs_save_turn(
  cid uuid,
  tenant text,
  actor text,
  expected_length integer,
  question text,
  answer jsonb,
  searches jsonb
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_top_score double precision;
  v_decline_kind text;
begin
  if expected_length = 0 then
    insert into public.docs_conversations (id, tenant_id, user_id)
    values (cid, tenant, actor)
    on conflict do nothing;
  end if;

  update public.docs_conversations
     set escalation_allowed =
           escalation_allowed or coalesce((answer->>'supported')::boolean, false) = false,
         messages =
           messages || jsonb_build_array(
             jsonb_build_object('role', 'user', 'content', question),
             answer
           ),
         search_history = search_history || searches,
         updated_at = now()
   where id = cid
     and tenant_id = tenant
     and user_id = actor
     and jsonb_array_length(messages) = expected_length
     and expected_length < 40;

  if not found then
    return false;
  end if;

  if answer->>'reason' = 'low_confidence' then
    v_top_score := case
      when jsonb_typeof(answer->'top_score') = 'number'
           and (answer->>'top_score')::double precision between -2 and 2
      then (answer->>'top_score')::double precision
      else null
    end;
    v_decline_kind := case
      when answer->>'decline_kind' in ('no_match', 'model_declined')
      then answer->>'decline_kind'
      else null
    end;

    insert into public.doc_gaps (
      conversation_id,
      turn_id,
      reason,
      topic_url,
      area,
      intent,
      top_score,
      decline_kind
    )
    values (
      cid,
      (answer->>'id')::uuid,
      'low_confidence',
      answer->>'topic',
      coalesce(answer->>'area', 'general'),
      coalesce(answer->>'intent', 'understand'),
      v_top_score,
      v_decline_kind
    );
  end if;

  return true;
end;
$$;

revoke all on function public.docs_save_turn(uuid, text, text, integer, text, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.docs_save_turn(uuid, text, text, integer, text, jsonb, jsonb)
  to service_role;

create or replace function public.docs_record_feedback(
  cid uuid,
  tenant text,
  actor text,
  turn uuid,
  value text
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_messages jsonb;
  v_idx integer;
  v_msg jsonb;
  v_updated jsonb;
  v_top_score double precision;
begin
  if value is distinct from 'up' and value is distinct from 'down' then
    return false;
  end if;

  select c.messages
    into v_messages
    from public.docs_conversations as c
   where c.id = cid
     and c.tenant_id = tenant
     and c.user_id = actor
     for update;

  if not found then
    return false;
  end if;

  select (elem.ordinality - 1)::integer, elem.value
    into v_idx, v_msg
    from jsonb_array_elements(v_messages) with ordinality as elem(value, ordinality)
   where elem.value->>'role' = 'assistant'
     and elem.value->>'id' = turn::text
   limit 1;

  if not found then
    return false;
  end if;

  v_updated := jsonb_set(
    v_messages,
    array[v_idx::text, 'feedback'],
    to_jsonb(value),
    true
  );

  if value = 'up' then
    update public.docs_conversations
       set messages = v_updated,
           updated_at = now()
     where id = cid;
    return true;
  end if;

  v_top_score := case
    when jsonb_typeof(v_msg->'top_score') = 'number'
         and (v_msg->>'top_score')::double precision between -2 and 2
    then (v_msg->>'top_score')::double precision
    else null
  end;

  update public.docs_conversations
     set messages = v_updated,
         escalation_allowed = true,
         updated_at = now()
   where id = cid;

  insert into public.doc_gaps (
    conversation_id,
    turn_id,
    reason,
    topic_url,
    area,
    intent,
    top_score
  )
  values (
    cid,
    turn,
    'thumbs_down',
    v_msg->>'topic',
    coalesce(v_msg->>'area', 'general'),
    coalesce(v_msg->>'intent', 'understand'),
    v_top_score
  )
  on conflict (conversation_id, turn_id, reason) do nothing;

  return true;
end;
$$;

revoke all on function public.docs_record_feedback(uuid, text, text, uuid, text)
  from public, anon, authenticated;
grant execute on function public.docs_record_feedback(uuid, text, text, uuid, text)
  to service_role;

create or replace function public.docs_negative_feedback(
  cid uuid,
  tenant text,
  actor text,
  turn uuid
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  return public.docs_record_feedback(cid, tenant, actor, turn, 'down');
end;
$$;

revoke all on function public.docs_negative_feedback(uuid, text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.docs_negative_feedback(uuid, text, text, uuid)
  to service_role;
