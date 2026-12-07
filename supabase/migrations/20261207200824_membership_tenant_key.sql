-- CleanQuote uses text business IDs; the Auth user ID remains a UUID.
alter table public.portal_sessions alter column tenant_id type text using tenant_id::text;
alter table public.portal_sessions add constraint portal_sessions_tenant_key
  check (tenant_id ~ '^[a-zA-Z0-9_-]{1,128}$');
