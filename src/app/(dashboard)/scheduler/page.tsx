import { getGooglePickerPublicEnv } from '@/lib/env';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { PostComposer, type ComposerAccount } from '@/components/scheduler/post-composer';

export default async function SchedulerPage() {
  const supabase = await createServerSupabaseClient();
  const [accountsRes, settingsRes] = await Promise.all([
    supabase
      .from('social_accounts')
      .select('id, platform, account_name, username, connection_status')
      .order('created_at', { ascending: false }),
    supabase.from('user_settings').select('default_timezone').maybeSingle(),
  ]);

  const allAccounts = accountsRes.data ?? [];
  const driveConnected = allAccounts.some(
    (a) => a.platform === 'google_drive' && a.connection_status !== 'revoked',
  );
  const targetAccounts = allAccounts.filter(
    (a) => a.platform === 'youtube' || a.platform === 'facebook' || a.platform === 'instagram',
  ) as ComposerAccount[];

  const timezone = settingsRes.data?.default_timezone || 'Asia/Karachi';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Content Scheduler</h1>
        <p className="mt-1 text-sm text-slate-600">
          Select Google Drive media, customize per-platform fields, save drafts, publish now, or
          schedule independently in <code className="font-mono text-xs">{timezone}</code>.
        </p>
      </div>
      <PostComposer
        accounts={targetAccounts}
        driveConnected={driveConnected}
        pickerConfig={getGooglePickerPublicEnv()}
        timezone={timezone}
      />
    </div>
  );
}
