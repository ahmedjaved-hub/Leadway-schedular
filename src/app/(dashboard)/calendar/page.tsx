import { createServerSupabaseClient } from '@/lib/supabase/server';
import { ContentCalendar } from '@/components/calendar/content-calendar';

export default async function CalendarPage() {
  const supabase = await createServerSupabaseClient();
  const { data } = await supabase.from('user_settings').select('default_timezone').maybeSingle();
  const timezone = data?.default_timezone || 'Asia/Karachi';

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Content Calendar</h1>
        <p className="mt-1 text-sm text-slate-600">
          Monthly, weekly, and daily publishing schedule shown in{' '}
          <code className="font-mono text-xs">{timezone}</code>. Click any item to edit,
          reschedule, or cancel.
        </p>
      </div>
      <ContentCalendar timezone={timezone} />
    </div>
  );
}
