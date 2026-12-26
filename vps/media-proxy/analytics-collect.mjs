import {
  fetchGoogleAccountTokens,
  refreshGoogleAccountToken,
} from './google-auth.mjs';
import {
  callMetaGraph,
  fetchMetaAccountCredentials,
  getMetaGraphVersion,
  makeSourceError,
  scrubLogText,
} from './meta-auth.mjs';
import { requireSupabaseEnv, supabaseRest } from './inbox-sync.mjs';

const SUPPORTED_PLATFORMS = new Set(['youtube', 'facebook', 'instagram']);
const DATE_RANGE_DAYS = {
  today: 0,
  '7d': 6,
  '30d': 29,
  '90d': 89,
};

function toFiniteNum(val) {
  if (val === null || val === undefined || typeof val === 'boolean') {
    return null;
  }
  if (typeof val === 'string' && val.trim() === '') {
    return null;
  }
  const n = typeof val === 'number' ? val : Number(val);
  return Number.isFinite(n) ? n : null;
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

function computeDateWindow(dateRange, now = new Date()) {
  const safeDateRange = Object.prototype.hasOwnProperty.call(DATE_RANGE_DAYS, dateRange)
    ? dateRange
    : '30d';
  const daysBack = DATE_RANGE_DAYS[safeDateRange];
  const endDate = now.toISOString().slice(0, 10);
  const startOfTodayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const startMs = startOfTodayMs - daysBack * 86_400_000;
  const startDate = new Date(startMs).toISOString().slice(0, 10);
  const sinceSec = Math.floor(startMs / 1000);
  const untilSec = Math.max(sinceSec + 60, Math.floor(now.getTime() / 1000));
  return { safeDateRange, startDate, endDate, sinceSec, untilSec };
}

function makeSnapshot(acc, { postPlatformId = null, metricName, metricValue, collectedAt, dateRange }) {
  return {
    user_id: acc.user_id,
    social_account_id: acc.id,
    post_platform_id: postPlatformId,
    metric_name: metricName,
    metric_value: toFiniteNum(metricValue),
    collected_at: collectedAt,
    date_range: dateRange,
  };
}

async function callMetaGraphWithStatus(url, opts) {
  let httpStatus = 0;
  let metaCode = null;
  const baseFetch = opts.fetchImpl || fetch;
  const wrappedFetch = async (u, init) => {
    const res = await baseFetch(u, init);
    httpStatus = res.status;
    if (!res.ok) {
      try {
        const cloned = typeof res.clone === 'function' ? res.clone() : null;
        const parsed = cloned ? await cloned.json().catch(() => null) : null;
        metaCode = parsed?.error?.code ?? null;
      } catch {
        metaCode = null;
      }
    }
    return res;
  };
  try {
    return await callMetaGraph(url, { ...opts, fetchImpl: wrappedFetch });
  } catch (err) {
    if (err && typeof err === 'object') {
      err.httpStatus = httpStatus;
      err.metaCode = metaCode;
    }
    throw err;
  }
}

function isMetaPermissionError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err.metaCode === 10 || err.metaCode === 200 || err.httpStatus === 403) return true;
  const msg = String(err.message || '');
  return /\(403\)|\(#(?:10|200)\)|permission|read_insights|instagram_manage_insights/i.test(msg);
}

function sumInsightSeries(dataArray, metricName) {
  if (!Array.isArray(dataArray)) return null;
  const entry = dataArray.find((item) => item?.name === metricName);
  if (!entry) return null;

  if (entry.total_value && typeof entry.total_value === 'object') {
    const total = toFiniteNum(entry.total_value.value);
    if (total !== null) return total;
  }

  const values = Array.isArray(entry.values) ? entry.values : [];
  let sum = 0;
  let count = 0;
  for (const point of values) {
    const num = toFiniteNum(point?.value);
    if (num !== null) {
      sum += num;
      count += 1;
    }
  }
  return count > 0 ? sum : null;
}

async function loadPublishedPosts(accId, env, fetchImpl) {
  const rows = await supabaseRest(
    env,
    `post_platforms?social_account_id=eq.${encodeURIComponent(accId)}&publishing_status=eq.published&published_post_id=not.is.null&select=id,published_post_id&order=published_at.desc&limit=50`,
    { fetchImpl },
  );
  return (Array.isArray(rows) ? rows : []).filter((r) => r?.id && r?.published_post_id);
}

async function collectYouTubeAccount(acc, posts, window, nowIso, env, fetchImpl) {
  const creds = await fetchGoogleAccountTokens(acc.id, 'youtube', env, fetchImpl);
  let token = creds.accessToken;
  let refreshed = false;
  const rows = [];
  const warnings = [];
  const label = `YouTube (${acc.account_name || acc.id})`;

  const ytFetch = async (url) => {
    const makeInit = () => {
      const init = { headers: { Authorization: `Bearer ${token}` } };
      if (fetchImpl === fetch && typeof AbortSignal?.timeout === 'function') {
        init.signal = AbortSignal.timeout(15000);
      }
      return init;
    };
    let res = await fetchImpl(url, makeInit());
    if (res.status === 401 && creds.refreshToken && !refreshed) {
      refreshed = true;
      token = await refreshGoogleAccountToken(creds.accountId, creds.refreshToken, env, fetchImpl);
      res = await fetchImpl(url, makeInit());
    }
    const raw = await res.text().catch(() => '');
    let parsed = null;
    try {
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      parsed = null;
    }
    return { ok: res.ok, status: res.status, parsed, raw };
  };

  // 1. Channel lifetime stats
  const channelRes = await ytFetch(
    `https://youtube.googleapis.com/youtube/v3/channels?part=statistics&id=${encodeURIComponent(acc.platform_account_id)}`,
  );
  if (!channelRes.ok) {
    throw makeSourceError(
      `YouTube channels.list failed (${channelRes.status}): ${scrubLogText(channelRes.parsed?.error?.message || channelRes.raw.slice(0, 200))}`,
      channelRes.status === 401 || channelRes.status === 403
        ? 'auth'
        : channelRes.status === 429
          ? 'rate_limit'
          : 'transient',
      'youtube',
    );
  }

  const stats = channelRes.parsed?.items?.[0]?.statistics ?? null;
  if (stats) {
    const followers = stats.hiddenSubscriberCount ? null : toFiniteNum(stats.subscriberCount);
    const lifetimeViews = toFiniteNum(stats.viewCount);
    rows.push(
      makeSnapshot(acc, {
        metricName: 'followers',
        metricValue: followers,
        collectedAt: nowIso,
        dateRange: 'lifetime',
      }),
      makeSnapshot(acc, {
        metricName: 'lifetime_views',
        metricValue: lifetimeViews,
        collectedAt: nowIso,
        dateRange: 'lifetime',
      }),
    );
  }

  // 2. Channel period report (YouTube Analytics v2)
  try {
    const channelIdTarget = acc.platform_account_id
      ? `channel==${encodeURIComponent(acc.platform_account_id)}`
      : 'channel==MINE';
    const analyticsUrl =
      `https://youtubeanalytics.googleapis.com/v2/reports?ids=${channelIdTarget}` +
      `&startDate=${encodeURIComponent(window.startDate)}` +
      `&endDate=${encodeURIComponent(window.endDate)}` +
      `&metrics=views,likes,comments,shares,subscribersGained,subscribersLost`;
    const reportRes = await ytFetch(analyticsUrl);
    if (!reportRes.ok) {
      const detail = scrubLogText(reportRes.parsed?.error?.message || reportRes.raw.slice(0, 200));
      warnings.push(
        `${label}: YouTube Analytics API unavailable (${reportRes.status}): ${detail}`,
      );
    } else {
      const headers = Array.isArray(reportRes.parsed?.columnHeaders)
        ? reportRes.parsed.columnHeaders.map((h) => h?.name)
        : [];
      const firstRow =
        Array.isArray(reportRes.parsed?.rows) && Array.isArray(reportRes.parsed.rows[0])
          ? reportRes.parsed.rows[0]
          : null;
      const colVal = (name) => {
        if (!firstRow) return null;
        const idx = headers.indexOf(name);
        return idx >= 0 ? toFiniteNum(firstRow[idx]) : null;
      };

      const views = colVal('views');
      const likes = colVal('likes');
      const comments = colVal('comments');
      const shares = colVal('shares');
      const gained = colVal('subscribersGained');
      const lost = colVal('subscribersLost');
      const audienceGrowth = gained !== null && lost !== null ? gained - lost : null;
      const engParts = [likes, comments, shares].filter((v) => v !== null);
      const engagement = engParts.length > 0 ? engParts.reduce((a, b) => a + b, 0) : null;

      const periodMetrics = [
        ['views', views],
        ['likes', likes],
        ['comments', comments],
        ['shares', shares],
        ['audience_growth', audienceGrowth],
        ['engagement', engagement],
      ];
      for (const [metricName, metricValue] of periodMetrics) {
        rows.push(
          makeSnapshot(acc, {
            metricName,
            metricValue,
            collectedAt: nowIso,
            dateRange: window.safeDateRange,
          }),
        );
      }
    }
  } catch (err) {
    warnings.push(
      `${label}: YouTube Analytics report failed: ${scrubLogText(err instanceof Error ? err.message : String(err))}`,
    );
  }

  // 3. Leadway-published video stats (batched up to 50 IDs in one call)
  const batchPosts = posts.slice(0, 50);
  if (batchPosts.length > 0) {
    const byVideoId = new Map();
    const uniqueIds = [];
    for (const p of batchPosts) {
      const vid = String(p.published_post_id);
      if (!byVideoId.has(vid)) {
        byVideoId.set(vid, []);
        uniqueIds.push(vid);
      }
      byVideoId.get(vid).push(p.id);
    }

    try {
      const videosUrl = `https://youtube.googleapis.com/youtube/v3/videos?part=statistics&id=${uniqueIds.map(encodeURIComponent).join(',')}`;
      const vidRes = await ytFetch(videosUrl);
      if (!vidRes.ok) {
        const detail = scrubLogText(vidRes.parsed?.error?.message || vidRes.raw.slice(0, 200));
        warnings.push(`${label}: YouTube videos.list failed (${vidRes.status}): ${detail}`);
      } else {
        const items = Array.isArray(vidRes.parsed?.items) ? vidRes.parsed.items : [];
        for (const item of items) {
          const postPlatformIds = byVideoId.get(String(item?.id)) ?? [];
          const s = item?.statistics ?? {};
          const viewCount = toFiniteNum(s.viewCount);
          const likeCount = toFiniteNum(s.likeCount);
          const commentCount = toFiniteNum(s.commentCount);
          for (const ppId of postPlatformIds) {
            rows.push(
              makeSnapshot(acc, {
                postPlatformId: ppId,
                metricName: 'views',
                metricValue: viewCount,
                collectedAt: nowIso,
                dateRange: 'lifetime',
              }),
              makeSnapshot(acc, {
                postPlatformId: ppId,
                metricName: 'likes',
                metricValue: likeCount,
                collectedAt: nowIso,
                dateRange: 'lifetime',
              }),
              makeSnapshot(acc, {
                postPlatformId: ppId,
                metricName: 'comments',
                metricValue: commentCount,
                collectedAt: nowIso,
                dateRange: 'lifetime',
              }),
            );
          }
        }
      }
    } catch (err) {
      warnings.push(
        `${label}: YouTube video stats failed: ${scrubLogText(err instanceof Error ? err.message : String(err))}`,
      );
    }
  }

  return { rows, warnings };
}

async function collectFacebookAccount(acc, posts, window, nowIso, env, fetchImpl) {
  const creds = await fetchMetaAccountCredentials(acc.id, 'facebook', env, fetchImpl);
  const v = getMetaGraphVersion(env);
  const pageId = creds.platformAccountId || acc.platform_account_id;
  const rows = [];
  const warnings = [];
  const label = `Facebook (${acc.account_name || acc.id})`;

  // 1. Page followers_count (NEVER page_fans)
  const profile = await callMetaGraphWithStatus(
    `https://graph.facebook.com/${v}/${encodeURIComponent(pageId)}?fields=followers_count`,
    { token: creds.accessToken, errorSource: 'facebook', fetchImpl },
  );
  rows.push(
    makeSnapshot(acc, {
      metricName: 'followers',
      metricValue: toFiniteNum(profile?.followers_count),
      collectedAt: nowIso,
      dateRange: 'lifetime',
    }),
  );

  let insightsDenied = false;

  // 2. Page Insights (v25.0 active metrics ONLY — NEVER page_impressions/page_impressions_unique/page_fans)
  try {
    const insights = await callMetaGraphWithStatus(
      `https://graph.facebook.com/${v}/${encodeURIComponent(pageId)}/insights?metric=page_views_total,page_media_view,page_post_engagements&period=day&since=${window.sinceSec}&until=${window.untilSec}`,
      { token: creds.accessToken, errorSource: 'facebook', fetchImpl },
    );
    const data = Array.isArray(insights?.data) ? insights.data : [];
    rows.push(
      makeSnapshot(acc, {
        metricName: 'account_views',
        metricValue: sumInsightSeries(data, 'page_views_total'),
        collectedAt: nowIso,
        dateRange: window.safeDateRange,
      }),
      makeSnapshot(acc, {
        metricName: 'views',
        metricValue: sumInsightSeries(data, 'page_media_view'),
        collectedAt: nowIso,
        dateRange: window.safeDateRange,
      }),
      makeSnapshot(acc, {
        metricName: 'engagement',
        metricValue: sumInsightSeries(data, 'page_post_engagements'),
        collectedAt: nowIso,
        dateRange: window.safeDateRange,
      }),
    );
  } catch (err) {
    if (isMetaPermissionError(err) || err?.errorType === 'auth') {
      insightsDenied = true;
    }
    if (isMetaPermissionError(err)) {
      warnings.push(
        `${label}: Facebook Page insights require read_insights permission.`,
      );
    } else {
      warnings.push(
        `${label}: Facebook Page insights unavailable: ${scrubLogText(err instanceof Error ? err.message : String(err))}`,
      );
    }
  }

  // 3. Leadway-published posts (up to 25 most recent, isolated per post, bounded concurrency)
  const postResults = await mapWithConcurrency(posts.slice(0, 25), 5, async (post) => {
    const postId = String(post.published_post_id);
    try {
      const postData = await callMetaGraphWithStatus(
        `https://graph.facebook.com/${v}/${encodeURIComponent(postId)}?fields=shares,reactions.summary(total_count),comments.summary(total_count)`,
        { token: creds.accessToken, errorSource: 'facebook', fetchImpl },
      );

      let postViews = null;
      if (!insightsDenied) {
        try {
          const postInsights = await callMetaGraphWithStatus(
            `https://graph.facebook.com/${v}/${encodeURIComponent(postId)}/insights?metric=post_media_view`,
            { token: creds.accessToken, errorSource: 'facebook', fetchImpl },
          );
          postViews = sumInsightSeries(postInsights?.data, 'post_media_view');
        } catch (err) {
          if (isMetaPermissionError(err) || err?.errorType === 'auth') {
            insightsDenied = true;
          }
          postViews = null;
        }
      }

      return {
        rows: [
          makeSnapshot(acc, {
            postPlatformId: post.id,
            metricName: 'likes',
            metricValue: toFiniteNum(postData?.reactions?.summary?.total_count),
            collectedAt: nowIso,
            dateRange: 'lifetime',
          }),
          makeSnapshot(acc, {
            postPlatformId: post.id,
            metricName: 'comments',
            metricValue: toFiniteNum(postData?.comments?.summary?.total_count),
            collectedAt: nowIso,
            dateRange: 'lifetime',
          }),
          makeSnapshot(acc, {
            postPlatformId: post.id,
            metricName: 'shares',
            metricValue: toFiniteNum(postData?.shares?.count),
            collectedAt: nowIso,
            dateRange: 'lifetime',
          }),
          makeSnapshot(acc, {
            postPlatformId: post.id,
            metricName: 'views',
            metricValue: postViews,
            collectedAt: nowIso,
            dateRange: 'lifetime',
          }),
        ],
        warning: null,
      };
    } catch (err) {
      return {
        rows: [],
        warning: `${label} post ${postId}: ${scrubLogText(err instanceof Error ? err.message : String(err))}`,
      };
    }
  });
  for (const r of postResults) {
    rows.push(...r.rows);
    if (r.warning) warnings.push(r.warning);
  }

  return { rows, warnings };
}

async function collectInstagramAccount(acc, posts, window, nowIso, env, fetchImpl) {
  const creds = await fetchMetaAccountCredentials(acc.id, 'instagram', env, fetchImpl);
  const v = getMetaGraphVersion(env);
  const igUserId = creds.platformAccountId || acc.platform_account_id;
  const rows = [];
  const warnings = [];
  const label = `Instagram (${acc.account_name || acc.id})`;

  // 1. Profile followers_count
  const profile = await callMetaGraphWithStatus(
    `https://graph.facebook.com/${v}/${encodeURIComponent(igUserId)}?fields=followers_count`,
    { token: creds.accessToken, errorSource: 'instagram', fetchImpl },
  );
  rows.push(
    makeSnapshot(acc, {
      metricName: 'followers',
      metricValue: toFiniteNum(profile?.followers_count),
      collectedAt: nowIso,
      dateRange: 'lifetime',
    }),
  );

  let insightsDenied = false;

  // 2. Account Insights (v25.0 active metrics ONLY — NEVER impressions/plays/clips_replays_count; NEVER duplicate into account_views)
  try {
    let viewsVal = null;
    let reachVal = null;

    if (window.safeDateRange === '90d') {
      // Meta caps IG account insights windows at 30 days: chunk views into <=30d slices and cap reach to the latest 30d.
      const THIRTY_DAYS_SEC = 30 * 86400;
      let viewsSum = 0;
      let viewsCount = 0;
      for (let s = window.sinceSec; s < window.untilSec; s += THIRTY_DAYS_SEC) {
        const chunkUntil = Math.min(s + THIRTY_DAYS_SEC, window.untilSec);
        const chunkRes = await callMetaGraphWithStatus(
          `https://graph.facebook.com/${v}/${encodeURIComponent(igUserId)}/insights?metric=views&period=day&metric_type=total_value&since=${s}&until=${chunkUntil}`,
          { token: creds.accessToken, errorSource: 'instagram', fetchImpl },
        );
        const chunkViews = sumInsightSeries(
          Array.isArray(chunkRes?.data) ? chunkRes.data : [],
          'views',
        );
        if (chunkViews !== null) {
          viewsSum += chunkViews;
          viewsCount += 1;
        }
      }
      viewsVal = viewsCount > 0 ? viewsSum : null;

      const reachSince = Math.max(window.sinceSec, window.untilSec - THIRTY_DAYS_SEC);
      const reachRes = await callMetaGraphWithStatus(
        `https://graph.facebook.com/${v}/${encodeURIComponent(igUserId)}/insights?metric=reach&period=day&metric_type=total_value&since=${reachSince}&until=${window.untilSec}`,
        { token: creds.accessToken, errorSource: 'instagram', fetchImpl },
      );
      reachVal = sumInsightSeries(Array.isArray(reachRes?.data) ? reachRes.data : [], 'reach');
      warnings.push(
        `${label}: Meta caps account reach queries at 30 days; 90d reach reflects the latest 30 days.`,
      );
    } else {
      const insights = await callMetaGraphWithStatus(
        `https://graph.facebook.com/${v}/${encodeURIComponent(igUserId)}/insights?metric=views,reach&period=day&metric_type=total_value&since=${window.sinceSec}&until=${window.untilSec}`,
        { token: creds.accessToken, errorSource: 'instagram', fetchImpl },
      );
      const data = Array.isArray(insights?.data) ? insights.data : [];
      viewsVal = sumInsightSeries(data, 'views');
      reachVal = sumInsightSeries(data, 'reach');
    }

    rows.push(
      makeSnapshot(acc, {
        metricName: 'views',
        metricValue: viewsVal,
        collectedAt: nowIso,
        dateRange: window.safeDateRange,
      }),
      makeSnapshot(acc, {
        metricName: 'reach',
        metricValue: reachVal,
        collectedAt: nowIso,
        dateRange: window.safeDateRange,
      }),
    );
  } catch (err) {
    if (isMetaPermissionError(err) || err?.errorType === 'auth') {
      insightsDenied = true;
    }
    const msg = scrubLogText(err instanceof Error ? err.message : String(err));
    if (isMetaPermissionError(err)) {
      warnings.push(
        `${label}: Instagram account insights require instagram_manage_insights permission.`,
      );
    } else if (/100\s*followers|not enough followers|insufficient/i.test(msg)) {
      warnings.push(
        `${label}: Instagram account insights require at least 100 followers (${msg}).`,
      );
    } else {
      warnings.push(`${label}: Instagram account insights unavailable: ${msg}`);
    }
  }

  // 3. Leadway-published media (up to 25 most recent, isolated per media, bounded concurrency)
  const mediaResults = await mapWithConcurrency(posts.slice(0, 25), 5, async (post) => {
    const mediaId = String(post.published_post_id);
    try {
      const mediaData = await callMetaGraphWithStatus(
        `https://graph.facebook.com/${v}/${encodeURIComponent(mediaId)}?fields=like_count,comments_count`,
        { token: creds.accessToken, errorSource: 'instagram', fetchImpl },
      );

      let insightData = null;
      if (!insightsDenied) {
        try {
          const res = await callMetaGraphWithStatus(
            `https://graph.facebook.com/${v}/${encodeURIComponent(mediaId)}/insights?metric=views,reach,shares,saved`,
            { token: creds.accessToken, errorSource: 'instagram', fetchImpl },
          );
          insightData = Array.isArray(res?.data) ? res.data : [];
        } catch (firstErr) {
          if (firstErr?.errorType === 'auth' || isMetaPermissionError(firstErr)) {
            insightsDenied = true;
          } else {
            try {
              const fallbackRes = await callMetaGraphWithStatus(
                `https://graph.facebook.com/${v}/${encodeURIComponent(mediaId)}/insights?metric=views,reach,saved`,
                { token: creds.accessToken, errorSource: 'instagram', fetchImpl },
              );
              insightData = Array.isArray(fallbackRes?.data) ? fallbackRes.data : [];
            } catch (fallbackErr) {
              if (fallbackErr?.errorType === 'auth' || isMetaPermissionError(fallbackErr)) {
                insightsDenied = true;
              }
              insightData = null;
            }
          }
        }
      }

      return {
        rows: [
          makeSnapshot(acc, {
            postPlatformId: post.id,
            metricName: 'likes',
            metricValue: toFiniteNum(mediaData?.like_count),
            collectedAt: nowIso,
            dateRange: 'lifetime',
          }),
          makeSnapshot(acc, {
            postPlatformId: post.id,
            metricName: 'comments',
            metricValue: toFiniteNum(mediaData?.comments_count),
            collectedAt: nowIso,
            dateRange: 'lifetime',
          }),
          makeSnapshot(acc, {
            postPlatformId: post.id,
            metricName: 'views',
            metricValue: sumInsightSeries(insightData, 'views'),
            collectedAt: nowIso,
            dateRange: 'lifetime',
          }),
          makeSnapshot(acc, {
            postPlatformId: post.id,
            metricName: 'reach',
            metricValue: sumInsightSeries(insightData, 'reach'),
            collectedAt: nowIso,
            dateRange: 'lifetime',
          }),
          makeSnapshot(acc, {
            postPlatformId: post.id,
            metricName: 'shares',
            metricValue: sumInsightSeries(insightData, 'shares'),
            collectedAt: nowIso,
            dateRange: 'lifetime',
          }),
          makeSnapshot(acc, {
            postPlatformId: post.id,
            metricName: 'saved',
            metricValue: sumInsightSeries(insightData, 'saved'),
            collectedAt: nowIso,
            dateRange: 'lifetime',
          }),
        ],
        warning: null,
      };
    } catch (err) {
      return {
        rows: [],
        warning: `${label} media ${mediaId}: ${scrubLogText(err instanceof Error ? err.message : String(err))}`,
      };
    }
  });
  for (const r of mediaResults) {
    rows.push(...r.rows);
    if (r.warning) warnings.push(r.warning);
  }

  return { rows, warnings };
}

export async function collectAnalyticsSnapshots({
  userId,
  accountId,
  platform,
  dateRange = '30d',
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  requireSupabaseEnv(env, { needEncryption: true });

  if (platform && !SUPPORTED_PLATFORMS.has(platform)) {
    throw makeSourceError(
      `Unsupported analytics platform: ${platform}`,
      'permanent',
      'validation',
    );
  }

  const now = new Date();
  const nowIso = now.toISOString();
  const window = computeDateWindow(dateRange, now);

  const params = [
    'select=id,user_id,platform,platform_account_id,account_name,username,permissions,capabilities',
    'connection_status=in.(connected,expiring)',
    platform
      ? `platform=eq.${encodeURIComponent(platform)}`
      : 'platform=in.(youtube,facebook,instagram)',
  ];
  if (accountId) params.push(`id=eq.${encodeURIComponent(accountId)}`);
  if (userId) params.push(`user_id=eq.${encodeURIComponent(userId)}`);

  const accounts = await supabaseRest(env, `social_accounts?${params.join('&')}`, { fetchImpl });

  const accountResults = await Promise.all(
    (Array.isArray(accounts) ? accounts : []).map(async (acc) => {
      try {
        const posts = await loadPublishedPosts(acc.id, env, fetchImpl);
        let res;
        if (acc.platform === 'youtube') {
          res = await collectYouTubeAccount(acc, posts, window, nowIso, env, fetchImpl);
        } else if (acc.platform === 'facebook') {
          res = await collectFacebookAccount(acc, posts, window, nowIso, env, fetchImpl);
        } else if (acc.platform === 'instagram') {
          res = await collectInstagramAccount(acc, posts, window, nowIso, env, fetchImpl);
        } else {
          return { collected: 0, inserted: 0, warnings: [] };
        }

        if (res.rows.length > 0) {
          await supabaseRest(env, 'analytics_snapshots', {
            method: 'POST',
            headers: { Prefer: 'return=minimal' },
            body: res.rows,
            fetchImpl,
          });
        }
        return { collected: 1, inserted: res.rows.length, warnings: res.warnings };
      } catch (err) {
        return {
          collected: 0,
          inserted: 0,
          warnings: [
            `${acc.platform} (${acc.account_name || acc.id}): ${scrubLogText(err instanceof Error ? err.message : String(err))}`,
          ],
        };
      }
    }),
  );

  let collectedAccounts = 0;
  let insertedSnapshots = 0;
  const warnings = [];
  for (const r of accountResults) {
    collectedAccounts += r.collected;
    insertedSnapshots += r.inserted;
    warnings.push(...r.warnings);
  }

  return {
    ok: true,
    collectedAccounts,
    insertedSnapshots,
    collectedAt: nowIso,
    dateRange: window.safeDateRange,
    warnings,
  };
}
