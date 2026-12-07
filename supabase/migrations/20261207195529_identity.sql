-- Apply to the isolated documentation project only.
create table public.portal_sessions (
  token_hash text primary key check (token_hash ~ '^[a-f0-9]{64}$'),
  nonce_hash text not null unique check (nonce_hash ~ '^[a-f0-9]{64}$'),
  user_id uuid not null,
  tenant_id uuid not null,
  email text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
alter table public.portal_sessions enable row level security;
revoke all on public.portal_sessions from public, anon, authenticated;
grant select, insert, update, delete on public.portal_sessions to service_role;
create index portal_sessions_expiry on public.portal_sessions(expires_at);
