import { createServerSupabaseClient } from '@/lib/supabase/server';
import { UnifiedInbox } from '@/components/inbox/unified-inbox';

export default async function InboxPage() {
  const supabase = await createServerSupabaseClient();
  const { data } = await supabase.from('user_settings').select('default_timezone').maybeSingle();
  const timezone = data?.default_timezone || 'Asia/Karachi';

  return <UnifiedInbox timezone={timezone} />;
}
