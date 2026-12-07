-- Isolated database regression for 20261208090200_review_tickets.sql. All rows roll back.
--
-- Lock order: tenant advisory lock, then the ticket row, then the reply-rate lock.
-- support_create holds the tenant lock while it locks the ticket row for a
-- duplicate-conversation append. A reopen (customer 'reopen', or staff 'status' to
-- open/waiting) that locked the row first and the tenant second deadlocked against it,
-- and Postgres aborted one of the two requests.
--
-- One session cannot block itself, so this fixture checks the observable part of the
-- order: a reopen-capable call already holds the ticket's tenant lock even when it
-- returns before the reopen branch (the ticket is not resolved). Before the fix that
-- lock was only taken inside the branch, after the row lock. The two-session
-- deadlock itself was reproduced against the Supabase Postgres 17 image.
begin;
set local role service_role;
do $$
declare
  customer uuid := gen_random_uuid();
  other_user uuid := gen_random_uuid();
  agent uuid := gen_random_uuid();
  tenant_a text := 'biz_' || replace(gen_random_uuid()::text, '-', '');
  tenant_b text := 'biz_' || replace(gen_random_uuid()::text, '-', '');
  tenant_c text := 'biz_' || replace(gen_random_uuid()::text, '-', '');
  ticket_a uuid := gen_random_uuid();
  ticket_b uuid := gen_random_uuid();
  ticket_c uuid := gen_random_uuid();
  holds boolean;
begin
  insert into public.support_staff(user_id, email, role)
    values (agent, 'review-agent@example.invalid', 'agent');
  -- Insert the tickets directly: support_create would take each tenant lock itself.
  insert into public.support_tickets(id, tenant_id, user_id, customer_email, subject, conversation_id)
  values
    (ticket_a, tenant_a, customer::text, 'review-a@example.invalid', 'Lock order A', gen_random_uuid()),
    (ticket_b, tenant_b, customer::text, 'review-b@example.invalid', 'Lock order B', gen_random_uuid()),
    (ticket_c, tenant_c, customer::text, 'review-c@example.invalid', 'Lock order C', gen_random_uuid());

  -- 1. Customer reopen of an open ticket is a no-op, but the tenant lock comes first.
  perform public.support_update(ticket_a, tenant_a, customer, false, 'reopen', '', gen_random_uuid());
  select exists (
    select from pg_catalog.pg_locks l
    where l.locktype = 'advisory' and l.pid = pg_catalog.pg_backend_pid() and l.granted
      and l.objsubid = 1
      and l.classid::bigint = (pg_catalog.hashtextextended('support-tenant:' || tenant_a, 0) >> 32) & 4294967295
      and l.objid::bigint = pg_catalog.hashtextextended('support-tenant:' || tenant_a, 0) & 4294967295
  ) into holds;
  if not holds then
    raise exception 'customer reopen locks the ticket row before the tenant lock';
  end if;

  -- 2. Staff status to waiting/open may reopen a resolved ticket: tenant lock first.
  perform public.support_update(ticket_b, tenant_b, agent, true, 'status', 'waiting', gen_random_uuid());
  select exists (
    select from pg_catalog.pg_locks l
    where l.locktype = 'advisory' and l.pid = pg_catalog.pg_backend_pid() and l.granted
      and l.objsubid = 1
      and l.classid::bigint = (pg_catalog.hashtextextended('support-tenant:' || tenant_b, 0) >> 32) & 4294967295
      and l.objid::bigint = pg_catalog.hashtextextended('support-tenant:' || tenant_b, 0) & 4294967295
  ) into holds;
  if not holds then
    raise exception 'staff status change locks the ticket row before the tenant lock';
  end if;
  if (select status from public.support_tickets where id = ticket_b) <> 'waiting' then
    raise exception 'staff status change was not applied';
  end if;

  -- 3. Another user's reopen still reports missing and changes nothing.
  begin
    perform public.support_update(ticket_c, tenant_c, other_user, false, 'reopen', '', gen_random_uuid());
    raise exception 'foreign user reached the reopen path';
  exception when raise_exception then
    if sqlerrm <> 'missing' then raise; end if;
  end;

  -- 4. Privileges are unchanged by the replacement.
  if has_function_privilege('authenticated', 'public.support_update(uuid,text,uuid,boolean,text,text,uuid,boolean,text)', 'execute')
     or has_function_privilege('anon', 'public.support_update(uuid,text,uuid,boolean,text,text,uuid,boolean,text)', 'execute')
     or not has_function_privilege('service_role', 'public.support_update(uuid,text,uuid,boolean,text,text,uuid,boolean,text)', 'execute') then
    raise exception 'support_update privileges changed';
  end if;
end $$;
rollback;
