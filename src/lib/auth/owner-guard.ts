import { getServerEnv } from '@/lib/env';
import { createServerSupabaseClient } from '@/lib/supabase/server';

export type OwnerSessionResult =
  | { ok: true; user: { id: string; email: string } }
  | { ok: false; status: 401 | 403; error: string };

export function isAuthorizedOwnerEmail(
  email: string | null | undefined,
  ownerEmail: string,
): boolean {
  if (!email || !ownerEmail) return false;
  return email.trim().toLowerCase() === ownerEmail.trim().toLowerCase();
}

export function evaluateOwnerUser(
  user: { id: string; email?: string | null } | null,
  ownerEmail: string,
): OwnerSessionResult {
  if (!user) {
    return { ok: false, status: 401, error: 'Authentication required' };
  }

  if (!isAuthorizedOwnerEmail(user.email, ownerEmail)) {
    return { ok: false, status: 403, error: 'Forbidden: account is not the Leadway owner' };
  }

  return {
    ok: true,
    user: { id: user.id, email: user.email as string },
  };
}

export async function requireOwnerSession(): Promise<OwnerSessionResult> {
  const env = getServerEnv();
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    return { ok: false, status: 401, error: 'Authentication required' };
  }

  return evaluateOwnerUser({ id: user.id, email: user.email }, env.OWNER_EMAIL);
}
