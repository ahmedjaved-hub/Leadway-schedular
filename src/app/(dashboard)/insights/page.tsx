import { createServerSupabaseClient } from '@/lib/supabase/server';
import { InsightsDashboard } from '@/components/insights/insights-dashboard';

export default async function InsightsPage() {
  const supabase = await createServerSupabaseClient();
  const { data } = await supabase.from('user_settings').select('default_timezone').maybeSingle();
  const timezone = data?.default_timezone || 'Asia/Karachi';

  return <InsightsDashboard timezone={timezone} />;
}
