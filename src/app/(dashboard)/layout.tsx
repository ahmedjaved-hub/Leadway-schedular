import type { ReactNode } from 'react';
import { redirect } from 'next/navigation';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { DashboardShell } from '@/components/layout/dashboard-shell';

export const dynamic = 'force-dynamic';

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const session = await requireOwnerSession();

  if (!session.ok) {
    if (session.status === 401) {
      redirect('/login');
    }
    return (
      <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
        <div className="max-w-md rounded-2xl border border-red-200 bg-white p-6 text-center shadow-sm">
          <h1 className="text-lg font-semibold text-slate-900">Access Restricted</h1>
          <p className="mt-2 text-sm text-slate-600">{session.error}</p>
        </div>
      </main>
    );
  }

  let timezone = 'Asia/Karachi';
  try {
    const supabase = await createServerSupabaseClient();
    const { data } = await supabase
      .from('user_settings')
      .select('default_timezone')
      .eq('user_id', session.user.id)
      .maybeSingle();
    if (data?.default_timezone) {
      timezone = data.default_timezone;
    }
  } catch {
    // Keep default timezone fallback if settings table is not yet migrated
  }

  return (
    <DashboardShell ownerEmail={session.user.email} timezone={timezone}>
      {children}
    </DashboardShell>
  );
}
