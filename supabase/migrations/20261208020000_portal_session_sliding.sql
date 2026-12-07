-- Apply to the isolated documentation project only.
-- Support sessions slide: 60 minutes idle, never longer than 8 hours after
-- sign-in, for customers and staff alike. This database stays authoritative.
-- The cookie lives for the cap, and every request asks portal_session_resume
-- whether its session is still live.

-- The two durations, one place each. lib/auth.ts mirrors them as
-- SESSION_IDLE_SECONDS and SESSION_MAX_SECONDS (tests/auth-session.test.mjs
-- fails if they drift). Change them with a later migration that replaces these
-- two functions, together with lib/auth.ts.
create function public.portal_session_idle() returns interval
language sql immutable parallel safe set search_path='' as $$ select interval '60 minutes' $$;
create function public.portal_session_max() returns interval
language sql immutable parallel safe set search_path='' as $$ select interval '8 hours' $$;

-- A CleanQuote platform account may have no business. It can hold a staff-only
-- session (no tenant) and only while the support directory lists it under the
-- same email. Customer surfaces never accept a session without a tenant
-- (lib/auth.ts getIdentity), and /admin access still comes only from
-- support_staff, checked on every request.
alter table public.portal_sessions alter column tenant_id drop not null;
create function public.portal_session_tenant_guard() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.tenant_id is null and not exists(
    select from public.support_staff s
    where s.user_id=new.user_id and lower(s.email)=lower(new.email)) then
    raise exception 'staff_only_denied' using errcode='42501';
  end if;
  return new;
end $$;
create trigger portal_session_tenant_guard
  before insert or update of tenant_id,user_id,email on public.portal_sessions
  for each row execute function public.portal_session_tenant_guard();

-- p_token is the SHA-256 hex of the cookie value; the cookie never reaches the
-- database. Returns the session's user, tenant (null for staff-only) and email
-- while it is live. A live session moves to least(created_at + max, now() + idle),
-- but only when that moves it by at least 5 minutes, so an active session costs
-- at most one UPDATE per 5 minutes. A row at or past expires_at (including
-- sign-out) is never revived. Each call also deletes up to 100 rows, with their
-- emails, that expired more than a day ago.
create function public.portal_session_resume(p_token text)
returns table(user_id uuid,tenant_id text,email text)
language plpgsql set search_path='' as $$
declare
  idle constant interval:=public.portal_session_idle();
  cap constant interval:=public.portal_session_max();
begin
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' then return; end if;
  delete from public.portal_sessions d where d.token_hash in (
    select o.token_hash from public.portal_sessions o
    where o.expires_at<now()-interval '1 day'
    order by o.expires_at limit 100 for update skip locked);
  return query
    with slid as (
      update public.portal_sessions s set expires_at=least(s.created_at+cap,now()+idle)
      where s.token_hash=p_token and s.expires_at>now() and s.created_at+cap>now()
        and least(s.created_at+cap,now()+idle)>=s.expires_at+interval '5 minutes'
      returning s.user_id,s.tenant_id,s.email)
    select slid.user_id,slid.tenant_id,slid.email from slid;
  if found then return; end if;
  return query
    select s.user_id,s.tenant_id,s.email from public.portal_sessions s
    where s.token_hash=p_token and s.expires_at>now() and s.created_at+cap>now();
end $$;

-- SSO sessions start with the same idle window. Otherwise identical to
-- 20261207205000_sso_redemption.sql, which stays unedited. SSO still requires a
-- business: it never creates a staff-only session.
create or replace function public.docs_redeem_sso(p_nonce text,p_jti uuid,p_assertion_expires timestamptz,
  p_token text,p_user uuid,p_business text,p_email text)
returns boolean language plpgsql set search_path='' as $$
begin
  if p_assertion_expires is null or p_assertion_expires<=now() or p_assertion_expires>now()+interval '60 seconds'
     or p_business is null or p_business !~ '^[A-Za-z0-9_-]{1,128}$' or p_user is null
     or p_email is null or length(p_email)>254 then return false; end if;
  delete from public.docs_sso_redemptions where nonce_hash in (
    select nonce_hash from public.docs_sso_redemptions where retain_until<now() order by retain_until limit 100);
  insert into public.docs_sso_redemptions(nonce_hash,jti) values(p_nonce,p_jti) on conflict do nothing;
  if not found then return false; end if;
  insert into public.portal_sessions(token_hash,nonce_hash,user_id,tenant_id,email,expires_at)
    values(p_token,p_nonce,p_user,p_business,p_email,now()+public.portal_session_idle());
  perform public.support_bootstrap(p_user,p_email);
  return true;
end $$;

revoke all on function public.portal_session_idle() from public,anon,authenticated;
revoke all on function public.portal_session_max() from public,anon,authenticated;
revoke all on function public.portal_session_tenant_guard() from public,anon,authenticated;
revoke all on function public.portal_session_resume(text) from public,anon,authenticated;
revoke all on function public.docs_redeem_sso(text,uuid,timestamptz,text,uuid,text,text) from public,anon,authenticated;
grant execute on function public.portal_session_idle() to service_role;
grant execute on function public.portal_session_max() to service_role;
grant execute on function public.portal_session_resume(text) to service_role;
grant execute on function public.docs_redeem_sso(text,uuid,timestamptz,text,uuid,text,text) to service_role;
