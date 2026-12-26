# Leadway Phase 3: Core Scheduler, Calendar, Logs & YouTube End-to-End Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Ponytail (`full`) rules apply: zero unnecessary dependencies (native `fetch`, reuse Phase 1/2 crypto, HMAC, auth, and `<MediaLibrary>`), smallest complete change, real tests for every non-trivial behavior.

**Goal:** Deliver the complete scheduling, calendar, history, logs, and end-to-end YouTube publishing pipeline: YouTube OAuth + channel info, Content Scheduler (`/scheduler`), Month/Week/Day Content Calendar (`/calendar`), Publishing History (`/history`), Automation Logs (`/logs`), zero-buffer Drive→YouTube streaming upload in `leadway-media-proxy`, and n8n Workflows WF1, WF2, WF3, WF4, and WF11.

**Architecture:** Vercel Next.js API routes own YouTube OAuth, synchronous post/draft/schedule/reschedule/cancel/retry CRUD against `scheduled_posts` & `post_platforms`, owner-gated `/api/logs` reads (including `service_role`-only `webhook_events`), and non-blocking HMAC pings to n8n WF2 for immediate publishing. On the Windows Server Amazon VPS, n8n WF3 runs every minute calling `public.claim_due_post_platforms` (`FOR UPDATE SKIP LOCKED`), routes YouTube jobs to WF4, which delegates zero-buffer Drive→YouTube resumable streaming to `leadway-media-proxy` (`POST /media/internal/youtube-upload`), and routes failures through WF11 for classification, exponential backoff, and optional Telegram/in-app alerts.

**Tech Stack:** Next.js 16 (App Router, Node.js runtime), native `fetch`, `@supabase/ssr`, `zod`, YouTube Data API v3 (verified: dedicated 100 uploads/day bucket, public/unlisted/private allowed on unverified projects), Node 24 ESM (`vps/media-proxy`), n8n 1.88.0 (`this.helpers.httpRequest` + `getBinaryDataBuffer`), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-26-leadway-design.md`

## Global Constraints

- Verified YouTube scopes: `https://www.googleapis.com/auth/youtube.upload`, `https://www.googleapis.com/auth/youtube.readonly`, `https://www.googleapis.com/auth/youtube.force-ssl`, `https://www.googleapis.com/auth/yt-analytics.readonly`, plus `openid email profile`.
- All timestamps persisted in UTC (`timestamptz`) and displayed/entered in the owner's configured IANA timezone (`Asia/Karachi` default).
- Never rely on long-running n8n `Wait` nodes; all due/retryable jobs claimed atomically via `public.claim_due_post_platforms`.
- Every `post_platforms` row carries a unique `idempotency_key`; editing or cancelling an already-`published` or currently-`processing` row must be rejected (`409`).
- Never buffer full YouTube videos in RAM on the 2 GB RAM Windows VPS — stream directly from Google Drive `?alt=media` into YouTube's resumable `Location` URI via `leadway-media-proxy`.
- All n8n Code nodes MUST use `this.helpers.httpRequest` (never bare `fetch(`) and `this.helpers.getBinaryDataBuffer(0, 'data')`, and every Webhook node MUST pin a UUID `webhookId`.

## Review Focus

- **Editing or cancelling an already-`published` or in-flight `processing` post** → `PATCH`/`DELETE /api/posts/[id]` must reject with `409 Conflict` so published history is immutable and active workers are never corrupted (pinned in Task 2).
- **Incomplete YouTube post submitted as `scheduled` vs `draft`** (missing title, >100-char title, or missing video `media_file_id`) → must reject `scheduled`/`immediate` with `400` while allowing partial `draft` saves (pinned in Task 2).
- **Granular YouTube OAuth consent without `youtube.upload`** → callback must reject/redirect with `missing_youtube_scope` instead of saving a broken channel connection (pinned in Task 1).
- **Unauthorized or replayed call to `POST /media/internal/youtube-upload`** → must reject with `401` unless valid HMAC-SHA256 `x-leadway-timestamp` + `x-leadway-signature` within 300s skew (pinned in Task 5).
- **Exponential backoff cap & error classification** (`invalid_grant`/401 → `auth` non-retryable + mark account `revoked`; 429/5xx → retryable with `min(2^attempt, 60)` min backoff; 400 validation → permanent) → verified in Task 2 & Task 6 tests.

---

## File Structure

```text
.
├── src/
│   ├── lib/
│   │   ├── google/
│   │   │   └── youtube.ts                             # YouTube OAuth scopes, auth URL, channels.list, categories
│   │   ├── n8n/
│   │   │   └── trigger.ts                             # HMAC-signed non-blocking n8n webhook helper
│   │   └── posts/
│   │       └── schema.ts                              # Zod schemas, timezone/UTC helper, status guards, backoff calc
│   ├── app/
│   │   ├── api/
│   │   │   ├── oauth/google/youtube/
│   │   │   │   ├── start/route.ts                     # GET start YouTube OAuth with CSRF state cookie
│   │   │   │   ├── callback/route.ts                  # GET verify state/scope, fetch channels, save encrypted tokens
│   │   │   │   └── [accountId]/route.ts               # DELETE disconnect YouTube channel (409 on active jobs)
│   │   │   ├── posts/
│   │   │   │   ├── route.ts                           # GET list/filter posts, POST create draft/scheduled/immediate
│   │   │   │   └── [id]/route.ts                      # PATCH edit/reschedule/cancel/retry, DELETE draft/cancelled
│   │   │   └── logs/
│   │   │       └── route.ts                           # GET owner-gated publishing_logs + webhook_events
│   │   └── (dashboard)/
│   │       ├── accounts/page.tsx                      # Wire live YouTube Connect/Reconnect/Disconnect actions
│   │       ├── scheduler/page.tsx                     # Live Content Scheduler
│   │       ├── calendar/page.tsx                      # Live Month/Week/Day Content Calendar
│   │       ├── history/page.tsx                       # Live Publishing History + Retry
│   │       └── logs/page.tsx                          # Live Automation Logs + Webhook Events
│   └── components/
│       ├── accounts/
│       │   └── youtube-account-actions.tsx            # Connect/Disconnect UI for YouTube channels
│       ├── scheduler/
│       │   └── post-composer.tsx                      # Multi-platform composer reusing <MediaLibrary onSelectMedia>
│       ├── calendar/
│       │   └── content-calendar.tsx                   # Month/Week/Day views + quick reschedule/edit/cancel drawer
│       ├── history/
│       │   └── publishing-history.tsx                 # Filterable history table + external links + Retry button
│       └── logs/
│           └── automation-logs.tsx                    # Tabbed publishing_logs + webhook_events viewer
├── vps/
│   ├── docker-compose.yml                             # Pass N8N_WEBHOOK_SECRET to leadway-media-proxy, MEDIA_PROXY_INTERNAL_URL to n8n
│   └── media-proxy/
│       ├── google-auth.mjs                            # Shared AES-256-GCM decrypt + Supabase token RPC + Google refresh
│       ├── drive-stream.mjs                           # Refactored to reuse google-auth.mjs
│       ├── youtube-upload.mjs                         # Streaming Drive -> YouTube Data API v3 resumable upload
│       ├── server.mjs                                 # Add HMAC-gated POST /media/internal/youtube-upload
│       ├── server.d.mts                               # Updated TS declaration
│       └── Dockerfile                                 # Copy google-auth.mjs & youtube-upload.mjs
├── n8n/workflows/
│   ├── wf01-account-token-refresh.json                # 6-hourly token refresh & expiry monitor
│   ├── wf02-content-submission.json                   # Signed immediate-publish webhook -> triggers WF3
│   ├── wf03-content-scheduler.json                    # 1-min atomic SKIP LOCKED claimer + platform router
│   ├── wf04-youtube-publisher.json                    # Calls media-proxy YouTube streamer + records result
│   └── wf11-error-handler.json                        # Error classifier, backoff scheduler, account revoke, alerts
├── docs/setup/
│   └── phase-3-setup.md                               # YouTube API setup, Windows VPS env updates, WF1-WF4/WF11 import
└── tests/
    ├── youtube-oauth.test.ts
    ├── posts-scheduler.test.ts
    ├── youtube-upload-proxy.test.ts
    └── phase3-workflows-contract.test.ts
```

---

### Task 1: YouTube OAuth, Channel Discovery & `/accounts` Live Wiring

**Files:**
- Create: `src/lib/google/youtube.ts`, `src/app/api/oauth/google/youtube/start/route.ts`, `src/app/api/oauth/google/youtube/callback/route.ts`, `src/app/api/oauth/google/youtube/[accountId]/route.ts`, `src/components/accounts/youtube-account-actions.tsx`
- Modify: `src/app/(dashboard)/accounts/page.tsx`
- Test: `tests/youtube-oauth.test.ts`

**Interfaces:**
- Consumes: `createOAuthState`, `verifyOAuthState`, `exchangeGoogleAuthCode` (`src/lib/google/oauth.ts`), `encryptToken`, `requireOwnerSession`, `createAdminSupabaseClient`, `public.upsert_social_account_token`.
- Produces:
  - `YOUTUBE_UPLOAD_SCOPE`, `YOUTUBE_SCOPES`, `YOUTUBE_STATE_COOKIE`, `YOUTUBE_CATEGORIES`
  - `hasYouTubeUploadScope(scopeString: string | null | undefined): boolean`
  - `buildYouTubeAuthUrl(params: { clientId: string; redirectUri: string; state: string }): string`
  - `fetchMyYouTubeChannels(accessToken: string, fetchImpl?: typeof fetch): Promise<YouTubeChannelInfo[]>`

- [ ] **Step 1: Write failing tests in `tests/youtube-oauth.test.ts`**
  Test `buildYouTubeAuthUrl` (verified scopes, `access_type=offline`, `prompt=consent`), `hasYouTubeUploadScope` (rejects missing upload scope), and `fetchMyYouTubeChannels` (parses `channels.list?part=snippet,statistics&mine=true` and throws when user has no channel).
- [ ] **Step 2: Run test to verify RED**
  Run: `.\node_modules\.bin\vitest.cmd run tests/youtube-oauth.test.ts` → Expected: FAIL (`Cannot find package '@/lib/google/youtube'`).
- [ ] **Step 3: Implement `src/lib/google/youtube.ts`, the 3 YouTube OAuth routes, `YouTubeAccountActions`, and wire into `/accounts`**
  `DELETE /api/oauth/google/youtube/[accountId]` returns `409` if `post_platforms` references the account (`23503` FK restrict) with a clear message to cancel/remove scheduled jobs first.
- [ ] **Step 4: Run full suite + typecheck**
  Run: `.\node_modules\.bin\vitest.cmd run; .\node_modules\.bin\tsc.cmd --noEmit` → Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat(phase-3): add YouTube OAuth, channel discovery, and /accounts connect actions"`

---

### Task 2: Posts, Scheduling, History & Logs API Routes

**Files:**
- Create: `src/lib/posts/schema.ts`, `src/lib/n8n/trigger.ts`, `src/app/api/posts/route.ts`, `src/app/api/posts/[id]/route.ts`, `src/app/api/logs/route.ts`
- Test: `tests/posts-scheduler.test.ts`

**Interfaces:**
- Consumes: `requireOwnerSession`, `createServerSupabaseClient`, `createAdminSupabaseClient`, `signN8nWebhook`, `getServerEnv`, `redactSensitive`.
- Produces:
  - `createPostRequestSchema`, `patchPostPlatformSchema`
  - `canMutatePublishingStatus(status: PublishingStatus, action: 'edit' | 'cancel' | 'retry' | 'delete'): boolean`
  - `computeRetryBackoffMinutes(attemptCount: number): number` (`Math.min(2 ** Math.max(attemptCount, 1), 60)`)
  - `triggerN8nWebhook(path: string, payload: Record<string, unknown>): Promise<{ ok: boolean; status?: number; error?: string }>`
  - `GET/POST /api/posts`, `PATCH/DELETE /api/posts/[id]`, `GET /api/logs`

- [ ] **Step 1: Write failing tests in `tests/posts-scheduler.test.ts`**
  Assert:
  - Scheduled YouTube post without `title` or `media_file_id` fails Zod validation, while `mode: 'draft'` succeeds without them.
  - YouTube title > 100 chars fails validation.
  - `canMutatePublishingStatus` blocks `edit`/`cancel`/`delete` on `'published'` and `'processing'`, and allows `'retry'` only on `'failed'` or `'cancelled'`.
  - `computeRetryBackoffMinutes` returns `2, 4, 8, 16, 32, 60, 60` for attempts `1..7`.
- [ ] **Step 2: Run test to verify RED**
  Run: `.\node_modules\.bin\vitest.cmd run tests/posts-scheduler.test.ts` → Expected: FAIL.
- [ ] **Step 3: Implement `src/lib/posts/schema.ts`, `src/lib/n8n/trigger.ts`, `/api/posts`, `/api/posts/[id]`, and `/api/logs`**
  - `POST /api/posts`: creates 1 `scheduled_posts` row + N `post_platforms` rows (each with unique `lw_<uuid>` `idempotency_key` and UTC `scheduled_at`). If any item is `mode: 'immediate'`, sets `publishing_status: 'scheduled'`, `scheduled_at: now()` and fires non-blocking `triggerN8nWebhook('/webhook/leadway-publish-now', { postId })`. Writes an initial `publishing_logs` entry.
  - `PATCH /api/posts/[id]`: enforces `canMutatePublishingStatus` (`409` on immutable status), updates fields/schedule/status, fires WF2 webhook on `retry` or immediate publish.
  - `GET /api/logs`: owner-gated, returns recent `publishing_logs` (RLS client) + recent `webhook_events` (admin client, read-only).
- [ ] **Step 4: Run full suite + typecheck**
  Run: `.\node_modules\.bin\vitest.cmd run; .\node_modules\.bin\tsc.cmd --noEmit` → Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat(phase-3): add posts scheduler CRUD, retry/cancel guards, n8n trigger, and owner logs API"`

---

### Task 3: Content Scheduler (`/scheduler`) & Content Calendar (`/calendar`) UIs

**Files:**
- Create: `src/components/scheduler/post-composer.tsx`, `src/components/calendar/content-calendar.tsx`
- Modify: `src/app/(dashboard)/scheduler/page.tsx`, `src/app/(dashboard)/calendar/page.tsx`

**Interfaces:**
- Consumes: `GET/POST /api/posts`, `PATCH/DELETE /api/posts/[id]`, `<MediaLibrary onSelectMedia={...} />` (Phase 2), owner `default_timezone` (`Asia/Karachi`).
- Produces:
  - Live `/scheduler` composer supporting media picker modal (selecting from Google Drive), multi-account selection, independent per-platform fields (YouTube title, description, tags, category, privacy status, independent publish mode & date/time in `Asia/Karachi` converted to UTC ISO), Save Draft / Publish Now / Schedule.
  - Live `/calendar` with **Month**, **Week**, and **Day** views in owner's timezone, platform & status pills, and click-to-edit drawer (edit title/caption, reschedule, publish now, cancel).

- [ ] **Step 1: Implement `PostComposer` and wire `src/app/(dashboard)/scheduler/page.tsx`**
- [ ] **Step 2: Implement `ContentCalendar` and wire `src/app/(dashboard)/calendar/page.tsx`**
- [ ] **Step 3: Run full suite + typecheck**
  Run: `.\node_modules\.bin\vitest.cmd run; .\node_modules\.bin\tsc.cmd --noEmit` → Expected: PASS.
- [ ] **Step 4: Commit**
  `git commit -m "feat(phase-3): build Content Scheduler composer and Month/Week/Day Content Calendar UIs"`

---

### Task 4: Publishing History (`/history`) & Automation Logs (`/logs`) UIs

**Files:**
- Create: `src/components/history/publishing-history.tsx`, `src/components/logs/automation-logs.tsx`
- Modify: `src/app/(dashboard)/history/page.tsx`, `src/app/(dashboard)/logs/page.tsx`

**Interfaces:**
- Consumes: `GET /api/posts`, `PATCH /api/posts/[id]` (Retry/Cancel), `GET /api/logs`, owner `default_timezone`.
- Produces:
  - Live `/history` page with platform/status filters, external published URL links (`https://youtu.be/...`), attempt counters, error messages, and one-click Retry for failed jobs.
  - Live `/logs` page with **Publishing & Workflow Logs** and **Webhook Events** tabs, search/status filters, expandable JSON payload inspector, and Refresh button.

- [ ] **Step 1: Implement `PublishingHistory` and wire `src/app/(dashboard)/history/page.tsx`**
- [ ] **Step 2: Implement `AutomationLogs` and wire `src/app/(dashboard)/logs/page.tsx`**
- [ ] **Step 3: Run full suite + typecheck + `next build`**
  Run: `.\node_modules\.bin\vitest.cmd run; .\node_modules\.bin\tsc.cmd --noEmit; .\node_modules\.bin\next.cmd build` → Expected: PASS (exit 0).
- [ ] **Step 4: Commit**
  `git commit -m "feat(phase-3): build Publishing History and Automation Logs dashboard modules"`

---

### Task 5: `leadway-media-proxy` Streaming Drive → YouTube Resumable Upload Endpoint

**Files:**
- Create: `vps/media-proxy/google-auth.mjs`, `vps/media-proxy/youtube-upload.mjs`, `tests/youtube-upload-proxy.test.ts`
- Modify: `vps/media-proxy/drive-stream.mjs`, `vps/media-proxy/server.mjs`, `vps/media-proxy/server.d.mts`, `vps/media-proxy/Dockerfile`, `vps/docker-compose.yml`

**Interfaces:**
- Consumes: `N8N_WEBHOOK_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `TOKEN_ENCRYPTION_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `public.get_social_account_token`, `public.upsert_social_account_token`.
- Produces:
  - `POST /media/internal/youtube-upload` (HMAC-gated via `x-leadway-timestamp` + `x-leadway-signature` using `N8N_WEBHOOK_SECRET`, 300s replay window) accepting `{ driveFileId, driveAccountId?, youtubeAccountId, title, description?, tags?, categoryId?, privacyStatus? }` and returning `{ ok: true, videoId, publishedUrl }`.
  - `uploadDriveVideoToYouTube(...)` streaming Drive `?alt=media` body straight into YouTube's resumable `Location` URI (`duplex: 'half'`, zero full-video RAM buffer).

- [ ] **Step 1: Write failing tests in `tests/youtube-upload-proxy.test.ts`**
  Assert:
  - Unsigned / tampered / expired (>300s) `POST /media/internal/youtube-upload` returns `401`.
  - Valid signed request calls Drive metadata + YouTube resumable init (`https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`) + streams Drive bytes via `PUT` to returned `Location` URI and returns `{ ok: true, videoId: 'yt_123', publishedUrl: 'https://youtu.be/yt_123' }`.
  - `invalid_grant` during YouTube token refresh marks `social_accounts.connection_status = 'revoked'` and returns `{ ok: false, errorType: 'auth' }`.
- [ ] **Step 2: Run test to verify RED**
  Run: `.\node_modules\.bin\vitest.cmd run tests/youtube-upload-proxy.test.ts` → Expected: FAIL.
- [ ] **Step 3: Refactor `google-auth.mjs`, implement `youtube-upload.mjs`, wire `POST /media/internal/youtube-upload` in `server.mjs`, update `Dockerfile` & `docker-compose.yml`**
- [ ] **Step 4: Run full suite + typecheck**
  Run: `.\node_modules\.bin\vitest.cmd run; .\node_modules\.bin\tsc.cmd --noEmit` → Expected: PASS.
- [ ] **Step 5: Commit**
  `git commit -m "feat(phase-3): add HMAC-gated streaming Drive-to-YouTube upload endpoint to leadway-media-proxy"`

---

### Task 6: n8n Workflows (WF1, WF2, WF3, WF4, WF11) & Phase 3 Setup Runbook

**Files:**
- Create: `n8n/workflows/wf01-account-token-refresh.json`, `n8n/workflows/wf02-content-submission.json`, `n8n/workflows/wf03-content-scheduler.json`, `n8n/workflows/wf04-youtube-publisher.json`, `n8n/workflows/wf11-error-handler.json`, `docs/setup/phase-3-setup.md`, `tests/phase3-workflows-contract.test.ts`

**Interfaces:**
- Consumes: `public.claim_due_post_platforms`, `public.get_social_account_token`, `public.upsert_social_account_token`, `POST /media/internal/youtube-upload`, `N8N_WEBHOOK_SECRET`, `MEDIA_PROXY_INTERNAL_URL` (default `http://127.0.0.1:4000` on Windows VPS / `http://leadway-media-proxy:4000` in Docker).
- Produces:
  - 5 importable, filesystem-safe, `this.helpers.httpRequest`-based n8n 1.88.0 workflows + Windows/Docker setup runbook.

- [ ] **Step 1: Write failing contract & execution tests in `tests/phase3-workflows-contract.test.ts`**
  Assert all 5 workflow JSON files parse cleanly, every webhook node has a valid UUID `webhookId`, zero bare `fetch(` calls, zero `item.binary.data.data` reads, WF3 invokes `claim_due_post_platforms`, WF4 calls `/media/internal/youtube-upload`, and WF11's error classification + exponential backoff logic runs in-process and outputs `auth`/`rate_limit`/`transient`/`permanent` + bounded `next_retry_at`.
- [ ] **Step 2: Run test to verify RED**
  Run: `.\node_modules\.bin\vitest.cmd run tests/phase3-workflows-contract.test.ts` → Expected: FAIL (`ENOENT`).
- [ ] **Step 3: Write all 5 n8n workflow JSONs and `docs/setup/phase-3-setup.md`**
- [ ] **Step 4: Run complete Phase 3 verification suite**
  Run: `.\node_modules\.bin\vitest.cmd run; .\node_modules\.bin\tsc.cmd --noEmit; .\node_modules\.bin\next.cmd build` → Expected: ALL tests pass, 0 TS errors, `next build` exits 0.
- [ ] **Step 5: Commit**
  `git commit -m "feat(phase-3): add WF1/WF2/WF3/WF4/WF11 n8n workflows and Phase 3 setup guide"`
