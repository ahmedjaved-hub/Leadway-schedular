import { describe, expect, it } from 'vitest';
import {
  INSTAGRAM_MAX_CAPTION_LENGTH,
  buildInstagramCaption,
  createPostRequestSchema,
  isValidHttpUrl,
  validateResultingPostPlatform,
} from '@/lib/posts/schema';

const ACCOUNT_UUID = '11111111-1111-4111-8111-111111111111';
const MEDIA_1 = '22222222-2222-4222-8222-222222222221';
const MEDIA_2 = '22222222-2222-4222-8222-222222222222';
const MAKE_UUIDS = (count: number) =>
  Array.from({ length: count }, (_, i) => `33333333-3333-4333-8333-3333333333${String(i).padStart(2, '0')}`);

const FUTURE_ISO = '2026-12-30T10:00:00.000Z';

describe('posts schema helpers', () => {
  it('exposes INSTAGRAM_MAX_CAPTION_LENGTH and combines caption + hashtags cleanly', () => {
    expect(INSTAGRAM_MAX_CAPTION_LENGTH).toBe(2200);
    expect(buildInstagramCaption('  Hello world  ', '  #leadway #meta  ')).toBe(
      'Hello world\n\n#leadway #meta',
    );
    expect(buildInstagramCaption('  Hello only  ', '')).toBe('Hello only');
    expect(buildInstagramCaption(null, '  #onlytags  ')).toBe('#onlytags');
    expect(buildInstagramCaption('   ', '   ')).toBe('');
    expect(buildInstagramCaption(undefined, undefined)).toBe('');
  });

  it('validates strict http/https URLs only', () => {
    expect(isValidHttpUrl('https://example.com/post?a=1')).toBe(true);
    expect(isValidHttpUrl('http://leadway.local/page')).toBe(true);
    expect(isValidHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isValidHttpUrl('ftp://example.com/file')).toBe(false);
    expect(isValidHttpUrl('data:text/html,<h1>x</h1>')).toBe(false);
    expect(isValidHttpUrl('example.com')).toBe(false);
    expect(isValidHttpUrl('')).toBe(false);
    expect(isValidHttpUrl('   ')).toBe(false);
  });
});

describe('Facebook createPostRequestSchema validation', () => {
  it('accepts scheduled text-only, link-only, and media-only Facebook posts', () => {
    const textOnly = createPostRequestSchema.safeParse({
      content_name: 'FB Text',
      media_type: 'text',
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'facebook',
          mode: 'scheduled',
          scheduled_at: FUTURE_ISO,
          caption: 'Big announcement today!',
        },
      ],
    });
    expect(textOnly.success).toBe(true);

    const linkOnly = createPostRequestSchema.safeParse({
      content_name: 'FB Link',
      media_type: 'text',
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'facebook',
          mode: 'scheduled',
          scheduled_at: FUTURE_ISO,
          platform_options: { link_url: 'https://example.com/launch' },
        },
      ],
    });
    expect(linkOnly.success).toBe(true);

    const mediaOnly = createPostRequestSchema.safeParse({
      content_name: 'FB Photo',
      media_type: 'image',
      default_media_file_id: MEDIA_1,
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'facebook',
          mode: 'immediate',
        },
      ],
    });
    expect(mediaOnly.success).toBe(true);
  });

  it('rejects empty non-draft Facebook posts and invalid link URLs', () => {
    const emptyNonDraft = createPostRequestSchema.safeParse({
      content_name: 'Empty FB',
      media_type: 'text',
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'facebook',
          mode: 'scheduled',
          scheduled_at: FUTURE_ISO,
        },
      ],
    });
    expect(emptyNonDraft.success).toBe(false);

    const badLink = createPostRequestSchema.safeParse({
      content_name: 'Bad Link FB',
      media_type: 'text',
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'facebook',
          mode: 'scheduled',
          scheduled_at: FUTURE_ISO,
          caption: 'Check this out',
          platform_options: { link_url: 'javascript:alert(1)' },
        },
      ],
    });
    expect(badLink.success).toBe(false);

    const badLinkDraft = createPostRequestSchema.safeParse({
      content_name: 'Bad Link Draft',
      media_type: 'text',
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'facebook',
          mode: 'draft',
          platform_options: { link_url: 'ftp://files.example.com/a.zip' },
        },
      ],
    });
    expect(badLinkDraft.success).toBe(false);
  });

  it('allows empty Facebook drafts without content', () => {
    const draft = createPostRequestSchema.safeParse({
      content_name: 'FB WIP',
      media_type: 'text',
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'facebook',
          mode: 'draft',
        },
      ],
    });
    expect(draft.success).toBe(true);
  });
});

describe('Instagram createPostRequestSchema validation', () => {
  it('accepts valid Instagram image (default & explicit) and reel posts', () => {
    const defaultImage = createPostRequestSchema.safeParse({
      content_name: 'IG Photo',
      media_type: 'image',
      default_media_file_id: MEDIA_1,
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'instagram',
          mode: 'scheduled',
          scheduled_at: FUTURE_ISO,
          caption: 'Fresh shot',
          platform_options: { hashtags: '#leadway #design' },
        },
      ],
    });
    expect(defaultImage.success).toBe(true);

    const reel = createPostRequestSchema.safeParse({
      content_name: 'IG Reel',
      media_type: 'reel',
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'instagram',
          mode: 'immediate',
          media_file_id: MEDIA_2,
          caption: 'Quick walkthrough',
          platform_options: { media_kind: 'reel' },
        },
      ],
    });
    expect(reel.success).toBe(true);
  });

  it('rejects non-draft Instagram image/reel without media and invalid media_kind', () => {
    const missingMedia = createPostRequestSchema.safeParse({
      content_name: 'IG Missing Media',
      media_type: 'image',
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'instagram',
          mode: 'scheduled',
          scheduled_at: FUTURE_ISO,
          caption: 'No image attached',
          platform_options: { media_kind: 'image' },
        },
      ],
    });
    expect(missingMedia.success).toBe(false);

    const badKind = createPostRequestSchema.safeParse({
      content_name: 'IG Story',
      media_type: 'image',
      default_media_file_id: MEDIA_1,
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'instagram',
          mode: 'draft',
          platform_options: { media_kind: 'story' },
        },
      ],
    });
    expect(badKind.success).toBe(false);
  });

  it('validates Instagram carousel bounds (2-10 valid UUIDs)', () => {
    const oneItem = createPostRequestSchema.safeParse({
      content_name: 'IG Carousel 1',
      media_type: 'carousel',
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'instagram',
          mode: 'scheduled',
          scheduled_at: FUTURE_ISO,
          platform_options: { media_kind: 'carousel', carousel_media_file_ids: MAKE_UUIDS(1) },
        },
      ],
    });
    expect(oneItem.success).toBe(false);

    const twoItems = createPostRequestSchema.safeParse({
      content_name: 'IG Carousel 2',
      media_type: 'carousel',
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'instagram',
          mode: 'scheduled',
          scheduled_at: FUTURE_ISO,
          platform_options: { media_kind: 'carousel', carousel_media_file_ids: MAKE_UUIDS(2) },
        },
      ],
    });
    expect(twoItems.success).toBe(true);

    const tenItems = createPostRequestSchema.safeParse({
      content_name: 'IG Carousel 10',
      media_type: 'carousel',
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'instagram',
          mode: 'immediate',
          platform_options: { media_kind: 'carousel', carousel_media_file_ids: MAKE_UUIDS(10) },
        },
      ],
    });
    expect(tenItems.success).toBe(true);

    const elevenItems = createPostRequestSchema.safeParse({
      content_name: 'IG Carousel 11',
      media_type: 'carousel',
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'instagram',
          mode: 'immediate',
          platform_options: { media_kind: 'carousel', carousel_media_file_ids: MAKE_UUIDS(11) },
        },
      ],
    });
    expect(elevenItems.success).toBe(false);

    const nonUuidItem = createPostRequestSchema.safeParse({
      content_name: 'IG Carousel Bad UUID',
      media_type: 'carousel',
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'instagram',
          mode: 'scheduled',
          scheduled_at: FUTURE_ISO,
          platform_options: {
            media_kind: 'carousel',
            carousel_media_file_ids: [MEDIA_1, 'not-a-uuid'],
          },
        },
      ],
    });
    expect(nonUuidItem.success).toBe(false);
  });

  it('enforces combined 2,200-char caption + hashtags limit on both drafts and non-drafts', () => {
    const exact2200 = createPostRequestSchema.safeParse({
      content_name: 'IG 2200 exact',
      media_type: 'image',
      default_media_file_id: MEDIA_1,
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'instagram',
          mode: 'scheduled',
          scheduled_at: FUTURE_ISO,
          caption: 'a'.repeat(2000),
          platform_options: { hashtags: 'b'.repeat(198) }, // 2000 + 2 (\n\n) + 198 = 2200
        },
      ],
    });
    expect(exact2200.success).toBe(true);

    const over2200Draft = createPostRequestSchema.safeParse({
      content_name: 'IG 2201 draft',
      media_type: 'image',
      platforms: [
        {
          social_account_id: ACCOUNT_UUID,
          platform: 'instagram',
          mode: 'draft',
          caption: 'a'.repeat(2000),
          platform_options: { hashtags: 'b'.repeat(199) }, // 2000 + 2 + 199 = 2201
        },
      ],
    });
    expect(over2200Draft.success).toBe(false);
  });
});

describe('validateResultingPostPlatform PATCH bypass prevention', () => {
  it('enforces Facebook link_url format and non-empty scheduled content on PATCH', () => {
    const existingFb = {
      platform: 'facebook',
      publishing_status: 'scheduled' as const,
      title: null,
      caption: 'Hello Page',
      media_file_id: null,
      scheduled_at: FUTURE_ISO,
      platform_options: {},
    };

    // Clearing caption with no media/link must fail
    expect(
      validateResultingPostPlatform(existingFb, { action: 'edit', caption: '' }).ok,
    ).toBe(false);

    // Clearing caption while adding valid link_url succeeds
    expect(
      validateResultingPostPlatform(existingFb, {
        action: 'edit',
        caption: null,
        platform_options: { link_url: 'https://example.com' },
      }).ok,
    ).toBe(true);

    // Invalid link_url fails even on draft
    expect(
      validateResultingPostPlatform(
        { ...existingFb, publishing_status: 'draft', scheduled_at: null },
        { action: 'edit', platform_options: { link_url: 'not-a-url' } },
      ).ok,
    ).toBe(false);

    // publish_now on empty draft fails
    expect(
      validateResultingPostPlatform(
        { ...existingFb, publishing_status: 'draft', caption: null, scheduled_at: null },
        { action: 'publish_now' },
      ).ok,
    ).toBe(false);
  });

  it('enforces Instagram media_kind, 2,200-char combined limit, and media/carousel rules on PATCH', () => {
    const existingIgImage = {
      platform: 'instagram',
      publishing_status: 'scheduled' as const,
      title: null,
      caption: 'Initial caption',
      media_file_id: MEDIA_1,
      scheduled_at: FUTURE_ISO,
      platform_options: { media_kind: 'image', hashtags: '#leadway' },
    };

    // Clearing media on scheduled image post fails
    expect(
      validateResultingPostPlatform(existingIgImage, { action: 'edit', media_file_id: null }).ok,
    ).toBe(false);

    // Invalid media_kind fails
    expect(
      validateResultingPostPlatform(existingIgImage, {
        action: 'edit',
        platform_options: { media_kind: 'igtv' },
      }).ok,
    ).toBe(false);

    // Combined existing caption + patched hashtags > 2200 fails
    expect(
      validateResultingPostPlatform(existingIgImage, {
        action: 'edit',
        platform_options: { media_kind: 'image', hashtags: 'h'.repeat(2190) },
      }).ok,
    ).toBe(false);

    // Combined patched caption + existing hashtags > 2200 fails
    expect(
      validateResultingPostPlatform(existingIgImage, {
        action: 'edit',
        caption: 'c'.repeat(2195),
      }).ok,
    ).toBe(false);

    // Valid edit succeeds
    expect(
      validateResultingPostPlatform(existingIgImage, {
        action: 'edit',
        caption: 'Updated caption',
        platform_options: { media_kind: 'image', hashtags: '#updated' },
      }).ok,
    ).toBe(true);

    // Carousel PATCH checks
    const existingCarousel = {
      platform: 'instagram',
      publishing_status: 'scheduled' as const,
      title: null,
      caption: 'Slides',
      media_file_id: MEDIA_1,
      scheduled_at: FUTURE_ISO,
      platform_options: {
        media_kind: 'carousel',
        carousel_media_file_ids: MAKE_UUIDS(3),
      },
    };

    // Reducing carousel to 1 item fails
    expect(
      validateResultingPostPlatform(existingCarousel, {
        action: 'edit',
        platform_options: { media_kind: 'carousel', carousel_media_file_ids: MAKE_UUIDS(1) },
      }).ok,
    ).toBe(false);

    // Expanding carousel to 11 items fails
    expect(
      validateResultingPostPlatform(existingCarousel, {
        action: 'edit',
        platform_options: { media_kind: 'carousel', carousel_media_file_ids: MAKE_UUIDS(11) },
      }).ok,
    ).toBe(false);

    // Preserving valid carousel items while adding hashtags succeeds
    expect(
      validateResultingPostPlatform(existingCarousel, {
        action: 'edit',
        caption: 'Updated slides',
        platform_options: {
          media_kind: 'carousel',
          carousel_media_file_ids: MAKE_UUIDS(3),
          hashtags: '#carousel',
        },
      }).ok,
    ).toBe(true);
  });
});
