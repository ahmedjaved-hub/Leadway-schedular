export function ModulePlaceholder({
  title,
  description,
  phaseLabel,
  plannedFeatures,
}: {
  title: string;
  description: string;
  phaseLabel: string;
  plannedFeatures: string[];
}) {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">{title}</h1>
          <p className="mt-1 text-sm text-slate-600">{description}</p>
        </div>
        <span className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700">
          Scheduled for {phaseLabel}
        </span>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <h2 className="text-sm font-semibold text-slate-900">Ready in database &amp; navigation</h2>
        <p className="mt-1 text-sm text-slate-600">
          All underlying Supabase tables and RLS policies for this module are deployed in Phase 1.
          Interactive workflows connect in {phaseLabel}:
        </p>
        <ul className="mt-4 grid gap-2 text-sm text-slate-700 sm:grid-cols-2">
          {plannedFeatures.map((feature) => (
            <li key={feature} className="flex items-center gap-2 rounded-lg bg-slate-50 px-3 py-2">
              <span className="h-1.5 w-1.5 rounded-full bg-slate-400" />
              <span>{feature}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
