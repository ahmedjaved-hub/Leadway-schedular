export const YOUTUBE_UPLOAD_SCOPE = 'https://www.googleapis.com/auth/youtube.upload';
export const YOUTUBE_SCOPES = [
  YOUTUBE_UPLOAD_SCOPE,
  'https://www.googleapis.com/auth/youtube.readonly',
  'https://www.googleapis.com/auth/youtube.force-ssl',
  'https://www.googleapis.com/auth/yt-analytics.readonly',
  'openid',
  'email',
  'profile',
].join(' ');

export const YOUTUBE_STATE_COOKIE = 'leadway_yt_state';

export const YOUTUBE_CATEGORIES = [
  { id: '22', label: 'People & Blogs' },
  { id: '28', label: 'Science & Technology' },
  { id: '27', label: 'Education' },
  { id: '24', label: 'Entertainment' },
  { id: '26', label: 'Howto & Style' },
  { id: '20', label: 'Gaming' },
  { id: '10', label: 'Music' },
  { id: '25', label: 'News & Politics' },
  { id: '17', label: 'Sports' },
  { id: '1', label: 'Film & Animation' },
] as const;

export interface YouTubeChannelInfo {
  channelId: string;
  title: string;
  handle: string | null;
  thumbnailUrl: string | null;
  subscriberCount: number | null;
  videoCount: number | null;
  viewCount: number | null;
}

export function hasYouTubeUploadScope(scopeString: string | null | undefined): boolean {
  if (!scopeString) return false;
  const scopes = scopeString.split(/\s+/);
  return (
    scopes.includes(YOUTUBE_UPLOAD_SCOPE) ||
    scopes.includes('https://www.googleapis.com/auth/youtube')
  );
}

export function buildYouTubeAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', YOUTUBE_SCOPES);
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('state', params.state);
  return url.toString();
}

function parseOptionalInt(val: string | undefined): number | null {
  if (!val) return null;
  const n = Number.parseInt(val, 10);
  return Number.isFinite(n) ? n : null;
}

export async function fetchMyYouTubeChannels(
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<YouTubeChannelInfo[]> {
  const res = await fetchImpl(
    'https://youtube.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true',
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );

  if (!res.ok) {
    throw new Error(`YouTube channels.list failed (${res.status})`);
  }

  const data = (await res.json()) as {
    items?: Array<{
      id?: string;
      snippet?: {
        title?: string;
        customUrl?: string;
        thumbnails?: { default?: { url?: string } };
      };
      statistics?: {
        subscriberCount?: string;
        videoCount?: string;
        viewCount?: string;
      };
    }>;
  };

  const items = (data.items ?? []).filter((item) => Boolean(item.id));
  if (items.length === 0) {
    throw new Error('No YouTube channel found for this Google account');
  }

  return items.map((item) => ({
    channelId: item.id as string,
    title: item.snippet?.title || 'YouTube Channel',
    handle: item.snippet?.customUrl || null,
    thumbnailUrl: item.snippet?.thumbnails?.default?.url || null,
    subscriberCount: parseOptionalInt(item.statistics?.subscriberCount),
    videoCount: parseOptionalInt(item.statistics?.videoCount),
    viewCount: parseOptionalInt(item.statistics?.viewCount),
  }));
}
