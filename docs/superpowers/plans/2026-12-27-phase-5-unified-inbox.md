# Leadway Phase 5 — Unified Inbox Implementation Plan

> **For agentic workers:** Execute via parallel subagents on strictly disjoint file slices with TDD, `ponytail` (`full`), fresh `pro` whole-branch code review, and `verification-before-completion`.

**Goal:** Deliver a centralized Unified Inbox aggregating YouTube video comments/replies and supported Facebook/Instagram comments/replies, plus a signature-verified, deduplicated Meta Webhook endpoint (`/api/webhooks/meta`) ready for Advanced Access DMs/webhooks and explicit Standard Access limitation notices in the UI.

**Branch:** `feat/phase-5-unified-inbox` (branched off `main`).
**Database Migrations:** None required — `public.conversations`, `public.messages`, and `public.webhook_events` already exist with all required columns, RLS policies, and unique constraints.

## Verified Official API Contract (2026-12-27)
- **YouTube Data API v3:**
  - Fetch threads: `GET https://youtube.googleapis.com/youtube/v3/commentThreads?part=snippet,replies&allThreadsRelatedToChannelId={channelId}&order=time&maxResults=25`
  - Reply to comment: `POST https://youtube.googleapis.com/youtube/v3/comments?part=snippet` (`{ snippet: { parentId, textOriginal } }`)
  - Required scope: `https://www.googleapis.com/auth/youtube.force-ssl` (already included in `YOUTUBE_SCOPES` from Phase 3).
- **Facebook Pages Graph API (`v25.0`, Page Access Token):**
  - List post comments: `GET /{postId}/comments?fields=id,from{id,name},message,created_time,comments{id,from{id,name},message,created_time}&limit=25`
  - Reply: `POST /{commentId}/comments` (`formUrlEncoded: true`, `message`)
  - Scopes: `pages_read_user_content`, `pages_manage_engagement` (added as optional inbox scopes alongside base publishing scopes).
- **Instagram Graph API (`v25.0`, 60-day User Access Token on `graph.facebook.com`):**
  - List media comments: `GET /{mediaId}/comments?fields=id,username,text,timestamp,replies{id,username,text,timestamp}&limit=25`
  - Reply: `POST /{commentId}/replies` (`formUrlEncoded: true`, `message`)
  - Scope: `instagram_manage_comments` (added alongside `instagram_basic`).
- **Meta Webhooks (`GET/POST /api/webhooks/meta`):**
  - `GET`: `hub.mode=subscribe` + constant-time compare `hub.verify_token === META_WEBHOOK_VERIFY_TOKEN` → plain-text `hub.challenge`.
  - `POST`: verifies `X-Hub-Signature-256` against `META_APP_SECRET` (raw body), deduplicates in `webhook_events (platform, external_event_id)`, forwards non-blocking to `WF08`, responds `200 OK` immediately.
  - **Honest Standard Access Boundary:** Public-follower Messenger & Instagram DMs require Meta Advanced Access (App Review). DM threads without `capabilities.dms_public_followers === true` are displayed read-only (`can_reply = false`) with an explicit limitation note.

## 4 Disjoint Parallel Slices
1. **Meta Webhook & Inbox Scopes:** `src/lib/env.ts`, `.env.example`, `src/lib/meta/oauth.ts`, `src/lib/meta/webhook.ts`, `src/app/api/webhooks/meta/route.ts`, `tests/meta-webhook.test.ts`, `tests/meta-oauth.test.ts`.
2. **VPS `leadway-media-proxy` Inbox Sync, Reply & Webhook Normalizer:** `vps/media-proxy/inbox-{sync,reply,webhook}.{mjs,d.mts}`, `vps/media-proxy/server.{mjs,d.mts}`, `tests/media-proxy-inbox.test.ts`.
3. **Inbox APIs & Unified Inbox UI:** `src/lib/inbox/schema.ts`, `src/app/api/inbox/{route,[id]/route,[id]/reply/route,sync/route}.ts`, `src/components/inbox/unified-inbox.tsx`, `src/app/(dashboard)/inbox/page.tsx`, `tests/inbox-api.test.ts`.
4. **n8n `WF08` Workflow & Setup Guide:** `n8n/workflows/wf08-unified-inbox.json`, `tests/n8n-workflows.test.ts`, `docs/setup/phase-5-setup.md`.
