-- Staff settings: safe owner-binding removal rules, recent sign-in directory
-- lookup for staff enrollment, and owner-only delivery reconciliation.

create index if not exists portal_sessions_recent
  on public.portal_sessions (created_at desc);

create or replace function public.support_configure(
  p_actor uuid,
  p_action text,
  p_user uuid,
  p_email text,
  p_role text,
  p_notify boolean
) returns void
language plpgsql
security invoker
set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('support-settings', 0));
  if not exists (
    select from public.support_staff
    where user_id = p_actor and role = 'owner'
  ) then
    raise exception 'forbidden';
  end if;

  if p_action = 'notify' then
    update public.support_staff
    set receive_ticket_emails = coalesce(p_notify, false)
    where user_id = p_user;

  elsif p_action = 'remove' then
    if p_user = p_actor then
      raise exception 'own_role';
    end if;
    if exists (
      select from public.support_owner_binding
      where user_id = p_user
    ) then
      raise exception 'forbidden';
    end if;
    if exists (
      select from public.support_staff
      where user_id = p_user and role = 'owner'
    ) and (
      select count(*) from public.support_staff where role = 'owner'
    ) <= 1 then
      raise exception 'own_role';
    end if;
    delete from public.support_staff where user_id = p_user;

  elsif p_action = 'member' then
    if p_user = p_actor then
      raise exception 'own_role';
    end if;
    if p_role is null or p_role not in ('owner', 'agent') then
      raise exception 'invalid';
    end if;
    if p_email is null or trim(p_email) = '' then
      raise exception 'invalid';
    end if;
    if p_role <> 'owner' and exists (
      select from public.support_owner_binding
      where user_id = p_user
    ) then
      raise exception 'forbidden';
    end if;
    insert into public.support_staff (user_id, email, role)
    values (p_user, lower(trim(p_email)), p_role)
    on conflict (user_id) do update
      set email = excluded.email,
          role = excluded.role;

  else
    raise exception 'forbidden';
  end if;
end; $$;

create or replace function public.support_recent_signins(
  p_actor uuid,
  p_search text default null
) returns table (
  user_id uuid,
  email text,
  last_seen timestamptz
)
language plpgsql
security invoker
set search_path = '' as $$
declare
  v_query text := nullif(lower(trim(coalesce(p_search, ''))), '');
begin
  if not exists (
    select from public.support_staff
    where support_staff.user_id = p_actor and support_staff.role = 'owner'
  ) then
    raise exception 'forbidden';
  end if;

  return query
  select s.user_id,
         lower(s.email) as email,
         max(s.created_at) as last_seen
  from public.portal_sessions s
  where s.created_at >= now() - interval '30 days'
    and not exists (
      select from public.support_staff st
      where st.user_id = s.user_id
    )
    and (v_query is null or strpos(lower(s.email), v_query) > 0)
  group by s.user_id, lower(s.email)
  order by max(s.created_at) desc, lower(s.email) asc, s.user_id asc
  limit 50;
end; $$;

create or replace function public.support_review_delivery(
  p_actor uuid,
  p_id uuid,
  p_action text
) returns void
language plpgsql
security invoker
set search_path = '' as $$
declare
  v_row public.support_notifications;
  v_existing_pending uuid;
begin
  if not exists (
    select from public.support_staff
    where user_id = p_actor and role = 'owner'
  ) then
    raise exception 'forbidden';
  end if;

  if p_action is null or p_action not in ('retry', 'dismiss') then
    raise exception 'invalid';
  end if;

  select * into v_row
  from public.support_notifications
  where id = p_id
  for update;
  if not found then
    raise exception 'missing';
  end if;

  if v_row.state not in ('failed', 'unknown') then
    return;
  end if;

  if p_action = 'retry' then
    select id into v_existing_pending
    from public.support_notifications
    where ticket_id = v_row.ticket_id
      and recipient = v_row.recipient
      and audience = v_row.audience
      and state = 'pending'
      and id <> v_row.id
    for update;

    if found then
      update public.support_notifications
      set coalesced_count = coalesced_count + v_row.coalesced_count,
          next_attempt = least(next_attempt, now())
      where id = v_existing_pending;

      update public.support_notifications
      set state = 'cancelled',
          claim = null,
          last_error = 'reconciled into pending delivery by owner'
      where id = p_id;
    else
      update public.support_notifications
      set state = 'pending',
          claim = null,
          attempts = 0,
          next_attempt = now(),
          last_error = null
      where id = p_id;
    end if;
  else
    update public.support_notifications
    set state = 'cancelled',
        claim = null,
        last_error = 'reconciled by owner'
    where id = p_id;
  end if;
end; $$;

revoke all on function
  public.support_configure(uuid, text, uuid, text, text, boolean),
  public.support_recent_signins(uuid, text),
  public.support_review_delivery(uuid, uuid, text)
  from public, anon, authenticated;

grant execute on function
  public.support_configure(uuid, text, uuid, text, text, boolean),
  public.support_recent_signins(uuid, text),
  public.support_review_delivery(uuid, uuid, text)
  to service_role;
