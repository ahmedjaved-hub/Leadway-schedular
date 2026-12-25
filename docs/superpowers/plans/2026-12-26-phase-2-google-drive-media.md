# Leadway Phase 2: Google Drive Media Library Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Ponytail (`full`) rules apply: smallest complete change, zero unnecessary dependencies (native `fetch` over `googleapis`), reuse Phase 1 crypto/HMAC/auth/RPC primitives.

**Goal:** Deliver the complete Google Drive Media Library: Google OAuth 2.0 (`drive.file`) with encrypted token storage & auto-refresh, dedicated `Leadway Media` folder browsing/creation/renaming/search, direct browser-to-Drive resumable uploads (bypassing Vercel's 4.5 MB cap), Google Picker import for pre-existing Drive files, HTTP `Range` video previews & large-file downloads via `leadway-media-proxy` on the Amazon VPS, and n8n Workflow 10 (`wf10-google-drive-manager.json`).

**Architecture:** Vercel Next.js API routes own Google OAuth callbacks, synchronous Drive v3 metadata/folder/resumable-upload-init calls, and `media_files` persistence (using `public.upsert_social_account_token` / `public.get_social_account_token` + AES-256-GCM). Browser uploads stream directly to Google's resumable `Location` URI; browser imports use Google Identity Services + Google Picker (`drive.file`) without exposing backend tokens; >4 MB downloads and `<video>` previews stream through `leadway-media-proxy` on the Amazon VPS with HTTP `Range` (`206 Partial Content`) support.

**Tech Stack:** Next.js 16 (App Router, Node.js runtime), native `fetch`, `@supabase/ssr`, `zod`, Google Drive API v3 REST, Google OAuth 2.0, Google Picker JS SDK + GIS, Node 24 ESM (`vps/media-proxy`), n8n workflow JSON, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-26-leadway-design.md`

## Global Constraints

- Least-privilege Drive scope only: `https://www.googleapis.com/auth/drive.file` (+ `openid email profile` for account identity).
- Never expose backend OAuth access/refresh tokens or `GOOGLE_CLIENT_SECRET` to the browser or logs.
- Never proxy >4 MB uploads or video previews through Vercel serverless bodies (respect 4.5 MB cap).
- Never make private Google Drive files publicly shared.
- Reuse Phase 1 `encryptToken`/`decryptToken`, `mintMediaProxyToken`, `requireOwnerSession`, `redactSensitive`, and `service_role` token RPCs.
- All n8n webhooks MUST include a UUID `webhookId` and read raw binary body via `this.helpers.getBinaryDataBuffer(0, 'data')`.

## Review Focus

- **OAuth CSRF / state replay on Google callback** (missing, expired >10m, or tampered `state` cookie/query) → must reject with `400` and never save tokens (pinned in Task 1).
- **Drive query injection via user search/folder names** (filenames containing `'` or `\`) → `escapeDriveQuery()` must escape both so Drive `q=` queries cannot break out or fail with `400` (pinned in Task 2).
- **Revoked Google refresh token (`invalid_grant`)** → must transition `social_accounts.connection_status` to `'revoked'` and return a clear reconnect error instead of looping 500s (pinned in Task 1).
- **Cross-file or tampered `leadway-media-proxy` stream request & `Range` streaming** → must reject invalid tokens with `401` and forward `206 Partial Content` + `Content-Range` without buffering full video in RAM (pinned in Task 3).
- **Vercel 4.5 MB boundary on downloads/previews** → files `> 4_000_000` bytes or video previews must route through signed `leadway-media-proxy` URLs, never buffered in Vercel response body (pinned in Task 2).

---

## File Structure

```text
.
├── .env.example                                     # Add Google OAuth + Picker env vars
├── vps/.env.example                                 # Add GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET for token refresh
├── vps/docker-compose.yml                           # Pass Supabase + crypto + Google env to leadway-media-proxy
├── src/
│   ├── lib/
│   │   ├── env.ts                                   # Optional Google OAuth server env + Picker public env helpers
│   │   ├── security/
│   │   │   └── hmac.ts                              # Extend MediaProxyTokenPayload with optional accountId
│   │   └── google/
│   │       ├── oauth.ts                             # State HMAC, auth URL, code exchange, auto-refresh + RPC token store
│   │       └── drive.ts                             # Thin Drive v3 REST client (folders, list, search, rename, resumable init)
│   ├── app/
│   │   ├── api/
│   │   │   ├── oauth/google/drive/
│   │   │   │   ├── start/route.ts                   # GET initiate OAuth with HttpOnly CSRF state cookie
│   │   │   │   ├── callback/route.ts                # GET verify state, store encrypted tokens, ensure Leadway Media root
│   │   │   │   └── route.ts                         # DELETE disconnect Google Drive account
│   │   │   └── media/
│   │   │       ├── route.ts                         # GET browse folder / search Drive + sync media_files
│   │   │       ├── folders/route.ts                 # POST create Drive folder
│   │   │       ├── upload-session/route.ts          # POST initiate Drive resumable upload (returns uploadUrl)
│   │   │       ├── complete/route.ts                # POST verify uploaded Drive file & save media_files row
│   │   │       ├── import/route.ts                  # POST record Google Picker selections in media_files
│   │   │       └── [id]/
│   │   │           ├── route.ts                     # PATCH rename file/folder
│   │   │           └── download/route.ts            # GET <=4 MB direct stream; >4 MB / preview -> signed VPS URL
│   │   └── (dashboard)/
│   │       ├── accounts/page.tsx                    # Wire live Google Drive Connect / Reconnect / Disconnect buttons
│   │       └── media/page.tsx                       # Server wrapper loading Drive connection & Picker public config
│   └── components/
│       ├── accounts/
│       │   └── drive-account-actions.tsx            # Client Connect / Disconnect action buttons
│       └── media/
│           ├── google-picker-button.tsx             # GIS + gapi Picker modal importing pre-existing Drive files
│           └── media-library.tsx                    # Folder browser, search, resumable uploader, preview modal, rename
├── vps/media-proxy/
│   ├── verify.mjs                                   # Preserve optional accountId claim on verified payload
│   ├── drive-stream.mjs                             # Decrypt/refresh Drive token via Supabase RPC & pipe HTTP Range stream
│   ├── server.mjs                                   # Wire GET /media/stream to drive-stream.mjs (with DI for unit tests)
│   ├── server.d.mts                                 # Updated TypeScript declaration for createMediaProxyServer
│   └── Dockerfile                                   # Copy drive-stream.mjs alongside server.mjs & verify.mjs
├── n8n/workflows/
│   └── wf10-google-drive-manager.json               # Signed HMAC Drive helper workflow (metadata / list / mint_stream_url)
├── docs/setup/
│   └── phase-2-setup.md                             # Google Cloud Console, Picker, Vercel & VPS Phase 2 setup guide
└── tests/
    ├── google-oauth.test.ts
    ├── google-drive.test.ts
    ├── media-proxy.test.ts                          # Extended with Range streaming & Content-Disposition tests
    └── wf10-contract.test.ts
```

---

### Task 1: Google OAuth (`drive.file`), Token Auto-Refresh & Connected Accounts Wiring

**Files:**
- Modify: `.env.example`, `src/lib/env.ts`, `src/app/(dashboard)/accounts/page.tsx`
- Create: `src/lib/google/oauth.ts`, `src/app/api/oauth/google/drive/start/route.ts`, `src/app/api/oauth/google/drive/callback/route.ts`, `src/app/api/oauth/google/drive/route.ts`, `src/components/accounts/drive-account-actions.tsx`
- Test: `tests/google-oauth.test.ts`

**Interfaces:**
- Consumes: `encryptToken`/`decryptToken` (Phase 1), `requireOwnerSession`, `createAdminSupabaseClient`, `public.upsert_social_account_token`, `public.get_social_account_token`.
- Produces:
  - `GOOGLE_DRIVE_SCOPES` (`'https://www.googleapis.com/auth/drive.file openid email profile'`)
  - `createOAuthState(userId: string, secret: string, nowSec?: number): string`
  - `verifyOAuthState(state: string | null, expectedUserId: string, secret: string, nowSec?: number): boolean` (600s max age)
  - `buildGoogleDriveAuthUrl(params: { clientId: string; redirectUri: string; state: string }): string`
  - `refreshGoogleAccessToken(refreshToken: string, clientId: string, clientSecret: string, fetchImpl?: typeof fetch): Promise<{ ok: true; accessToken: string; expiresInSec: number } | { ok: false; revoked: boolean; error: string }>`
  - `getValidGoogleDriveToken(userId: string): Promise<{ accountId: string; accessToken: string }>`

- [ ] **Step 1: Write failing tests in `tests/google-oauth.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import {
  GOOGLE_DRIVE_SCOPES,
  buildGoogleDriveAuthUrl,
  createOAuthState,
  refreshGoogleAccessToken,
  verifyOAuthState,
} from '@/lib/google/oauth';

describe('Google Drive OAuth helpers', () => {
  it('signs and verifies CSRF state and rejects tampered, wrong-user, or expired (>600s) state', () => {
    const secret = 'state-signing-secret-32-chars!!!!';
    const now = 1_766_700_000;
    const state = createOAuthState('user-1', secret, now);

    expect(verifyOAuthState(state, 'user-1', secret, now + 120)).toBe(true);
    expect(verifyOAuthState(state, 'user-2', secret, now + 120)).toBe(false);
    expect(verifyOAuthState(`${state}x`, 'user-1', secret, now + 120)).toBe(false);
    expect(verifyOAuthState(state, 'user-1', secret, now + 601)).toBe(false);
  });

  it('builds Google OAuth authorize URL with drive.file, offline access, and consent prompt', () => {
    const url = new URL(
      buildGoogleDriveAuthUrl({
        clientId: 'cid.apps.googleusercontent.com',
        redirectUri: 'https://leadway.vercel.app/api/oauth/google/drive/callback',
        state: 'signed-state',
      }),
    );
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('scope')).toBe(GOOGLE_DRIVE_SCOPES);
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('state')).toBe('signed-state');
  });

  it('classifies Google invalid_grant responses as revoked during token refresh', async () => {
    const fakeFetch = async () =>
      new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Token revoked' }), {
        status: 400,
      });
    const res = await refreshGoogleAccessToken('rt', 'cid', 'csec', fakeFetch as typeof fetch);
    expect(res).toEqual({ ok: false, revoked: true, error: 'Token revoked' });
  });
});
```

- [ ] **Step 2: Run test to verify RED**

Run: `.\node_modules\.bin\vitest.cmd run tests/google-oauth.test.ts`
Expected: FAIL with missing `@/lib/google/oauth`.

- [ ] **Step 3: Implement `src/lib/env.ts` Google fields, `src/lib/google/oauth.ts`, the 3 OAuth routes, and `/accounts` Drive actions**

- Keep `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` optional in `serverEnvSchema` (validated at Google OAuth/Drive runtime via a small `getGoogleOAuthEnv()` helper so existing Phase 1 tests and non-Google deployments keep passing cleanly).
- `GET /api/oauth/google/drive/start`: `requireOwnerSession()`, sets `leadway_google_state` HttpOnly `SameSite=Lax` cookie (`maxAge: 600`), redirects to `buildGoogleDriveAuthUrl(...)`.
- `GET /api/oauth/google/drive/callback`: `requireOwnerSession()`, verifies query `state` matches cookie AND `verifyOAuthState(...)`, exchanges code at `https://oauth2.googleapis.com/token`, fetches `https://openidconnect.googleapis.com/v1/userinfo`, upserts `public.social_accounts` (`platform: 'google_drive'`), encrypts tokens via `encryptToken` and stores via `admin.rpc('upsert_social_account_token', ...)`, ensures `Leadway Media` folder (wired in Task 2 or lazily on first `/media` load), clears state cookie, redirects to `/media?connected=1`.
- `DELETE /api/oauth/google/drive`: `requireOwnerSession()`, deletes owner's `google_drive` row from `public.social_accounts` (cascades `private.social_account_tokens`).
- Update `src/app/(dashboard)/accounts/page.tsx` with `DriveAccountActions` so Google Drive shows live **Connect / Reconnect / Disconnect** controls.

- [ ] **Step 4: Run full suite + typecheck**

Run: `.\node_modules\.bin\vitest.cmd run; .\node_modules\.bin\tsc.cmd --noEmit`
Expected: PASS (0 failures, 0 TS errors).

- [ ] **Step 5: Commit**

```bash
git add .env.example src/lib/env.ts src/lib/google/oauth.ts src/app/api/oauth/google/drive src/components/accounts "src/app/(dashboard)/accounts/page.tsx" tests/google-oauth.test.ts
git commit -m "feat(phase-2): add Google Drive OAuth (drive.file), token refresh, and account connect actions"
```

---

### Task 2: Google Drive v3 REST Client & Media API Routes (Browse, Folders, Rename, Resumable Upload, Picker Import, Smart Download)

**Files:**
- Modify: `src/lib/security/hmac.ts` (add optional `accountId?: string` to `MediaProxyTokenPayload`), `src/app/api/oauth/google/drive/callback/route.ts` (auto-create `Leadway Media` root folder on connect)
- Create: `src/lib/google/drive.ts`, `src/app/api/media/route.ts`, `src/app/api/media/folders/route.ts`, `src/app/api/media/upload-session/route.ts`, `src/app/api/media/complete/route.ts`, `src/app/api/media/import/route.ts`, `src/app/api/media/[id]/route.ts`, `src/app/api/media/[id]/download/route.ts`
- Test: `tests/google-drive.test.ts`

**Interfaces:**
- Consumes: `getValidGoogleDriveToken` (Task 1), `requireOwnerSession`, `createServerSupabaseClient`, `mintMediaProxyToken`, `getServerEnv`.
- Produces:
  - `VERCEL_DIRECT_DOWNLOAD_MAX_BYTES = 4_000_000`
  - `escapeDriveQuery(input: string): string`
  - `shouldUseMediaProxy(fileSize: number, mode: 'download' | 'preview', mimeType: string): boolean`
  - `ensureLeadwayRootFolder(accessToken: string, existingFolderId?: string | null, fetchImpl?: typeof fetch): Promise<string>`
  - `listDriveItems(accessToken: string, opts: { folderId: string; query?: string }, fetchImpl?: typeof fetch): Promise<DriveItem[]>`
  - `createDriveFolder(accessToken: string, name: string, parentId: string, fetchImpl?: typeof fetch): Promise<DriveItem>`
  - `renameDriveItem(accessToken: string, fileId: string, newName: string, fetchImpl?: typeof fetch): Promise<DriveItem>`
  - `getDriveFileMetadata(accessToken: string, fileId: string, fetchImpl?: typeof fetch): Promise<DriveItem>`
  - `initResumableUpload(accessToken: string, opts: { fileName: string; mimeType: string; fileSize: number; parentId: string; origin: string }, fetchImpl?: typeof fetch): Promise<string>`

- [ ] **Step 1: Write failing tests in `tests/google-drive.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import {
  VERCEL_DIRECT_DOWNLOAD_MAX_BYTES,
  escapeDriveQuery,
  initResumableUpload,
  shouldUseMediaProxy,
} from '@/lib/google/drive';

describe('Google Drive v3 client helpers', () => {
  it('escapes single quotes and backslashes for Drive q= queries', () => {
    expect(escapeDriveQuery(`Promo's \\ 2026`)).toBe(`Promo\\'s \\\\ 2026`);
  });

  it('routes >4 MB downloads and all video previews through leadway-media-proxy', () => {
    expect(shouldUseMediaProxy(1_000_000, 'download', 'image/png')).toBe(false);
    expect(shouldUseMediaProxy(VERCEL_DIRECT_DOWNLOAD_MAX_BYTES + 1, 'download', 'image/png')).toBe(true);
    expect(shouldUseMediaProxy(1_000_000, 'preview', 'video/mp4')).toBe(true);
  });

  it('initiates Drive resumable upload with Origin and content headers and returns Location URI', async () => {
    let seenHeaders: Record<string, string> = {};
    const fakeFetch = async (_url: string | URL | Request, init?: RequestInit) => {
      seenHeaders = Object.fromEntries(new Headers(init?.headers).entries());
      return new Response(null, {
        status: 200,
        headers: { Location: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=abc' },
      });
    };

    const uploadUrl = await initResumableUpload(
      'ya29.test',
      {
        fileName: 'reel.mp4',
        mimeType: 'video/mp4',
        fileSize: 55_000_000,
        parentId: 'folder-123',
        origin: 'https://leadway.vercel.app',
      },
      fakeFetch as typeof fetch,
    );

    expect(uploadUrl).toContain('upload_id=abc');
    expect(seenHeaders.origin).toBe('https://leadway.vercel.app');
    expect(seenHeaders['x-upload-content-type']).toBe('video/mp4');
    expect(seenHeaders['x-upload-content-length']).toBe('55000000');
  });
});
```

- [ ] **Step 2: Run test to verify RED**

Run: `.\node_modules\.bin\vitest.cmd run tests/google-drive.test.ts`
Expected: FAIL with missing `@/lib/google/drive`.

- [ ] **Step 3: Implement `src/lib/google/drive.ts` and all 7 `/api/media/*` routes**

- Wire `ensureLeadwayRootFolder` on Google Drive callback and lazily on `GET /api/media` if `user_settings.google_drive_root_folder_id` is null.
- `GET /api/media`: supports `?folderId=...` and `?q=...`, returns `{ rootFolderId, currentFolderId, folders, files }` (including synced `media_files` IDs + signed preview/download URLs when needed).
- `POST /api/media/folders`: Zod-validated `{ name, parentId? }` → creates folder under `parentId || rootFolderId`.
- `PATCH /api/media/[id]`: Zod-validated `{ name }` → renames Drive item + updates `public.media_files` if tracked.
- `POST /api/media/upload-session`: Zod-validated `{ fileName, mimeType, fileSize, folderId? }` → calls `initResumableUpload` with `origin: getServerEnv().NEXT_PUBLIC_APP_URL` → returns `{ uploadUrl }`.
- `POST /api/media/complete`: Zod-validated `{ googleDriveFileId, folderId? }` → verifies metadata from Drive v3, upserts `public.media_files` (`source: 'uploaded'`).
- `POST /api/media/import`: Zod-validated `{ fileIds: string[] }` (1–20 IDs) → fetches Drive metadata for each picked file, upserts `public.media_files` (`source: 'picker'`).
- `GET /api/media/[id]/download`: looks up file (by `media_files.id` or `google_drive_file_id`); if `shouldUseMediaProxy(...)` is true, mints 5-min HMAC token (including `accountId` + `fileId` + `purpose`) and redirects (`302`) to `${MEDIA_PROXY_BASE_URL}/stream?fileId=...&token=...` (or returns JSON `{ url }` if `?format=json`); otherwise streams bytes directly from Drive v3 with `Content-Disposition`.

- [ ] **Step 4: Run full suite + typecheck**

Run: `.\node_modules\.bin\vitest.cmd run; .\node_modules\.bin\tsc.cmd --noEmit`
Expected: PASS (0 failures, 0 TS errors).

- [ ] **Step 5: Commit**

```bash
git add src/lib/security/hmac.ts src/lib/google/drive.ts src/app/api/oauth/google/drive/callback/route.ts src/app/api/media tests/google-drive.test.ts
git commit -m "feat(phase-2): add Google Drive v3 client and Media Library API routes"
```

---

### Task 3: `leadway-media-proxy` Real Google Drive HTTP `Range` Streaming (Amazon VPS Sidecar)

**Files:**
- Modify: `vps/.env.example`, `vps/docker-compose.yml`, `vps/media-proxy/Dockerfile`, `vps/media-proxy/verify.mjs`, `vps/media-proxy/server.mjs`, `vps/media-proxy/server.d.mts`, `tests/media-proxy.test.ts`
- Create: `vps/media-proxy/drive-stream.mjs`

**Interfaces:**
- Consumes: `MEDIA_PROXY_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `TOKEN_ENCRYPTION_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `public.get_social_account_token`, `public.upsert_social_account_token`.
- Produces:
  - `createMediaProxyServer({ secret, streamDriveFile? })` in `vps/media-proxy/server.mjs`
  - `streamDriveFileFromSupabase({ fileId, accountId, purpose, rangeHeader, env, fetchImpl? })` in `vps/media-proxy/drive-stream.mjs` (pipes upstream `ReadableStream` directly to HTTP response without buffering full videos in RAM; forwards `200`/`206`, `Content-Type`, `Content-Length`, `Content-Range`, `Accept-Ranges`, and `Content-Disposition: attachment` for `purpose === 'download'`).

- [ ] **Step 1: Extend `tests/media-proxy.test.ts` with failing HTTP `Range` streaming & download header tests**

Add tests spinning up a tiny local mock upstream server and injecting `streamDriveFile` (or upstream base URL) into `createMediaProxyServer` to assert:
- `GET /media/stream?fileId=file-A&token=<preview>` with `Range: bytes=0-3` returns `206`, `Content-Range: bytes 0-3/10`, `Accept-Ranges: bytes`, and exact 4-byte body slice.
- `GET /media/stream?fileId=file-A&token=<download>` includes `Content-Disposition: attachment`.
- Existing 401 tamper/expiry/cross-file tests remain green.

- [ ] **Step 2: Run test to verify RED**

Run: `.\node_modules\.bin\vitest.cmd run tests/media-proxy.test.ts`
Expected: FAIL (server still returns `501` stub).

- [ ] **Step 3: Implement `vps/media-proxy/drive-stream.mjs` and update `server.mjs`, `verify.mjs`, `Dockerfile`, `docker-compose.yml`, `vps/.env.example`**

- `drive-stream.mjs`: AES-256-GCM decrypt (matching `v1:<iv>:<tag>:<ct>`), fetch encrypted token via `POST ${SUPABASE_URL}/rest/v1/rpc/get_social_account_token`, refresh via `https://oauth2.googleapis.com/token` if Drive returns `401` (re-encrypt & persist via `upsert_social_account_token`), fetch `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media` forwarding `Range`, pipe `Readable.fromWeb(upstream.body)` straight to `res`.
- Update `vps/docker-compose.yml` to pass `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `TOKEN_ENCRYPTION_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` to `leadway-media-proxy`.

- [ ] **Step 4: Run full suite + typecheck**

Run: `.\node_modules\.bin\vitest.cmd run; .\node_modules\.bin\tsc.cmd --noEmit`
Expected: PASS (0 failures, 0 TS errors).

- [ ] **Step 5: Commit**

```bash
git add vps tests/media-proxy.test.ts
git commit -m "feat(phase-2): implement streaming Google Drive HTTP Range proxy in leadway-media-proxy"
```

---

### Task 4: Media Library Dashboard UI (`/media`) — Folder Browser, Direct Resumable Upload, Google Picker, Preview & Rename

**Files:**
- Modify: `src/app/(dashboard)/media/page.tsx`
- Create: `src/components/media/google-picker-button.tsx`, `src/components/media/media-library.tsx`

**Interfaces:**
- Consumes: `/api/media`, `/api/media/folders`, `/api/media/upload-session`, `/api/media/complete`, `/api/media/import`, `/api/media/[id]`, `/api/media/[id]/download`, `NEXT_PUBLIC_GOOGLE_CLIENT_ID`, `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY`, `NEXT_PUBLIC_GOOGLE_APP_ID`.
- Produces:
  - `<MediaLibrary connected={boolean} pickerConfig={...} onSelectMedia?={(file) => void} />` (reusable in Phase 3's Content Scheduler!).
  - Full live `/media` page replacing the Phase 1 placeholder.

- [ ] **Step 1: Implement `src/components/media/google-picker-button.tsx`**

Loads `https://apis.google.com/js/api.js` and `https://accounts.google.com/gsi/client` lazily on click (zero overhead on other pages), requests a browser GIS `drive.file` token, opens `google.picker.PickerBuilder` with `setAppId`, `setDeveloperKey`, `setOAuthToken`, `MULTISELECT_ENABLED`, posts picked IDs to `POST /api/media/import`, and notifies parent to refresh. Shows a clear inline setup hint if Picker public env vars are unset.

- [ ] **Step 2: Implement `src/components/media/media-library.tsx` and update `src/app/(dashboard)/media/page.tsx`**

- Clean responsive UI:
  - Disconnected state → Connect Google Drive button (`/api/oauth/google/drive/start`).
  - Connected state → folder breadcrumb bar, search box, New Folder inline form, Upload button (calls `POST /api/media/upload-session`, uploads file bytes directly to Google `uploadUrl` via `XMLHttpRequest` with live `%` progress bar, then calls `POST /api/media/complete`), and `<GooglePickerButton />`.
  - File/folder list with inline rename, Download button, Preview modal (`<img>` for images, `<video controls>` using `GET /api/media/[id]/download?mode=preview` → VPS HTTP `Range` stream for videos), and optional Select button when `onSelectMedia` is passed.

- [ ] **Step 3: Run full test suite, typecheck, and `next build`**

Run: `.\node_modules\.bin\vitest.cmd run; .\node_modules\.bin\tsc.cmd --noEmit; .\node_modules\.bin\next.cmd build`
Expected: PASS (0 failures, 0 TS errors, `next build` exits 0).

- [ ] **Step 4: Commit**

```bash
git add src/components/media "src/app/(dashboard)/media/page.tsx"
git commit -m "feat(phase-2): build interactive Media Library UI with resumable upload, Google Picker, and streaming preview"
```

---

### Task 5: n8n Workflow 10 (`wf10-google-drive-manager.json`) & Phase 2 Setup Runbook

**Files:**
- Create: `n8n/workflows/wf10-google-drive-manager.json`, `docs/setup/phase-2-setup.md`
- Test: `tests/wf10-contract.test.ts`

**Interfaces:**
- Consumes: `N8N_WEBHOOK_SECRET`, `MEDIA_PROXY_SECRET`, `TOKEN_ENCRYPTION_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
- Produces:
  - Importable `n8n/workflows/wf10-google-drive-manager.json` webhook at `POST /webhook/leadway-drive` accepting HMAC-signed `{ action: 'mint_stream_url' | 'metadata', fileId, accountId, purpose?, ttlSec? }` so Phases 3–4 publishers can verify Drive media and mint 30-min signed proxy URLs cleanly.
  - Complete `docs/setup/phase-2-setup.md` runbook.

- [ ] **Step 1: Write failing contract test in `tests/wf10-contract.test.ts`**

```ts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('WF10 Google Drive Manager workflow contract', () => {
  it('defines UUID webhookId, filesystem-safe getBinaryDataBuffer HMAC check, and mint_stream_url support', () => {
    const wf = JSON.parse(
      readFileSync(join(process.cwd(), 'n8n/workflows/wf10-google-drive-manager.json'), 'utf8'),
    ) as {
      nodes: Array<{ type: string; webhookId?: string; parameters?: { jsCode?: string; path?: string } }>;
    };

    const webhook = wf.nodes.find((n) => n.type === 'n8n-nodes-base.webhook');
    expect(webhook?.parameters?.path).toBe('leadway-drive');
    expect(webhook?.webhookId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    const codeNodes = wf.nodes
      .filter((n) => n.type === 'n8n-nodes-base.code')
      .map((n) => n.parameters?.jsCode ?? '')
      .join('\n');
    expect(codeNodes).toContain('getBinaryDataBuffer');
    expect(codeNodes).not.toContain('item.binary.data.data');
    expect(codeNodes).toContain('mint_stream_url');
    expect(codeNodes).toContain('MEDIA_PROXY_SECRET');
  });
});
```

- [ ] **Step 2: Run test to verify RED**

Run: `.\node_modules\.bin\vitest.cmd run tests/wf10-contract.test.ts`
Expected: FAIL with `ENOENT`.

- [ ] **Step 3: Write `n8n/workflows/wf10-google-drive-manager.json` and `docs/setup/phase-2-setup.md`**

- `wf10-google-drive-manager.json`: Webhook (`leadway-drive`, `rawBody: true`, UUID `webhookId`) → Code node verifying `x-leadway-signature` HMAC via `getBinaryDataBuffer` + dispatching `mint_stream_url` (mints `<payload_b64url>.<sig_b64url>` byte-identical to `vps/media-proxy/verify.mjs` using `$env.MEDIA_PROXY_SECRET`) and `metadata` (fetches Drive v3 metadata using decrypted token) → Respond to Webhook.
- `docs/setup/phase-2-setup.md`: Concise setup guide covering Google Cloud APIs (Drive + Picker), OAuth consent screen & "In Production" tip (no 7-day token expiry), Authorized Redirect URI & JS Origins, Browser API Key + Numeric Project Number, Vercel + VPS env vars, and verification checklist.

- [ ] **Step 4: Run complete Phase 2 verification suite**

Run: `.\node_modules\.bin\vitest.cmd run; .\node_modules\.bin\tsc.cmd --noEmit; .\node_modules\.bin\next.cmd build`
Expected: ALL test suites pass, 0 TS errors, `next build` exits 0.

- [ ] **Step 5: Commit**

```bash
git add n8n/workflows/wf10-google-drive-manager.json docs/setup/phase-2-setup.md tests/wf10-contract.test.ts
git commit -m "feat(phase-2): add WF10 Google Drive manager workflow and Phase 2 setup runbook"
```
