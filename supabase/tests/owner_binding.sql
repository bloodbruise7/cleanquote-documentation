-- Isolated database regression. All generated rows roll back.
begin;
set local role service_role;
do $$
declare
  owner_id uuid := gen_random_uuid();
  alternate uuid := gen_random_uuid();
  visitor uuid := gen_random_uuid();
  staff uuid := gen_random_uuid();
  conversation uuid := gen_random_uuid();
  ticket uuid;
begin
  insert into public.docs_conversations(id,tenant_id,user_id,escalation_allowed)
    values(conversation,'test-company',visitor::text,true);
  ticket := public.support_create('test-company',visitor::text,'fixture@example.invalid','Fixture','Fixture',conversation,gen_random_uuid());
  if not exists(select from public.support_claim() where ticket_id=ticket and recipient='brandon@thecleanquote.com') then
    raise exception 'first ticket was not routed to the default recipient';
  end if;
  if exists(select from public.support_staff) then raise exception 'notification created staff authority'; end if;
  insert into public.support_staff(user_id,email,role) values(staff,'staff@example.invalid','agent');
  perform public.support_bootstrap(alternate,'another@example.invalid');
  if exists(select from public.support_owner_binding) then raise exception 'unexpected owner'; end if;
  perform public.support_bootstrap(owner_id,'BRANDON@thecleanquote.com');
  perform public.support_bootstrap(alternate,'brandon@thecleanquote.com');
  if not exists(select from public.support_owner_binding where user_id=owner_id) or
     not exists(select from public.support_staff where user_id=owner_id and role='owner') or
     exists(select from public.support_staff where user_id=alternate) then raise exception 'owner not pinned'; end if;
  perform public.support_configure(owner_id,'notify',owner_id,null,null,false);
  if exists(select from public.support_recipient_emails where email='brandon@thecleanquote.com') then raise exception 'owner notification preference ignored'; end if;
  delete from public.support_staff where user_id=owner_id;
  perform public.support_bootstrap(alternate,'brandon@thecleanquote.com');
  perform public.support_bootstrap(owner_id,'brandon@thecleanquote.com');
  if exists(select from public.support_staff where user_id in (alternate,owner_id)) then raise exception 'removed membership restored'; end if;
end $$;
rollback;
