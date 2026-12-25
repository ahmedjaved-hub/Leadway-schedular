import { NextResponse } from 'next/server';
import { getServerEnv } from '@/lib/env';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { signN8nWebhook } from '@/lib/security/hmac';
import { redactSensitive } from '@/lib/security/redaction';
import {
  formatHealthSummary,
  formatPublicHealthSummary,
  type CheckResult,
} from '@/lib/health/summary';

const PING_TIMEOUT_MS = 5000;

async function checkSupabase(): Promise<CheckResult> {
  const start = Date.now();
  try {
    const admin = createAdminSupabaseClient();
    const { error } = await admin
      .from('user_settings')
      .select('user_id', { count: 'exact', head: true });
    if (error) {
      return { ok: false, latencyMs: Date.now() - start, error: error.message };
    }
    return { ok: true, latencyMs: Date.now() - start };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : 'Supabase check failed',
    };
  }
}

async function checkN8n(baseUrl: string, secret: string): Promise<CheckResult> {
  const start = Date.now();
  try {
    const timestampSec = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({ ping: true });
    const signature = signN8nWebhook(body, timestampSec, secret);

    const res = await fetch(`${baseUrl}/webhook/leadway-health`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-leadway-timestamp': String(timestampSec),
        'x-leadway-signature': signature,
      },
      body,
      signal: AbortSignal.timeout(PING_TIMEOUT_MS),
    });

    if (!res.ok) {
      return { ok: false, latencyMs: Date.now() - start, error: `HTTP ${res.status}` };
    }
    return { ok: true, latencyMs: Date.now() - start };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : 'n8n unreachable',
    };
  }
}

async function checkMediaProxy(baseUrl: string): Promise<CheckResult> {
  const start = Date.now();
  try {
    const res = await fetch(`${baseUrl}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(PING_TIMEOUT_MS),
    });
    if (!res.ok) {
      return { ok: false, latencyMs: Date.now() - start, error: `HTTP ${res.status}` };
    }
    return { ok: true, latencyMs: Date.now() - start };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : 'Media proxy unreachable',
    };
  }
}

export async function GET() {
  try {
    // Public uptime probes get coarse app-only status; detailed Supabase/VPS pings require owner session.
    const session = await requireOwnerSession().catch(() => ({ ok: false as const, status: 401 as const, error: 'Unauthorized' }));
    if (!session.ok) {
      return NextResponse.json(formatPublicHealthSummary(), { status: 200 });
    }

    const env = getServerEnv();
    const [supabase, n8n, mediaProxy] = await Promise.all([
      checkSupabase(),
      checkN8n(env.N8N_WEBHOOK_BASE_URL, env.N8N_WEBHOOK_SECRET),
      checkMediaProxy(env.MEDIA_PROXY_BASE_URL),
    ]);

    const summary = formatHealthSummary({ supabase, n8n, mediaProxy });
    return NextResponse.json(summary, { status: summary.status === 'ok' ? 200 : 503 });
  } catch (err) {
    console.error('[api/health] check failed:', redactSensitive(err));
    const summary = formatHealthSummary({
      supabase: { ok: false, error: 'Server environment not configured' },
      n8n: { ok: false, error: 'Skipped' },
      mediaProxy: { ok: false, error: 'Skipped' },
    });
    return NextResponse.json(summary, { status: 503 });
  }
}
