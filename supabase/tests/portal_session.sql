-- Sliding portal sessions. Synthetic rows only; everything rolls back.
begin;
set local role service_role;
do $$
declare
  customer uuid:=gen_random_uuid(); agent uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid();
  t_slide text:=encode(sha256(convert_to('fixture:slide','UTF8')),'hex');
  t_cap text:=encode(sha256(convert_to('fixture:cap','UTF8')),'hex');
  t_over text:=encode(sha256(convert_to('fixture:over-cap','UTF8')),'hex');
  t_out text:=encode(sha256(convert_to('fixture:signed-out','UTF8')),'hex');
  t_epoch text:=encode(sha256(convert_to('fixture:signed-out-epoch','UTF8')),'hex');
  t_throttle text:=encode(sha256(convert_to('fixture:throttle','UTF8')),'hex');
  t_staff text:=encode(sha256(convert_to('fixture:staff-only','UTF8')),'hex');
  t_absent text:=encode(sha256(convert_to('fixture:absent','UTF8')),'hex');
  fn text; blank text;
  r record; place tid; old_count bigint; n bigint;
begin
  -- The policy lib/auth.ts mirrors.
  if public.portal_session_idle()<>interval '60 minutes' or public.portal_session_max()<>interval '8 hours' then
    raise exception 'unexpected session policy'; end if;

  -- (e) Only service_role may execute the session functions.
  foreach fn in array array['public.portal_session_resume(text)','public.portal_session_idle()','public.portal_session_max()',
    'public.docs_redeem_sso(text,uuid,timestamptz,text,uuid,text,text)'] loop
    if has_function_privilege('anon',fn,'execute') or has_function_privilege('authenticated',fn,'execute')
       or not has_function_privilege('service_role',fn,'execute') then raise exception 'wrong EXECUTE grant on %',fn; end if;
    if (select p.proacl is null or exists(select from aclexplode(p.proacl) a where a.grantee=0)
        from pg_proc p where p.oid=fn::regprocedure) then raise exception 'PUBLIC can execute %',fn; end if;
  end loop;

  -- Bounded purge: at most 100 rows a day past expiry per call; recent rows stay.
  insert into public.portal_sessions(token_hash,nonce_hash,user_id,tenant_id,email,created_at,expires_at)
  select encode(sha256(convert_to('fixture:purge:'||i,'UTF8')),'hex'),encode(sha256(convert_to('fixture:purge-nonce:'||i,'UTF8')),'hex'),
    customer,'tenant_example-1','purged@example.invalid',timestamptz '2000-01-01'-interval '1 hour',timestamptz '2000-01-01'
  from generate_series(1,105) i;
  insert into public.portal_sessions(token_hash,nonce_hash,user_id,tenant_id,email,created_at,expires_at)
  values(encode(sha256(convert_to('fixture:recent','UTF8')),'hex'),encode(sha256(convert_to('fixture:recent-nonce','UTF8')),'hex'),
    customer,'tenant_example-1','recent@example.invalid',now()-interval '3 hours',now()-interval '2 hours');
  select count(*) into old_count from public.portal_sessions where expires_at<now()-interval '1 day';
  if exists(select from public.portal_session_resume(t_absent)) then raise exception 'unknown token resumed'; end if;
  select count(*) into n from public.portal_sessions where expires_at<now()-interval '1 day';
  if n<>old_count-least(old_count,100) then raise exception 'purge removed % of % old rows',old_count-n,old_count; end if;
  perform public.portal_session_resume(t_absent);
  if exists(select from public.portal_sessions where email='purged@example.invalid') then raise exception 'old rows not purged'; end if;
  if not exists(select from public.portal_sessions where email='recent@example.invalid') then raise exception 'purged a recently expired row'; end if;
  if exists(select from public.portal_session_resume(null)) or exists(select from public.portal_session_resume('not-a-hash')) then
    raise exception 'malformed token resumed'; end if;

  insert into public.portal_sessions(token_hash,nonce_hash,user_id,tenant_id,email,created_at,expires_at) values
    (t_slide,md5('n1')||md5('n1'),customer,'tenant_example-1','customer@example.invalid',now()-interval '30 minutes',now()+interval '10 minutes'),
    (t_cap,md5('n2')||md5('n2'),customer,'tenant_example-1','customer@example.invalid',now()-interval '7 hours 30 minutes',now()+interval '10 minutes'),
    (t_over,md5('n3')||md5('n3'),customer,'tenant_example-1','customer@example.invalid',now()-interval '8 hours 1 minute',now()+interval '10 minutes'),
    (t_out,md5('n4')||md5('n4'),customer,'tenant_example-1','customer@example.invalid',now()-interval '20 minutes',now()),
    (t_epoch,md5('n5')||md5('n5'),customer,'tenant_example-1','customer@example.invalid',now()-interval '20 minutes',timestamptz '1970-01-01'),
    (t_throttle,md5('n6')||md5('n6'),customer,'tenant_example-1','customer@example.invalid',now()-interval '10 minutes',now()+interval '57 minutes');

  -- (a) The slide extends a live session to now() + idle and returns its identity.
  select * into r from public.portal_session_resume(t_slide);
  if r.user_id is distinct from customer or r.tenant_id is distinct from 'tenant_example-1' or r.email is distinct from 'customer@example.invalid' then
    raise exception 'live session not resumed'; end if;
  if (select expires_at from public.portal_sessions where token_hash=t_slide)<>now()+interval '60 minutes' then
    raise exception 'session did not slide'; end if;

  -- (b) It never moves past created_at + cap, and a session past the cap is over
  -- even when its stored expiry is later.
  if not exists(select from public.portal_session_resume(t_cap)) then raise exception 'capped session not resumed'; end if;
  if (select expires_at<>created_at+interval '8 hours' from public.portal_sessions where token_hash=t_cap) then
    raise exception 'slide ignored the absolute cap'; end if;
  if exists(select from public.portal_session_resume(t_over)) then raise exception 'session outlived the absolute cap'; end if;
  if (select expires_at<>now()+interval '10 minutes' from public.portal_sessions where token_hash=t_over) then
    raise exception 'expired session was moved'; end if;

  -- (c) A signed-out row is never revived: expires_at = now() (the SSO fixture's
  -- logout) or the fixed past instant app/auth/logout writes.
  if exists(select from public.portal_session_resume(t_out)) then raise exception 'signed-out session resumed'; end if;
  if (select expires_at<>now() from public.portal_sessions where token_hash=t_out) then raise exception 'signed-out session revived'; end if;
  if exists(select from public.portal_session_resume(t_epoch)) then raise exception 'signed-out session resumed'; end if;
  if exists(select from public.portal_sessions where token_hash=t_epoch and expires_at>now()) then raise exception 'signed-out session revived'; end if;

  -- (d) No UPDATE inside the 5-minute throttle; the session still resumes.
  select ctid into place from public.portal_sessions where token_hash=t_throttle;
  if not exists(select from public.portal_session_resume(t_throttle)) then raise exception 'throttled session not resumed'; end if;
  if (select ctid<>place or expires_at<>now()+interval '57 minutes' from public.portal_sessions where token_hash=t_throttle) then
    raise exception 'updated inside the throttle'; end if;
  select ctid into place from public.portal_sessions where token_hash=t_slide;
  perform public.portal_session_resume(t_slide);
  if (select ctid<>place from public.portal_sessions where token_hash=t_slide) then raise exception 'repeat request wrote again'; end if;

  -- Staff-only sessions (no tenant) exist only for the support directory's members.
  begin
    insert into public.portal_sessions(token_hash,nonce_hash,user_id,tenant_id,email,expires_at)
    values(t_staff,md5('n7')||md5('n7'),stranger,null,'platform@example.invalid',now()+interval '60 minutes');
    raise exception 'staff-only session for a non-member';
  exception when insufficient_privilege then null; end;
  insert into public.support_staff(user_id,email,role) values(agent,'agent@example.invalid','agent');
  begin
    insert into public.portal_sessions(token_hash,nonce_hash,user_id,tenant_id,email,expires_at)
    values(t_staff,md5('n7')||md5('n7'),agent,null,'other@example.invalid',now()+interval '60 minutes');
    raise exception 'staff-only session under another email';
  exception when insufficient_privilege then null; end;
  begin
    update public.portal_sessions set tenant_id=null where token_hash=t_slide;
    raise exception 'customer session turned staff-only';
  exception when insufficient_privilege then null; end;
  -- A blank business is no way around the guard: only null means staff-only,
  -- and the tenant key check refuses '' and whitespace outright.
  foreach blank in array array['',' '] loop
    begin
      insert into public.portal_sessions(token_hash,nonce_hash,user_id,tenant_id,email,expires_at)
      values(t_absent,md5('n8')||md5('n8'),stranger,blank,'platform@example.invalid',now()+interval '60 minutes');
      raise exception 'blank tenant % accepted on insert',quote_literal(blank);
    exception when check_violation then null; end;
    begin
      update public.portal_sessions set tenant_id=blank where token_hash=t_slide;
      raise exception 'blank tenant % accepted on update',quote_literal(blank);
    exception when check_violation then null; end;
  end loop;
  insert into public.portal_sessions(token_hash,nonce_hash,user_id,tenant_id,email,expires_at)
  values(t_staff,md5('n7')||md5('n7'),agent,null,'Agent@Example.invalid',now()+interval '20 minutes');
  select * into r from public.portal_session_resume(t_staff);
  if r.user_id is distinct from agent or r.tenant_id is not null then raise exception 'staff-only session not resumed'; end if;
end $$;
rollback;
