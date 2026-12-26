# Leadway Phase 4 — Facebook Pages & Instagram Publishing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (Native) with strict TDD (`test-driven-development`), `ponytail` (`full`), and end-of-phase whole-branch `pro` code review + `verification-before-completion`.

**Goal:** Enable connecting the owner's Facebook Pages and linked Instagram Business/Creator accounts via official Meta OAuth (Live Mode, Standard Access), composing & scheduling independent Facebook (text, link, photo, video) and Instagram (JPEG image, Reel, carousel) posts, and publishing them end-to-end via `leadway-media-proxy` + n8n (`WF05`, `WF06`) with short-lived, auto-revoked temporary media URLs and zero public Google Drive exposure.

**Branch:** `feat/phase-4-meta-publishing` (branched off `feat/phase-3-scheduler-youtube`).

**Database Migrations:** None required — `social_accounts`, `private.social_account_tokens`, `post_platforms.platform_options`, and `publishing_logs` already support `facebook` and `instagram`.

---

## Verified Official Meta API Contract (Verified 2026-12-26)

- **Graph API Version:** `v25.0` default (configurable via `META_GRAPH_API_VERSION`; supported until July 29, 2028).
- **OAuth Authorize URL:** `https://www.facebook.com/{version}/dialog/oauth`
  - Standard scopes (Live Mode, Standard Access for owner's own Pages/IG): `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `instagram_basic`, `instagram_content_publish`.
  - Optional `META_LOGIN_CONFIG_ID` supported for Facebook Login for Business configurations (`config_id` + `override_default_response_type=true`).
- **Token Exchange & Storage:**
  1. `GET https://graph.facebook.com/{v}/oauth/access_token` (`code` → short-lived User Token).
  2. `GET https://graph.facebook.com/{v}/oauth/access_token?grant_type=fb_exchange_token` → **60-day long-lived User Token**.
  3. `GET https://graph.facebook.com/{v}/me/permissions` → verify granted scopes fail-closed.
  4. `GET https://graph.facebook.com/{v}/me/accounts?fields=id,name,username,access_token,tasks,instagram_business_account{id,username,name}` →
     - **Facebook Pages (`facebook`):** store **non-expiring Page Access Token** (`token_expiry = null`) in `private.social_account_tokens`.
     - **Instagram Business/Creator (`instagram`):** store **60-day long-lived Facebook User Access Token** (`token_expiry = now + expires_in`) in `private.social_account_tokens`, as `graph.facebook.com/{ig-user-id}/media` and `media_publish` officially require a User Access Token with Page tasks (`CREATE_CONTENT` / `MANAGE`).
- **Facebook Publishing Endpoints (Page Access Token):**
  - Text / Link: `POST https://graph.facebook.com/{v}/{pageId}/feed` (`message`, optional `link`).
  - Photo: `POST https://graph.facebook.com/{v}/{pageId}/photos` (`url`, `message`).
  - Video: `POST https://graph-video.facebook.com/{v}/{pageId}/videos` (`file_url`, `description`, optional `title`).
- **Instagram Publishing Endpoints (User Access Token on `graph.facebook.com`):**
  - Single Image (`image/jpeg` ONLY, <= 8 MB): `POST /{igId}/media` (`image_url`, `caption`) → poll `GET /{id}?fields=status_code,status` until `FINISHED` → `POST /{igId}/media_publish` → `GET /{mediaId}?fields=permalink`.
  - Standalone Video / Reel (`video/mp4` or `video/quicktime`): `POST /{igId}/media` (`media_type=REELS`, `video_url`, `caption`) → poll until `FINISHED` → `media_publish` → `permalink`. *(Note: Meta rejects `media_type=VIDEO` for standalone posts with subcode `2207089`; `REELS` is mandatory.)*
  - Carousel (2–10 items): create child containers (`is_carousel_item=true`, `image_url` for JPEG or `media_type=VIDEO` + `video_url` for video) → poll video children → parent container (`media_type=CAROUSEL`, `children`, `caption`) → poll parent → `media_publish` → `permalink`.
- **Private Media Delivery (Zero Public Drive Links, Zero RAM Buffering):**
  - `leadway-media-proxy` mints 30-min HMAC-signed URLs on `MEDIA_PROXY_PUBLIC_URL` (`/media/stream?fileId=...&token=...`, `purpose: 'ig_publish'`, unique `jti`) and **revokes every `jti` immediately in a `finally` block** once Facebook/Instagram finishes publishing.

---

## Task Breakdown

### Task 1: Environment Config & Meta OAuth Library
- **Modify:** `src/lib/env.ts`, `.env.example` — add optional `META_APP_ID`, `META_LOGIN_CONFIG_ID`, `META_GRAPH_API_VERSION` (default `'v25.0'`), plus `getMetaOAuthEnv()` helper.
- **Create:** `src/lib/meta/oauth.ts` — URL builder, token exchange (`code` → short-lived → 60-day long-lived), `/me/permissions` fail-closed check, paginated `/me/accounts` discovery (Pages + linked IG Business/Creator), upsert into `social_accounts` + `private.social_account_tokens`, `disconnectMetaAccount`, and error classification.
- **Tests:** `tests/meta-oauth.test.ts` (URL builder for standard & Business Login `config_id`, token exchange chain, scope failure rejection, Page + IG parsing, error classification).

### Task 2: Meta OAuth API Routes & Connected Accounts UI
- **Create:**
  - `src/app/api/oauth/meta/start/route.ts` — owner-guarded, sets HttpOnly `lw_meta_oauth_state` cookie, redirects to Meta OAuth dialog.
  - `src/app/api/oauth/meta/callback/route.ts` — verifies owner + state cookie, exchanges code, discovers and upserts Pages & linked IG accounts, redirects to `/accounts?connected=meta` or `/accounts?error=<code>`.
  - `src/app/api/oauth/meta/[accountId]/route.ts` — `DELETE` disconnects a specific Facebook Page or Instagram account cleanly.
  - `src/components/accounts/meta-account-actions.tsx` — Connect/Reconnect Meta button, Standard Access scope note, individual Disconnect buttons per Page/IG account.
- **Modify:** `src/app/(dashboard)/accounts/page.tsx` — wire `MetaAccountActions` into Facebook Pages and Instagram cards + clear Meta OAuth error banner messages.

### Task 3: Facebook & Instagram Post Validation + Scheduler / Calendar UI
- **Modify:** `src/lib/posts/schema.ts` —
  - Facebook non-draft validation: require at least one of `caption`, `media_file_id`, or valid `http(s)` `platform_options.link_url`.
  - Instagram non-draft validation: `media_kind` in `['image', 'reel', 'carousel']`; require `media_file_id` (or `carousel_media_file_ids` with 2–10 UUIDs for carousel); combined `caption` + `hashtags` <= 2,200 chars.
  - Mirror rules inside `validateResultingPostPlatform` for `PATCH /api/posts/[id]`.
- **Modify:** `src/components/scheduler/post-composer.tsx` —
  - Facebook section: Caption, optional Link URL, optional media override.
  - Instagram section: Media Kind (`image` / `reel` / `carousel`), Caption + Hashtags with live 2,200-char counter, inline JPEG / MP4-MOV format note, and multi-file Carousel picker (add/remove/reorder 2–10 Drive files).
- **Modify:** `src/components/calendar/content-calendar.tsx` — support editing Facebook `link_url` and Instagram `hashtags` alongside caption/title/schedule.
- **Tests:** Expand `tests/posts-schema.test.ts` for Facebook text/link/media, Instagram image/reel/carousel, and `PATCH` bypass prevention.

### Task 4: VPS `leadway-media-proxy` Revocable Signed Tokens & Meta Auth Helper
- **Modify:** `vps/media-proxy/verify.mjs` — add `signProxyToken(...)` with unique `jti`, `revokeProxyToken(jti)`, and revocation check inside `verifyProxyToken` (with automatic expiry pruning).
- **Create:** `vps/media-proxy/meta-auth.mjs` — fetches & decrypts Meta tokens via Supabase `get_social_account_token`, validates platform ownership, and classifies Meta Graph API errors (`code 190` → `auth`, `4/17/32/613` → `rate_limit`, `5xx` → `transient`, `4xx` → `permanent`).

### Task 5: VPS `leadway-media-proxy` Facebook & Instagram Publishers
- **Create:**
  - `vps/media-proxy/facebook-publish.mjs` — text/link (`/feed`), photo (`/photos`), video (`graph-video.facebook.com/{v}/{pageId}/videos` with signed `file_url`), Drive MIME validation, guaranteed `jti` revocation in `finally`.
  - `vps/media-proxy/instagram-publish.mjs` — single JPEG image (`<= 8 MB`), Reel (`media_type=REELS`), Carousel (2–10 children), bounded status polling (`FINISHED`/`ERROR`/`EXPIRED`), `media_publish`, `permalink` lookup, guaranteed `jti` revocation in `finally`.
- **Modify:** `vps/media-proxy/server.mjs` — wire HMAC-protected `POST /media/internal/facebook-publish` and `POST /media/internal/instagram-publish` (already blocked externally by `vps/Caddyfile` `handle /media/internal/*`).
- **Tests:** `tests/media-proxy-meta.test.ts` — token signing + immediate revocation, Facebook text/link/photo/video publishing, Instagram image/JPEG enforcement/Reel polling/Carousel publishing, Meta `code 190` auth error classification, and internal endpoint HMAC auth.

### Task 6: n8n Workflows (`WF05`, `WF06`, `WF01` Meta Health Check)
- **Create:**
  - `n8n/workflows/wf05-facebook-publisher.json` — HMAC webhook `leadway-publish-facebook`, resolves Drive file ID if attached, calls `POST /media/internal/facebook-publish`, updates `post_platforms`, writes `publishing_logs`, delegates errors to `WF11`.
  - `n8n/workflows/wf06-instagram-publisher.json` — HMAC webhook `leadway-publish-instagram`, resolves Drive file ID(s) (including `carousel_media_file_ids`), calls `POST /media/internal/instagram-publish`, updates `post_platforms`, writes `publishing_logs`, delegates errors to `WF11`.
- **Modify:** `n8n/workflows/wf01-account-token-refresh.json` — add Meta account health & expiry sweep (marks Instagram `expiring` within 7 days / `expired` past expiry; verifies Facebook Page token via Graph API and marks `revoked` on code `190`; logs alerts).
- **Tests:** Expand `tests/n8n-workflows.test.ts` to validate WF05, WF06, and updated WF01 (UUID `webhookId`, `getBinaryDataBuffer`, `this.helpers.httpRequest`, FilterValue v2 `If` nodes, zero bare `fetch`).

### Task 7: Setup Guide, Verification & Whole-Branch Code Review
- **Create:** `docs/setup/phase-4-setup.md` — Meta App Live Mode Standard Access setup (Valid OAuth Redirect URI, linking IG Business/Creator to FB Page, Vercel/local env vars, Windows VPS PM2 `MEDIA_PROXY_PUBLIC_URL` + copying updated `media-proxy` files, importing WF05/WF06 & updating WF01, end-to-end verification checklist).
- **Verify:** `vitest run`, `tsc --noEmit`, `next build`, fresh `pro` whole-branch code reviewer subagent, fix all Critical/Important findings, final verification on committed HEAD.
