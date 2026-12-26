import { z } from 'zod';
import type { PublishingStatus } from '@/lib/db/types';

export const INSTAGRAM_MAX_CAPTION_LENGTH = 2200;

export const publishModeSchema = z.enum(['draft', 'scheduled', 'immediate']);
export const targetPlatformSchema = z.enum(['youtube', 'facebook', 'instagram']);
export const mediaTypeSchema = z.enum(['text', 'image', 'video', 'carousel', 'reel']);

const uuidSchema = z.string().uuid();
const INSTAGRAM_MEDIA_KINDS = new Set(['image', 'reel', 'carousel']);

export function buildInstagramCaption(
  caption?: string | null,
  hashtags?: string | null,
): string {
  const c = (caption ?? '').trim();
  const h = (hashtags ?? '').trim();
  if (c && h) return `${c}\n\n${h}`;
  return c || h;
}

export function isValidHttpUrl(val: string): boolean {
  const trimmed = val.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

interface ValidationIssue {
  path: (string | number)[];
  message: string;
}

function validateFacebookFields(params: {
  caption?: string | null;
  effectiveMedia?: string | null;
  options: Record<string, unknown>;
  requireContent: boolean;
}): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const rawLink = params.options?.link_url;
  let hasValidLink = false;

  if (rawLink !== undefined && rawLink !== null && rawLink !== '') {
    if (typeof rawLink !== 'string') {
      issues.push({
        path: ['platform_options', 'link_url'],
        message: 'Facebook link_url must be a valid http:// or https:// URL',
      });
    } else {
      const trimmed = rawLink.trim();
      if (trimmed.length > 0) {
        if (!isValidHttpUrl(trimmed)) {
          issues.push({
            path: ['platform_options', 'link_url'],
            message: 'Facebook link_url must be a valid http:// or https:// URL',
          });
        } else {
          hasValidLink = true;
        }
      }
    }
  }

  const hasCaption = typeof params.caption === 'string' && params.caption.trim().length > 0;
  if (params.requireContent && !hasCaption && !params.effectiveMedia && !hasValidLink) {
    issues.push({
      path: ['caption'],
      message: 'Facebook posts require a caption, media file, or valid link URL',
    });
  }

  return issues;
}

function validateInstagramFields(params: {
  caption?: string | null;
  effectiveMedia?: string | null;
  options: Record<string, unknown>;
  requireContent: boolean;
}): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const rawKind = params.options?.media_kind;
  const mediaKind = rawKind === undefined || rawKind === null ? 'image' : rawKind;

  if (typeof mediaKind !== 'string' || !INSTAGRAM_MEDIA_KINDS.has(mediaKind)) {
    issues.push({
      path: ['platform_options', 'media_kind'],
      message: 'Instagram media_kind must be image, reel, or carousel',
    });
  }

  const rawHashtags = params.options?.hashtags;
  if (rawHashtags !== undefined && rawHashtags !== null && typeof rawHashtags !== 'string') {
    issues.push({
      path: ['platform_options', 'hashtags'],
      message: 'Instagram hashtags must be a string',
    });
  }
  const hashtags = typeof rawHashtags === 'string' ? rawHashtags : null;
  if (buildInstagramCaption(params.caption, hashtags).length > INSTAGRAM_MAX_CAPTION_LENGTH) {
    issues.push({
      path: ['caption'],
      message: `Instagram caption and hashtags combined must be at most ${INSTAGRAM_MAX_CAPTION_LENGTH} characters`,
    });
  }

  const rawCarousel = params.options?.carousel_media_file_ids;
  const carouselProvided = rawCarousel !== undefined && rawCarousel !== null;
  const isValidUuidArray =
    Array.isArray(rawCarousel) &&
    rawCarousel.every((id) => typeof id === 'string' && uuidSchema.safeParse(id).success);

  if (carouselProvided && !isValidUuidArray) {
    issues.push({
      path: ['platform_options', 'carousel_media_file_ids'],
      message: 'Instagram carousel_media_file_ids must contain valid media UUIDs',
    });
  } else if (params.requireContent) {
    if (mediaKind === 'carousel') {
      if (!isValidUuidArray || rawCarousel.length < 2 || rawCarousel.length > 10) {
        issues.push({
          path: ['platform_options', 'carousel_media_file_ids'],
          message: 'Instagram carousel posts require 2 to 10 valid media files',
        });
      }
    } else if (mediaKind === 'image' || mediaKind === 'reel') {
      if (!params.effectiveMedia) {
        issues.push({
          path: ['media_file_id'],
          message: 'Instagram publishing requires a media file',
        });
      }
    }
  }

  return issues;
}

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

      const effectiveMedia = item.media_file_id ?? data.default_media_file_id ?? null;

      if (item.mode !== 'draft' && item.platform === 'youtube') {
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

      if (item.platform === 'facebook') {
        const issues = validateFacebookFields({
          caption: item.caption,
          effectiveMedia,
          options: item.platform_options ?? {},
          requireContent: item.mode !== 'draft',
        });
        for (const issue of issues) {
          ctx.addIssue({
            code: 'custom',
            path: ['platforms', idx, ...issue.path],
            message: issue.message,
          });
        }
      }

      if (item.platform === 'instagram') {
        const issues = validateInstagramFields({
          caption: item.caption,
          effectiveMedia,
          options: item.platform_options ?? {},
          requireContent: item.mode !== 'draft',
        });
        for (const issue of issues) {
          ctx.addIssue({
            code: 'custom',
            path: ['platforms', idx, ...issue.path],
            message: issue.message,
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
  return `lw_${globalThis.crypto.randomUUID().replace(/-/g, '')}`;
}

export function validateResultingPostPlatform(
  existing: {
    platform: string;
    publishing_status: PublishingStatus;
    title: string | null;
    caption?: string | null;
    media_file_id: string | null;
    scheduled_at: string | null;
    platform_options: Record<string, unknown> | null;
  },
  patch: PatchPostPlatformRequest,
): { ok: true } | { ok: false; error: string } {
  const action = patch.action ?? 'edit';
  if (action === 'cancel') return { ok: true };

  const effTitle = patch.title !== undefined ? patch.title : existing.title;
  const effCaption = patch.caption !== undefined ? patch.caption : (existing.caption ?? null);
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

  if (effStatus === 'scheduled' && !effSchedule) {
    return { ok: false, error: 'Scheduled status requires a scheduled_at timestamp' };
  }

  if (effStatus === 'scheduled' && existing.platform === 'youtube') {
    const trimmedTitle = typeof effTitle === 'string' ? effTitle.trim() : '';
    if (!trimmedTitle || trimmedTitle.length > 100) {
      return { ok: false, error: 'YouTube scheduled posts require a title (1-100 chars)' };
    }
    if (!effMedia) {
      return { ok: false, error: 'YouTube scheduled posts require a video media file' };
    }
  }

  if (existing.platform === 'facebook') {
    const issues = validateFacebookFields({
      caption: effCaption,
      effectiveMedia: effMedia,
      options: effOptions,
      requireContent: effStatus === 'scheduled',
    });
    if (issues.length > 0) {
      return { ok: false, error: issues[0].message };
    }
  }

  if (existing.platform === 'instagram') {
    const issues = validateInstagramFields({
      caption: effCaption,
      effectiveMedia: effMedia,
      options: effOptions,
      requireContent: effStatus === 'scheduled',
    });
    if (issues.length > 0) {
      return { ok: false, error: issues[0].message };
    }
  }

  return { ok: true };
}
