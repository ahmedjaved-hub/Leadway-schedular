import { ModulePlaceholder } from '@/components/layout/module-placeholder';

export default function InsightsPage() {
  return (
    <ModulePlaceholder
      title="Insights & Analytics"
      description="Historical account metrics and Leadway-published post performance across YouTube, Facebook, and Instagram."
      phaseLabel="Phase 6"
      plannedFeatures={[
        'Today, 7d, 30d, 90d, and custom date range filters',
        'Null-safe metrics (unavailable metrics never coerced to 0)',
        'Platform & account comparisons + top Leadway posts',
        'One-click CSV export',
      ]}
    />
  );
}
