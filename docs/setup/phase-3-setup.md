# Leadway Phase 3 — YouTube & Core Scheduler Setup Guide

## Step 1: Google Cloud Console (2 Minutes)

1. In your existing Leadway Google Cloud project, go to **APIs & Services → Library** and enable:
   - **YouTube Data API v3**
   - *(Optional now, ready for Phase 6)* **YouTube Analytics API**
2. Under **OAuth Consent Screen → Data Access / Scopes**, add:
   - `https://www.googleapis.com/auth/youtube.upload`
   - `https://www.googleapis.com/auth/youtube.readonly`
   - `https://www.googleapis.com/auth/youtube.force-ssl`
   - `https://www.googleapis.com/auth/yt-analytics.readonly`
3. Under **Credentials → Your OAuth 2.0 Web Client ID → Authorized redirect URIs**, add:
   - `https://<your-app>.vercel.app/api/oauth/google/youtube/callback`
   - `http://localhost:3000/api/oauth/google/youtube/callback`

*(Note: Unverified Google Cloud projects can publish Public, Unlisted, and Private YouTube videos within the default 100 uploads/day bucket—no Google audit required for personal use.)*

---

## Step 2: Update Your Windows Server Amazon VPS

1. Copy the updated `vps/media-proxy/` folder (`google-auth.mjs`, `drive-stream.mjs`, `youtube-upload.mjs`, `verify.mjs`, `server.mjs`) onto `C:\leadway\media-proxy\`.
2. Ensure `C:\leadway\load-env.ps1` includes these two lines (for both n8n and `leadway-media-proxy`):
   ```powershell
   $env:MEDIA_PROXY_INTERNAL_URL = "http://127.0.0.1:4000"
   $env:N8N_INTERNAL_URL = "http://127.0.0.1:5678"
   ```
   *(And confirm `$env:N8N_WEBHOOK_SECRET` is already set in `load-env.ps1`—`leadway-media-proxy` uses it to authenticate `POST /media/internal/youtube-upload`.)*
   Also add a `handle /media/internal/* { respond "Forbidden" 403 }` block **above** `handle /media/*` in `C:\leadway\caddy\Caddyfile` so internal upload routes are never exposed publicly.
3. Restart `leadway-media-proxy` and `n8n` so they pick up the new code & env vars.
4. Open `https://<your-subdomain>.duckdns.org`, **Import from File**, **Save**, and flip **Active = ON** for all 5 Phase 3 workflows:
   - `n8n/workflows/wf01-account-token-refresh.json`
   - `n8n/workflows/wf02-content-submission.json`
   - `n8n/workflows/wf03-content-scheduler.json`
   - `n8n/workflows/wf04-youtube-publisher.json`
   - `n8n/workflows/wf11-error-handler.json`

---

## Step 3: End-to-End Verification Checklist

1. Open **Connected Accounts** (`/accounts`) → click **Connect YouTube Channel** → authorize → verify your channel name & `connected` badge appear.
2. Open **Content Scheduler** (`/scheduler`):
   - Pick a short `.mp4` video from Google Drive (`Select / Upload from Drive`).
   - Enter a YouTube title, description, tags, category, and set Privacy to **Unlisted** (or **Private**).
   - Test **Publish Immediately** → verify WF2 kicks WF3 → WF4 streams Drive → YouTube → **Publishing History** (`/history`) shows **Published** with a live `https://youtu.be/...` link.
3. Schedule a second test video 2 minutes ahead in `Asia/Karachi`, open **Content Calendar** (`/calendar`) in Month/Week/Day views, edit/reschedule it, and verify WF3's 1-minute cron publishes it automatically with zero duplicates.
4. Open **Automation Logs** (`/logs`) to inspect redacted workflow execution logs.
