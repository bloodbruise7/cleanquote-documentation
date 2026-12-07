-- A redeemed challenge survives logout until every assertion for that browser challenge has expired.
create table public.docs_sso_redemptions (
  nonce_hash text primary key check(nonce_hash ~ '^[a-f0-9]{64}$'),
  jti uuid not null unique,
  retain_until timestamptz not null default(now()+interval '15 minutes')
);
create index docs_sso_redemptions_expiry on public.docs_sso_redemptions(retain_until);
alter table public.docs_sso_redemptions enable row level security;
revoke all on public.docs_sso_redemptions from public,anon,authenticated;
grant select,insert,delete on public.docs_sso_redemptions to service_role;

create function public.docs_redeem_sso(p_nonce text,p_jti uuid,p_assertion_expires timestamptz,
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
    values(p_token,p_nonce,p_user,p_business,p_email,now()+interval '15 minutes');
  perform public.support_bootstrap(p_user,p_email);
  return true;
end $$;
revoke all on function public.docs_redeem_sso(text,uuid,timestamptz,text,uuid,text,text) from public,anon,authenticated;
grant execute on function public.docs_redeem_sso(text,uuid,timestamptz,text,uuid,text,text) to service_role;
