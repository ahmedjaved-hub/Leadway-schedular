-- ============================================================================
-- Leadway Phase 1 Live Verification Queries
-- Run against Supabase SQL Editor or psql after applying migration.
-- ============================================================================

-- 1. Verify zero unindexed foreign keys in public schema
select
  conrelid::regclass as table_name,
  a.attname as unindexed_fk_column
from pg_constraint c
join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
where c.contype = 'f'
  and c.connamespace = 'public'::regnamespace
  and not exists (
    select 1 from pg_index i
    where i.indrelid = c.conrelid and a.attnum = any(i.indkey)
  );

-- 2. Verify RLS is enabled on all 10 public tables + private.social_account_tokens
select n.nspname as schema_name, c.relname as table_name, c.relrowsecurity as rls_enabled
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where c.relkind = 'r'
  and (
    (n.nspname = 'public' and c.relname in (
      'social_accounts', 'media_files', 'scheduled_posts', 'post_platforms',
      'conversations', 'messages', 'analytics_snapshots', 'publishing_logs',
      'webhook_events', 'user_settings'
    ))
    or (n.nspname = 'private' and c.relname = 'social_account_tokens')
  )
order by schema_name, table_name;

-- 3. Verify anon and authenticated have ZERO privileges on private schema, token table, and service-role RPCs
select
  has_schema_privilege('anon', 'private', 'USAGE') as anon_private_schema,
  has_schema_privilege('authenticated', 'private', 'USAGE') as auth_private_schema,
  has_table_privilege('anon', 'private.social_account_tokens', 'SELECT') as anon_tokens,
  has_table_privilege('authenticated', 'private.social_account_tokens', 'SELECT') as auth_tokens,
  has_function_privilege('anon', 'private.claim_due_post_platforms(text, integer)', 'EXECUTE') as anon_private_rpc,
  has_function_privilege('authenticated', 'private.claim_due_post_platforms(text, integer)', 'EXECUTE') as auth_private_rpc,
  has_function_privilege('anon', 'public.claim_due_post_platforms(text, integer)', 'EXECUTE') as anon_claim_rpc,
  has_function_privilege('authenticated', 'public.claim_due_post_platforms(text, integer)', 'EXECUTE') as auth_claim_rpc,
  has_function_privilege('anon', 'public.get_social_account_token(uuid)', 'EXECUTE') as anon_get_token_rpc,
  has_function_privilege('authenticated', 'public.get_social_account_token(uuid)', 'EXECUTE') as auth_get_token_rpc,
  has_function_privilege('anon', 'public.upsert_social_account_token(uuid, text, text, smallint)', 'EXECUTE') as anon_upsert_token_rpc,
  has_function_privilege('authenticated', 'public.upsert_social_account_token(uuid, text, text, smallint)', 'EXECUTE') as auth_upsert_token_rpc;

-- 4. Dry-run atomic claim RPC (rolls back cleanly)
begin;
select count(*) as claimed_count from private.claim_due_post_platforms('verify-worker', 5);
rollback;
