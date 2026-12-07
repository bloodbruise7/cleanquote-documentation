begin;
set local role service_role;

do $$
declare
  i integer;
  member_idx integer;
  result text;
  tenant_a text := 'tenant_fixture_alpha';
  user_1 text := '11111111-1111-4111-8111-111111111111';
  user_6 text := '66666666-6666-4666-8666-666666666666';
  actor_id text;
begin
  -- 1. Calls up to the per-user hourly limit (30) succeed; the 31st returns 'user_limit' without charging the tenant.
  for i in 1..30 loop
    result := public.docs_take_assistant_quota(tenant_a, user_1);
    if result <> 'ok' then
      raise exception 'expected ok for user_1 call %, got %', i, result;
    end if;
  end loop;

  if public.docs_take_assistant_quota(tenant_a, user_1) <> 'user_limit' then
    raise exception 'expected user_limit on 31st hourly call';
  end if;

  if (select used from public.docs_assistant_quota where scope = 'tenant' and subject = tenant_a) <> 30 then
    raise exception 'rejected user_limit call unexpectedly charged tenant quota';
  end if;

  -- 2. Other users in the same tenant continue until the tenant daily limit (150) is reached.
  for member_idx in 2..5 loop
    actor_id := format('%s%s%s%s%s%s%s%s-%s%s%s%s-4%s%s%s-8%s%s%s-%s%s%s%s%s%s%s%s%s%s%s%s',
      member_idx, member_idx, member_idx, member_idx, member_idx, member_idx, member_idx, member_idx,
      member_idx, member_idx, member_idx, member_idx,
      member_idx, member_idx, member_idx,
      member_idx, member_idx, member_idx,
      member_idx, member_idx, member_idx, member_idx, member_idx, member_idx, member_idx, member_idx, member_idx, member_idx, member_idx, member_idx);
    for i in 1..30 loop
      result := public.docs_take_assistant_quota(tenant_a, actor_id);
      if result <> 'ok' then
        raise exception 'expected ok for member % call %, got %', member_idx, i, result;
      end if;
    end loop;
  end loop;

  -- A fresh member in the same tenant now hits tenant_limit without charging their user bucket.
  if public.docs_take_assistant_quota(tenant_a, user_6) <> 'tenant_limit' then
    raise exception 'expected tenant_limit on 151st daily call for tenant';
  end if;

  if (select used from public.docs_assistant_quota where scope = 'user' and subject = user_6) <> 0 then
    raise exception 'rejected tenant_limit call unexpectedly charged user quota';
  end if;

  -- 3. Rolling the user and tenant windows over resets the counts.
  update public.docs_assistant_quota
     set window_start = window_start - interval '1 hour'
   where scope = 'user' and subject = user_1;

  -- Still blocked by tenant_limit until the tenant daily window rolls over.
  if public.docs_take_assistant_quota(tenant_a, user_1) <> 'tenant_limit' then
    raise exception 'expected tenant_limit before tenant window rollover';
  end if;

  update public.docs_assistant_quota
     set window_start = window_start - interval '1 day'
   where scope = 'tenant' and subject = tenant_a;

  if public.docs_take_assistant_quota(tenant_a, user_1) <> 'ok' then
    raise exception 'expected ok after user and tenant window rollover';
  end if;

  if (select used from public.docs_assistant_quota where scope = 'user' and subject = user_1) <> 1
     or (select used from public.docs_assistant_quota where scope = 'tenant' and subject = tenant_a) <> 1 then
    raise exception 'quota counters did not reset to 1 after rollover';
  end if;

  -- 4. Global minute and daily ceilings for 'assistant' (45/min, 1500/day) and 'semantic' (90/min, 5000/day).
  delete from public.docs_ai_budget;

  if public.docs_take_budget('unknown') then
    raise exception 'unknown budget purpose was accepted';
  end if;

  -- Assistant minute ceiling (45/min)
  for i in 1..45 loop
    if not public.docs_take_budget('assistant') then
      raise exception 'assistant minute budget failed at %', i;
    end if;
  end loop;
  if public.docs_take_budget('assistant') then
    raise exception 'assistant minute budget exceeded 45';
  end if;

  -- Simulate rolling into a new minute near the daily assistant ceiling (1500/day)
  update public.docs_ai_budget
     set window_start = window_start - interval '1 minute',
         used = 45,
         day_used = 1499
   where purpose = 'assistant';

  if not public.docs_take_budget('assistant') then
    raise exception 'expected 1500th daily assistant call to succeed';
  end if;
  if public.docs_take_budget('assistant') then
    raise exception 'assistant daily ceiling (1500) was exceeded';
  end if;

  -- Even a new minute cannot bypass the daily ceiling, until the day rolls over.
  update public.docs_ai_budget
     set window_start = window_start - interval '1 minute'
   where purpose = 'assistant';
  if public.docs_take_budget('assistant') then
    raise exception 'assistant daily ceiling bypassed on minute rollover';
  end if;

  update public.docs_ai_budget
     set day_start = day_start - interval '1 day'
   where purpose = 'assistant';
  if not public.docs_take_budget('assistant') then
    raise exception 'assistant daily ceiling did not reset on day rollover';
  end if;

  -- Semantic minute ceiling (90/min) and daily ceiling (5000/day)
  for i in 1..90 loop
    if not public.docs_take_budget('semantic') then
      raise exception 'semantic minute budget failed at %', i;
    end if;
  end loop;
  if public.docs_take_budget('semantic') then
    raise exception 'semantic minute budget exceeded 90';
  end if;

  update public.docs_ai_budget
     set window_start = window_start - interval '1 minute',
         used = 90,
         day_used = 4999
   where purpose = 'semantic';

  if not public.docs_take_budget('semantic') then
    raise exception 'expected 5000th daily semantic call to succeed';
  end if;
  if public.docs_take_budget('semantic') then
    raise exception 'semantic daily ceiling (5000) was exceeded';
  end if;

  update public.docs_ai_budget
     set day_start = day_start - interval '1 day'
   where purpose = 'semantic';
  if not public.docs_take_budget('semantic') then
    raise exception 'semantic daily ceiling did not reset on day rollover';
  end if;

  -- 5. Least privilege: anon and authenticated cannot execute the functions or access the table.
  if has_function_privilege('anon', 'public.docs_take_assistant_quota(text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.docs_take_assistant_quota(text,text)', 'execute')
     or has_function_privilege('anon', 'public.docs_take_budget(text)', 'execute')
     or has_function_privilege('authenticated', 'public.docs_take_budget(text)', 'execute')
     or has_table_privilege('anon', 'public.docs_assistant_quota', 'select')
     or has_table_privilege('authenticated', 'public.docs_assistant_quota', 'select') then
    raise exception 'assistant limit function or table exposed to anon/authenticated';
  end if;
end $$;

rollback;
