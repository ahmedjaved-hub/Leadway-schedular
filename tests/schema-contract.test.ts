import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATION_PATH = join(
  process.cwd(),
  'supabase/migrations/20261226000001_phase1_core_schema.sql',
);

const REQUIRED_PUBLIC_TABLES = [
  'social_accounts',
  'media_files',
  'scheduled_posts',
  'post_platforms',
  'conversations',
  'messages',
  'analytics_snapshots',
  'publishing_logs',
  'webhook_events',
  'user_settings',
];

describe('Phase 1 Supabase schema migration contract', () => {
  it('defines private schema, private token table, and all 10 public tables', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf8');
    expect(sql).toMatch(/create schema if not exists private/i);
    expect(sql).toMatch(/create table private\.social_account_tokens/i);
    for (const table of REQUIRED_PUBLIC_TABLES) {
      expect(sql).toMatch(new RegExp(`create table public\\.${table}\\b`, 'i'));
      expect(sql).toMatch(
        new RegExp(`alter table public\\.${table}\\s+enable row level security`, 'i'),
      );
    }
  });

  it('enforces Supabase RLS security best practices', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf8');
    expect(sql).not.toMatch(/auth\.role\s*\(/i);
    expect(sql).toMatch(/to authenticated/i);
    expect(sql).toMatch(/\(\s*select auth\.uid\(\)\s*\)\s*=\s*user_id/i);
    expect(sql).toMatch(/for update[\s\S]*?with check\s*\(/i);
    expect(sql).toMatch(/revoke all on schema private from public, anon, authenticated/i);
    expect(sql).toMatch(/alter table private\.social_account_tokens\s+enable row level security/i);
  });

  it('keeps analytics_snapshots.metric_value nullable and defines atomic SKIP LOCKED RPC', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf8');
    const metricLine = sql.match(/metric_value[^\n,]+/i)?.[0] ?? '';
    expect(metricLine).not.toMatch(/not null/i);
    expect(sql).toMatch(/create or replace function private\.claim_due_post_platforms/i);
    expect(sql).toMatch(/for update skip locked/i);
    expect(sql).toMatch(/interval '15 minutes'/i);
    expect(sql).toMatch(/set search_path = ''/i);
    expect(sql).toMatch(
      /revoke execute on function private\.claim_due_post_platforms\(text, integer\) from public, anon, authenticated/i,
    );
    expect(sql).toMatch(
      /grant execute on function private\.claim_due_post_platforms\(text, integer\) to service_role/i,
    );
  });

  it('bounds stale-lock retries by max_attempts and exposes service_role-only public RPC wrappers for PostgREST', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf8');
    // Stale processing recovery must respect max_attempts and fail exhausted locks
    expect(sql).toMatch(/attempt_count >= pp\.max_attempts|attempt_count >= max_attempts/i);
    expect(sql).toMatch(
      /locked_at < now\(\) - interval '15 minutes'[\s\S]*?attempt_count < pp\.max_attempts/i,
    );

    // Service-role-only PostgREST-reachable RPC wrappers for unexposed private schema
    for (const fn of [
      'public.claim_due_post_platforms',
      'public.upsert_social_account_token',
      'public.get_social_account_token',
    ]) {
      const escaped = fn.replace('.', '\\.');
      expect(sql).toMatch(new RegExp(`create or replace function ${escaped}\\b`, 'i'));
      expect(sql).toMatch(
        new RegExp(`revoke execute on function ${escaped}\\([^)]*\\) from public, anon, authenticated`, 'i'),
      );
      expect(sql).toMatch(
        new RegExp(`grant execute on function ${escaped}\\([^)]*\\) to service_role`, 'i'),
      );
    }
  });
});
