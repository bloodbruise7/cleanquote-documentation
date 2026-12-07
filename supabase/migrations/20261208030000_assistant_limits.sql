-- Per-user, per-business and daily global limits for assistant and semantic AI spend.
create table public.docs_assistant_quota (
  scope text not null check (scope in ('user', 'tenant')),
  subject text not null,
  window_start timestamptz not null,
  used integer not null check (used >= 0),
  primary key (scope, subject)
);

alter table public.docs_assistant_quota enable row level security;
revoke all on public.docs_assistant_quota from public, anon, authenticated;
grant select, insert, update, delete on public.docs_assistant_quota to service_role;

-- Enforce 30 assistant messages per user per UTC hour and 150 per business per UTC day.
create or replace function public.docs_take_assistant_quota(
  tenant text,
  actor text
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  user_hourly_limit constant integer := 30;
  tenant_daily_limit constant integer := 150;
  user_window constant timestamptz := date_trunc('hour', now(), 'UTC');
  tenant_window constant timestamptz := date_trunc('day', now(), 'UTC');
  user_used integer;
  tenant_used integer;
begin
  if tenant is null or btrim(tenant) = '' or actor is null or btrim(actor) = '' then
    raise exception 'Invalid assistant quota subject';
  end if;

  -- Lock in a deterministic order (tenant, then user) so concurrent members never deadlock.
  insert into public.docs_assistant_quota (scope, subject, window_start, used)
  values
    ('tenant', tenant, tenant_window, 0),
    ('user', actor, user_window, 0)
  on conflict (scope, subject) do nothing;

  select case when q.window_start = tenant_window then q.used else 0 end
    into tenant_used
    from public.docs_assistant_quota as q
   where q.scope = 'tenant' and q.subject = tenant
   for update;

  select case when q.window_start = user_window then q.used else 0 end
    into user_used
    from public.docs_assistant_quota as q
   where q.scope = 'user' and q.subject = actor
   for update;

  if tenant_used >= tenant_daily_limit then
    return 'tenant_limit';
  end if;

  if user_used >= user_hourly_limit then
    return 'user_limit';
  end if;

  update public.docs_assistant_quota
     set window_start = tenant_window,
         used = tenant_used + 1
   where scope = 'tenant' and subject = tenant;

  update public.docs_assistant_quota
     set window_start = user_window,
         used = user_used + 1
   where scope = 'user' and subject = actor;

  return 'ok';
end;
$$;

revoke all on function public.docs_take_assistant_quota(text, text) from public, anon, authenticated;
grant execute on function public.docs_take_assistant_quota(text, text) to service_role;

-- Add per-purpose UTC daily ceilings alongside existing per-minute global budgets.
alter table public.docs_ai_budget
  add column day_start timestamptz not null default date_trunc('day', now(), 'UTC'),
  add column day_used integer not null default 0 check (day_used >= 0);

create or replace function public.docs_take_budget(purpose_name text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  semantic_minute_limit constant integer := 90;
  assistant_minute_limit constant integer := 45;
  semantic_daily_limit constant integer := 5000;
  assistant_daily_limit constant integer := 1500;
  minute_window constant timestamptz := date_trunc('minute', now(), 'UTC');
  day_window constant timestamptz := date_trunc('day', now(), 'UTC');
  minute_ceiling integer := case purpose_name
    when 'semantic' then semantic_minute_limit
    when 'assistant' then assistant_minute_limit
    else 0
  end;
  daily_ceiling integer := case purpose_name
    when 'semantic' then semantic_daily_limit
    when 'assistant' then assistant_daily_limit
    else 0
  end;
begin
  if minute_ceiling = 0 or daily_ceiling = 0 then
    return false;
  end if;

  insert into public.docs_ai_budget as b (
    purpose, window_start, used, day_start, day_used
  )
  values (purpose_name, minute_window, 1, day_window, 1)
  on conflict (purpose) do update
    set window_start = minute_window,
        used = case when b.window_start = minute_window then b.used + 1 else 1 end,
        day_start = day_window,
        day_used = case when b.day_start = day_window then b.day_used + 1 else 1 end
    where (b.window_start <> minute_window or b.used < minute_ceiling)
      and (b.day_start <> day_window or b.day_used < daily_ceiling);

  return found;
end;
$$;

revoke all on function public.docs_take_budget(text) from public, anon, authenticated;
grant execute on function public.docs_take_budget(text) to service_role;
