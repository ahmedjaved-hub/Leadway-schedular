import { createServerSupabaseClient } from '@/lib/supabase/server';
import { PublishingHistory } from '@/components/history/publishing-history';

export default async function PublishingHistoryPage() {
  const supabase = await createServerSupabaseClient();
  const { data } = await supabase.from('user_settings').select('default_timezone').maybeSingle();
  const timezone = data?.default_timezone || 'Asia/Karachi';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Publishing History</h1>
        <p className="mt-1 text-sm text-slate-600">
          Track per-platform publishing results, external post URLs, errors, and retry failed jobs.
        </p>
      </div>
      <PublishingHistory timezone={timezone} />
    </div>
  );
}
