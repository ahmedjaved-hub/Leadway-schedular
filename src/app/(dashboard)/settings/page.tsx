import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { SettingsForm } from '@/components/settings/settings-form';
import type { UserSettingsRow } from '@/lib/db/types';

export default async function SettingsPage() {
  const session = await requireOwnerSession();
  const userId = session.ok ? session.user.id : '';

  let initial: UserSettingsRow = {
    user_id: userId,
    default_timezone: 'Asia/Karachi',
    notification_preferences: {
      in_app: true,
      email: '',
      telegram_webhook_url: '',
    },
    google_drive_root_folder_id: null,
    automation_settings: {
      analytics_interval_hours: 6,
      max_publish_attempts: 5,
    },
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  if (session.ok) {
    const supabase = await createServerSupabaseClient();
    const { data } = await supabase
      .from('user_settings')
      .select('*')
      .eq('user_id', session.user.id)
      .maybeSingle();
    if (data) {
      initial = data as UserSettingsRow;
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Settings</h1>
        <p className="mt-1 text-sm text-slate-600">
          Configure your default timezone, failure alerts, automation cadence, and verify VPS
          connectivity.
        </p>
      </div>
      <SettingsForm initial={initial} />
    </div>
  );
}
