import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { canMutatePublishingStatus, patchPostPlatformSchema } from '@/lib/posts/schema';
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
      if (existing.platform === 'youtube' && (!existing.title || !existing.media_file_id)) {
        return NextResponse.json(
          { error: 'YouTube publishing requires both a title and video media file' },
          { status: 400 },
        );
      }
      updatePatch = {
        publishing_status: 'scheduled',
        scheduled_at: nowIso,
        next_retry_at: null,
        error_message: null,
      };
      shouldTriggerImmediate = true;
    } else {
      updatePatch = {};
      if (parsed.data.title !== undefined) updatePatch.title = parsed.data.title;
      if (parsed.data.caption !== undefined) updatePatch.caption = parsed.data.caption;
      if (parsed.data.description !== undefined) updatePatch.description = parsed.data.description;
      if (parsed.data.media_file_id !== undefined) updatePatch.media_file_id = parsed.data.media_file_id;
      if (parsed.data.scheduled_at !== undefined) updatePatch.scheduled_at = parsed.data.scheduled_at;
      if (parsed.data.platform_options !== undefined) {
        updatePatch.platform_options = parsed.data.platform_options;
      }
      if (parsed.data.publishing_status !== undefined) {
        const nextStatus = parsed.data.publishing_status;
        if (nextStatus === 'scheduled') {
          const effTitle = (parsed.data.title ?? existing.title)?.trim();
          const effMedia = parsed.data.media_file_id ?? existing.media_file_id;
          const effSchedule = parsed.data.scheduled_at ?? existing.scheduled_at;
          if (!effSchedule) {
            return NextResponse.json(
              { error: 'Scheduled status requires a scheduled_at timestamp' },
              { status: 400 },
            );
          }
          if (existing.platform === 'youtube' && (!effTitle || !effMedia)) {
            return NextResponse.json(
              { error: 'YouTube scheduled posts require a title and video media file' },
              { status: 400 },
            );
          }
        }
        updatePatch.publishing_status = nextStatus;
      }
    }

    const { data: updated, error: updErr } = await supabase
      .from('post_platforms')
      .update(updatePatch)
      .eq('id', id)
      .eq('user_id', session.user.id)
      .select('*')
      .single();

    if (updErr || !updated) {
      console.error('[api/posts/[id]] PATCH failed:', redactSensitive(updErr));
      return NextResponse.json({ error: 'Failed to update post item' }, { status: 500 });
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

    if (!canMutatePublishingStatus(existing.publishing_status as PublishingStatus, 'delete')) {
      return NextResponse.json(
        { error: `Only draft or cancelled posts can be deleted (current: ${existing.publishing_status})` },
        { status: 409 },
      );
    }

    const { error } = await supabase
      .from('post_platforms')
      .delete()
      .eq('id', id)
      .eq('user_id', session.user.id);

    if (error) {
      console.error('[api/posts/[id]] DELETE failed:', redactSensitive(error));
      return NextResponse.json({ error: 'Failed to delete post item' }, { status: 500 });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error('[api/posts/[id]] DELETE error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
