import { ModulePlaceholder } from '@/components/layout/module-placeholder';

export default function SchedulerPage() {
  return (
    <ModulePlaceholder
      title="Content Scheduler"
      description="Create, customize, draft, and schedule posts independently across YouTube, Facebook Pages, and Instagram."
      phaseLabel="Phase 3"
      plannedFeatures={[
        'Select or upload Google Drive media',
        'Independent per-platform captions & metadata',
        'Immediate publish, scheduled (Asia/Karachi -> UTC), or draft',
        'Idempotent job creation with atomic n8n claiming',
      ]}
    />
  );
}
