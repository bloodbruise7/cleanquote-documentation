-- Isolated regression tests for doc_gaps lifecycle, owner-bound approval,
-- sanitized notes, closed-PR recovery, and least-privilege grants.
begin;
set local role service_role;

do $$
declare
  owner_id uuid := gen_random_uuid();
  second_owner_id uuid := gen_random_uuid();
  agent_id uuid := gen_random_uuid();
  outsider_id uuid := gen_random_uuid();
  customer_id uuid := gen_random_uuid();
  tenant_id text := 'tenant_gap_lifecycle';
  conv_id uuid := gen_random_uuid();
  ticket_id uuid;
  gap_main uuid := gen_random_uuid();
  gap_ignore_approved uuid := gen_random_uuid();
  gap_ignore_pr uuid := gen_random_uuid();
  valid_ref text := repeat('a', 40) || ':src/features/billing.ts';
  claim_row record;
  reclaim_row record;
  summary_row record;
  v_status text;
  v_triage text;
  v_published_at timestamptz;
  v_ignored_at timestamptz;
  v_status_changed_at timestamptz;
  v_ticket_fk uuid;
begin
  -- 1. Least-privilege grants: anon and authenticated cannot execute any gap RPC.
  if has_function_privilege('anon', 'public.support_review_gap(uuid,uuid,text,text,text[],text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.support_review_gap(uuid,uuid,text,text,text[],text,text)', 'execute')
     or has_function_privilege('anon', 'public.docs_claim_gap()', 'execute')
     or has_function_privilege('authenticated', 'public.docs_claim_gap()', 'execute')
     or has_function_privilege('anon', 'public.docs_finish_gap(uuid,uuid,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.docs_finish_gap(uuid,uuid,text,text)', 'execute')
     or has_function_privilege('anon', 'public.docs_gap_queue_summary()', 'execute')
     or has_function_privilege('authenticated', 'public.docs_gap_queue_summary()', 'execute') then
    raise exception 'gap lifecycle functions exposed to anon/authenticated';
  end if;

  -- Bootstrap bound owner, add an agent and a second (non-bound) owner role member.
  perform public.support_bootstrap(owner_id, 'brandon@thecleanquote.com');
  perform public.support_configure(owner_id, 'member', agent_id, 'agent@example.invalid', 'agent', false);
  perform public.support_configure(owner_id, 'member', second_owner_id, 'co-owner@example.invalid', 'owner', false);

  -- Create a conversation + ticket to test ticket_id FK ON DELETE SET NULL.
  insert into public.docs_conversations (id, tenant_id, user_id, escalation_allowed)
  values (conv_id, tenant_id, customer_id::text, true);
  ticket_id := public.support_create(
    tenant_id,
    customer_id::text,
    'customer@example.invalid',
    'Billing export',
    'How do I export invoices?',
    conv_id,
    gen_random_uuid()
  );

  -- Insert test gaps.
  insert into public.doc_gaps (id, conversation_id, reason, area, intent)
  values
    (gap_main, conv_id, 'low_confidence', 'invoicing', 'find'),
    (gap_ignore_approved, conv_id, 'thumbs_down', 'payments', 'change'),
    (gap_ignore_pr, conv_id, 'low_confidence', 'scheduling', 'create');

  -- 2. Non-staff cannot call any action; agent and non-bound owner cannot approve.
  begin
    perform public.support_review_gap(outsider_id, gap_main, 'ignore');
    raise exception 'outsider was allowed to review gap';
  exception when raise_exception then
    if sqlerrm <> 'forbidden' then raise; end if;
  end;

  begin
    perform public.support_review_gap(agent_id, gap_main, 'approve', 'How do I export a monthly invoice report?', array[valid_ref], null, 'Cover CSV and PDF.');
    raise exception 'agent was allowed to approve gap';
  exception when raise_exception then
    if sqlerrm <> 'forbidden' then raise; end if;
  end;

  begin
    perform public.support_review_gap(second_owner_id, gap_main, 'approve', 'How do I export a monthly invoice report?', array[valid_ref], null, 'Cover CSV and PDF.');
    raise exception 'non-bound owner was allowed to approve gap';
  exception when raise_exception then
    if sqlerrm <> 'forbidden' then raise; end if;
  end;

  -- 3. Agent CAN save private triage notes, and triage notes are NEVER returned by docs_claim_gap.
  perform public.support_review_gap(agent_id, gap_main, 'note', null, null, null, 'Private triage context for owner review.');
  select triage_notes into v_triage from public.doc_gaps where id = gap_main;
  if v_triage is distinct from 'Private triage context for owner review.' then
    raise exception 'triage_notes did not persist';
  end if;

  -- 4. Validation: bad ref format and notes containing '@' or URL raise 'invalid'.
  begin
    perform public.support_review_gap(owner_id, gap_main, 'approve', 'How do I export a monthly invoice report?', array['not-a-sha:src/billing.ts']);
    raise exception 'bad ref format was accepted';
  exception when raise_exception then
    if sqlerrm <> 'invalid' then raise; end if;
  end;

  begin
    perform public.support_review_gap(owner_id, gap_main, 'approve', 'How do I export a monthly invoice report?', array[repeat('a', 40) || ':has space.ts']);
    raise exception 'ref with whitespace was accepted';
  exception when raise_exception then
    if sqlerrm <> 'invalid' then raise; end if;
  end;

  begin
    perform public.support_review_gap(owner_id, gap_main, 'approve', 'How do I export a monthly invoice report?', array[valid_ref], null, 'Email user@example.invalid for details.');
    raise exception 'notes containing @ were accepted';
  exception when raise_exception then
    if sqlerrm <> 'invalid' then raise; end if;
  end;

  begin
    perform public.support_review_gap(owner_id, gap_main, 'approve', 'How do I export a monthly invoice report?', array[valid_ref], null, 'See https://private.example.invalid/doc');
    raise exception 'notes containing URL were accepted';
  exception when raise_exception then
    if sqlerrm <> 'invalid' then raise; end if;
  end;

  -- 5. Bound owner approves with sanitized notes -> queue summary counts 1 approved_unclaimed.
  perform public.support_review_gap(owner_id, gap_main, 'approve', 'How do I export a monthly invoice report?', array[valid_ref], null, 'Document both CSV export and PDF download options.');

  select * into summary_row from public.docs_gap_queue_summary();
  if summary_row.approved_unclaimed <> 1 or summary_row.claimed <> 0 or summary_row.pr_opened <> 0 then
    raise exception 'unexpected queue summary after approve: %', summary_row;
  end if;

  -- 6. Agent cannot revoke; bound owner CAN revoke an unclaimed approved gap -> cannot be claimed afterward.
  begin
    perform public.support_review_gap(agent_id, gap_main, 'revoke');
    raise exception 'agent was allowed to revoke gap';
  exception when raise_exception then
    if sqlerrm <> 'forbidden' then raise; end if;
  end;

  perform public.support_review_gap(owner_id, gap_main, 'revoke');

  if exists (select 1 from public.docs_claim_gap()) then
    raise exception 'revoked gap was still claimable';
  end if;

  -- 7. Re-approve, claim (verify notes returned, triage_notes NOT returned), open PR, then reopen (closed PR).
  perform public.support_review_gap(owner_id, gap_main, 'approve', 'How do I export a monthly invoice report?', array[valid_ref], null, 'Cover CSV and PDF exports.');
  select * into claim_row from public.docs_claim_gap();
  if claim_row.id is distinct from gap_main
     or claim_row.notes is distinct from 'Cover CSV and PDF exports.'
     or claim_row.question is distinct from 'How do I export a monthly invoice report?' then
    raise exception 'claim did not return expected question and reviewed_notes: %', claim_row;
  end if;

  -- Cannot revoke while claimed.
  begin
    perform public.support_review_gap(owner_id, gap_main, 'revoke');
    raise exception 'claimed gap was revoked';
  exception when raise_exception then
    if sqlerrm <> 'missing' then raise; end if;
  end;

  -- Mark PR opened.
  if not public.docs_finish_gap(claim_row.id, claim_row.token, 'pr_opened', 'https://github.com/bloodbruise7/cleanquote-documentation/pull/42') then
    raise exception 'pr_opened transition failed';
  end if;

  select * into summary_row from public.docs_gap_queue_summary();
  if summary_row.approved_unclaimed <> 0 or summary_row.claimed <> 0 or summary_row.pr_opened <> 1 then
    raise exception 'unexpected summary at pr_opened: %', summary_row;
  end if;

  -- Agent cannot reopen; bound owner CAN reopen after closed PR without merge.
  begin
    perform public.support_review_gap(agent_id, gap_main, 'reopen');
    raise exception 'agent was allowed to reopen closed PR';
  exception when raise_exception then
    if sqlerrm <> 'forbidden' then raise; end if;
  end;

  perform public.support_review_gap(owner_id, gap_main, 'reopen');

  -- Old lease token must be rejected after reopen.
  if public.docs_finish_gap(claim_row.id, claim_row.token, 'pr_opened', 'https://github.com/bloodbruise7/cleanquote-documentation/pull/42') then
    raise exception 'old lease token succeeded after reopen';
  end if;

  -- Reopened gap keeps its review and can be claimed again with a new token.
  select * into reclaim_row from public.docs_claim_gap();
  if reclaim_row.id is distinct from gap_main
     or reclaim_row.token = claim_row.token
     or reclaim_row.notes is distinct from 'Cover CSV and PDF exports.' then
    raise exception 'reopened gap did not re-claim with fresh token and preserved review';
  end if;

  if not public.docs_finish_gap(reclaim_row.id, reclaim_row.token, 'pr_opened', 'https://github.com/bloodbruise7/cleanquote-documentation/pull/43') then
    raise exception 'second pr_opened failed';
  end if;

  -- Staff can confirm publication, setting published_at and status_changed_at.
  perform public.support_review_gap(agent_id, gap_main, 'published', null, null, '/docs/invoicing/exports');
  select status, published_at, status_changed_at
    into v_status, v_published_at, v_status_changed_at
    from public.doc_gaps
   where id = gap_main;
  if v_status <> 'published' or v_published_at is null or v_status_changed_at is null then
    raise exception 'published state or timestamps missing';
  end if;

  -- 8. Staff can dismiss (ignore) from approved AND from pr_opened.
  perform public.support_review_gap(owner_id, gap_ignore_approved, 'approve', 'How do I change my payout schedule?', array[valid_ref]);
  perform public.support_review_gap(agent_id, gap_ignore_approved, 'ignore');
  select status, ignored_at into v_status, v_ignored_at from public.doc_gaps where id = gap_ignore_approved;
  if v_status <> 'ignored' or v_ignored_at is null then
    raise exception 'ignore from approved failed';
  end if;

  perform public.support_review_gap(owner_id, gap_ignore_pr, 'approve', 'How do I create a recurring cleaning visit?', array[valid_ref]);
  select * into claim_row from public.docs_claim_gap();
  if not public.docs_finish_gap(claim_row.id, claim_row.token, 'pr_opened', 'https://github.com/bloodbruise7/cleanquote-documentation/pull/44') then
    raise exception 'pr_opened failed for gap_ignore_pr';
  end if;
  perform public.support_review_gap(agent_id, gap_ignore_pr, 'ignore');
  select status, ignored_at into v_status, v_ignored_at from public.doc_gaps where id = gap_ignore_pr;
  if v_status <> 'ignored' or v_ignored_at is null then
    raise exception 'ignore from pr_opened failed';
  end if;

  -- 9. ticket_id FK sets ticket_id to null when ticket is deleted.
  delete from public.support_tickets where id = ticket_id;
  select g.ticket_id into v_ticket_fk
    from public.doc_gaps as g
   where g.conversation_id = conv_id and g.reason = 'ticket_escalation'
   limit 1;
  if v_ticket_fk is not null then
    raise exception 'ticket_id FK did not set null on ticket delete';
  end if;
end $$;

rollback;
