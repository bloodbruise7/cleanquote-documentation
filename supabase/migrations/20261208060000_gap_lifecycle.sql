-- Gap lifecycle: owner-bound approval, revoke, closed-PR reopen, dismiss at open/pr_opened,
-- sanitized reviewed_notes for the agent, private staff triage_notes, lifecycle timestamps,
-- ticket_id foreign key, and DB-level evidence_refs format validation.

alter table public.doc_gaps
  add column reviewed_notes text
    check (
      reviewed_notes is null
      or (length(reviewed_notes) <= 1200 and reviewed_notes !~ '@|https?://')
    ),
  add column triage_notes text
    check (triage_notes is null or length(triage_notes) <= 2000),
  add column triage_notes_by uuid,
  add column triage_notes_at timestamptz,
  add column status_changed_at timestamptz,
  add column pr_opened_at timestamptz,
  add column published_at timestamptz,
  add column ignored_at timestamptz;

update public.doc_gaps
   set status_changed_at = coalesce(claimed_at, reviewed_at, created_at),
       pr_opened_at = case
         when status in ('pr_opened', 'published') and pr_url is not null
         then coalesce(claimed_at, reviewed_at, created_at)
         else null
       end,
       published_at = case
         when status = 'published'
         then coalesce(reviewed_at, created_at)
         else null
       end,
       ignored_at = case
         when status = 'ignored'
         then coalesce(reviewed_at, created_at)
         else null
       end
 where status_changed_at is null;

alter table public.doc_gaps
  alter column status_changed_at set not null,
  alter column status_changed_at set default now();

-- Clean any orphaned ticket references before adding the foreign key.
update public.doc_gaps as g
   set ticket_id = null
 where g.ticket_id is not null
   and not exists (
     select 1 from public.support_tickets as t where t.id = g.ticket_id
   );

alter table public.doc_gaps
  add constraint doc_gaps_ticket_id_fkey
    foreign key (ticket_id)
    references public.support_tickets(id)
    on delete set null;

create index doc_gaps_stage_created_idx
  on public.doc_gaps (status, reviewed_at, created_at desc, id desc);

create index doc_gaps_conversation_idx
  on public.doc_gaps (conversation_id)
  where conversation_id is not null;

-- Drop the previous 6-argument overload so callers cannot hit ambiguous signatures.
drop function public.support_review_gap(uuid, uuid, text, text, text[], text);

create function public.support_review_gap(
  p_agent uuid,
  p_gap uuid,
  p_action text,
  p_question text default null,
  p_refs text[] default null,
  p_article text default null,
  p_notes text default null
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_is_owner boolean;
  v_notes text;
begin
  if not exists (
    select 1 from public.support_staff where user_id = p_agent
  ) then
    raise exception 'forbidden';
  end if;

  v_is_owner := exists (
    select 1
      from public.support_staff as s
      join public.support_owner_binding as b on b.user_id = s.user_id
     where s.user_id = p_agent
       and s.role = 'owner'
  );

  if p_action = 'approve' then
    if not v_is_owner then
      raise exception 'forbidden';
    end if;

    v_notes := nullif(trim(coalesce(p_notes, '')), '');

    if p_question is null
       or length(p_question) not between 10 and 400
       or p_question ~ '@|https?://'
       or p_refs is null
       or cardinality(p_refs) not between 1 and 8
       or exists (
         select 1
           from unnest(p_refs) as r(ref)
          where r.ref is null
             or length(r.ref) > 260
             or r.ref !~ '^[a-f0-9]{40}:[^\s]+$'
       )
       or (
         v_notes is not null
         and (length(v_notes) > 1200 or v_notes ~ '@|https?://')
       ) then
      raise exception 'invalid';
    end if;

    update public.doc_gaps
       set reviewed_question = p_question,
           evidence_refs = p_refs,
           reviewed_notes = v_notes,
           reviewed_at = now(),
           reviewed_by = p_agent,
           status_changed_at = now()
     where id = p_gap
       and status = 'open'
       and reviewed_at is null;

  elsif p_action = 'note' then
    v_notes := nullif(trim(coalesce(p_notes, '')), '');
    if v_notes is not null and length(v_notes) > 2000 then
      raise exception 'invalid';
    end if;

    update public.doc_gaps
       set triage_notes = v_notes,
           triage_notes_by = case when v_notes is null then null else p_agent end,
           triage_notes_at = case when v_notes is null then null else now() end
     where id = p_gap
       and status in ('open', 'claimed', 'pr_opened');

  elsif p_action = 'revoke' then
    if not v_is_owner then
      raise exception 'forbidden';
    end if;

    update public.doc_gaps
       set reviewed_question = null,
           reviewed_notes = null,
           evidence_refs = '{}',
           reviewed_at = null,
           reviewed_by = null,
           status_changed_at = now()
     where id = p_gap
       and status = 'open'
       and reviewed_at is not null
       and claim_token is null;

  elsif p_action = 'reopen' then
    if not v_is_owner then
      raise exception 'forbidden';
    end if;

    update public.doc_gaps
       set status = 'open',
           pr_url = null,
           pr_opened_at = null,
           claim_token = null,
           claimed_at = null,
           status_changed_at = now()
     where id = p_gap
       and status = 'pr_opened';

  elsif p_action = 'ignore' then
    update public.doc_gaps
       set status = 'ignored',
           ignored_at = now(),
           claim_token = null,
           claimed_at = null,
           status_changed_at = now()
     where id = p_gap
       and status in ('open', 'pr_opened');

  elsif p_action = 'published' then
    if p_article is null or p_article !~ '^/docs(/[a-zA-Z0-9_-]+)+$' then
      raise exception 'invalid';
    end if;

    update public.doc_gaps
       set status = 'published',
           topic_url = p_article,
           published_at = now(),
           status_changed_at = now()
     where id = p_gap
       and status = 'pr_opened'
       and pr_url is not null;

  else
    raise exception 'invalid';
  end if;

  if not found then
    raise exception 'missing';
  end if;
end;
$$;

drop function public.docs_claim_gap();

create function public.docs_claim_gap()
returns table(
  id uuid,
  reason text,
  area text,
  intent text,
  topic_url text,
  question text,
  refs text[],
  notes text,
  token uuid
)
language sql
security invoker
set search_path = ''
as $$
  with candidate as (
    select g.id
      from public.doc_gaps as g
     where g.reviewed_at is not null
       and g.reviewed_by is not null
       and g.reviewed_question is not null
       and cardinality(g.evidence_refs) > 0
       and (
         g.status = 'open'
         or (g.status = 'claimed' and g.claimed_at < now() - interval '2 hours')
       )
     order by g.created_at, g.id
     for update skip locked
     limit 1
  )
  update public.doc_gaps as g
     set status = 'claimed',
         claimed_at = now(),
         claim_token = gen_random_uuid(),
         status_changed_at = now()
    from candidate
   where g.id = candidate.id
  returning
    g.id,
    g.reason,
    g.area,
    g.intent,
    (select c.url from public.docs_chunks as c where c.url = g.topic_url limit 1),
    g.reviewed_question,
    g.evidence_refs,
    g.reviewed_notes,
    g.claim_token;
$$;

create or replace function public.docs_finish_gap(
  gap_id uuid,
  token uuid,
  next_status text,
  pull_url text
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if next_status = 'pr_opened'
     and pull_url ~ '^https://github[.]com/bloodbruise7/cleanquote-documentation/pull/[1-9][0-9]*$' then
    update public.doc_gaps
       set status = 'pr_opened',
           pr_url = pull_url,
           pr_opened_at = coalesce(pr_opened_at, now()),
           status_changed_at = now()
     where id = gap_id
       and claim_token = token
       and (
         (status = 'claimed' and pr_url is null)
         or (status = 'pr_opened' and pr_url = pull_url)
       );
  elsif next_status = 'open' and pull_url is null then
    update public.doc_gaps
       set status = 'open',
           claim_token = null,
           claimed_at = null,
           status_changed_at = now()
     where id = gap_id
       and status = 'claimed'
       and claim_token = token;
  else
    return false;
  end if;
  return found;
end;
$$;

create or replace function public.docs_gap_queue_summary()
returns table(
  approved_unclaimed integer,
  claimed integer,
  pr_opened integer
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    count(*) filter (
      where status = 'open'
        and reviewed_at is not null
        and reviewed_by is not null
        and reviewed_question is not null
        and cardinality(evidence_refs) > 0
    )::integer as approved_unclaimed,
    count(*) filter (where status = 'claimed')::integer as claimed,
    count(*) filter (where status = 'pr_opened')::integer as pr_opened
  from public.doc_gaps;
$$;

revoke all on function
  public.support_review_gap(uuid, uuid, text, text, text[], text, text),
  public.docs_claim_gap(),
  public.docs_finish_gap(uuid, uuid, text, text),
  public.docs_gap_queue_summary()
  from public, anon, authenticated;

grant execute on function
  public.support_review_gap(uuid, uuid, text, text, text[], text, text),
  public.docs_claim_gap(),
  public.docs_finish_gap(uuid, uuid, text, text),
  public.docs_gap_queue_summary()
  to service_role;
