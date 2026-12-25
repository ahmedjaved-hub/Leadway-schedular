import { ModulePlaceholder } from '@/components/layout/module-placeholder';

export default function MediaLibraryPage() {
  return (
    <ModulePlaceholder
      title="Media Library"
      description="Google Drive media repository powered by drive.file + Google Picker and streaming video previews."
      phaseLabel="Phase 2"
      plannedFeatures={[
        'Dedicated Leadway Media folder browser, search & rename',
        'Direct browser-to-Drive resumable uploads (no 4.5 MB cap)',
        'Import existing Drive files via Google Picker',
        'HTTP Range video previews via Amazon VPS media proxy',
      ]}
    />
  );
}
