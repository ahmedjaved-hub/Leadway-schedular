import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import {
  canMutatePublishingStatus,
  patchPostPlatformSchema,
  validateResultingPostPlatform,
} from '@/lib/posts/schema';
import { triggerN8nWebhook } from '@/lib/n8n/trigger';
import { redactSensitive } from '@/lib/security/redaction';
import type { PublishingStatus } from '@/lib/db/types';

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    const parsed = patchPostPlatformSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Validation failed', issues: parsed.error.issues },
        { status: 400 },
      );
    }

    const { id } = await context.params;
    const supabase = await createServerSupabaseClient();
    const { data: existing, error: readErr } = await supabase
      .from('post_platforms')
      .select('*')
      .eq('id', id)
      .eq('user_id', session.user.id)
      .maybeSingle();

    if (readErr) {
      return NextResponse.json({ error: 'Failed to load post item' }, { status: 500 });
    }
    if (!existing) {
      return NextResponse.json({ error: 'Post platform item not found' }, { status: 404 });
    }

    const currentStatus = existing.publishing_status as PublishingStatus;
    const action = parsed.data.action;

    if (!canMutatePublishingStatus(currentStatus, action)) {
      return NextResponse.json(
        { error: `Cannot perform "${action}" while status is "${currentStatus}"` },
        { status: 409 },
      );
    }

    const resultingCheck = validateResultingPostPlatform(
      {
        platform: existing.platform,
        publishing_status: currentStatus,
        title: existing.title,
        caption: existing.caption,
        media_file_id: existing.media_file_id,
        scheduled_at: existing.scheduled_at,
        platform_options: existing.platform_options as Record<string, unknown> | null,
      },
      parsed.data,
    );
    if (!resultingCheck.ok) {
      return NextResponse.json({ error: resultingCheck.error }, { status: 400 });
    }

    if (action === 'edit') {
      const referencedMediaIds = new Set<string>();
      if (parsed.data.media_file_id) {
        referencedMediaIds.add(parsed.data.media_file_id);
      }
      const patchCarouselIds = parsed.data.platform_options?.carousel_media_file_ids;
      if (Array.isArray(patchCarouselIds)) {
        for (const cid of patchCarouselIds) {
          if (typeof cid === 'string') referencedMediaIds.add(cid);
        }
      }
      const uniqueMediaIds = [...referencedMediaIds];
      if (uniqueMediaIds.length > 0) {
        const { data: mediaRows, error: mediaErr } = await supabase
          .from('media_files')
          .select('id')
          .eq('user_id', session.user.id)
          .in('id', uniqueMediaIds);

        if (mediaErr) {
          return NextResponse.json({ error: 'Failed to verify referenced media files' }, { status: 500 });
        }
        if ((mediaRows ?? []).length !== uniqueMediaIds.length) {
          return NextResponse.json(
            { error: 'One or more referenced media files were not found' },
            { status: 400 },
          );
        }
      }
    }

    const nowIso = new Date().toISOString();
    let updatePatch: Record<string, unknown> = {};
    let shouldTriggerImmediate = false;

    if (action === 'cancel') {
      updatePatch = {
        publishing_status: 'cancelled',
        next_retry_at: null,
        locked_at: null,
        locked_by: null,
      };
    } else if (action === 'retry') {
      updatePatch = {
        publishing_status: 'scheduled',
        scheduled_at: nowIso,
        attempt_count: 0,
        next_retry_at: null,
        locked_at: null,
        locked_by: null,
        error_message: null,
      };
      shouldTriggerImmediate = true;
    } else if (action === 'publish_now') {
      updatePatch = {
        publishing_status: 'scheduled',
        scheduled_at: nowIso,
        next_retry_at: null,
        error_message: null,
      };
      shouldTriggerImmediate = true;
    } else {
      if (parsed.data.title !== undefined) updatePatch.title = parsed.data.title;
      if (parsed.data.caption !== undefined) updatePatch.caption = parsed.data.caption;
      if (parsed.data.description !== undefined) updatePatch.description = parsed.data.description;
      if (parsed.data.media_file_id !== undefined) updatePatch.media_file_id = parsed.data.media_file_id;
      if (parsed.data.scheduled_at !== undefined) updatePatch.scheduled_at = parsed.data.scheduled_at;
      if (parsed.data.platform_options !== undefined) {
        updatePatch.platform_options = parsed.data.platform_options;
      }
      if (parsed.data.publishing_status !== undefined) {
        updatePatch.publishing_status = parsed.data.publishing_status;
      }
    }

    // Atomic status check prevents TOCTOU overwrite if WF3 claimed or WF4 published concurrently.
    const { data: updated, error: updErr } = await supabase
      .from('post_platforms')
      .update(updatePatch)
      .eq('id', id)
      .eq('user_id', session.user.id)
      .eq('publishing_status', currentStatus)
      .select('*')
      .maybeSingle();

    if (updErr) {
      console.error('[api/posts/[id]] PATCH failed:', redactSensitive(updErr));
      return NextResponse.json({ error: 'Failed to update post item' }, { status: 500 });
    }
    if (!updated) {
      return NextResponse.json(
        { error: 'Post status changed concurrently; refresh and try again' },
        { status: 409 },
      );
    }

    await supabase.from('publishing_logs').insert({
      user_id: session.user.id,
      post_platform_id: updated.id,
      workflow_name: 'dashboard',
      action: `post_${action}`,
      status: 'ok',
      response: { publishing_status: updated.publishing_status, scheduled_at: updated.scheduled_at },
    });

    if (shouldTriggerImmediate) {
      await triggerN8nWebhook('/webhook/leadway-publish-now', {
        postPlatformId: updated.id,
        reason: action,
      });
    }

    return NextResponse.json({ item: updated });
  } catch (err) {
    console.error('[api/posts/[id]] PATCH error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const { id } = await context.params;
    const supabase = await createServerSupabaseClient();
    const { data: existing } = await supabase
      .from('post_platforms')
      .select('id, publishing_status')
      .eq('id', id)
      .eq('user_id', session.user.id)
      .maybeSingle();

    if (!existing) {
      return NextResponse.json({ error: 'Post item not found' }, { status: 404 });
    }

    const currentStatus = existing.publishing_status as PublishingStatus;
    if (!canMutatePublishingStatus(currentStatus, 'delete')) {
      return NextResponse.json(
        { error: `Only draft or cancelled posts can be deleted (current: ${currentStatus})` },
        { status: 409 },
      );
    }

    const { data: deleted, error } = await supabase
      .from('post_platforms')
      .delete()
      .eq('id', id)
      .eq('user_id', session.user.id)
      .eq('publishing_status', currentStatus)
      .select('id')
      .maybeSingle();

    if (error) {
      console.error('[api/posts/[id]] DELETE failed:', redactSensitive(error));
      return NextResponse.json({ error: 'Failed to delete post item' }, { status: 500 });
    }
    if (!deleted) {
      return NextResponse.json(
        { error: 'Post status changed concurrently; cannot delete' },
        { status: 409 },
      );
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[api/posts/[id]] DELETE error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
