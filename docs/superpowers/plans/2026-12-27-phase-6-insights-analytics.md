# Leadway Phase 6 — Insights & Analytics Implementation Plan

> **For agentic workers:** Execute via 4 parallel subagents on strictly disjoint file slices with TDD, `ponytail` (`full` — zero unnecessary dependencies), fresh `pro` whole-branch code review, and `verification-before-completion`.

**Goal:** Deliver a centralized, null-safe Insights & Analytics dashboard backed by timestamped `analytics_snapshots` collected via official YouTube Analytics/Data API v3, Facebook Page Insights v25.0, and Instagram Graph API Insights v25.0 (`WF09` + `leadway-media-proxy`), covering Today / 7d / 30d / 90d / custom date ranges, platform & account comparisons, top Leadway-published posts, SVG trend charts, live `/` Overview summary, and CSV export.

**Branch:** `feat/phase-6-insights-analytics` (branched off `feat/phase-5-unified-inbox`).
**Database Migrations:** None required — `public.analytics_snapshots` already exists with nullable `metric_value numeric`, indexes, and RLS policies.

## Verified Official API Contract (2026-12-27)
- **Strict Null-Safety Rule:** NEVER coerce unavailable or missing API metrics to `0`. Persist `null` (or omit) and display `"Unavailable"` / `"—"` in the UI and empty cells in CSV.
- **YouTube Data API v3 + Analytics API v2 (`yt-analytics.readonly` already granted):**
  - Channel stats: `GET https://youtube.googleapis.com/youtube/v3/channels?part=statistics&id={channelId}` (`subscriberCount` when `!hiddenSubscriberCount`, `viewCount`).
  - Channel period analytics: `GET https://youtubeanalytics.googleapis.com/v2/reports?ids=channel==MINE&startDate={start}&endDate={end}&metrics=views,likes,comments,shares,subscribersGained`.
  - Leadway-published videos: `GET https://youtube.googleapis.com/youtube/v3/videos?part=statistics&id={ids}` (`viewCount`, `likeCount`, `commentCount`) + optional Analytics v2 `dimensions=video` for `shares`.
- **Facebook Page Insights (`v25.0`, Page Access Token, optional `read_insights` scope):**
  - Deprecated metrics NEVER called: `page_impressions`, `page_impressions_unique`, `page_fans`.
  - Active metrics: `GET /{pageId}?fields=followers_count`, `GET /{pageId}/insights?metric=page_views_total,page_media_view,page_post_engagements&period=day&since=...&until=...`.
  - Leadway-published posts: `GET /{postId}?fields=shares,reactions.summary(total_count),comments.summary(total_count)` + `GET /{postId}/insights?metric=post_media_view`.
- **Instagram Insights (`v25.0`, 60-day User Token, optional `instagram_manage_insights` scope):**
  - Deprecated metrics NEVER called: `impressions`, `plays`, `clips_replays_count`.
  - Active metrics: `GET /{igUserId}?fields=followers_count`, `GET /{igUserId}/insights?metric=views,reach&period=day&metric_type=total_value&since=...&until=...` (gracefully handling `< 100` follower threshold).
  - Leadway-published media: `GET /{mediaId}?fields=like_count,comments_count` + `GET /{mediaId}/insights?metric=views,reach,likes,comments,shares,saved` (per-metric fallback).

## 4 Disjoint Parallel Slices
1. **Insights Domain Schema, CSV & Meta Scopes:** `src/lib/meta/oauth.ts`, `src/lib/insights/schema.ts`, `tests/insights-schema.test.ts`, `tests/meta-oauth.test.ts`.
2. **VPS `leadway-media-proxy` Analytics Collector:** `vps/media-proxy/analytics-collect.{mjs,d.mts}`, `vps/media-proxy/server.{mjs,d.mts}`, `tests/media-proxy-analytics.test.ts`.
3. **Insights APIs, CSV Export, SVG Charts UI & `/` Overview:** `src/app/api/insights/{route,collect/route,export/route}.ts`, `src/components/insights/insights-dashboard.tsx`, `src/app/(dashboard)/insights/page.tsx`, `src/app/(dashboard)/page.tsx`, `tests/insights-api.test.ts`.
4. **n8n `WF09` Workflow & Phase 6 Setup Guide:** `n8n/workflows/wf09-analytics-collector.json`, `tests/n8n-workflows.test.ts`, `docs/setup/phase-6-setup.md`.
