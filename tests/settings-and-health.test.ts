import { describe, expect, it } from 'vitest';
import {
  DEFAULT_USER_SETTINGS,
  isValidIanaTimezone,
  mergeUserSettingsPatch,
  userSettingsPatchSchema,
} from '@/lib/settings/schema';
import { formatHealthSummary, formatPublicHealthSummary } from '@/lib/health/summary';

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

  it('preserves existing settings fields on partial PATCH instead of resetting to defaults', () => {
    const existing = {
      default_timezone: 'Asia/Karachi',
      notification_preferences: {
        in_app: false,
        email: 'alerts@example.com',
        telegram_webhook_url: 'https://t.me/hook',
      },
      automation_settings: { analytics_interval_hours: 12, max_publish_attempts: 3 },
    };

    const merged = mergeUserSettingsPatch(existing, { default_timezone: 'UTC' });
    expect(merged.default_timezone).toBe('UTC');
    expect(merged.notification_preferences).toEqual(existing.notification_preferences);
    expect(merged.automation_settings).toEqual(existing.automation_settings);

    const initialized = mergeUserSettingsPatch(null, { default_timezone: 'UTC' });
    expect(initialized.default_timezone).toBe('UTC');
    expect(initialized.notification_preferences).toEqual(DEFAULT_USER_SETTINGS.notification_preferences);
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

  it('returns coarse app-only status for unauthenticated public health checks', () => {
    const pub = formatPublicHealthSummary();
    expect(pub.status).toBe('ok');
    expect(pub.checks).toEqual({ app: { ok: true } });
  });
});
