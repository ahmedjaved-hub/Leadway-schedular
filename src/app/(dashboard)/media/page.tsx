import { getGooglePickerPublicEnv } from '@/lib/env';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { MediaLibrary } from '@/components/media/media-library';

export default async function MediaLibraryPage() {
  const supabase = await createServerSupabaseClient();
  const { data } = await supabase
    .from('social_accounts')
    .select('id, connection_status')
    .eq('platform', 'google_drive')
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  const connected = Boolean(data && data.connection_status !== 'revoked');
  const pickerConfig = getGooglePickerPublicEnv();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Media Library</h1>
        <p className="mt-1 text-sm text-slate-600">
          Manage images and videos in your Google Drive{' '}
          <code className="font-mono text-xs">Leadway Media</code> folder or import existing Drive
          files via Google Picker.
        </p>
      </div>
      <MediaLibrary connected={connected} pickerConfig={pickerConfig} />
    </div>
  );
}
