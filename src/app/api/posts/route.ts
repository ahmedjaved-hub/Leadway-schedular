import { NextResponse } from 'next/server';
import { requireOwnerSession } from '@/lib/auth/owner-guard';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { createPostRequestSchema, generateIdempotencyKey } from '@/lib/posts/schema';
import { triggerN8nWebhook } from '@/lib/n8n/trigger';
import { redactSensitive } from '@/lib/security/redaction';

export async function GET(request: Request) {
  try {
    const session = await requireOwnerSession();
    if (!session.ok) {
      return NextResponse.json({ error: session.error }, { status: session.status });
    }

    const url = new URL(request.url);
    const status = url.searchParams.get('status');
    const platform = url.searchParams.get('platform');
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');

    const supabase = await createServerSupabaseClient();
    let query = supabase
      .from('post_platforms')
      .select(
        `
        *,
        scheduled_posts!inner(id, content_name, media_type, default_media_file_id),
        social_accounts(id, platform, account_name, username, connection_status),
        media_files(id, file_name, mime_type, file_size, google_drive_file_id)
      `,
      )
      .eq('user_id', session.user.id)
      .order('scheduled_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .limit(200);

    if (status && status !== 'all') {
      query = query.eq('publishing_status', status);
    }
    if (platform && platform !== 'all') {
      query = query.eq('platform', platform);
    }
    if (from) {
      query = query.gte('scheduled_at', from);
    }
    if (to) {
      query = query.lte('scheduled_at', to);
    }

    const { data, error } = await query;
    if (error) {
      console.error('[api/posts] GET failed:', redactSensitive(error));
      return NextResponse.json({ error: 'Failed to load posts' }, { status: 500 });
    }

    return NextResponse.json({ items: data ?? [] });
  } catch (err) {
    console.error('[api/posts] GET error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function POST(request: Request) {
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

    const parsed = createPostRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message || 'Validation failed', issues: parsed.error.issues },
        { status: 400 },
      );
    }

    const supabase = await createServerSupabaseClient();
    const accountIds = [...new Set(parsed.data.platforms.map((p) => p.social_account_id))];
    const { data: accounts, error: accErr } = await supabase
      .from('social_accounts')
      .select('id, platform')
      .eq('user_id', session.user.id)
      .in('id', accountIds);

    if (accErr) {
      return NextResponse.json({ error: 'Failed to verify connected accounts' }, { status: 500 });
    }

    const accById = new Map((accounts ?? []).map((a) => [a.id, a.platform]));
    for (const item of parsed.data.platforms) {
      if (accById.get(item.social_account_id) !== item.platform) {
        return NextResponse.json(
          { error: `Selected account does not match platform "${item.platform}"` },
          { status: 400 },
        );
      }
    }

    const referencedMediaIds = new Set<string>();
    if (parsed.data.default_media_file_id) {
      referencedMediaIds.add(parsed.data.default_media_file_id);
    }
    for (const item of parsed.data.platforms) {
      if (item.media_file_id) {
        referencedMediaIds.add(item.media_file_id);
      }
      const carouselIds = item.platform_options?.carousel_media_file_ids;
      if (Array.isArray(carouselIds)) {
        for (const cid of carouselIds) {
          if (typeof cid === 'string') referencedMediaIds.add(cid);
        }
      }
    }

    const allMediaIds = [...referencedMediaIds];
    if (allMediaIds.length > 0) {
      const { data: mediaRows, error: mediaErr } = await supabase
        .from('media_files')
        .select('id')
        .eq('user_id', session.user.id)
        .in('id', allMediaIds);

      if (mediaErr) {
        return NextResponse.json({ error: 'Failed to verify referenced media files' }, { status: 500 });
      }
      if ((mediaRows ?? []).length !== allMediaIds.length) {
        return NextResponse.json(
          { error: 'One or more referenced media files were not found' },
          { status: 400 },
        );
      }
    }

    const { data: post, error: postErr } = await supabase
      .from('scheduled_posts')
      .insert({
        user_id: session.user.id,
        content_name: parsed.data.content_name,
        media_type: parsed.data.media_type,
        default_media_file_id: parsed.data.default_media_file_id ?? null,
      })
      .select('*')
      .single();

    if (postErr || !post) {
      console.error('[api/posts] scheduled_posts insert failed:', redactSensitive(postErr));
      return NextResponse.json({ error: 'Failed to create post' }, { status: 500 });
    }

    const nowIso = new Date().toISOString();
    const platformRows = parsed.data.platforms.map((item) => ({
      user_id: session.user.id,
      post_id: post.id,
      social_account_id: item.social_account_id,
      platform: item.platform,
      media_file_id: item.media_file_id ?? parsed.data.default_media_file_id ?? null,
      caption: item.caption ?? null,
      title: item.title ?? null,
      description: item.description ?? null,
      platform_options: item.platform_options ?? {},
      scheduled_at:
        item.mode === 'immediate'
          ? nowIso
          : item.mode === 'scheduled'
            ? (item.scheduled_at ?? null)
            : null,
      publishing_status: item.mode === 'draft' ? 'draft' : 'scheduled',
      idempotency_key: generateIdempotencyKey(),
    }));

    const { data: createdPlatforms, error: ppErr } = await supabase
      .from('post_platforms')
      .insert(platformRows)
      .select('*');

    if (ppErr || !createdPlatforms) {
      console.error('[api/posts] post_platforms insert failed:', redactSensitive(ppErr));
      await supabase.from('scheduled_posts').delete().eq('id', post.id);
      return NextResponse.json({ error: 'Failed to create platform publishing jobs' }, { status: 500 });
    }

    await supabase.from('publishing_logs').insert(
      createdPlatforms.map((row) => ({
        user_id: session.user.id,
        post_platform_id: row.id,
        workflow_name: 'dashboard',
        action: row.publishing_status === 'draft' ? 'draft_created' : 'post_scheduled',
        status: 'ok',
        response: { platform: row.platform, scheduled_at: row.scheduled_at },
      })),
    );

    const hasImmediate = parsed.data.platforms.some((p) => p.mode === 'immediate');
    let triggerResult: { ok: boolean; error?: string } | null = null;
    if (hasImmediate) {
      // Non-blocking fast kick; if VPS is restarting, 1-min WF3 schedule still picks up due rows.
      triggerResult = await triggerN8nWebhook('/webhook/leadway-publish-now', {
        postId: post.id,
        reason: 'immediate_publish',
      });
    }

    return NextResponse.json(
      { post, platforms: createdPlatforms, immediateTrigger: triggerResult },
      { status: 201 },
    );
  } catch (err) {
    console.error('[api/posts] POST error:', redactSensitive(err));
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
