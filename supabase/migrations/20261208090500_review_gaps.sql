-- Review: a claimed gap whose approved text fails the agent-egress privacy guard goes back
-- to owner review instead of the approved queue. docs_finish_gap(..., 'open') kept the
-- approval, and docs_claim_gap always leases the oldest approved gap first, so every later
-- claim picked the same gap, failed the guard again, and the whole queue stalled.
-- Only the current lease holder (status 'claimed' + matching claim_token) can do this.

create function public.docs_return_gap_to_review(gap_id uuid, token uuid)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.doc_gaps
     set status = 'open',
         claim_token = null,
         claimed_at = null,
         reviewed_question = null,
         reviewed_notes = null,
         evidence_refs = '{}',
         reviewed_at = null,
         reviewed_by = null,
         status_changed_at = now()
   where id = gap_id
     and status = 'claimed'
     and claim_token = token;
  return found;
end;
$$;

revoke all on function public.docs_return_gap_to_review(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.docs_return_gap_to_review(uuid, uuid)
  to service_role;
