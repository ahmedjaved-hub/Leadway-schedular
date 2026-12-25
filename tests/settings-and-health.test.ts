import { describe, expect, it } from 'vitest';
import { isValidIanaTimezone, userSettingsPatchSchema } from '@/lib/settings/schema';
import { formatHealthSummary } from '@/lib/health/summary';

describe('settings validation', () => {
  it('accepts valid IANA timezones like Asia/Karachi and UTC and rejects invalid strings', () => {
    expect(isValidIanaTimezone('Asia/Karachi')).toBe(true);
    expect(isValidIanaTimezone('UTC')).toBe(true);
    expect(isValidIanaTimezone('PKT+5')).toBe(false);
    expect(isValidIanaTimezone('Mars/Olympus')).toBe(false);
  });

  it('validates user_settings PATCH payload and rejects invalid timezone', () => {
    const ok = userSettingsPatchSchema.safeParse({
      default_timezone: 'Asia/Karachi',
      notification_preferences: {
        in_app: true,
        email: 'owner@example.com',
        telegram_webhook_url: '',
      },
      automation_settings: { analytics_interval_hours: 6, max_publish_attempts: 5 },
    });
    expect(ok.success).toBe(true);

    const bad = userSettingsPatchSchema.safeParse({ default_timezone: 'PKT+5' });
    expect(bad.success).toBe(false);
  });
});

describe('health summary formatting', () => {
  it('reports degraded status when n8n is unreachable and redacts sensitive error fields', () => {
    const summary = formatHealthSummary({
      supabase: { ok: true, latencyMs: 12 },
      n8n: { ok: false, error: 'Connection refused', meta: { authorization: 'Bearer leak' } },
      mediaProxy: { ok: true, latencyMs: 18 },
    });
    expect(summary.status).toBe('degraded');
    expect(summary.checks.n8n.ok).toBe(false);
    expect(JSON.stringify(summary)).not.toContain('Bearer leak');
  });
});
