import { redirect } from 'next/navigation';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { InsightsDashboard } from '@/components/insights/insights-dashboard';

export default async function InsightsPage() {
  const session = await requireOwnerSession();
  if (!session.ok) {
    if (session.status === 401) {
      redirect('/login');
    }
    return null;
  }

  const supabase = await createServerSupabaseClient();
  const { data } = await supabase
    .from('user_settings')
    .select('default_timezone')
    .eq('user_id', session.user.id)
    .maybeSingle();
  const timezone = data?.default_timezone || 'Asia/Karachi';

  return <InsightsDashboard timezone={timezone} />;
}
