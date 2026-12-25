'use client';

import { useState, type FormEvent } from 'react';
import { CheckCircle2, RefreshCw, Save, XCircle } from 'lucide-react';
import type { UserSettingsRow } from '@/lib/db/types';
import type { HealthSummary } from '@/lib/health/summary';

const COMMON_TIMEZONES = [
  'Asia/Karachi',
  'UTC',
  'Asia/Dubai',
  'Europe/London',
  'America/New_York',
  'America/Los_Angeles',
];

export function SettingsForm({ initial }: { initial: UserSettingsRow }) {
  const [timezone, setTimezone] = useState(initial.default_timezone || 'Asia/Karachi');
  const [inAppAlerts, setInAppAlerts] = useState(initial.notification_preferences?.in_app ?? true);
  const [alertEmail, setAlertEmail] = useState(initial.notification_preferences?.email ?? '');
  const [telegramUrl, setTelegramUrl] = useState(
    initial.notification_preferences?.telegram_webhook_url ?? '',
  );
  const [analyticsHours, setAnalyticsHours] = useState(
    initial.automation_settings?.analytics_interval_hours ?? 6,
  );
  const [maxAttempts, setMaxAttempts] = useState(
    initial.automation_settings?.max_publish_attempts ?? 5,
  );

  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [health, setHealth] = useState<HealthSummary | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(false);

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setSaveMessage(null);
    setSaveError(null);

    try {
      const res = await fetch('/api/settings', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          default_timezone: timezone.trim(),
          notification_preferences: {
            in_app: inAppAlerts,
            email: alertEmail.trim(),
            telegram_webhook_url: telegramUrl.trim(),
          },
          automation_settings: {
            analytics_interval_hours: Number(analyticsHours),
            max_publish_attempts: Number(maxAttempts),
          },
        }),
      });

      const body = await res.json();
      if (!res.ok) {
        setSaveError(body.error ?? 'Unable to save settings');
        return;
      }
      setSaveMessage('Settings saved.');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Unable to save settings');
    } finally {
      setSaving(false);
    }
  }

  async function handleCheckHealth() {
    setCheckingHealth(true);
    try {
      const res = await fetch('/api/health');
      const data = (await res.json()) as HealthSummary;
      setHealth(data);
    } finally {
      setCheckingHealth(false);
    }
  }

  return (
    <div className="space-y-6">
      <form
        onSubmit={handleSave}
        className="space-y-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"
      >
        <div>
          <h2 className="text-base font-semibold text-slate-900">Scheduling &amp; Timezone</h2>
          <p className="mt-1 text-xs text-slate-500">
            Timestamps are stored in UTC and displayed in your chosen IANA timezone.
          </p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="timezone-preset" className="mb-1 block text-xs font-medium text-slate-700">
                Common presets
              </label>
              <select
                id="timezone-preset"
                value={COMMON_TIMEZONES.includes(timezone) ? timezone : ''}
                onChange={(e) => {
                  if (e.target.value) setTimezone(e.target.value);
                }}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              >
                <option value="">Custom IANA timezone</option>
                {COMMON_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="timezone-input" className="mb-1 block text-xs font-medium text-slate-700">
                IANA Timezone
              </label>
              <input
                id="timezone-input"
                type="text"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                placeholder="Asia/Karachi"
              />
            </div>
          </div>
        </div>

        <div className="border-t border-slate-100 pt-5">
          <h2 className="text-base font-semibold text-slate-900">Notification Preferences</h2>
          <div className="mt-3 space-y-3">
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={inAppAlerts}
                onChange={(e) => setInAppAlerts(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300"
              />
              Show in-app dashboard alerts for failed jobs and expired tokens
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="alert-email" className="mb-1 block text-xs font-medium text-slate-700">
                  Alert email (optional)
                </label>
                <input
                  id="alert-email"
                  type="email"
                  value={alertEmail}
                  onChange={(e) => setAlertEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
              </div>
              <div>
                <label htmlFor="telegram-url" className="mb-1 block text-xs font-medium text-slate-700">
                  Telegram / Webhook alert URL (optional, https://)
                </label>
                <input
                  id="telegram-url"
                  type="url"
                  value={telegramUrl}
                  onChange={(e) => setTelegramUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
                />
              </div>
            </div>
          </div>
        </div>

        <div className="border-t border-slate-100 pt-5">
          <h2 className="text-base font-semibold text-slate-900">Automation &amp; Google Drive</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="analytics-hours" className="mb-1 block text-xs font-medium text-slate-700">
                Analytics interval (hours, 1–24)
              </label>
              <input
                id="analytics-hours"
                type="number"
                min={1}
                max={24}
                value={analyticsHours}
                onChange={(e) => setAnalyticsHours(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="max-attempts" className="mb-1 block text-xs font-medium text-slate-700">
                Max publish retries (1–10)
              </label>
              <input
                id="max-attempts"
                type="number"
                min={1}
                max={10}
                value={maxAttempts}
                onChange={(e) => setMaxAttempts(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>
            <div>
              <span className="mb-1 block text-xs font-medium text-slate-700">
                Leadway Drive Root Folder ID
              </span>
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-600">
                {initial.google_drive_root_folder_id ?? 'Not connected yet (Phase 2)'}
              </div>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
          >
            <Save className="h-4 w-4" />
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
          {saveMessage && <span className="text-sm text-emerald-700">{saveMessage}</span>}
          {saveError && <span className="text-sm text-red-600">{saveError}</span>}
        </div>
      </form>

      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              API &amp; Infrastructure Health
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              Verifies live connectivity to Supabase PostgreSQL, Amazon VPS n8n webhook, and the
              media proxy sidecar.
            </p>
          </div>
          <button
            type="button"
            onClick={handleCheckHealth}
            disabled={checkingHealth}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkingHealth ? 'animate-spin' : ''}`} />
            {checkingHealth ? 'Checking...' : 'Test Connections'}
          </button>
        </div>

        {health && (
          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            {(
              [
                ['Supabase DB', health.checks.supabase],
                ['n8n (Amazon VPS)', health.checks.n8n],
                ['Media Proxy (VPS)', health.checks.mediaProxy],
              ] as const
            ).map(([label, check]) => (
              <div
                key={label}
                className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-800">{label}</span>
                  {check.ok ? (
                    <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  ) : (
                    <XCircle className="h-4 w-4 text-red-600" />
                  )}
                </div>
                <p className="mt-1 text-slate-600">
                  {check.ok
                    ? `Connected (${check.latencyMs ?? 0} ms)`
                    : (check.error ?? 'Unreachable')}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
