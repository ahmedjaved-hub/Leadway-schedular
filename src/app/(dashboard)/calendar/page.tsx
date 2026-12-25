import { ModulePlaceholder } from '@/components/layout/module-placeholder';

export default function CalendarPage() {
  return (
    <ModulePlaceholder
      title="Content Calendar"
      description="Monthly, weekly, and daily view of all scheduled and published platform posts."
      phaseLabel="Phase 3"
      plannedFeatures={[
        'Month, week, and day views in Asia/Karachi',
        'Click any scheduled item to edit or reschedule',
        'Cancel pending scheduled posts cleanly',
        'Per-platform status badges',
      ]}
    />
  );
}
