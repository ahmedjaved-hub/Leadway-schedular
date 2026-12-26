import { createServerSupabaseClient } from '@/lib/supabase/server';
import { AutomationLogs } from '@/components/logs/automation-logs';

export default async function AutomationLogsPage() {
  const supabase = await createServerSupabaseClient();
  const { data } = await supabase.from('user_settings').select('default_timezone').maybeSingle();
  const timezone = data?.default_timezone || 'Asia/Karachi';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Automation Logs</h1>
        <p className="mt-1 text-sm text-slate-600">
          Redacted workflow execution logs, retry schedules, and deduplicated webhook events.
        </p>
      </div>
      <AutomationLogs timezone={timezone} />
    </div>
  );
}
