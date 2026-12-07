-- Review regression: a claimed gap that fails the agent-egress guard must go back to owner
-- review (token-bound), not to the approved queue where it would be claimed again forever.
begin;
set local role service_role;

do $$
declare
  owner_id uuid := gen_random_uuid();
  gap_a uuid := gen_random_uuid();
  gap_b uuid := gen_random_uuid();
  valid_ref text := repeat('b', 40) || ':src/features/invoices.ts';
  first_claim record;
  second_claim record;
  third_claim record;
  next_claim record;
  g record;
begin
  -- Least privilege and function hygiene.
  if has_function_privilege('anon', 'public.docs_return_gap_to_review(uuid,uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.docs_return_gap_to_review(uuid,uuid)', 'execute')
     or not has_function_privilege('service_role', 'public.docs_return_gap_to_review(uuid,uuid)', 'execute') then
    raise exception 'docs_return_gap_to_review grants are wrong';
  end if;
  if exists (
    select 1 from pg_proc
     where oid = 'public.docs_return_gap_to_review(uuid,uuid)'::regprocedure
       and (prosecdef or not ('search_path=""' = any(coalesce(proconfig, '{}'))))
  ) then
    raise exception 'docs_return_gap_to_review must be security invoker with an empty search_path';
  end if;

  perform public.support_bootstrap(owner_id, 'brandon@thecleanquote.com');

  insert into public.doc_gaps (id, reason, area, intent, created_at)
  values
    (gap_a, 'low_confidence', 'invoicing', 'find', now() - interval '1 hour'),
    (gap_b, 'thumbs_down', 'scheduling', 'change', now());

  perform public.support_review_gap(owner_id, gap_a, 'approve', 'How do I resend an invoice reminder?', array[valid_ref], null, 'Cover manual and automatic reminders.');
  perform public.support_review_gap(owner_id, gap_b, 'approve', 'How do I move a recurring visit to another day?', array[valid_ref]);

  -- The oldest approved gap is always leased first.
  select * into first_claim from public.docs_claim_gap();
  if first_claim.id is distinct from gap_a then
    raise exception 'expected the oldest approved gap first, got %', first_claim.id;
  end if;

  -- Defect being fixed: releasing keeps the approval, so the very next claim returns the same gap.
  if not public.docs_finish_gap(first_claim.id, first_claim.token, 'open', null) then
    raise exception 'release failed';
  end if;
  select * into second_claim from public.docs_claim_gap();
  if second_claim.id is distinct from gap_a then
    raise exception 'released gap was expected to be re-leased first (head of queue)';
  end if;

  -- Wrong or stale tokens cannot return a gap to review.
  if public.docs_return_gap_to_review(gap_a, gen_random_uuid()) then
    raise exception 'random token returned the gap to review';
  end if;
  if public.docs_return_gap_to_review(gap_a, first_claim.token) then
    raise exception 'stale lease token returned the gap to review';
  end if;

  -- The current lease holder can; the approval and lease are cleared.
  if not public.docs_return_gap_to_review(gap_a, second_claim.token) then
    raise exception 'current lease holder could not return the gap to review';
  end if;
  select * into g from public.doc_gaps where id = gap_a;
  if g.status <> 'open'
     or g.reviewed_at is not null
     or g.reviewed_by is not null
     or g.reviewed_question is not null
     or g.reviewed_notes is not null
     or cardinality(g.evidence_refs) <> 0
     or g.claim_token is not null
     or g.claimed_at is not null then
    raise exception 'gap was not returned cleanly to needs review: %', g;
  end if;

  -- The queue moves on: the next claim is the other approved gap, not the returned one.
  select * into next_claim from public.docs_claim_gap();
  if next_claim.id is distinct from gap_b then
    raise exception 'queue did not advance past the returned gap, got %', next_claim.id;
  end if;

  -- Only a claimed gap can be returned: once a PR is open the lease token no longer does this.
  if not public.docs_finish_gap(next_claim.id, next_claim.token, 'pr_opened', 'https://github.com/bloodbruise7/cleanquote-documentation/pull/77') then
    raise exception 'pr_opened failed';
  end if;
  if public.docs_return_gap_to_review(gap_b, next_claim.token) then
    raise exception 'pr_opened gap was returned to review';
  end if;
  if (select status from public.doc_gaps where id = gap_b) <> 'pr_opened' then
    raise exception 'pr_opened gap changed state';
  end if;

  -- A returned gap is not claimable until the bound owner approves it again.
  if exists (select 1 from public.docs_claim_gap()) then
    raise exception 'returned gap was claimable without re-approval';
  end if;
  perform public.support_review_gap(owner_id, gap_a, 'approve', 'How do I resend an invoice reminder email?', array[valid_ref]);
  select * into third_claim from public.docs_claim_gap();
  if third_claim.id is distinct from gap_a or third_claim.notes is not null then
    raise exception 're-approved gap did not come back with only the new review';
  end if;
end $$;

rollback;
