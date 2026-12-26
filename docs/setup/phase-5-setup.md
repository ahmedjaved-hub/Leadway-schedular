# Leadway Phase 5 — Unified Inbox Setup Guide

## Step 1: Add `META_WEBHOOK_VERIFY_TOKEN` (Local & Vercel)

Generate a random 32-character verification token (for example, in PowerShell):

```powershell
-join ((48..57) + (65..90) + (97..122) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
```

Add the variable to `.env.local` and **Vercel → Project Settings → Environment Variables** (then redeploy Vercel):

```bash
META_WEBHOOK_VERIFY_TOKEN=<your-random-32-char-verify-token>
```

---

## Step 2: Optional Meta App Webhooks & Comment Scopes

1. **Reconnect Meta if comment scopes were not granted yet:**
   - Open `/accounts` in Leadway and click **Connect Meta** again so your Facebook Page and Instagram tokens include `pages_read_user_content`, `pages_manage_engagement`, and `instagram_manage_comments` (if using a Facebook Login for Business Configuration, add those scopes to the configuration first).
2. **Configure Webhooks in Meta for Developers (optional — 5-minute polling works without webhooks):**
   - Open [Meta for Developers](https://developers.facebook.com/apps/) → your Leadway app → **Webhooks** (or **Messenger / Instagram → Webhooks**).
   - Set **Callback URL** to:
     ```text
     https://<your-app>.vercel.app/api/webhooks/meta
     ```
   - Set **Verify Token** to the exact `META_WEBHOOK_VERIFY_TOKEN` value from Step 1 and click **Verify and Save**.
   - Subscribe to:
     - **Page** object → `feed` (Facebook Page post comments & updates)
     - **Instagram** object → `comments` (Instagram media comments)
3. **Standard Access vs Advanced Access Note:**
   - Under **Standard Access** (no App Review), polling and webhooks only cover comments and interactions from app roles (Admins / Developers / Testers) on your own Pages and linked Instagram accounts.
   - Public-follower Messenger & Instagram **DMs** and real-time webhooks from non-admin users require **Meta Advanced Access** (App Review). Until Advanced Access is granted, DM threads without `capabilities.dms_public_followers === true` are shown read-only in `/inbox` with an explicit limitation notice.

---

## Step 3: Update Windows Server Amazon VPS (`leadway-media-proxy`)

1. Copy the new/updated Phase 5 proxy modules onto `C:\leadway\media-proxy\`:
   - `vps/media-proxy/inbox-sync.mjs`
   - `vps/media-proxy/inbox-reply.mjs`
   - `vps/media-proxy/inbox-webhook.mjs`
   - `vps/media-proxy/server.mjs`
2. Restart `leadway-media-proxy` under PM2:
   ```powershell
   pm2 restart leadway-media-proxy --update-env
   ```
   *(Confirm `C:\leadway\caddy\Caddyfile` still blocks external access to `/media/internal/*` with `403` so `/media/internal/inbox-sync`, `/media/internal/inbox-reply`, and `/media/internal/inbox-webhook` remain localhost-only for n8n.)*

---

## Step 4: Import & Activate `WF08` in n8n

Open `https://my-leadway.duckdns.org` in your browser:

1. Click **Import from File** and select `n8n/workflows/wf08-unified-inbox.json` (**WF08 - Unified Inbox (Sync, Replies & Meta Webhooks)**).
2. Click **Save** and flip **Active = ON**.
3. Confirm the workflow registers:
   - **Every 5 Minutes** schedule trigger → `/media/internal/inbox-sync`
   - `POST /webhook/leadway-inbox-sync` (manual Sync Now trigger)
   - `POST /webhook/leadway-inbox-reply` (outbound comment reply)
   - `POST /webhook/leadway-inbox-webhook` (Meta webhook event normalizer)

---

## Step 5: End-to-End Verification Checklist

1. **Manual Sync (`/inbox`):** Click **Sync Now** on `/inbox` → confirm the sync completes without error and recent comment threads populate.
2. **YouTube Comment Reply (`/inbox`):** Open a YouTube comment thread, send a reply from the composer → confirm the reply appears in the thread and live on YouTube.
3. **Facebook & Instagram Comments (`/inbox`):** Verify synced comments from your connected Facebook Page posts and Instagram media appear (if missing, confirm comment scopes were granted in Step 2 and click **Sync Now** again), and test replying to an eligible comment.
4. **Meta Webhook Challenge:** Test the verification endpoint (replace `<your-app>` and `<your-verify-token>`):
   ```powershell
   Invoke-RestMethod "https://<your-app>.vercel.app/api/webhooks/meta?hub.mode=subscribe&hub.verify_token=<your-verify-token>&hub.challenge=leadway_ok"
   ```
   Confirm the response body is plain text `leadway_ok` (HTTP `200`).
