# Leadway Phase 6 — Insights & Analytics Setup Guide

> **Database Note:** No new Supabase migrations are required — `public.analytics_snapshots` already exists with nullable `metric_value`, indexes, and RLS policies.

---

## Step 1: Update Windows Server Amazon VPS (`leadway-media-proxy`)

1. Ensure all required runtime proxy `.mjs` files are present in `C:\leadway\media-proxy\` (note: `inbox-sync.mjs` is a **required runtime dependency** directly imported by `analytics-collect.mjs`, not optional):
   - `vps/media-proxy/server.mjs`
   - `vps/media-proxy/analytics-collect.mjs`
   - `vps/media-proxy/inbox-sync.mjs` *(required by `analytics-collect.mjs` and `server.mjs`)*
   - `vps/media-proxy/inbox-reply.mjs`
   - `vps/media-proxy/inbox-webhook.mjs`
   - `vps/media-proxy/google-auth.mjs`
   - `vps/media-proxy/meta-auth.mjs`
   - `vps/media-proxy/verify.mjs`
   - `vps/media-proxy/drive-stream.mjs`
   - `vps/media-proxy/youtube-upload.mjs`
   - `vps/media-proxy/facebook-publish.mjs`
   - `vps/media-proxy/instagram-publish.mjs`
2. Restart `leadway-media-proxy` under PM2:
   ```powershell
   pm2 restart leadway-media-proxy --update-env
   ```
   *(Confirm `C:\leadway\caddy\Caddyfile` still blocks external access to `/media/internal/*` with `403` so `/media/internal/analytics-collect` remains localhost-only for n8n.)*

---

## Step 2: Import & Activate `WF09` in n8n

Open `https://my-leadway.duckdns.org` in your browser:

1. Click **Import from File** and select `n8n/workflows/wf09-analytics-collector.json` (**WF09 - Analytics Collector**).
2. Click **Save** and flip **Active = ON**.
3. Confirm the workflow registers:
   - **Every 6 Hours** schedule trigger → `POST /media/internal/analytics-collect` with `{ "dateRange": "30d" }` *(open the **Every 6 Hours** node in n8n if you want to adjust the collection interval)*
   - `POST /webhook/leadway-collect-analytics` (manual **Collect Now** webhook)

---

## Step 3: Verify Platform Scopes & APIs (Meta & YouTube)

1. **Meta Insights Scopes (Optional Reconnect):**
   - If `read_insights` (Facebook Page Insights) or `instagram_manage_insights` (Instagram Insights) were not granted when you previously connected Meta, open `/accounts` in Leadway and click **Connect Meta** again.
   - If you use a **Facebook Login for Business Configuration**, add `read_insights` and `instagram_manage_insights` to that configuration first before reconnecting.
   - *Note:* Instagram account-level insights require at least 100 followers; when a metric is unavailable from Meta, Leadway stores `null` and shows `Unavailable` / `—` rather than fake zeros.
2. **YouTube Analytics API (Google Cloud Console):**
   - The `yt-analytics.readonly` OAuth scope is already included from Phase 3 (no YouTube reconnect needed).
   - Open [Google Cloud Console → APIs & Services → Library](https://console.cloud.google.com/apis/library) for your Leadway project and confirm the **YouTube Analytics API** is **Enabled** alongside the YouTube Data API v3.

---

## Step 4: End-to-End Verification Checklist

1. **Manual Collect (`/insights`):** Click **Collect Now** on `/insights` → confirm collection finishes without error and fresh snapshots appear.
2. **Date Ranges (`/insights`):** Switch between **Today**, **7d**, **30d**, **90d**, and **Custom** date ranges → confirm KPI cards, trend charts, platform/account comparisons, and top Leadway-published posts update cleanly.
3. **Null-Safe Display (`/insights`):** Confirm any missing or unsupported platform metric renders as **Unavailable** / **—** and is never coerced to `0`.
4. **CSV Export (`/insights`):** Click **Export CSV** → verify the downloaded file contains matching metrics and leaves unavailable metric cells blank (not `0`).
5. **Dashboard Overview (`/`):** Open `/` and confirm the **Performance Overview** card displays live aggregated numbers from `analytics_snapshots`.
