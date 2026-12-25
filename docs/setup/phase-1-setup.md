# Leadway Phase 1 — Setup & Deployment Runbook

This runbook connects all three free/existing pieces of Leadway Phase 1:
1. **Supabase Cloud (Free Tier)** — PostgreSQL (11 tables + RLS + atomic job claiming RPC) & Auth.
2. **Amazon VPS (2 GB RAM, 60 GB SSD, ports 80/443 free)** — DuckDNS + Caddy HTTPS + n8n + `leadway-media-proxy`.
3. **Vercel (Hobby Free)** — Next.js 16 dashboard + API routes + `/privacy` + `/api/meta/data-deletion`.

---

## Step 1: Generate Shared Secrets (Run Locally Once)

```bash
node -e "console.log('TOKEN_ENCRYPTION_KEY=' + require('crypto').randomBytes(32).toString('hex'))"
node -e "console.log('N8N_WEBHOOK_SECRET=' + require('crypto').randomBytes(24).toString('hex'))"
node -e "console.log('MEDIA_PROXY_SECRET=' + require('crypto').randomBytes(24).toString('hex'))"
node -e "console.log('N8N_ENCRYPTION_KEY=' + require('crypto').randomBytes(32).toString('hex'))"
```

Keep these values strictly in Vercel Environment Variables and `vps/.env` on your Amazon VPS — never commit them or store them in Supabase tables.

---

## Step 2: Configure Supabase Cloud

1. Create a new Supabase project on the free tier.
2. In **Authentication → Providers → Email**, ensure Email login is enabled and **Disable public sign-ups** (turn off "Allow new users to sign up").
3. In **Authentication → Users**, manually create your single owner user (`OWNER_EMAIL` + strong password).
4. Apply `supabase/migrations/20261226000001_phase1_core_schema.sql`:
   - Via Supabase CLI: `supabase link --project-ref <ref>` then `supabase db push`
   - Or paste the SQL into the Supabase **SQL Editor** and run it.
5. Run `supabase/seed_verify.sql` in the SQL Editor and confirm:
   - Query 1 returns **0 rows** (zero unindexed foreign keys).
   - Query 2 shows `rls_enabled = true` on all 11 tables.
   - Query 3 shows `false` across all `anon` and `authenticated` checks on `private` schema, `private.social_account_tokens`, and all `service_role`-only RPCs (`claim_due_post_platforms`, `get_social_account_token`, `upsert_social_account_token`).
6. Check **Database → Advisors (Security & Performance)** (or run `supabase db advisors`) and verify zero critical warnings.
7. Copy your **Project URL**, **Publishable key**, and **Service Role secret key** for Steps 3 & 4.

---

## Step 3: Deploy the Amazon VPS Stack (DuckDNS + Caddy + n8n + Media Proxy)

1. Go to [duckdns.org](https://www.duckdns.org/), sign in, claim a free subdomain (e.g. `my-leadway`), point it to your Amazon VPS public IPv4 address, and copy your DuckDNS token.
2. In AWS EC2 / Lightsail Security Group / Firewall, allow inbound TCP ports **80** and **443** (plus SSH **22** restricted to your IP).
3. Copy the `vps/` directory from this repository onto your Amazon VPS (or clone the repo).
4. Create `vps/.env` from `vps/.env.example` and fill in `DUCKDNS_SUBDOMAIN`, `DUCKDNS_TOKEN`, the shared secrets from Step 1, and Supabase URL/service-role key.
5. Run the bootstrap script (creates a 2 GB swapfile if missing and launches Docker Compose):
   ```bash
   chmod +x vps/setup-vps.sh
   ./vps/setup-vps.sh
   ```
6. Wait ~30 seconds for Caddy to obtain a free Let's Encrypt certificate, then verify:
   - `curl https://<your-subdomain>.duckdns.org/media/health` → `{"ok":true,"service":"leadway-media-proxy",...}`
   - Open `https://<your-subdomain>.duckdns.org` in your browser and complete initial n8n owner setup.
7. In n8n, import `n8n/workflows/wf00-health-check.json` and activate it.

---

## Step 4: Deploy Leadway Dashboard on Vercel (Hobby Free)

1. Push this repository to GitHub (private repo recommended) and import it in Vercel.
2. Add all environment variables from `.env.example` in Vercel Project Settings (Production & Preview).
3. Deploy and verify:
   - Visit `https://<your-app>.vercel.app/privacy` (public — use this URL in Meta App Settings later).
   - Visit `https://<your-app>.vercel.app/login` and sign in with your owner account.
   - Open **Settings**, confirm timezone defaults to `Asia/Karachi`, and click **Test Connections**.
   - All three checks (**Supabase DB**, **n8n (Amazon VPS)**, **Media Proxy (VPS)**) should turn green.
