import { describe, expect, it } from 'vitest';
import {
  YOUTUBE_SCOPES,
  YOUTUBE_UPLOAD_SCOPE,
  buildYouTubeAuthUrl,
  classifyYouTubeCallbackError,
  fetchMyYouTubeChannels,
  hasYouTubeUploadScope,
} from '@/lib/google/youtube';

describe('YouTube OAuth & channel helpers', () => {
  it('builds Google OAuth authorize URL with verified YouTube scopes and offline consent', () => {
    const url = new URL(
      buildYouTubeAuthUrl({
        clientId: 'cid.apps.googleusercontent.com',
        redirectUri: 'https://leadway.vercel.app/api/oauth/google/youtube/callback',
        state: 'yt-state',
      }),
    );
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('scope')).toBe(YOUTUBE_SCOPES);
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('state')).toBe('yt-state');
  });

  it('verifies youtube.upload scope was granted under granular consent', () => {
    expect(hasYouTubeUploadScope(`openid email ${YOUTUBE_UPLOAD_SCOPE}`)).toBe(true);
    expect(hasYouTubeUploadScope('openid email https://www.googleapis.com/auth/youtube.readonly')).toBe(false);
    expect(hasYouTubeUploadScope('')).toBe(false);
  });

  it('parses owned YouTube channels from channels.list?mine=true and rejects empty channel list', async () => {
    const okFetch = async () =>
      new Response(
        JSON.stringify({
          items: [
            {
              id: 'UC_abc123',
              snippet: { title: 'Leadway Tech', customUrl: '@leadwaytech', thumbnails: { default: { url: 'https://img/1.jpg' } } },
              statistics: { subscriberCount: '1250', videoCount: '42', viewCount: '98000' },
            },
          ],
        }),
        { status: 200 },
      );

    const channels = await fetchMyYouTubeChannels('ya29.tok', okFetch as typeof fetch);
    expect(channels).toHaveLength(1);
    expect(channels[0]).toMatchObject({
      channelId: 'UC_abc123',
      title: 'Leadway Tech',
      handle: '@leadwaytech',
      subscriberCount: 1250,
    });

    const emptyFetch = async () => new Response(JSON.stringify({ items: [] }), { status: 200 });
    await expect(fetchMyYouTubeChannels('ya29.tok', emptyFetch as typeof fetch)).rejects.toThrow(
      /No YouTube channel/i,
    );
  });

  it('classifies YouTube callback errors into safe user-facing error codes', () => {
    expect(classifyYouTubeCallbackError(new Error('No YouTube channel found for this Google account'))).toBe(
      'no_youtube_channel',
    );
    expect(classifyYouTubeCallbackError(new Error('YouTube channels.list failed (403: accessNotConfigured)'))).toBe(
      'youtube_api_disabled',
    );
    expect(classifyYouTubeCallbackError(new Error('YouTube channels.list failed (403: insufficientPermissions)'))).toBe(
      'missing_youtube_readonly_scope',
    );
    expect(classifyYouTubeCallbackError(new Error('Google token exchange failed (400)'))).toBe(
      'google_token_exchange_failed',
    );
  });
});
