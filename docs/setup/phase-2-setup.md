# Leadway Phase 2 — Google Drive & Picker Setup Guide

## Step 1: Google Cloud Console Setup

1. Create (or open) a Google Cloud project and note its **Project Number** (numeric, e.g., `123456789012` — this is `NEXT_PUBLIC_GOOGLE_APP_ID`).
2. Enable both APIs under **APIs & Services → Library**:
   - **Google Drive API**
   - **Google Picker API**
3. Configure **Google Auth Platform → Audience / OAuth Consent Screen**:
   - User Type: **External**
   - Add scope: `https://www.googleapis.com/auth/drive.file` (plus `openid`, `email`, `profile`).
   - Add your own Google email under **Test Users**.
   - *Tip:* In "Testing" mode, Google expires refresh tokens after **7 days**. Once tested, you can click **Publish App** (keeping it unverified for personal use — you click "Advanced → Go to Leadway" once) to stop 7-day refresh token expiration.
4. Create an **OAuth 2.0 Client ID** (Application type: **Web application**):
   - **Authorized JavaScript origins** (required for direct browser resumable uploads and Google Picker):
     - `https://<your-app>.vercel.app`
     - `http://localhost:3000` (if testing locally)
   - **Authorized redirect URIs**:
     - `https://<your-app>.vercel.app/api/oauth/google/drive/callback`
     - `http://localhost:3000/api/oauth/google/drive/callback`
   - Copy **Client ID** (`GOOGLE_CLIENT_ID` and `NEXT_PUBLIC_GOOGLE_CLIENT_ID`) and **Client Secret** (`GOOGLE_CLIENT_SECRET`).
5. Create an **API Key** under **Credentials → Create credentials → API key**:
   - Restrict by **HTTP referrers** (`https://<your-app>.vercel.app/*`, `http://localhost:3000/*`) and **API restrictions** → **Google Picker API** only.
   - Copy this key as `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY`.

---

## Step 2: Update Vercel & Amazon VPS Environment Variables

1. **Vercel Project Settings** (Production & Preview):
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`
   - `NEXT_PUBLIC_GOOGLE_CLIENT_ID`
   - `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY`
   - `NEXT_PUBLIC_GOOGLE_APP_ID` (numeric Project Number)
   - Redeploy Vercel after saving env vars.
2. **Amazon VPS (`vps/.env`)**:
   - Add `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
   - Rebuild and restart the Docker stack so `leadway-media-proxy` gets the new streaming code and env vars:
     ```bash
     cd vps
     docker compose up -d --build
     ```
3. **n8n (Amazon VPS)**:
   - Import `n8n/workflows/wf10-google-drive-manager.json` and activate it.

---

## Step 3: End-to-End Verification Checklist

1. Open **Media Library** (`/media`) → click **Connect Google Drive** → authorize `drive.file`.
2. Verify redirect back to `/media?connected=1` and that a `Leadway Media` folder appears in your Google Drive.
3. Create a subfolder (`New Folder`), upload a >5 MB video (verifying progress bar reaches 100% directly to Drive without hitting Vercel's 4.5 MB cap), rename it, preview it in the `<video>` modal (scrubbing verifies HTTP `Range` `206` via `leadway-media-proxy`), and download it.
4. Click **Import from Drive** → pick an existing Drive image/video → confirm it appears in the Media Library with `Imported via Picker`.
