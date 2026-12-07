-- Run with psql ON_ERROR_STOP=1 in an isolated migrated test database.
begin;
set local role service_role;
do $$
declare
 customer uuid=gen_random_uuid(); other_user uuid=gen_random_uuid(); owner_id uuid=gen_random_uuid(); agent uuid=gen_random_uuid();
 tenant text=gen_random_uuid()::text; other_tenant text=gen_random_uuid()::text;
 conversation uuid=gen_random_uuid(); request_id uuid=gen_random_uuid(); ticket uuid; reply uuid=gen_random_uuid();
 item uuid; snapshot jsonb='[{"role":"user","content":"synthetic question"}]'; search jsonb='[{"query":"synthetic query"}]';
begin
 if has_function_privilege('authenticated','public.support_claim()','execute') or has_table_privilege('anon','public.support_tickets','select') then
  raise exception 'public access was granted'; end if;
 perform support_bootstrap(owner_id,'brandon@thecleanquote.com');
 insert into docs_conversations(id,user_id,tenant_id,messages,search_history) values(conversation,customer,tenant,snapshot,search);
 begin
 perform support_create(tenant,customer::text,'customer@example.test','Demo','Demo',conversation,request_id);
 raise exception 'accepted ineligible conversation';
 exception when raise_exception then if sqlerrm <> 'ask_first' then raise; end if; end;
 update docs_conversations set escalation_allowed=true where id=conversation;
 begin
 perform support_create(other_tenant,customer::text,'customer@example.test','Demo','Demo',conversation,request_id);
 raise exception 'accepted cross tenant conversation';
 exception when raise_exception then if sqlerrm <> 'ask_first' then raise; end if; end;
 begin
 perform support_create(tenant,other_user::text,'other@example.test','Demo','Demo',conversation,request_id);
 raise exception 'accepted cross user conversation';
 exception when raise_exception then if sqlerrm <> 'ask_first' then raise; end if; end;
 ticket=support_create(tenant,customer::text,'customer@example.test','Demo','Hello',conversation,request_id);
 if support_create(tenant,customer::text,'customer@example.test','Other','Hello',conversation,gen_random_uuid())<>ticket then raise exception 'duplicate created'; end if;
 if not exists(select from support_tickets where id=ticket and transcript=snapshot and search_history=search) then raise exception 'lost snapshot'; end if;
 for n in 1..4 loop
  item=gen_random_uuid();
  insert into docs_conversations(id,user_id,tenant_id,messages,search_history,escalation_allowed) values(item,other_user,tenant,snapshot,search,true);
  perform support_create(tenant,other_user::text,'other@example.test','Demo','Hello',item,gen_random_uuid());
 end loop;
 item=gen_random_uuid();
 insert into docs_conversations(id,user_id,tenant_id,messages,search_history,escalation_allowed) values(item,customer,tenant,snapshot,search,true);
 begin
 perform support_create(tenant,customer::text,'customer@example.test','Demo','Hello',item,gen_random_uuid());
 raise exception 'sixth active ticket created';
 exception when raise_exception then if sqlerrm <> 'active_limit' then raise; end if; end;
 begin
 perform support_update(ticket,tenant,other_user,false,'reply','Forbidden',reply);
 raise exception 'cross user reply';
 exception when raise_exception then if sqlerrm <> 'missing' then raise; end if; end;
 begin
 perform support_update(ticket,tenant,other_user,true,'reply','Forbidden',reply);
 raise exception 'staff spoofing';
 exception when raise_exception then if sqlerrm <> 'forbidden' then raise; end if; end;
 perform support_bootstrap(owner_id,'brandon@thecleanquote.com');
 perform support_configure(owner_id,'member',agent,'agent@example.test','agent',null);
 begin
 perform support_configure(agent,'remove',owner_id,null,null,null);
 raise exception 'agent edited membership';
 exception when raise_exception then if sqlerrm <> 'forbidden' then raise; end if; end;
 perform support_configure(owner_id,'notify',agent,null,null,false);
 perform support_update(ticket,tenant,owner_id,true,'assign',agent::text,gen_random_uuid());
 perform support_update(ticket,tenant,agent,true,'reply','Staff response',reply);
 perform support_update(ticket,tenant,agent,true,'reply','Staff response',reply);
 -- In support_v2, the duplicate-conversation support_create call above appends its body
 -- as a customer reply (instead of silently discarding it), so 3 replies exist: initial
 -- message + appended follow-up + staff response (idempotent repeat ignored). Notifications
 -- stay at 2 (one coalesced staff row + one coalesced customer row).
 if (select count(*) from support_replies where ticket_id=ticket)<>3 or (select count(*) from support_notifications where ticket_id=ticket)<>2 then raise exception 'duplicate receipt'; end if;
 if not exists(select from support_notifications where ticket_id=ticket and recipient='customer@example.test') then raise exception 'customer notification missing'; end if;
 perform support_update(ticket,tenant,customer,false,'reply','Customer response',gen_random_uuid());
 perform support_update(ticket,tenant,agent,true,'status','resolved',gen_random_uuid(),true,'Synthetic final resolution');
 perform support_update(ticket,tenant,agent,true,'flag','',gen_random_uuid());
 perform support_update(ticket,tenant,agent,true,'flag','',gen_random_uuid());
 if (select count(*) from doc_gaps where ticket_id=ticket)<>2 then raise exception 'wrong documentation gap count'; end if;
 if not exists(select from support_replies where ticket_id=ticket and body='Synthetic final resolution') then raise exception 'lost final resolution'; end if;
 perform support_review_gap(owner_id,(select id from doc_gaps where ticket_id=ticket and reason='resolved_ticket'),'approve','How does the demo work?',array[repeat('a',40)||':src/demo.ts']);
 if exists(select from support_notifications where recipient='agent@example.test') then raise exception 'emailed an unsubscribed agent'; end if;
 perform support_create(tenant,customer::text,'customer@example.test','Demo','Hello',item,gen_random_uuid());
 begin
 perform support_update(ticket,tenant,agent,true,'status','open',gen_random_uuid());
 raise exception 'reopen exceeded cap';
 exception when raise_exception then if sqlerrm <> 'active_limit' then raise; end if; end;
 -- In support_v2, each of the 6 created tickets also enqueues a customer receipt email
 -- (12 total pending notifications > support_claim's batch limit of 10), so drain up to
 -- two batches before verifying a subsequent claim returns 0.
 if (select count(*) from support_claim())=0 then raise exception 'outbox empty'; end if;
 perform support_claim();
 if (select count(*) from support_claim())<>0 then raise exception 'claimed a second time'; end if;
 update support_notifications set next_attempt=now()-interval '1 minute' where state='sending' and ticket_id=ticket;
 perform support_claim();
 if not exists(select from support_notifications where ticket_id=ticket and state='unknown') then raise exception 'lost ambiguous receipt'; end if;
end; $$;
rollback;
