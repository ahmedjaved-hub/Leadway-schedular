import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { disconnectMetaAccount } from '@/lib/meta/oauth';
import { redactSensitive } from '@/lib/security/redaction';

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ accountId: string }> },
) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const { accountId } = await context.params;
    const result = await disconnectMetaAccount(session.user.id, accountId);

    if (!result.deleted) {
      if (result.reason === 'in_use') {
        return NextResponse.json(
          {
            error:
              'Cannot disconnect account while posts reference it. Delete or archive linked posts first.',
          },
          { status: 409 },
        );
      }
      return NextResponse.json({ error: 'Meta account not found' }, { status: 404 });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[oauth/meta] DELETE error:', redactSensitive(err));
    return NextResponse.json({ error: 'Failed to disconnect Meta account' }, { status: 500 });
  }
}
