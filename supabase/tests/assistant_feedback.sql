begin;
set local role service_role;

do $$
declare
  tenant_a text := 'tenant_feedback_alpha';
  tenant_b text := 'tenant_feedback_beta';
  user_1 text := '11111111-1111-4111-8111-111111111111';
  user_2 text := '22222222-2222-4222-8222-222222222222';
  cid_gaps uuid := gen_random_uuid();
  cid_vote uuid := gen_random_uuid();
  turn_no_match uuid := gen_random_uuid();
  turn_declined uuid := gen_random_uuid();
  turn_unavail uuid := gen_random_uuid();
  turn_supported uuid := gen_random_uuid();
  gap_score double precision;
  gap_kind text;
  recorded_feedback text;
  esc_allowed boolean;
begin
  -- 1. low_confidence with no_match persists top_score and decline_kind on doc_gaps.
  if not public.docs_save_turn(
    cid_gaps,
    tenant_a,
    user_1,
    0,
    'Does CleanQuote file state payroll taxes?',
    jsonb_build_object(
      'role', 'assistant',
      'id', turn_no_match,
      'supported', false,
      'reason', 'low_confidence',
      'decline_kind', 'no_match',
      'top_score', 0.37,
      'area', 'general',
      'intent', 'understand',
      'content', 'I could not find a documented answer.'
    ),
    '[]'::jsonb
  ) then
    raise exception 'failed to save low_confidence no_match turn';
  end if;

  select top_score, decline_kind
    into gap_score, gap_kind
    from public.doc_gaps
   where conversation_id = cid_gaps and turn_id = turn_no_match and reason = 'low_confidence';

  if gap_score is distinct from 0.37 or gap_kind is distinct from 'no_match' then
    raise exception 'expected top_score=0.37 and decline_kind=no_match, got % / %', gap_score, gap_kind;
  end if;

  -- 2. low_confidence with model_declined persists its higher top_score and decline_kind.
  if not public.docs_save_turn(
    cid_gaps,
    tenant_a,
    user_1,
    2,
    'Can I customize the Stripe fee percentage?',
    jsonb_build_object(
      'role', 'assistant',
      'id', turn_declined,
      'supported', false,
      'reason', 'low_confidence',
      'decline_kind', 'model_declined',
      'top_score', 0.79,
      'topic', '/docs/connect-stripe#check-the-fees',
      'area', 'payments',
      'intent', 'change',
      'content', 'I could not find a documented answer.'
    ),
    '[]'::jsonb
  ) then
    raise exception 'failed to save low_confidence model_declined turn';
  end if;

  select top_score, decline_kind
    into gap_score, gap_kind
    from public.doc_gaps
   where conversation_id = cid_gaps and turn_id = turn_declined and reason = 'low_confidence';

  if gap_score is distinct from 0.79 or gap_kind is distinct from 'model_declined' then
    raise exception 'expected top_score=0.79 and decline_kind=model_declined, got % / %', gap_score, gap_kind;
  end if;

  -- 3. unavailable turns create NO doc_gaps row.
  if not public.docs_save_turn(
    cid_gaps,
    tenant_a,
    user_1,
    4,
    'How do I connect Stripe?',
    jsonb_build_object(
      'role', 'assistant',
      'id', turn_unavail,
      'supported', false,
      'reason', 'unavailable',
      'top_score', 0.88,
      'area', 'payments',
      'intent', 'create',
      'content', 'Temporarily unavailable.'
    ),
    '[]'::jsonb
  ) then
    raise exception 'failed to save unavailable turn';
  end if;

  if exists (
    select 1 from public.doc_gaps where conversation_id = cid_gaps and turn_id = turn_unavail
  ) then
    raise exception 'unavailable turn unexpectedly created a doc_gaps row';
  end if;

  -- 4. Supported turn: thumbs-up is idempotent, scoped to tenant+user, creates no gap, and does not enable escalation.
  if not public.docs_save_turn(
    cid_vote,
    tenant_a,
    user_1,
    0,
    'How do I enable ACH bank transfers?',
    jsonb_build_object(
      'role', 'assistant',
      'id', turn_supported,
      'supported', true,
      'top_score', 0.86,
      'topic', '/docs/connect-stripe#offer-ach-bank-transfers',
      'area', 'payments',
      'intent', 'create',
      'content', 'Turn on the ACH Bank Transfer switch in Settings -> Payments.'
    ),
    '[]'::jsonb
  ) then
    raise exception 'failed to save supported turn';
  end if;

  -- Wrong tenant, wrong user, unknown turn, or invalid value must fail.
  if public.docs_record_feedback(cid_vote, tenant_b, user_1, turn_supported, 'up')
     or public.docs_record_feedback(cid_vote, tenant_a, user_2, turn_supported, 'up')
     or public.docs_record_feedback(cid_vote, tenant_a, user_1, gen_random_uuid(), 'up')
     or public.docs_record_feedback(cid_vote, tenant_a, user_1, turn_supported, 'invalid') then
    raise exception 'accepted unauthorized or invalid feedback';
  end if;

  -- Calling 'up' twice is idempotent and creates no doc_gaps row.
  if not public.docs_record_feedback(cid_vote, tenant_a, user_1, turn_supported, 'up')
     or not public.docs_record_feedback(cid_vote, tenant_a, user_1, turn_supported, 'up') then
    raise exception 'thumbs-up feedback failed';
  end if;

  select escalation_allowed, messages->1->>'feedback'
    into esc_allowed, recorded_feedback
    from public.docs_conversations
   where id = cid_vote;

  if recorded_feedback is distinct from 'up' then
    raise exception 'expected message feedback=up, got %', recorded_feedback;
  end if;
  if esc_allowed then
    raise exception 'thumbs-up unexpectedly enabled escalation_allowed';
  end if;
  if exists (select 1 from public.doc_gaps where conversation_id = cid_vote) then
    raise exception 'thumbs-up unexpectedly created a doc_gaps row';
  end if;

  -- 5. 'up' followed by 'down' records negative feedback, enables escalation, and creates a thumbs_down gap with top_score.
  if not public.docs_record_feedback(cid_vote, tenant_a, user_1, turn_supported, 'down')
     or not public.docs_record_feedback(cid_vote, tenant_a, user_1, turn_supported, 'down') then
    raise exception 'thumbs-down after thumbs-up failed';
  end if;

  select escalation_allowed, messages->1->>'feedback'
    into esc_allowed, recorded_feedback
    from public.docs_conversations
   where id = cid_vote;

  if recorded_feedback is distinct from 'down' or not esc_allowed then
    raise exception 'expected feedback=down and escalation_allowed=true, got % / %', recorded_feedback, esc_allowed;
  end if;

  if (select count(*) from public.doc_gaps where conversation_id = cid_vote and turn_id = turn_supported and reason = 'thumbs_down') <> 1 then
    raise exception 'expected exactly one thumbs_down doc_gaps row';
  end if;

  select top_score
    into gap_score
    from public.doc_gaps
   where conversation_id = cid_vote and turn_id = turn_supported and reason = 'thumbs_down';

  if gap_score is distinct from 0.86 then
    raise exception 'expected thumbs_down top_score=0.86, got %', gap_score;
  end if;

  -- 6. Least privilege: anon and authenticated cannot execute the functions.
  if has_function_privilege('anon', 'public.docs_save_turn(uuid,text,text,integer,text,jsonb,jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public.docs_save_turn(uuid,text,text,integer,text,jsonb,jsonb)', 'execute')
     or has_function_privilege('anon', 'public.docs_record_feedback(uuid,text,text,uuid,text)', 'execute')
     or has_function_privilege('authenticated', 'public.docs_record_feedback(uuid,text,text,uuid,text)', 'execute')
     or has_function_privilege('anon', 'public.docs_negative_feedback(uuid,text,text,uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.docs_negative_feedback(uuid,text,text,uuid)', 'execute') then
    raise exception 'assistant feedback functions exposed to anon/authenticated';
  end if;
end $$;

rollback;
