import { redactSensitive } from '@/lib/security/redaction';

export interface CheckResult {
  ok: boolean;
  latencyMs?: number;
  error?: string;
  meta?: Record<string, unknown>;
}

export interface HealthSummary {
  status: 'ok' | 'degraded';
  checks: {
    app: { ok: true };
    supabase: CheckResult;
    n8n: CheckResult;
    mediaProxy: CheckResult;
  };
  checkedAt: string;
}

export interface PublicHealthSummary {
  status: 'ok';
  checks: {
    app: { ok: true };
  };
  checkedAt: string;
}

export function formatPublicHealthSummary(): PublicHealthSummary {
  return {
    status: 'ok',
    checks: {
      app: { ok: true },
    },
    checkedAt: new Date().toISOString(),
  };
}

export function formatHealthSummary(input: {
  supabase: CheckResult;
  n8n: CheckResult;
  mediaProxy: CheckResult;
}): HealthSummary {
  const sanitized = redactSensitive({
    supabase: input.supabase,
    n8n: input.n8n,
    mediaProxy: input.mediaProxy,
  });

  const allOk = sanitized.supabase.ok && sanitized.n8n.ok && sanitized.mediaProxy.ok;

  return {
    status: allOk ? 'ok' : 'degraded',
    checks: {
      app: { ok: true },
      supabase: sanitized.supabase,
      n8n: sanitized.n8n,
      mediaProxy: sanitized.mediaProxy,
    },
    checkedAt: new Date().toISOString(),
  };
}
