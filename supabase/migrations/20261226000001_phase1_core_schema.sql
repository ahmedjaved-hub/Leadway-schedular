-- ============================================================================
-- Leadway Phase 1 Core Schema Migration
-- Tables: 10 in public + 1 in unexposed private schema (11 total)
-- Security: RLS enabled everywhere, (select auth.uid()) = user_id, zero token exposure
-- Concurrency: private.claim_due_post_platforms using FOR UPDATE SKIP LOCKED
-- ============================================================================

-- 1. Unexposed private schema for secrets & internal worker RPCs
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to service_role;

-- 2. Shared updated_at trigger function
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- 3. public.social_accounts
create table public.social_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  platform text not null check (platform in ('youtube', 'facebook', 'instagram', 'x', 'google_drive')),
  account_name text not null,
  platform_account_id text not null,
  username text,
  token_expiry timestamptz,
  permissions jsonb not null default '[]'::jsonb,
  capabilities jsonb not null default '{}'::jsonb,
  connection_status text not null default 'connected'
    check (connection_status in ('connected', 'expiring', 'expired', 'revoked', 'error')),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, platform, platform_account_id)
);

create index social_accounts_user_id_idx on public.social_accounts (user_id);
create index social_accounts_platform_status_idx on public.social_accounts (user_id, platform, connection_status);

create trigger social_accounts_set_updated_at
  before update on public.social_accounts
  for each row execute function public.set_updated_at();

alter table public.social_accounts enable row level security;

create policy social_accounts_select_own on public.social_accounts
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy social_accounts_insert_own on public.social_accounts
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy social_accounts_update_own on public.social_accounts
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy social_accounts_delete_own on public.social_accounts
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- 4. private.social_account_tokens (NEVER exposed to browser / Data API)
create table private.social_account_tokens (
  social_account_id uuid primary key references public.social_accounts (id) on delete cascade,
  encrypted_access_token text not null,
  encrypted_refresh_token text,
  key_version smallint not null default 1,
  updated_at timestamptz not null default now()
);

create trigger social_account_tokens_set_updated_at
  before update on private.social_account_tokens
  for each row execute function public.set_updated_at();

alter table private.social_account_tokens enable row level security;
revoke all on table private.social_account_tokens from public, anon, authenticated;
grant select, insert, update, delete on table private.social_account_tokens to service_role;

-- 5. public.media_files
create table public.media_files (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  file_name text not null,
  mime_type text not null,
  file_size bigint not null check (file_size >= 0),
  google_drive_file_id text not null,
  drive_folder_id text,
  source text not null default 'uploaded' check (source in ('uploaded', 'picker')),
  thumbnail_url text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, google_drive_file_id)
);

create index media_files_user_id_idx on public.media_files (user_id);
create index media_files_folder_idx on public.media_files (user_id, drive_folder_id);

create trigger media_files_set_updated_at
  before update on public.media_files
  for each row execute function public.set_updated_at();

alter table public.media_files enable row level security;

create policy media_files_select_own on public.media_files
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy media_files_insert_own on public.media_files
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy media_files_update_own on public.media_files
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy media_files_delete_own on public.media_files
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- 6. public.scheduled_posts
create table public.scheduled_posts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  content_name text not null,
  media_type text not null check (media_type in ('text', 'image', 'video', 'carousel', 'reel')),
  default_media_file_id uuid references public.media_files (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index scheduled_posts_user_id_idx on public.scheduled_posts (user_id);
create index scheduled_posts_default_media_file_id_idx on public.scheduled_posts (default_media_file_id);

create trigger scheduled_posts_set_updated_at
  before update on public.scheduled_posts
  for each row execute function public.set_updated_at();

alter table public.scheduled_posts enable row level security;

create policy scheduled_posts_select_own on public.scheduled_posts
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy scheduled_posts_insert_own on public.scheduled_posts
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy scheduled_posts_update_own on public.scheduled_posts
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy scheduled_posts_delete_own on public.scheduled_posts
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- 7. public.post_platforms
create table public.post_platforms (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  post_id uuid not null references public.scheduled_posts (id) on delete cascade,
  social_account_id uuid not null references public.social_accounts (id) on delete restrict,
  platform text not null check (platform in ('youtube', 'facebook', 'instagram', 'x')),
  media_file_id uuid references public.media_files (id) on delete set null,
  caption text,
  title text,
  description text,
  platform_options jsonb not null default '{}'::jsonb,
  scheduled_at timestamptz,
  publishing_status text not null default 'draft'
    check (publishing_status in ('draft', 'scheduled', 'processing', 'published', 'failed', 'cancelled')),
  idempotency_key text not null unique,
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 5 check (max_attempts >= 1),
  next_retry_at timestamptz,
  locked_at timestamptz,
  locked_by text,
  published_post_id text,
  published_url text,
  error_message text,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index post_platforms_user_id_idx on public.post_platforms (user_id);
create index post_platforms_post_id_idx on public.post_platforms (post_id);
create index post_platforms_social_account_id_idx on public.post_platforms (social_account_id);
create index post_platforms_media_file_id_idx on public.post_platforms (media_file_id);
create index post_platforms_due_scheduled_idx
  on public.post_platforms (scheduled_at)
  where publishing_status = 'scheduled';
create index post_platforms_due_retry_idx
  on public.post_platforms (next_retry_at)
  where publishing_status = 'failed' and attempt_count < max_attempts;
create index post_platforms_stale_lock_idx
  on public.post_platforms (locked_at)
  where publishing_status = 'processing';

create trigger post_platforms_set_updated_at
  before update on public.post_platforms
  for each row execute function public.set_updated_at();

alter table public.post_platforms enable row level security;

create policy post_platforms_select_own on public.post_platforms
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy post_platforms_insert_own on public.post_platforms
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy post_platforms_update_own on public.post_platforms
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy post_platforms_delete_own on public.post_platforms
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- 8. public.conversations
create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  platform text not null check (platform in ('youtube', 'facebook', 'instagram', 'x')),
  social_account_id uuid not null references public.social_accounts (id) on delete cascade,
  platform_conversation_id text not null,
  sender_id text,
  sender_name text,
  conversation_type text not null check (conversation_type in ('dm', 'comment')),
  associated_post_id text,
  associated_post_url text,
  last_message_at timestamptz,
  read_status boolean not null default false,
  is_answered boolean not null default false,
  can_reply boolean not null default true,
  limitation_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (social_account_id, platform_conversation_id)
);

create index conversations_user_id_idx on public.conversations (user_id);
create index conversations_social_account_id_idx on public.conversations (social_account_id);
create index conversations_inbox_sort_idx on public.conversations (user_id, last_message_at desc);

create trigger conversations_set_updated_at
  before update on public.conversations
  for each row execute function public.set_updated_at();

alter table public.conversations enable row level security;

create policy conversations_select_own on public.conversations
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy conversations_insert_own on public.conversations
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy conversations_update_own on public.conversations
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy conversations_delete_own on public.conversations
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- 9. public.messages
create table public.messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  platform_message_id text not null,
  sender_id text,
  sender_name text,
  message_text text,
  attachment_metadata jsonb not null default '{}'::jsonb,
  direction text not null check (direction in ('inbound', 'outbound')),
  message_timestamp timestamptz not null,
  created_at timestamptz not null default now(),
  unique (conversation_id, platform_message_id)
);

create index messages_user_id_idx on public.messages (user_id);
create index messages_conversation_id_ts_idx on public.messages (conversation_id, message_timestamp asc);

alter table public.messages enable row level security;

create policy messages_select_own on public.messages
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy messages_insert_own on public.messages
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy messages_update_own on public.messages
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy messages_delete_own on public.messages
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- 10. public.analytics_snapshots (metric_value MUST remain nullable — never coerce missing to 0)
create table public.analytics_snapshots (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  social_account_id uuid not null references public.social_accounts (id) on delete cascade,
  post_platform_id uuid references public.post_platforms (id) on delete cascade,
  metric_name text not null,
  metric_value numeric,
  collected_at timestamptz not null default now(),
  date_range text not null
);

create index analytics_snapshots_user_id_idx on public.analytics_snapshots (user_id);
create index analytics_snapshots_account_collected_idx
  on public.analytics_snapshots (social_account_id, collected_at desc);
create index analytics_snapshots_post_metric_collected_idx
  on public.analytics_snapshots (post_platform_id, metric_name, collected_at desc);

alter table public.analytics_snapshots enable row level security;

create policy analytics_snapshots_select_own on public.analytics_snapshots
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy analytics_snapshots_insert_own on public.analytics_snapshots
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy analytics_snapshots_update_own on public.analytics_snapshots
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy analytics_snapshots_delete_own on public.analytics_snapshots
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- 11. public.publishing_logs
create table public.publishing_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  post_platform_id uuid references public.post_platforms (id) on delete set null,
  workflow_name text,
  action text not null,
  status text not null default 'info',
  response jsonb,
  error_message text,
  created_at timestamptz not null default now()
);

create index publishing_logs_user_id_created_idx on public.publishing_logs (user_id, created_at desc);
create index publishing_logs_post_platform_id_idx on public.publishing_logs (post_platform_id);

alter table public.publishing_logs enable row level security;

create policy publishing_logs_select_own on public.publishing_logs
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy publishing_logs_insert_own on public.publishing_logs
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

-- 12. public.webhook_events (service_role writes; read in UI strictly through owner-guarded API route)
create table public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  platform text not null check (platform in ('youtube', 'facebook', 'instagram', 'x')),
  event_type text not null,
  external_event_id text not null,
  payload_summary jsonb not null default '{}'::jsonb,
  processing_status text not null default 'received'
    check (processing_status in ('received', 'processing', 'processed', 'ignored', 'failed')),
  error_message text,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (platform, external_event_id)
);

create index webhook_events_received_idx on public.webhook_events (received_at desc);
create index webhook_events_status_idx on public.webhook_events (processing_status);

alter table public.webhook_events enable row level security;
revoke all on table public.webhook_events from anon, authenticated;
grant select, insert, update, delete on table public.webhook_events to service_role;

-- 13. public.user_settings
create table public.user_settings (
  user_id uuid primary key references auth.users (id) on delete cascade,
  default_timezone text not null default 'Asia/Karachi',
  notification_preferences jsonb not null default '{"in_app": true, "email": "", "telegram_webhook_url": ""}'::jsonb,
  google_drive_root_folder_id text,
  automation_settings jsonb not null default '{"analytics_interval_hours": 6, "max_publish_attempts": 5}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger user_settings_set_updated_at
  before update on public.user_settings
  for each row execute function public.set_updated_at();

alter table public.user_settings enable row level security;

create policy user_settings_select_own on public.user_settings
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy user_settings_insert_own on public.user_settings
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

create policy user_settings_update_own on public.user_settings
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy user_settings_delete_own on public.user_settings
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- 14. Atomic Job Claiming RPC (FOR UPDATE SKIP LOCKED + bounded 15-min stale lock recovery)
create or replace function private.claim_due_post_platforms(
  p_worker_id text,
  p_limit integer default 5
)
returns setof public.post_platforms
language plpgsql
set search_path = ''
as $$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 5), 1), 100);
begin
  if p_worker_id is null or length(trim(p_worker_id)) = 0 then
    raise exception 'p_worker_id is required';
  end if;

  -- Mark exhausted stale processing locks as failed so they cannot loop forever
  update public.post_platforms
  set
    publishing_status = 'failed',
    error_message = coalesce(error_message, 'Worker lock expired after max attempts'),
    locked_at = null,
    locked_by = null,
    updated_at = now()
  where
    publishing_status = 'processing'
    and locked_at is not null
    and locked_at < now() - interval '15 minutes'
    and attempt_count >= max_attempts;

  return query
  with due_jobs as (
    select pp.id
    from public.post_platforms pp
    where
      (pp.publishing_status = 'scheduled' and pp.scheduled_at is not null and pp.scheduled_at <= now())
      or (
        pp.publishing_status = 'failed'
        and pp.attempt_count < pp.max_attempts
        and pp.next_retry_at is not null
        and pp.next_retry_at <= now()
      )
      or (
        pp.publishing_status = 'processing'
        and pp.locked_at is not null
        and pp.locked_at < now() - interval '15 minutes'
        and pp.attempt_count < pp.max_attempts
      )
    order by
      (pp.publishing_status = 'processing') asc,
      coalesce(pp.next_retry_at, pp.scheduled_at, pp.locked_at) asc
    limit v_limit
    for update skip locked
  )
  update public.post_platforms target
  set
    publishing_status = 'processing',
    locked_at = now(),
    locked_by = p_worker_id,
    attempt_count = target.attempt_count + 1,
    updated_at = now()
  from due_jobs
  where target.id = due_jobs.id
  returning target.*;
end;
$$;

revoke execute on function private.claim_due_post_platforms(text, integer) from public, anon, authenticated;
grant execute on function private.claim_due_post_platforms(text, integer) to service_role;

-- 15. Service-role-only PostgREST-reachable RPC wrappers for unexposed private schema
-- Keeps private.social_account_tokens completely outside PostgREST exposed schemas
-- while allowing Vercel & n8n (service_role) to call RPCs cleanly without PGRST106.
create or replace function public.claim_due_post_platforms(
  p_worker_id text,
  p_limit integer default 5
)
returns setof public.post_platforms
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'forbidden: service_role required';
  end if;

  return query select * from private.claim_due_post_platforms(p_worker_id, p_limit);
end;
$$;

revoke execute on function public.claim_due_post_platforms(text, integer) from public, anon, authenticated;
grant execute on function public.claim_due_post_platforms(text, integer) to service_role;

create or replace function public.upsert_social_account_token(
  p_social_account_id uuid,
  p_encrypted_access_token text,
  p_encrypted_refresh_token text default null,
  p_key_version smallint default 1
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'forbidden: service_role required';
  end if;

  insert into private.social_account_tokens (
    social_account_id,
    encrypted_access_token,
    encrypted_refresh_token,
    key_version
  )
  values (
    p_social_account_id,
    p_encrypted_access_token,
    p_encrypted_refresh_token,
    coalesce(p_key_version, 1)
  )
  on conflict (social_account_id) do update
  set
    encrypted_access_token = excluded.encrypted_access_token,
    encrypted_refresh_token = coalesce(excluded.encrypted_refresh_token, private.social_account_tokens.encrypted_refresh_token),
    key_version = excluded.key_version,
    updated_at = now();
end;
$$;

revoke execute on function public.upsert_social_account_token(uuid, text, text, smallint) from public, anon, authenticated;
grant execute on function public.upsert_social_account_token(uuid, text, text, smallint) to service_role;

create or replace function public.get_social_account_token(
  p_social_account_id uuid
)
returns table (
  social_account_id uuid,
  encrypted_access_token text,
  encrypted_refresh_token text,
  key_version smallint,
  updated_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role'
     and current_user not in ('postgres', 'supabase_admin') then
    raise exception 'forbidden: service_role required';
  end if;

  return query
  select
    t.social_account_id,
    t.encrypted_access_token,
    t.encrypted_refresh_token,
    t.key_version,
    t.updated_at
  from private.social_account_tokens t
  where t.social_account_id = p_social_account_id;
end;
$$;

revoke execute on function public.get_social_account_token(uuid) from public, anon, authenticated;
grant execute on function public.get_social_account_token(uuid) to service_role;
