begin;
set local role service_role;
do $$
declare nonce text:=repeat('a',64); j uuid:=gen_random_uuid(); u uuid:=gen_random_uuid();
begin
  if not public.docs_redeem_sso(nonce,j,now()+interval '50 seconds',repeat('b',64),u,'tenant_example-1','fixture@example.org') then raise exception 'redemption failed'; end if;
  if not exists(select from public.portal_sessions where user_id=u and expires_at=now()+public.portal_session_idle()) then raise exception 'missing portal session'; end if;
  update public.portal_sessions set expires_at=now() where user_id=u;
  if public.docs_redeem_sso(nonce,gen_random_uuid(),now()+interval '50 seconds',repeat('c',64),u,'tenant_example-1','fixture@example.org')
    or public.docs_redeem_sso(repeat('d',64),j,now()+interval '50 seconds',repeat('e',64),u,'tenant_example-1','fixture@example.org') then raise exception 'replay after logout'; end if;
  if public.docs_redeem_sso(repeat('f',64),gen_random_uuid(),now()-interval '1 second',repeat('c',64),u,'tenant_example-1','fixture@example.org') then raise exception 'expired assertion accepted'; end if;
  if has_function_privilege('authenticated','public.docs_redeem_sso(text,uuid,timestamptz,text,uuid,text,text)','execute') then raise exception 'privileged redemption exposed'; end if;
end $$;
rollback;
