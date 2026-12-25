import { ModulePlaceholder } from '@/components/layout/module-placeholder';

export default function InboxPage() {
  return (
    <ModulePlaceholder
      title="Unified Inbox"
      description="Centralized feed of YouTube comments and supported Facebook/Instagram comments & conversations."
      phaseLabel="Phase 5"
      plannedFeatures={[
        'YouTube video comment sync & direct replies',
        'Supported Facebook/Instagram comment threads',
        'Verified Meta webhook endpoint ready for Advanced Access',
        'Clear platform-tier capability indicators',
      ]}
    />
  );
}
