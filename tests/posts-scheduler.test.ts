import { describe, expect, it } from 'vitest';
import {
  canMutatePublishingStatus,
  computeRetryBackoffMinutes,
  createPostRequestSchema,
  validateResultingPostPlatform,
} from '@/lib/posts/schema';
import { utcIsoToZonedInput, zonedLocalToUtcIso } from '@/lib/posts/time';

const ACCOUNT_UUID = '11111111-1111-4111-8111-111111111111';
const MEDIA_UUID = '22222222-2222-4222-8222-222222222222';

describe('posts scheduler validation & state guards', () => {
  it('rejects scheduled YouTube posts missing title, video media, or exceeding 100-char title', () => {
    const missingMedia = createPostRequestSchema.safeParse({
      content_name: 'Launch Video',
      media_type: 'video',
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'youtube',
          mode: 'scheduled',
          scheduled_at: '2026-12-30T10:00:00.000Z',
          title: 'My Video',
        },
      ],
    });
    expect(missingMedia.success).toBe(false);

    const longTitle = createPostRequestSchema.safeParse({
      content_name: 'Launch Video',
      media_type: 'video',
      default_media_file_id: MEDIA_UUID,
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'youtube',
          mode: 'immediate',
          title: 'x'.repeat(101),
        },
      ],
    });
    expect(longTitle.success).toBe(false);

    const validScheduled = createPostRequestSchema.safeParse({
      content_name: 'Launch Video',
      media_type: 'video',
      default_media_file_id: MEDIA_UUID,
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'youtube',
          mode: 'scheduled',
          scheduled_at: '2026-12-30T10:00:00.000Z',
          title: 'Leadway Launch Demo',
          description: 'Walkthrough',
          platform_options: { privacy_status: 'unlisted', category_id: '28', tags: ['leadway'] },
        },
      ],
    });
    expect(validScheduled.success).toBe(true);
  });

  it('allows incomplete YouTube drafts without title or video media', () => {
    const draft = createPostRequestSchema.safeParse({
      content_name: 'WIP Idea',
      media_type: 'video',
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'youtube',
          mode: 'draft',
        },
      ],
    });
    expect(draft.success).toBe(true);
  });

  it('blocks editing, cancelling, or deleting published/processing jobs and gates retries', () => {
    expect(canMutatePublishingStatus('published', 'edit')).toBe(false);
    expect(canMutatePublishingStatus('published', 'cancel')).toBe(false);
    expect(canMutatePublishingStatus('published', 'delete')).toBe(false);
    expect(canMutatePublishingStatus('processing', 'edit')).toBe(false);
    expect(canMutatePublishingStatus('processing', 'cancel')).toBe(false);
    expect(canMutatePublishingStatus('scheduled', 'edit')).toBe(true);
    expect(canMutatePublishingStatus('scheduled', 'cancel')).toBe(true);
    expect(canMutatePublishingStatus('draft', 'delete')).toBe(true);
    expect(canMutatePublishingStatus('cancelled', 'delete')).toBe(true);
    expect(canMutatePublishingStatus('failed', 'retry')).toBe(true);
    expect(canMutatePublishingStatus('scheduled', 'retry')).toBe(false);
  });

  it('computes bounded exponential retry backoff (2^attempt minutes, capped at 60)', () => {
    expect(computeRetryBackoffMinutes(1)).toBe(2);
    expect(computeRetryBackoffMinutes(2)).toBe(4);
    expect(computeRetryBackoffMinutes(3)).toBe(8);
    expect(computeRetryBackoffMinutes(4)).toBe(16);
    expect(computeRetryBackoffMinutes(5)).toBe(32);
    expect(computeRetryBackoffMinutes(6)).toBe(60);
    expect(computeRetryBackoffMinutes(10)).toBe(60);
  });

  it('converts Asia/Karachi wall-clock time to UTC ISO and back accurately', () => {
    const utc = zonedLocalToUtcIso('2026-12-30T18:00', 'Asia/Karachi');
    expect(utc).toBe('2026-12-30T13:00:00.000Z');
    expect(utcIsoToZonedInput(utc, 'Asia/Karachi')).toBe('2026-12-30T18:00');
  });

  it('rejects PATCH edits that clear required title/media/schedule on scheduled YouTube posts', () => {
    const existing = {
      platform: 'youtube' as const,
      publishing_status: 'scheduled' as const,
      title: 'Valid Title',
      media_file_id: MEDIA_UUID,
      scheduled_at: '2026-12-30T13:00:00.000Z',
      platform_options: { privacy_status: 'unlisted' },
    };

    expect(
      validateResultingPostPlatform(existing, { action: 'edit', title: null }).ok,
    ).toBe(false);
    expect(
      validateResultingPostPlatform(existing, { action: 'edit', media_file_id: null }).ok,
    ).toBe(false);
    expect(
      validateResultingPostPlatform(existing, { action: 'edit', scheduled_at: null }).ok,
    ).toBe(false);
    expect(
      validateResultingPostPlatform(existing, {
        action: 'edit',
        platform_options: { privacy_status: 'friends_only' },
      }).ok,
    ).toBe(false);
    expect(
      validateResultingPostPlatform(existing, { action: 'edit', title: 'Updated Title' }).ok,
    ).toBe(true);
  });
});
