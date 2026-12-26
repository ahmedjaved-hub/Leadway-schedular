# Leadway Phase 4 — Facebook Pages & Instagram Setup Guide

## Step 1: Meta Developer App (Live Mode, Standard Access)

1. Open [Meta for Developers](https://developers.facebook.com/apps/) → select (or create) your Leadway **Business** app.
2. Under **App Settings → Basic**:
   - Confirm **Privacy Policy URL** points to your already-live `https://<your-app>.vercel.app/privacy`.
   - Confirm **User Data Deletion → Data Deletion Callback URL** points to your already-live `https://<your-app>.vercel.app/api/meta/data-deletion`.
   - Copy **App ID** (`META_APP_ID`) and **App Secret** (`META_APP_SECRET`).
3. Add **Facebook Login for Business** (or **Facebook Login**) to the app, open **Settings**, and add your **Valid OAuth Redirect URIs**:
   - `https://<your-app>.vercel.app/api/oauth/meta/callback`
   - `http://localhost:3000/api/oauth/meta/callback`
   - *(Optional)* If you configure a Facebook Login for Business Configuration with scopes `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`, `instagram_basic`, and `instagram_content_publish`, copy its **Configuration ID** for `META_LOGIN_CONFIG_ID`.
4. Confirm your Instagram account is a **Business** or **Creator** account linked to your Facebook Page (**Facebook Page → Settings → Linked Accounts → Instagram**) and that your Meta account holds **Admin / Content** access on that Page.
5. Switch the app to **Live Mode** — **Standard Access** is sufficient for publishing to your own Facebook Pages and linked Instagram accounts (no App Review required).

---

## Step 2: Add Environment Variables (Local & Vercel)

Add these variables to `.env.local` and **Vercel → Project Settings → Environment Variables** (then redeploy Vercel):

```bash
META_APP_ID=<your-meta-app-id>
META_APP_SECRET=<your-meta-app-secret>
META_GRAPH_API_VERSION=v25.0
# Optional — only if using a Facebook Login for Business configuration:
# META_LOGIN_CONFIG_ID=<your-config-id>
```

---

## Step 3: Update Windows Server Amazon VPS (PM2 + Caddy + DuckDNS)

1. Copy the updated `vps/media-proxy/*.mjs` files (`verify.mjs`, `google-auth.mjs`, `drive-stream.mjs`, `youtube-upload.mjs`, `meta-auth.mjs`, `facebook-publish.mjs`, `instagram-publish.mjs`, `server.mjs`) onto `C:\leadway\media-proxy\`.
2. Edit `C:\leadway\ecosystem.config.cjs` and add these env vars to the `leadway-media-proxy` app block (and `META_GRAPH_API_VERSION` to `n8n` if you want to override the `v25.0` default):
   ```js
   MEDIA_PROXY_PUBLIC_URL: 'https://my-leadway.duckdns.org',
   META_GRAPH_API_VERSION: 'v25.0',
   ```
   *(Confirm `C:\leadway\caddy\Caddyfile` still has `handle /media/internal/* { respond "Forbidden" 403 }` above `handle /media/*` so internal publish endpoints remain localhost-only while signed `/media/stream` URLs stay reachable by Meta's servers.)*
3. Reload PM2 with updated environment variables:
   ```powershell
   pm2 restart all --update-env
   ```

---

## Step 4: Import & Activate n8n Workflows

Open `https://my-leadway.duckdns.org` in your browser:

1. **Import from File** → **Save** → flip **Active = ON** for the two new Phase 4 publisher workflows:
   - `n8n/workflows/wf05-facebook-publisher.json` (`POST /webhook/leadway-publish-facebook`)
   - `n8n/workflows/wf06-instagram-publisher.json` (`POST /webhook/leadway-publish-instagram`)
2. Open your existing **WF01 - Social Account Token Refresh** workflow, **Import from File** with `n8n/workflows/wf01-account-token-refresh.json`, **Save**, and verify **Active = ON** so the 6-hour sweep also monitors Instagram 60-day token expiry and Facebook Page token revocations.

---

## Step 5: End-to-End Verification Checklist

1. **Connect Meta (`/accounts`):** Click **Connect Facebook & Instagram** → approve the requested permissions and select your Page(s) and linked Instagram account(s) → confirm both appear with `connected` badges.
2. **Facebook Publishing (`/scheduler`):**
   - Publish a **text / link** post immediately → confirm `Published` with live Facebook URL in `/history`.
   - Publish a **photo** post from Google Drive → confirm `Published` and verify the temporary `/media/stream` token was revoked after publish.
   - Publish a short `.mp4` **video** post from Google Drive → confirm `Published` in `/history`.
3. **Instagram Publishing (`/scheduler`):**
   - Publish a single **JPEG** image (`<= 8 MB`) with caption + hashtags → confirm `Published` with live Instagram permalink in `/history`.
   - Publish a short `.mp4` **Reel** → allow 30–120 seconds for Meta container processing → confirm `Published` in `/history`.
   - Publish a **Carousel** (2+ JPEG/MP4 items in chosen order) → confirm order and live permalink in `/history`.
4. **Logs (`/logs`):** Open **Automation Logs** and confirm `wf05-facebook-publisher`, `wf06-instagram-publisher`, and `wf01-account-token-refresh` entries appear with redacted payloads and no errors.
