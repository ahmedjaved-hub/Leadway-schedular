# Leadway — Design Specification

**Date:** 2026-12-26
**Status:** Ready for User Approval
**Owner:** Single personal user (self-hosted social media management & automation)

---

## 1. Intent & Why

Leadway is a personal, self-hosted social media management and automation platform built exclusively for managing the owner's own social accounts from one centralized web dashboard—without paying for third-party social publishing SaaS tools.

It unifies:
1. Google Drive as the primary media library (dedicated Leadway folder + Google Picker to import existing Drive files).
2. Multi-platform content creation and independent per-platform scheduling/publishing.
3. A visual content calendar (month/week/day) with editing and rescheduling.
4. A unified inbox aggregating supported comments and messages with direct replies and honest platform-tier limitation indicators.
5. Account-level and Leadway-published post-level insights/analytics with historical snapshots and CSV export.
6. Connected account OAuth management, publishing history, and automation/error logs.

### Platform Scope
- **Included in initial release (v1):** YouTube, Facebook Pages, Instagram (Business/Creator).
- **Deferred (post-v1):** X (Twitter). Database enums, platform registries, and workflow routing remain extensible so X can be added later without schema rewrites.

---

## 2. Goals, Non-Goals, and Anti-Goals

### Goals
- \$0 additional recurring hosting cost beyond the owner's existing Amazon VPS (Vercel Hobby Free + Supabase Cloud Free + free DuckDNS + Let's Encrypt TLS).
- Official APIs only: Google Drive API (`drive.file`), YouTube Data API v3, YouTube Analytics API, Meta Graph API (Facebook Pages + Instagram Graph API in **Live Mode, Standard Access**).
- Reliable, duplicate-free minute-by-minute scheduling backed by Supabase PostgreSQL (`FOR UPDATE SKIP LOCKED` atomic job claiming, idempotency keys, exponential backoff retries).
- Independent captions, media, metadata, and publish timestamps per platform.
- Default UI timezone `Asia/Karachi` (configurable in Settings); all persisted timestamps stored in UTC (`timestamptz`).
- Incremental 6-phase delivery where each phase ships working, verified software.

### Non-Goals
- Multi-tenant SaaS, team roles, workspaces, or billing.
- X (Twitter) OAuth, publishing, inbox, or analytics in v1.
- Meta Business Verification / App Review (Advanced Access) — not required in v1; features requiring Advanced Access (live public follower Messenger/IG DMs and non-admin Meta webhooks) are gracefully gated and ready to activate later if verified.
- Analytics crawling for organic/pre-existing posts published outside Leadway (post-level analytics tracks Leadway-published posts only).
- Paid third-party publishing aggregators or paid media hosting services.

### Anti-Goals (Failure Conditions)
- Unofficial scraping, cookie hijacking, or browser automation to access social accounts.
- Exposing OAuth client secrets, Supabase `service_role` keys, or plaintext/encrypted social tokens to the browser, Supabase public Data API, or n8n execution logs.
- Making private Google Drive files permanently public to satisfy Instagram's media-URL requirement.
- Treating unavailable or missing API metrics as `0` instead of `null` / "Unavailable".
- Claiming unsupported inbox messaging capabilities (e.g., public follower Meta DMs under Standard Access) instead of clearly displaying platform/tier limitations.
- Relying on long-running n8n `Wait` nodes for scheduled publishing.
- Storing unnecessary personal profile data about inbox message senders.

---

## 3. Hosting, Cost, and Technical Constraints

| Component | Host | Tier / Specs | Constraints & Design Impact |
|---|---|---|---|
| Web Dashboard + Sync API | **Vercel** | Hobby (Free) | Free automatic HTTPS (`*.vercel.app`), Node.js Runtime on Fluid Compute (300s default duration), **4.5 MB request/response body cap**, ephemeral read-only filesystem. |
| Automation Engine (n8n) + Media Proxy + Reverse Proxy | **Existing Amazon VPS** | **2 GB RAM, 60 GB SSD (~30 GB free), Ports 80 & 443 free** (\$0 extra) | Runs Docker Compose (`caddy` + `n8n` + lightweight `leadway-media-proxy` sidecar) behind a free **DuckDNS** subdomain (`https://<subdomain>.duckdns.org`) with standard Let's Encrypt HTTP-01 TLS. Add 2 GB swap file as safety buffer; stream large videos rather than buffering in RAM. |
| Database, Auth & Optional Small Storage | **Supabase Cloud** | Free Tier | PostgreSQL + Auth + RLS. (Note: Supabase Free Storage caps single files at 50 MB, so large Instagram Reels/videos bypass Supabase Storage via the VPS streaming proxy / Meta `rupload`.) |

### External API & OAuth Constraints
- **Google OAuth (`drive.file` + YouTube):**
  - Uses `https://<app>.vercel.app/api/oauth/google/callback` — no paid domain or domain verification required for personal use.
  - Switching the Google OAuth consent screen to "In Production" (even unverified, for personal use) avoids Google Testing Mode's 7-day refresh-token expiry (requires clicking past Google's unverified-app warning once during personal account connection).
- **Meta App (Live Mode — Standard Access):**
  - Switching the Meta App to **Live Mode** is required so API-published Facebook Page posts are publicly visible (Development Mode hides API posts from non-admins).
  - Live Mode requires hosting a **Privacy Policy URL** (`/privacy`) and a **Data Deletion Callback URL** (`/api/meta/data-deletion`), both served cleanly from Vercel at \$0 cost.
  - Under **Live Mode Standard Access** (without Business Verification / App Review):
    - **Supported:** Public publishing to the owner's Facebook Pages and linked Instagram Business/Creator accounts; Page & IG Insights for owned accounts; reading/replying to supported comments on owned posts where Standard Access allows.
    - **Restricted until Advanced Access (Business Verification + App Review):** Receiving real-time Meta webhook events and reading/replying to Messenger & Instagram DMs from public (non-admin) followers. Phase 5 builds the verified webhook endpoint and inbox data model cleanly, enables full YouTube comments + supported FB/IG comment polling/replies immediately, and displays an explicit limitation banner for Meta DMs until Advanced Access is ever enabled.
- **API Verification Rule:** Before implementing each platform phase, verify current official API endpoints, OAuth scopes, permissions, supported media formats, and rate limits against official docs. Never invent endpoints, scopes, or n8n node names.

---

## 4. Approaches Considered

### Approach 1: Hybrid — Vercel Free + Supabase Cloud Free + Self-Hosted n8n on Existing Amazon VPS *(Selected)*
- **How it works:** Vercel hosts the React/TypeScript/Tailwind dashboard, synchronous API routes, Google/Meta OAuth callbacks, Meta webhook & data-deletion endpoints, and `/privacy`. The existing Amazon VPS (2 GB RAM, 30 GB free SSD, ports 80/443 free) runs Docker Compose (`caddy` + `n8n` + `leadway-media-proxy`) behind DuckDNS + Let's Encrypt HTTPS for 24/7 scheduling, large-video streaming/previews, publishing, inbox sync, and analytics collection.
- **Why selected:** \$0 additional cost, zero paid domain purchase, 24/7 always-on n8n on existing hardware, turnkey HTTPS on Vercel for OAuth/Meta endpoints, and no 4.5 MB or 50 MB video size bottlenecks.

### Approach 2: 100% Vercel + Supabase (No n8n) *(Rejected)*
- Replaces n8n with Supabase `pg_cron` + Vercel Functions. Drops n8n's visual workflow orchestration required by the project spec and hits tighter serverless limits for large video uploads.

### Approach 3: Vercel SPA Only + Full Backend & n8n on Amazon VPS *(Rejected)*
- Moves all OAuth/webhooks/sync APIs onto the VPS. Couples dashboard availability and OAuth/Meta callbacks to VPS uptime.

### VPS Connectivity Choice: Option B — Free DuckDNS + Caddy HTTPS *(Selected)*
- Selected over Option A (zero-domain Supabase polling + SSH tunnel) so Vercel can securely trigger n8n webhooks in real time, the browser can stream >4 MB video previews/downloads over HTTPS, and the owner can open the n8n UI via HTTPS.

---

## 5. System Architecture

### 5.1 Frontend & Synchronous API Stack *(Architect Call)*
- **Framework:** **Next.js (App Router) with React, TypeScript, and Tailwind CSS** deployed on Vercel Hobby (Node.js runtime; never Edge runtime).
  - *Why:* Unified repo/deployment for all 10 dashboard pages and Web API Route Handlers (`app/api/**/route.ts`), native `@supabase/ssr` cookie auth, and shared TypeScript types/validators.
- **Dashboard Routes (10 modules + 2 public routes):**
  1. `/` — Dashboard (scheduled/published/failed totals, connected accounts, recent activity, performance overview)
  2. `/scheduler` — Content Scheduler (upload or pick Drive media, multi-platform & account selector, independent per-platform fields, immediate/scheduled/draft)
  3. `/calendar` — Content Calendar (monthly, weekly, daily views; edit, reschedule, cancel)
  4. `/inbox` — Unified Inbox (combined feed, platform/account/read filters, search, conversation thread, reply box, unanswered filter, refresh, explicit limitation banners)
  5. `/insights` — Insights & Analytics (today/7d/30d/90d/custom range, account & platform comparisons, top Leadway-published posts, trend charts, CSV export)
  6. `/media` — Media Library (dedicated Leadway Drive folder browser + Google Picker import, resumable upload, download, create folder, rename, search, video/image preview, select for post)
  7. `/accounts` — Connected Accounts (connect/disconnect/reconnect Google Drive, YouTube, Facebook Pages, Instagram; token health & capability summary)
  8. `/history` — Publishing History (per-platform results, external post links, error details, one-click retry)
  9. `/logs` — Automation Logs (filterable `publishing_logs` & `webhook_events` viewer)
  10. `/settings` — Settings (default timezone, notification preferences, Leadway Drive root folder, API/n8n/VPS health check, analytics schedule)
  - Public routes: `/login`, `/privacy`, `/api/meta/data-deletion`.

### 5.2 Clear Ownership Boundary: Vercel Next.js vs. Amazon VPS n8n *(Architect Call)*
To avoid duplicating Google Drive/validation logic and to keep the dashboard responsive even if the VPS restarts:
- **Vercel Next.js API Routes own synchronous dashboard operations:**
  - Auth session verification (`OWNER_EMAIL` guard) and Supabase CRUD for `scheduled_posts`, `post_platforms`, `media_files`, `user_settings`, and read queries for Inbox/Insights/History/Logs.
  - OAuth start/callback & token encryption for Google (Drive + YouTube) and Meta (Facebook + Instagram).
  - Synchronous Google Drive folder operations inside the Leadway root folder (list, search, create folder, rename, resumable upload session init, Google Picker import recording).
  - Meta Webhook ingestion (`GET/POST /api/webhooks/meta` with signature check + `webhook_events` deduplication) and Meta Data Deletion callback.
  - Minting short-lived (5-minute) HMAC-signed URLs for the Amazon VPS media proxy.
- **Amazon VPS (`n8n` + `leadway-media-proxy`) owns async automation, heavy media transfers, and platform publishing:**
  - Minute-by-minute atomic job claiming & publishing (WF3 → WF4 YouTube, WF5 Facebook, WF6 Instagram).
  - Immediate-publish fast trigger (WF2 webhook called by Vercel after saving an "immediate" post so it publishes right away instead of waiting up to 60s).
  - Scheduled token refresh & health checks (WF1), Unified Inbox sync & outbound replies (WF8), Analytics snapshots (WF9), Drive media fetch helpers for publishers (WF10), and centralized error/backoff/alert handling (WF11).
  - `leadway-media-proxy` (~30 MB RAM Node.js sidecar behind Caddy) handles HTTP `Range` (`206 Partial Content`) video previews & >4 MB Drive downloads for `/media`, plus short-lived HMAC-signed temporary URLs (and/or chunked streaming to Meta `rupload.facebook.com`) for Instagram Reels/videos of any size.

### 5.3 Security & Credential Architecture
- **Dashboard Auth:** Supabase Auth (email/password). Public sign-ups disabled; server enforces authenticated user email matches `OWNER_EMAIL`.
- **Token Storage (Zero Frontend / Data API Exposure):**
  - Public account metadata lives in `public.social_accounts` (RLS-protected to `(select auth.uid()) = user_id`).
  - Encrypted OAuth tokens live in an **unexposed Postgres schema**: `private.social_account_tokens` with zero `GRANT`s to `anon` or `authenticated`—accessible strictly via `service_role` on Vercel and the Amazon VPS.
  - Application-level **AES-256-GCM** encryption (unique random 12-byte IV + 16-byte auth tag per secret). The 32-byte `TOKEN_ENCRYPTION_KEY` lives exclusively in Vercel and Amazon VPS environment variables—never in Supabase.
- **Vercel ↔ Amazon VPS Security:**
  - All calls from Vercel to `https://<subdomain>.duckdns.org/webhook/...` carry `x-leadway-timestamp` and `x-leadway-signature` (HMAC-SHA256 using `N8N_WEBHOOK_SECRET`), verified with a 5-minute replay window.
  - `leadway-media-proxy` download/preview/IG-bridge URLs require a short-lived HMAC-SHA256 token signed with `MEDIA_PROXY_SECRET` (5 min TTL for browser preview/download; 30 min TTL for Instagram media container fetch) bound to the exact `google_drive_file_id`.
- **Meta Webhook Verification:**
  - `GET /api/webhooks/meta` verifies `hub.verify_token`.
  - `POST /api/webhooks/meta` verifies `X-Hub-Signature-256` against `META_APP_SECRET` (raw body + constant-time compare), deduplicates via `webhook_events (platform, external_event_id)`, responds `200 OK` immediately (<5s), and forwards asynchronously to n8n WF8.
- **Log Redaction:** Never log plaintext access tokens, refresh tokens, client secrets, or encryption keys in Vercel logs, `publishing_logs`, or n8n executions.

### 5.4 Google Drive Media Architecture (`drive.file` + Google Picker)
- **Scope:** `https://www.googleapis.com/auth/drive.file` only (least privilege, no Google Restricted Scope review).
- **Dedicated Root Folder:** On first Drive connection, Leadway creates (or binds to) a dedicated `Leadway Media` folder in Drive and saves its ID in `user_settings.google_drive_root_folder_id`. All folders/files created or uploaded via Leadway live inside this tree and are fully browsable, searchable, and renamable in `/media`.
- **Importing Pre-Existing Drive Files:** `/media` includes an **"Import from Google Drive"** button powered by the **Google Picker JS SDK** (using a short-lived user-scoped Picker token + Browser API Key + Google App ID). Selecting any pre-existing file grants Leadway's `drive.file` token access to that exact file and records it in `public.media_files`.
- **Uploads (Any Size, Zero Vercel 4.5 MB Limit):**
  1. Browser calls `POST /api/media/upload-session` with file metadata (`file_name`, `mime_type`, `file_size`, `folder_id`).
  2. Vercel refreshes Google token if needed, initiates a **Google Drive Resumable Upload Session** (`uploadType=resumable` with `Origin` header), and returns the short-lived Google `uploadUrl` (no OAuth token exposed).
  3. Browser streams file chunks directly to Google Drive with upload progress.
  4. Browser calls `POST /api/media/complete` with the returned Drive file ID; Vercel verifies metadata via Drive API and upserts `public.media_files`.
- **Previews & Downloads (Supporting Large Videos):**
  - Images/files ≤ 4 MB and Drive thumbnails stream via Vercel `GET /api/media/[id]/download`.
  - Videos and files > 4 MB redirect/stream via `leadway-media-proxy` on the Amazon VPS (`https://<subdomain>.duckdns.org/media/stream?...`) with full HTTP `Range` (`206 Partial Content`) support so `<video>` playback scrubbing works smoothly without buffering full files in RAM.
- **Instagram Media Delivery (No 50 MB Supabase Cap):**
  - At publish time, WF6 requests a short-lived (30-min) HMAC-signed URL from `leadway-media-proxy` for the target Drive file (or streams directly to Meta's Resumable Upload endpoint `rupload.facebook.com` for Reels/videos). Private Google Drive files are never made publicly shared; once the signed URL expires (or is revoked upon publish completion), access ends immediately.

---

## 6. Supabase Database Schema

All `public` tables enable RLS with policies `TO authenticated` checking `(select auth.uid()) = user_id` (`USING` on SELECT/DELETE; both `USING` and `WITH CHECK` on UPDATE; `WITH CHECK` on INSERT). `private` schema tables and functions have zero `anon`/`authenticated` grants.

### Tables
1. **`public.social_accounts`**: `id (uuid PK)`, `user_id (uuid FK auth.users)`, `platform (text check in ('youtube','facebook','instagram','x','google_drive'))`, `account_name`, `platform_account_id`, `username`, `token_expiry (timestamptz)`, `permissions (jsonb)`, `capabilities (jsonb)`, `connection_status (text check in ('connected','expiring','expired','revoked','error'))`, `metadata (jsonb)`, `created_at`, `updated_at`. Unique `(user_id, platform, platform_account_id)`.
2. **`private.social_account_tokens`**: `social_account_id (uuid PK FK public.social_accounts on delete cascade)`, `encrypted_access_token (text not null)`, `encrypted_refresh_token (text)`, `key_version (smallint default 1)`, `updated_at (timestamptz)`.
3. **`public.media_files`**: `id (uuid PK)`, `user_id (uuid FK)`, `file_name`, `mime_type`, `file_size (bigint)`, `google_drive_file_id (text not null)`, `drive_folder_id (text)`, `source (text check in ('uploaded','picker') default 'uploaded')`, `thumbnail_url (text)`, `metadata (jsonb)`, `created_at`, `updated_at`. Unique `(user_id, google_drive_file_id)`.
4. **`public.scheduled_posts`**: `id (uuid PK)`, `user_id (uuid FK)`, `content_name (text not null)`, `media_type (text check in ('text','image','video','carousel','reel'))`, `default_media_file_id (uuid FK media_files nullable)`, `created_at`, `updated_at`.
5. **`public.post_platforms`**: `id (uuid PK)`, `user_id (uuid FK)`, `post_id (uuid FK scheduled_posts on delete cascade)`, `social_account_id (uuid FK social_accounts)`, `platform (text check in ('youtube','facebook','instagram','x'))`, `media_file_id (uuid FK media_files nullable)`, `caption (text)`, `title (text)`, `description (text)`, `platform_options (jsonb)` (YouTube: `tags`, `category_id`, `privacy_status`; Facebook: `link_url`; Instagram: `hashtags`, `media_kind`, `carousel_media_file_ids`), `scheduled_at (timestamptz)`, `publishing_status (text check in ('draft','scheduled','processing','published','failed','cancelled'))`, `idempotency_key (text unique not null)`, `attempt_count (int default 0)`, `max_attempts (int default 5)`, `next_retry_at (timestamptz)`, `locked_at (timestamptz)`, `locked_by (text)`, `published_post_id (text)`, `published_url (text)`, `error_message (text)`, `published_at (timestamptz)`, `created_at`, `updated_at`.
   - Partial indexes: `(scheduled_at) WHERE publishing_status = 'scheduled'`, `(next_retry_at) WHERE publishing_status = 'failed' AND attempt_count < max_attempts`, and `(locked_at) WHERE publishing_status = 'processing'`.
6. **`public.conversations`**: `id (uuid PK)`, `user_id (uuid FK)`, `platform`, `social_account_id (uuid FK)`, `platform_conversation_id (text not null)`, `sender_id (text)`, `sender_name (text)`, `conversation_type (text check in ('dm','comment'))`, `associated_post_id (text)`, `associated_post_url (text)`, `last_message_at (timestamptz)`, `read_status (boolean default false)`, `is_answered (boolean default false)`, `can_reply (boolean default true)`, `limitation_note (text)`, `created_at`, `updated_at`. Unique `(social_account_id, platform_conversation_id)`.
7. **`public.messages`**: `id (uuid PK)`, `user_id (uuid FK)`, `conversation_id (uuid FK conversations on delete cascade)`, `platform_message_id (text not null)`, `sender_id (text)`, `sender_name (text)`, `message_text (text)`, `attachment_metadata (jsonb)`, `direction (text check in ('inbound','outbound'))`, `message_timestamp (timestamptz not null)`, `created_at`. Unique `(conversation_id, platform_message_id)`.
8. **`public.analytics_snapshots`**: `id (uuid PK)`, `user_id (uuid FK)`, `social_account_id (uuid FK)`, `post_platform_id (uuid FK post_platforms nullable)` *(tracks account-level metrics when null, and Leadway-published posts when set)*, `metric_name (text not null)`, `metric_value (numeric)` *(nullable — never coerce missing to 0)*, `collected_at (timestamptz not null)`, `date_range (text not null)`. Indexes on `(social_account_id, collected_at desc)` and `(post_platform_id, metric_name, collected_at desc)`.
9. **`public.publishing_logs`**: `id (uuid PK)`, `user_id (uuid FK)`, `post_platform_id (uuid FK post_platforms nullable)`, `workflow_name (text)`, `action (text not null)`, `status (text)`, `response (jsonb)`, `error_message (text)`, `created_at (timestamptz)`.
10. **`public.webhook_events`**: `id (uuid PK)`, `platform (text not null)`, `event_type (text not null)`, `external_event_id (text not null)`, `payload_summary (jsonb)`, `processing_status (text check in ('received','processing','processed','ignored','failed'))`, `error_message (text)`, `received_at (timestamptz default now())`, `processed_at (timestamptz)`. Unique `(platform, external_event_id)`. Service-role writes; authenticated owner read-only policy for `/logs`.
11. **`public.user_settings`**: `user_id (uuid PK FK auth.users)`, `default_timezone (text default 'Asia/Karachi')`, `notification_preferences (jsonb)`, `google_drive_root_folder_id (text)`, `automation_settings (jsonb)`, `created_at`, `updated_at`.

### Atomic Job Claiming RPC
- `private.claim_due_post_platforms(p_worker_id text, p_limit int default 5)` (service-role only):
  - Uses `SELECT ... FOR UPDATE SKIP LOCKED` to atomically claim due rows (`scheduled_at <= now()`, retryable `failed` rows with `next_retry_at <= now()`, or stale `processing` locks older than 15 minutes).
  - Sets `publishing_status = 'processing'`, `locked_at = now()`, `locked_by = p_worker_id`, `attempt_count = attempt_count + 1`, and returns claimed jobs.

---

## 7. n8n Workflow Architecture (Amazon VPS)

All workflow JSON definitions live under `n8n/workflows/` and run on the Amazon VPS.

| # | Workflow | Trigger | Responsibility |
|---|---|---|---|
| WF1 | Social Account Management | Webhook + 6-hourly Schedule | Refresh expiring Google/Meta tokens before expiry, verify channel/Page/IG connection health, mark expired/revoked accounts and alert owner. |
| WF2 | Content Submission Hook | Signed Webhook (from Vercel) | Triggered on "Publish Now" submissions to validate & immediately kick WF3 without waiting for the next 1-minute cron tick. |
| WF3 | Content Scheduler | 1-min Schedule Trigger (+ Sub-workflow call from WF2) | Calls `claim_due_post_platforms`, routes each job by `platform` to WF4/WF5/WF6, writes `publishing_logs`, enforces idempotency. |
| WF4 | YouTube Publisher | Sub-workflow (from WF3) | Streams video from Google Drive (via `leadway-media-proxy` / streaming HTTP) to YouTube Data API v3 resumable upload (`title`, `description`, `tags`, `categoryId`, `privacyStatus`), saves `published_post_id` & URL. |
| WF5 | Facebook Publisher | Sub-workflow (from WF3) | Uses Page access token to publish text, link, image, or video posts via Meta Graph API (Live Mode), saves `published_post_id` & URL. |
| WF6 | Instagram Publisher | Sub-workflow (from WF3) | Uses short-lived signed `leadway-media-proxy` URL (or Meta `rupload` for Reels/large videos), creates IG media container (image/video/Reel/carousel), polls container readiness (bounded attempts), publishes, revokes temp access, saves `published_post_id` & URL. |
| WF7 | *(X Publisher — Deferred)* | — | Deferred to post-v1. |
| WF8 | Unified Inbox | Signed Webhook (replies + Meta webhook events) + 5-min Schedule | Polls YouTube comments & Standard-Access FB/IG post comments; normalizes incoming Meta webhook events if/when Advanced Access is active; executes supported outbound replies; flags unsupported operations cleanly. |
| WF9 | Analytics Collector | Configurable Schedule (default 6h) + Manual Webhook | Collects available account-level metrics and Leadway-published post metrics from YouTube Analytics, FB Page Insights, and IG Insights; stores timestamped `analytics_snapshots` (omits/nulls unavailable metrics). |
| WF10 | Google Drive Media Helpers | Sub-workflow / Signed Webhook | Backend Drive metadata verification & media stream coordination for publishing workflows. |
| WF11 | Error Handling | n8n Global Error Trigger + Sub-workflow call | Classifies errors (rate-limit / transient / auth / permanent), computes exponential backoff (`2^attempt` minutes, capped), updates `post_platforms` & `publishing_logs`, flags auth failures `expired`/`revoked`, sends owner alert (in-app + optional email/Telegram). |

---

## 8. Incremental 6-Phase Delivery Roadmap

Each phase gets its own focused implementation plan (`docs/superpowers/plans/YYYY-MM-DD-phase-N-*.md`) and ends with working, verified software before starting the next phase:

1. **Phase 1 — Foundation, Auth, Database & VPS Infrastructure:**
   - Next.js (React/TS/Tailwind) app scaffold on Vercel with all 10 dashboard routes + `/login` + `/privacy` + `/api/meta/data-deletion`.
   - Supabase SQL migrations for all 11 tables, indexes, RLS policies, and `private.claim_due_post_platforms` RPC (verified with Supabase advisors).
   - AES-256-GCM token encryption module + HMAC signature verification utilities.
   - Amazon VPS `docker-compose.yml` (`caddy` + `n8n` + `leadway-media-proxy` skeleton + DuckDNS), 2 GB swap setup guide, and health-check workflow.
   - Settings page & Connected Accounts shell.
2. **Phase 2 — Google Drive Media Library:**
   - Google OAuth 2.0 (`drive.file`) + token storage/refresh + auto-creation of `Leadway Media` root folder.
   - Direct browser-to-Drive resumable upload, folder browse/create/rename/search, **Google Picker** import, `media_files` sync, and HTTP `Range` video preview/download via `leadway-media-proxy`.
   - WF10 (Drive helpers).
3. **Phase 3 — Core Scheduler, Calendar, Logs & YouTube End-to-End:**
   - Content Scheduler (draft, immediate, scheduled), Content Calendar (month/week/day + reschedule/cancel), Publishing History, Automation Logs.
   - YouTube OAuth + channel info retrieval.
   - WF1 (token refresh), WF2 (immediate publish hook), WF3 (1-min atomic scheduler), WF4 (YouTube streaming resumable publisher), WF11 (error handling & exponential backoff).
4. **Phase 4 — Facebook Pages & Instagram Publishing:**
   - Meta OAuth (Live Mode, Standard Access) + Facebook Page & linked Instagram Business/Creator discovery/selection.
   - `leadway-media-proxy` signed temporary delivery / Meta `rupload` integration for large Reels & images.
   - WF5 (Facebook publisher) & WF6 (Instagram publisher: images, videos/Reels, carousels).
5. **Phase 5 — Unified Inbox:**
   - Verified & deduplicated Meta Webhook endpoint (`/api/webhooks/meta`).
   - WF8 (Unified Inbox) for YouTube video comments & replies, supported FB/IG post comments & replies, and ready-to-activate Meta DM/webhook normalization with clear Standard-Access limitation notices in the UI.
   - Inbox UI (platform/account/read/unanswered filters, search, conversation thread, reply box, refresh).
6. **Phase 6 — Insights & Analytics:**
   - WF9 (Analytics Collector) for official YouTube, Facebook Page, and Instagram account metrics + Leadway-published post metrics.
   - Insights UI (Today / 7d / 30d / 90d / custom date range, account & platform comparisons, top Leadway posts, trend charts, null-safe rendering, CSV export).

---

## 9. Decisions Made vs. Left to the Builder

### Decided by User
- Personal single-owner platform; no paid third-party social publishing services.
- Initial platforms: **YouTube, Facebook Pages, Instagram** (X deferred).
- Hosting: **Vercel Free** + **Supabase Cloud Free** + **Existing Amazon VPS** (2 GB RAM, 60 GB SSD / ~30 GB free, ports 80/443 free) running Dockerized n8n behind **DuckDNS + Caddy HTTPS (Option B)**.
- Meta App targets **Live Mode (Standard Access)** without Business Verification / App Review.
- Google Drive uses **`drive.file` + dedicated Leadway folder + Google Picker**.
- Post-level analytics tracks **Leadway-published posts only**.
- `Asia/Karachi` default display timezone; UTC storage; 6-phase delivery order.

### Architect Calls Made (Reviewable on Approval)
1. **Next.js App Router** (React + TypeScript + Tailwind CSS, Node.js runtime) on Vercel for unified UI + synchronous API routes.
2. **Unexposed `private.social_account_tokens` schema** + AES-256-GCM encryption (keys only in Vercel & VPS env vars) so tokens are never reachable through the Supabase public Data API.
3. **Lightweight `leadway-media-proxy` Node.js sidecar** (~30 MB RAM) alongside `n8n` and `caddy` on the Amazon VPS to provide HTTP `Range` video previews, >4 MB Drive downloads, and temporary HMAC-signed media URLs / Meta `rupload` streaming for Instagram Reels (bypassing both Vercel's 4.5 MB cap and Supabase Free's 50 MB Storage cap).
4. **Clean Sync/Async Boundary:** Vercel Next.js owns synchronous dashboard CRUD & Drive folder operations (resilient if VPS restarts); n8n owns async scheduling, heavy publishing, token refresh, inbox sync, analytics, and error handling.
5. **Owner Failure/Reauth Alerts:** In-app Dashboard alert banners + optional Email/Telegram webhook configurable in `/settings`.

### Intentionally Left to the Builder (Implementation Plans)
- UI component/charting/calendar library choices (e.g., Tailwind + Lucide icons + Recharts).
- Exact internal directory layout and test runner setup (Vitest + integration tests).
- Exact n8n workflow JSON node schemas (verified against the pinned n8n Docker image version per phase).
- Exact Google & Meta API version strings, scopes, and payload fields (verified against live official docs at the start of Phases 2–6).
