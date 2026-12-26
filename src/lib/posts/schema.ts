import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { PublishingStatus } from '@/lib/db/types';

export const publishModeSchema = z.enum(['draft', 'scheduled', 'immediate']);
export const targetPlatformSchema = z.enum(['youtube', 'facebook', 'instagram']);
export const mediaTypeSchema = z.enum(['text', 'image', 'video', 'carousel', 'reel']);

const platformItemSchema = z.object({
  social_account_id: z.string().uuid('Valid connected account ID required'),
  platform: targetPlatformSchema,
  mode: publishModeSchema,
  media_file_id: z.string().uuid().nullable().optional(),
  title: z.string().trim().max(100, 'Title must be at most 100 characters').nullable().optional(),
  caption: z.string().trim().max(5000).nullable().optional(),
  description: z.string().trim().max(5000).nullable().optional(),
  scheduled_at: z.string().datetime({ offset: true }).nullable().optional(),
  platform_options: z.record(z.string(), z.unknown()).optional().default({}),
});

export const createPostRequestSchema = z
  .object({
    content_name: z.string().trim().min(1, 'Content name is required').max(150),
    media_type: mediaTypeSchema,
    default_media_file_id: z.string().uuid().nullable().optional(),
    platforms: z.array(platformItemSchema).min(1, 'Select at least one platform account').max(10),
  })
  .superRefine((data, ctx) => {
    data.platforms.forEach((item, idx) => {
      if (item.mode === 'scheduled' && !item.scheduled_at) {
        ctx.addIssue({
          code: 'custom',
          path: ['platforms', idx, 'scheduled_at'],
          message: 'Scheduled posts require a scheduled_at timestamp',
        });
      }

      if (item.mode !== 'draft' && item.platform === 'youtube') {
        const effectiveMedia = item.media_file_id ?? data.default_media_file_id;
        if (!effectiveMedia) {
          ctx.addIssue({
            code: 'custom',
            path: ['platforms', idx, 'media_file_id'],
            message: 'YouTube publishing requires a video media file',
          });
        }
        if (!item.title || item.title.trim().length === 0) {
          ctx.addIssue({
            code: 'custom',
            path: ['platforms', idx, 'title'],
            message: 'YouTube publishing requires a video title',
          });
        }
        const privacy = item.platform_options?.privacy_status;
        if (
          privacy !== undefined &&
          !['public', 'unlisted', 'private'].includes(String(privacy))
        ) {
          ctx.addIssue({
            code: 'custom',
            path: ['platforms', idx, 'platform_options', 'privacy_status'],
            message: 'YouTube privacy_status must be public, unlisted, or private',
          });
        }
      }
    });
  });

export const patchPostPlatformSchema = z.object({
  action: z.enum(['edit', 'cancel', 'retry', 'publish_now']).optional().default('edit'),
  title: z.string().trim().max(100).nullable().optional(),
  caption: z.string().trim().max(5000).nullable().optional(),
  description: z.string().trim().max(5000).nullable().optional(),
  media_file_id: z.string().uuid().nullable().optional(),
  scheduled_at: z.string().datetime({ offset: true }).nullable().optional(),
  publishing_status: z.enum(['draft', 'scheduled']).optional(),
  platform_options: z.record(z.string(), z.unknown()).optional(),
});

export type CreatePostRequest = z.infer<typeof createPostRequestSchema>;
export type PatchPostPlatformRequest = z.infer<typeof patchPostPlatformSchema>;

export function canMutatePublishingStatus(
  status: PublishingStatus,
  action: 'edit' | 'cancel' | 'retry' | 'delete' | 'publish_now',
): boolean {
  if (status === 'published' || status === 'processing') {
    return false;
  }
  switch (action) {
    case 'edit':
      return status === 'draft' || status === 'scheduled' || status === 'failed';
    case 'cancel':
      return status === 'scheduled' || status === 'draft' || status === 'failed';
    case 'retry':
      return status === 'failed' || status === 'cancelled';
    case 'publish_now':
      return status === 'draft' || status === 'scheduled' || status === 'failed';
    case 'delete':
      return status === 'draft' || status === 'cancelled';
  }
}

export function computeRetryBackoffMinutes(attemptCount: number): number {
  const safeAttempt = Math.max(1, Math.floor(attemptCount));
  return Math.min(2 ** safeAttempt, 60);
}

export function generateIdempotencyKey(): string {
  return `lw_${randomUUID().replace(/-/g, '')}`;
}

export function validateResultingPostPlatform(
  existing: {
    platform: string;
    publishing_status: PublishingStatus;
    title: string | null;
    media_file_id: string | null;
    scheduled_at: string | null;
    platform_options: Record<string, unknown> | null;
  },
  patch: PatchPostPlatformRequest,
): { ok: true } | { ok: false; error: string } {
  const action = patch.action ?? 'edit';
  if (action === 'cancel') return { ok: true };

  const effTitle = patch.title !== undefined ? patch.title : existing.title;
  const effMedia = patch.media_file_id !== undefined ? patch.media_file_id : existing.media_file_id;
  const effSchedule =
    action === 'retry' || action === 'publish_now'
      ? new Date().toISOString()
      : patch.scheduled_at !== undefined
        ? patch.scheduled_at
        : existing.scheduled_at;
  const effOptions =
    patch.platform_options !== undefined ? patch.platform_options : (existing.platform_options ?? {});
  const effStatus: PublishingStatus =
    action === 'retry' || action === 'publish_now'
      ? 'scheduled'
      : (patch.publishing_status ?? existing.publishing_status);

  if (existing.platform === 'youtube') {
    const privacy = effOptions?.privacy_status;
    if (privacy !== undefined && !['public', 'unlisted', 'private'].includes(String(privacy))) {
      return { ok: false, error: 'YouTube privacy_status must be public, unlisted, or private' };
    }
  }

  if (effStatus === 'scheduled') {
    if (!effSchedule) {
      return { ok: false, error: 'Scheduled status requires a scheduled_at timestamp' };
    }
    if (existing.platform === 'youtube') {
      const trimmedTitle = typeof effTitle === 'string' ? effTitle.trim() : '';
      if (!trimmedTitle || trimmedTitle.length > 100) {
        return { ok: false, error: 'YouTube scheduled posts require a title (1-100 chars)' };
      }
      if (!effMedia) {
        return { ok: false, error: 'YouTube scheduled posts require a video media file' };
      }
    }
  }

  return { ok: true };
}
