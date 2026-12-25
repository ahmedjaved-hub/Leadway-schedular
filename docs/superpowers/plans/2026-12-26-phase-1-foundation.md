# Leadway Phase 1: Foundation, Auth, Database & VPS Infrastructure Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the complete Phase 1 foundation for Leadway: a Vercel-ready Next.js App Router dashboard shell (all 10 modules + `/login`, `/privacy`, `/api/meta/data-deletion`), AES-256-GCM & HMAC security primitives, the full 11-table Supabase PostgreSQL schema with RLS and atomic job-claiming RPC, working Settings & System Health checks, and the Amazon VPS Docker stack (`caddy` + `duckdns` + `n8n` + `leadway-media-proxy` skeleton).

**Architecture:** Hybrid zero-extra-cost architecture — Vercel Hobby (Node.js Fluid Compute runtime) serves the Next.js 16 UI and synchronous API routes, Supabase Cloud hosts PostgreSQL (with an unexposed `private` schema for encrypted tokens and job claiming) and single-owner Auth, and the existing Amazon VPS (2 GB RAM, 60 GB SSD, ports 80/443 free) runs Docker Compose with Caddy auto-HTTPS on DuckDNS, n8n, and a lightweight Node.js `leadway-media-proxy` sidecar.

**Tech Stack:** Next.js 16 (App Router, React 19, TypeScript, Tailwind CSS v4), `@supabase/supabase-js`, `@supabase/ssr`, `zod`, `lucide-react`, `vitest`, PostgreSQL 15+ (Supabase), Docker Compose (`caddy:2.9-alpine`, `n8nio/n8n`, `lscr.io/linuxserver/duckdns`, Node 24 Alpine).

**Spec:** `docs/superpowers/specs/2026-12-26-leadway-design.md`

## Global Constraints

- Single-owner personal platform; public sign-ups disabled and server enforces authenticated user email matches `OWNER_EMAIL`.
- Node.js runtime only (`>=24.0.0`); never use `export const runtime = 'edge'`.
- Default UI timezone is `'Asia/Karachi'`; all database timestamps stored in UTC (`timestamptz`).
- Never expose `service_role`, `TOKEN_ENCRYPTION_KEY`, `N8N_WEBHOOK_SECRET`, `MEDIA_PROXY_SECRET`, `META_APP_SECRET`, or OAuth tokens to browser bundles, Supabase public Data API, or logs.
- All `public` tables MUST have RLS enabled using `TO authenticated` and `(select auth.uid()) = user_id` (never deprecated `auth.role()`, always both `USING` and `WITH CHECK` on `UPDATE`).
- `private.social_account_tokens` and `private.claim_due_post_platforms` MUST live in unexposed `private` schema with zero `anon`/`authenticated` grants.
- `analytics_snapshots.metric_value` MUST remain nullable (never coerce missing metrics to `0`).
- Platform enum supports `youtube`, `facebook`, `instagram`, and `x` (with `x` deferred in v1 UI/workflows); `social_accounts.platform` also includes `google_drive`.
- Pin package versions cleanly and commit lockfile (`package-lock.json`).

## Review Focus

- **Tampered or cross-file HMAC media proxy tokens** (replaying a valid token issued for Drive file A against file B, or after `exp`) → must fail verification and return `401 Unauthorized` (pinned in Task 2 & Task 7).
- **Replayed or altered Vercel → n8n webhook signatures** (timestamp older than 300s or mutated body) → must fail verification with `401` (pinned in Task 2).
- **Non-owner authenticated Supabase account** (valid Supabase session whose email does not match `OWNER_EMAIL`) → `requireOwnerSession()` must reject with `403 Forbidden` (pinned in Task 4).
- **Invalid IANA timezone or malformed 32-byte encryption key** (e.g., `'PKT+5'` in Settings or a 31-byte key in env) → must fail fast with a validation error (pinned in Task 1 & Task 6).
- **Sensitive credential leakage in logs or `/api/health` error diagnostics** (nested `access_token`, `refresh_token`, `authorization`, `service_role` keys) → `redactSensitive()` must mask all sensitive fields recursively before output (pinned in Task 2 & Task 6).

---

## File Structure

```text
.
├── .env.example                                        # Full documented env var contract for Vercel & local dev
├── .gitignore                                          # Ignore node_modules, .next, .env*, coverage
├── package.json                                        # Next.js 16, React 19, Tailwind v4, Supabase, Zod, Vitest
├── next.config.ts                                      # Next.js config (strict mode, images)
├── tsconfig.json                                       # TypeScript strict config with @/* alias
├── vitest.config.ts                                    # Vitest Node test config with @/* alias
├── supabase/
│   ├── config.toml                                     # Supabase project config
│   ├── migrations/
│   │   └── 20261226000001_phase1_core_schema.sql       # All 11 tables, indexes, RLS, triggers, atomic claim RPC
│   └── seed_verify.sql                                 # Live verification SQL for RLS, grants, and SKIP LOCKED
├── src/
│   ├── proxy.ts                                        # Next.js 16 session refresh & auth gate for dashboard routes
│   ├── lib/
│   │   ├── env.ts                                      # Zod-validated server & public env getters
│   │   ├── navigation.ts                               # Canonical 10-module sidebar navigation metadata
│   │   ├── db/
│   │   │   └── types.ts                                # Shared TypeScript types for all 11 DB tables & enums
│   │   ├── security/
│   │   │   ├── crypto.ts                               # AES-256-GCM encryptToken / decryptToken
│   │   │   ├── hmac.ts                                 # n8n webhook HMAC & media-proxy short-lived token sign/verify
│   │   │   ├── meta-signature.ts                       # Meta X-Hub-Signature-256 & signed_request verifier
│   │   │   └── redaction.ts                            # Recursive sensitive key redaction for logs/errors
│   │   ├── supabase/
│   │   │   ├── browser.ts                              # Browser Supabase client (@supabase/ssr)
│   │   │   ├── server.ts                               # Server Component / Route Handler Supabase client
│   │   │   └── admin.ts                                # Server-only service_role client
│   │   ├── auth/
│   │   │   └── owner-guard.ts                          # Single-owner session verifier (401/403)
│   │   ├── meta/
│   │   │   └── data-deletion.ts                        # Pure Meta Data Deletion signed_request handler
│   │   ├── health/
│   │   │   └── summary.ts                              # Pure redacted health check summary builder
│   │   └── settings/
│   │       └── schema.ts                               # Zod schemas + IANA timezone validator for user_settings
│   ├── components/
│   │   ├── layout/
│   │   │   └── dashboard-shell.tsx                     # Responsive 10-module sidebar + topbar shell
│   │   └── settings/
│   │       └── settings-form.tsx                       # Interactive Settings form + live Health Check card
│   └── app/
│       ├── layout.tsx                                  # Root layout + Tailwind global styles
│       ├── globals.css                                 # Tailwind CSS v4 entry
│       ├── login/page.tsx                              # Email/password login page
│       ├── privacy/page.tsx                            # Public Meta-compliant Privacy Policy page
│       ├── (dashboard)/
│       │   ├── layout.tsx                              # Server-side owner-guarded DashboardShell wrapper
│       │   ├── page.tsx                                # 1. Dashboard overview
│       │   ├── scheduler/page.tsx                      # 2. Content Scheduler shell
│       │   ├── calendar/page.tsx                       # 3. Content Calendar shell
│       │   ├── inbox/page.tsx                          # 4. Unified Inbox shell
│       │   ├── insights/page.tsx                       # 5. Insights & Analytics shell
│       │   ├── media/page.tsx                          # 6. Media Library shell
│       │   ├── accounts/page.tsx                       # 7. Connected Accounts shell
│       │   ├── history/page.tsx                        # 8. Publishing History shell
│       │   ├── logs/page.tsx                           # 9. Automation Logs shell
│       │   └── settings/page.tsx                       # 10. Settings page (live)
│       └── api/
│           ├── auth/logout/route.ts                    # POST logout clearing session cookies
│           ├── health/route.ts                         # GET Supabase + VPS n8n + media-proxy health check
│           ├── settings/route.ts                       # GET/PATCH owner user_settings
│           └── meta/data-deletion/route.ts             # POST Meta Live Mode Data Deletion callback
├── vps/
│   ├── .env.example                                    # Amazon VPS env vars (DuckDNS, n8n, secrets)
│   ├── Caddyfile                                       # Auto-HTTPS DuckDNS routing (/media/* + n8n)
│   ├── docker-compose.yml                              # caddy + duckdns + n8n + leadway-media-proxy
│   ├── setup-vps.sh                                    # 2 GB swap + Docker startup helper script
│   └── media-proxy/
│       ├── Dockerfile                                  # node:24-alpine minimal container (~30 MB RAM)
│       ├── package.json                                # Zero-dependency ESM Node 24 server
│       ├── verify.mjs                                  # HMAC token verifier matching src/lib/security/hmac.ts
│       └── server.mjs                                  # /media/health + HMAC-gated /media/stream skeleton
├── n8n/
│   └── workflows/
│       └── wf00-health-check.json                      # Signed webhook health-check workflow for n8n
├── docs/setup/
│   └── phase-1-setup.md                                # Deployment & verification runbook (Supabase, Vercel, AWS VPS)
└── tests/
    ├── env.test.ts
    ├── security.test.ts
    ├── schema-contract.test.ts
    ├── auth-and-meta.test.ts
    ├── navigation.test.ts
    ├── settings-and-health.test.ts
    └── media-proxy.test.ts
```

---

### Task 1: Repository, Next.js 16 Scaffold & Environment Contract

**Files:**
- Create: `.gitignore`, `.env.example`, `package.json`, `next.config.ts`, `tsconfig.json`, `vitest.config.ts`, `src/app/globals.css`, `src/app/layout.tsx`, `src/lib/env.ts`
- Test: `tests/env.test.ts`

**Interfaces:**
- Consumes: Node 24 runtime, environment variables.
- Produces:
  - `parsePublicEnv(raw: Record<string, string | undefined>): PublicEnv` (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_APP_URL`)
  - `parseServerEnv(raw: Record<string, string | undefined>): ServerEnv` (extends `PublicEnv` with `SUPABASE_SERVICE_ROLE_KEY`, `OWNER_EMAIL`, `TOKEN_ENCRYPTION_KEY` [64 hex chars], `N8N_WEBHOOK_BASE_URL`, `N8N_WEBHOOK_SECRET`, `MEDIA_PROXY_BASE_URL`, `MEDIA_PROXY_SECRET`, optional `META_APP_SECRET`)
  - `getPublicEnv(): PublicEnv`, `getServerEnv(): ServerEnv`

- [ ] **Step 1: Initialize git repo and install pinned project dependencies**

Run `git init` and scaffold `package.json` with `"engines": { "node": ">=24.0.0" }`, scripts (`dev`, `build`, `start`, `lint`, `test`, `typecheck`), and install `next`, `react`, `react-dom`, `@supabase/supabase-js`, `@supabase/ssr`, `zod`, `lucide-react`, plus dev deps `typescript`, `@types/node`, `@types/react`, `@types/react-dom`, `tailwindcss`, `@tailwindcss/postcss`, `vitest`. Create `.gitignore`, `next.config.ts`, `tsconfig.json` (with `@/*` → `./src/*`), `vitest.config.ts`, `src/app/globals.css`, `src/app/layout.tsx`, and `.env.example`.

- [ ] **Step 2: Write the failing test in `tests/env.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { parsePublicEnv, parseServerEnv } from '@/lib/env';

const VALID_HEX_32 = 'a'.repeat(64);
const BASE_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test_key',
  NEXT_PUBLIC_APP_URL: 'https://leadway.vercel.app',
  SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_service_role',
  OWNER_EMAIL: 'owner@example.com',
  TOKEN_ENCRYPTION_KEY: VALID_HEX_32,
  N8N_WEBHOOK_BASE_URL: 'https://leadway.duckdns.org',
  N8N_WEBHOOK_SECRET: 'super-secret-webhook-key-32-chars!!',
  MEDIA_PROXY_BASE_URL: 'https://leadway.duckdns.org/media',
  MEDIA_PROXY_SECRET: 'super-secret-media-key-32-chars!!!!',
};

describe('env validation', () => {
  it('parses valid public env without including server secrets', () => {
    const pub = parsePublicEnv(BASE_ENV);
    expect(pub.NEXT_PUBLIC_SUPABASE_URL).toBe('https://example.supabase.co');
    expect('SUPABASE_SERVICE_ROLE_KEY' in pub).toBe(false);
    expect('TOKEN_ENCRYPTION_KEY' in pub).toBe(false);
  });

  it('rejects TOKEN_ENCRYPTION_KEY that is not 64 hex characters (32 bytes)', () => {
    expect(() =>
      parseServerEnv({ ...BASE_ENV, TOKEN_ENCRYPTION_KEY: 'a'.repeat(62) }),
    ).toThrow(/TOKEN_ENCRYPTION_KEY/);
    expect(() =>
      parseServerEnv({ ...BASE_ENV, TOKEN_ENCRYPTION_KEY: 'z'.repeat(64) }),
    ).toThrow(/TOKEN_ENCRYPTION_KEY/);
  });

  it('rejects missing or invalid OWNER_EMAIL', () => {
    expect(() =>
      parseServerEnv({ ...BASE_ENV, OWNER_EMAIL: 'not-an-email' }),
    ).toThrow(/OWNER_EMAIL/);
  });

  it('normalizes OWNER_EMAIL to lowercase', () => {
    const parsed = parseServerEnv({ ...BASE_ENV, OWNER_EMAIL: 'Owner@Example.COM' });
    expect(parsed.OWNER_EMAIL).toBe('owner@example.com');
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npx vitest run tests/env.test.ts`
Expected: FAIL with module `@/lib/env` not found.

- [ ] **Step 4: Implement `src/lib/env.ts`**

Implement `parsePublicEnv`, `parseServerEnv`, `getPublicEnv`, `getServerEnv` using `zod`. Enforce `TOKEN_ENCRYPTION_KEY` regex `/^[0-9a-fA-F]{64}$/`, `OWNER_EMAIL` email + `.toLowerCase()`, and URL validation for Supabase/App/n8n/Media Proxy URLs (stripping trailing slash). Enforce minimum 24 chars for `N8N_WEBHOOK_SECRET` and `MEDIA_PROXY_SECRET`.

- [ ] **Step 5: Run test and typecheck to verify pass**

Run: `npx vitest run tests/env.test.ts; npm run typecheck`
Expected: PASS (4/4 tests) and zero TypeScript errors.

- [ ] **Step 6: Commit**

```bash
git add .gitignore .env.example package.json package-lock.json next.config.ts tsconfig.json vitest.config.ts src/app/layout.tsx src/app/globals.css src/lib/env.ts tests/env.test.ts
git commit -m "feat(phase-1): scaffold Next.js 16 app and typed environment contract"
```

---

### Task 2: Security Primitives (AES-256-GCM Crypto, HMAC Webhooks, Media Tokens, Meta Signatures, Redaction)

**Files:**
- Create: `src/lib/security/crypto.ts`, `src/lib/security/hmac.ts`, `src/lib/security/meta-signature.ts`, `src/lib/security/redaction.ts`
- Test: `tests/security.test.ts`

**Interfaces:**
- Consumes: Node built-in `node:crypto`.
- Produces:
  - `encryptToken(plaintext: string, keyHex: string): string` (format `v1:<iv_b64>:<tag_b64>:<ct_b64>`)
  - `decryptToken(ciphertext: string, keyHex: string): string`
  - `signN8nWebhook(body: string, timestampSec: number, secret: string): string`
  - `verifyN8nWebhook(input: { body: string; timestampHeader: string | null; signatureHeader: string | null; secret: string; nowMs?: number; maxSkewSec?: number }): boolean` (default `maxSkewSec = 300`)
  - `mintMediaProxyToken(payload: { fileId: string; purpose: 'preview' | 'download' | 'ig_publish'; exp: number }, secret: string): string` (format `<payload_b64url>.<sig_b64url>`)
  - `verifyMediaProxyToken(token: string, expectedFileId: string, secret: string, nowSec?: number): { ok: true; payload: { fileId: string; purpose: 'preview' | 'download' | 'ig_publish'; exp: number } } | { ok: false; reason: string }`
  - `verifyMetaWebhookSignature(rawBody: string, signatureHeader: string | null, appSecret: string): boolean`
  - `parseMetaSignedRequest(signedRequest: string, appSecret: string): { ok: true; payload: Record<string, unknown> } | { ok: false; reason: string }`
  - `redactSensitive<T>(value: T): T`

- [ ] **Step 1: Write the failing tests in `tests/security.test.ts`**

```ts
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { encryptToken, decryptToken } from '@/lib/security/crypto';
import {
  signN8nWebhook,
  verifyN8nWebhook,
  mintMediaProxyToken,
  verifyMediaProxyToken,
} from '@/lib/security/hmac';
import {
  verifyMetaWebhookSignature,
  parseMetaSignedRequest,
} from '@/lib/security/meta-signature';
import { redactSensitive } from '@/lib/security/redaction';

const KEY_A = '0123456789abcdef'.repeat(4);
const KEY_B = 'fedcba9876543210'.repeat(4);

describe('AES-256-GCM token crypto', () => {
  it('round-trips plaintext with unique random IV per call', () => {
    const c1 = encryptToken('ya29.secret-oauth-token', KEY_A);
    const c2 = encryptToken('ya29.secret-oauth-token', KEY_A);
    expect(c1).toMatch(/^v1:/);
    expect(c1).not.toBe(c2);
    expect(decryptToken(c1, KEY_A)).toBe('ya29.secret-oauth-token');
  });

  it('rejects wrong key or tampered ciphertext/tag', () => {
    const enc = encryptToken('refresh-token', KEY_A);
    expect(() => decryptToken(enc, KEY_B)).toThrow();
    const parts = enc.split(':');
    parts[3] = Buffer.from('tampered').toString('base64');
    expect(() => decryptToken(parts.join(':'), KEY_A)).toThrow();
  });
});

describe('HMAC n8n webhooks & media proxy tokens', () => {
  it('verifies fresh n8n webhook and rejects replayed (>300s) or mutated body', () => {
    const secret = 'webhook-secret-value-1234567890';
    const ts = 1_766_700_000;
    const body = JSON.stringify({ ping: true });
    const sig = signN8nWebhook(body, ts, secret);

    expect(
      verifyN8nWebhook({ body, timestampHeader: String(ts), signatureHeader: sig, secret, nowMs: (ts + 120) * 1000 }),
    ).toBe(true);
    expect(
      verifyN8nWebhook({ body, timestampHeader: String(ts), signatureHeader: sig, secret, nowMs: (ts + 301) * 1000 }),
    ).toBe(false);
    expect(
      verifyN8nWebhook({ body: body + ' ', timestampHeader: String(ts), signatureHeader: sig, secret, nowMs: ts * 1000 }),
    ).toBe(false);
  });

  it('rejects media proxy token replayed for a different fileId or after expiry', () => {
    const secret = 'media-proxy-secret-value-123456';
    const now = 1_766_700_000;
    const token = mintMediaProxyToken({ fileId: 'drive-file-A', purpose: 'preview', exp: now + 300 }, secret);

    expect(verifyMediaProxyToken(token, 'drive-file-A', secret, now + 60).ok).toBe(true);
    expect(verifyMediaProxyToken(token, 'drive-file-B', secret, now + 60).ok).toBe(false);
    expect(verifyMediaProxyToken(token, 'drive-file-A', secret, now + 301).ok).toBe(false);
  });
});

describe('Meta webhook & signed_request verification', () => {
  it('verifies X-Hub-Signature-256 and rejects tampered body', () => {
    const secret = 'meta-app-secret';
    const raw = '{"object":"page","entry":[]}';
    const sig = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
    expect(verifyMetaWebhookSignature(raw, sig, secret)).toBe(true);
    expect(verifyMetaWebhookSignature(raw + 'x', sig, secret)).toBe(false);
  });

  it('verifies Meta signed_request and rejects tampered signature', () => {
    const secret = 'meta-app-secret';
    const encodedPayload = Buffer.from(JSON.stringify({ user_id: '12345', algorithm: 'HMAC-SHA256' })).toString('base64url');
    const encodedSig = createHmac('sha256', secret).update(encodedPayload).digest('base64url');
    const valid = `${encodedSig}.${encodedPayload}`;

    const res = parseMetaSignedRequest(valid, secret);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.payload.user_id).toBe('12345');
    expect(parseMetaSignedRequest(`tampered.${encodedPayload}`, secret).ok).toBe(false);
  });
});

describe('sensitive log redaction', () => {
  it('recursively redacts tokens, secrets, passwords, and authorization headers', () => {
    const input = {
      status: 401,
      headers: { Authorization: 'Bearer secret-jwt', 'content-type': 'application/json' },
      nested: [{ access_token: 'abc', refresh_token: 'def', safe: 'ok' }],
      SUPABASE_SERVICE_ROLE_KEY: 'sbp_secret',
    };
    const out = redactSensitive(input);
    expect(out.status).toBe(401);
    expect(out.headers.Authorization).toBe('[REDACTED]');
    expect(out.headers['content-type']).toBe('application/json');
    expect(out.nested[0].access_token).toBe('[REDACTED]');
    expect(out.nested[0].refresh_token).toBe('[REDACTED]');
    expect(out.nested[0].safe).toBe('ok');
    expect(out.SUPABASE_SERVICE_ROLE_KEY).toBe('[REDACTED]');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/security.test.ts`
Expected: FAIL with missing security modules.

- [ ] **Step 3: Implement the 4 security modules**

- `src/lib/security/crypto.ts`: AES-256-GCM with 12-byte random IV (`randomBytes(12)`) and 16-byte auth tag; validate `keyHex` decodes to exactly 32 bytes; strict `v1:` version check on decrypt.
- `src/lib/security/hmac.ts`: HMAC-SHA256 signing/verification using `timingSafeEqual` on equal-length buffers; `verifyN8nWebhook` checks numeric timestamp within `Math.abs(nowSec - ts) <= maxSkewSec`; `mintMediaProxyToken`/`verifyMediaProxyToken` serialize JSON to base64url + HMAC-SHA256 base64url signature, verifying signature, `exp >= nowSec`, and `payload.fileId === expectedFileId`.
- `src/lib/security/meta-signature.ts`: `verifyMetaWebhookSignature` checks `sha256=` prefix + constant-time hex digest compare; `parseMetaSignedRequest` splits `<sig>.<payload>`, verifies HMAC-SHA256 over raw `encodedPayload` using `timingSafeEqual`, parses JSON, and rejects if `algorithm` (when present) is not `'HMAC-SHA256'`.
- `src/lib/security/redaction.ts`: Recursive clone replacing values for keys matching `/token|secret|password|authorization|cookie|api_?key|service_role/i` with `'[REDACTED]'` while preserving arrays, primitives, and safe keys (handling circular refs safely).

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run tests/security.test.ts`
Expected: PASS (all 7 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/security tests/security.test.ts
git commit -m "feat(phase-1): add AES-256-GCM crypto, HMAC webhooks, Meta signatures, and log redaction"
```

---

### Task 3: Supabase Core Schema Migration (All 11 Tables, RLS, Indexes, & Atomic Job Claiming RPC)

**Files:**
- Create: `supabase/config.toml`, `supabase/migrations/20261226000001_phase1_core_schema.sql`, `supabase/seed_verify.sql`, `src/lib/db/types.ts`
- Test: `tests/schema-contract.test.ts`

**Interfaces:**
- Consumes: Supabase PostgreSQL 15+ (`auth.users`, `pgcrypto`/`gen_random_uuid()`).
- Produces:
  - SQL migration defining `private` schema, all 11 tables, indexes on every FK + RLS + partial scheduler columns, `public.set_updated_at()` trigger function, RLS policies, and `private.claim_due_post_platforms(p_worker_id text, p_limit integer default 5) returns setof public.post_platforms`.
  - `src/lib/db/types.ts`: TypeScript types `Platform`, `AccountPlatform`, `ConnectionStatus`, `PublishingStatus`, `SocialAccountRow`, `MediaFileRow`, `ScheduledPostRow`, `PostPlatformRow`, `ConversationRow`, `MessageRow`, `AnalyticsSnapshotRow`, `PublishingLogRow`, `WebhookEventRow`, `UserSettingsRow`.

- [ ] **Step 1: Write the failing schema contract test in `tests/schema-contract.test.ts`**

```ts
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATION_PATH = join(
  process.cwd(),
  'supabase/migrations/20261226000001_phase1_core_schema.sql',
);

const REQUIRED_PUBLIC_TABLES = [
  'social_accounts',
  'media_files',
  'scheduled_posts',
  'post_platforms',
  'conversations',
  'messages',
  'analytics_snapshots',
  'publishing_logs',
  'webhook_events',
  'user_settings',
];

describe('Phase 1 Supabase schema migration contract', () => {
  it('defines private schema, private token table, and all 10 public tables', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf8');
    expect(sql).toMatch(/create schema if not exists private/i);
    expect(sql).toMatch(/create table private\.social_account_tokens/i);
    for (const table of REQUIRED_PUBLIC_TABLES) {
      expect(sql).toMatch(new RegExp(`create table public\\.${table}\\b`, 'i'));
      expect(sql).toMatch(
        new RegExp(`alter table public\\.${table}\\s+enable row level security`, 'i'),
      );
    }
  });

  it('enforces Supabase RLS security best practices', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf8');
    expect(sql).not.toMatch(/auth\.role\s*\(/i);
    expect(sql).toMatch(/to authenticated/i);
    expect(sql).toMatch(/\(\s*select auth\.uid\(\)\s*\)\s*=\s*user_id/i);
    expect(sql).toMatch(/for update[\s\S]*?with check\s*\(/i);
    expect(sql).toMatch(/revoke all on schema private from public, anon, authenticated/i);
    expect(sql).toMatch(/alter table private\.social_account_tokens\s+enable row level security/i);
  });

  it('keeps analytics_snapshots.metric_value nullable and defines atomic SKIP LOCKED RPC', () => {
    const sql = readFileSync(MIGRATION_PATH, 'utf8');
    const metricLine = sql.match(/metric_value[^\n,]+/i)?.[0] ?? '';
    expect(metricLine).not.toMatch(/not null/i);
    expect(sql).toMatch(/create or replace function private\.claim_due_post_platforms/i);
    expect(sql).toMatch(/for update skip locked/i);
    expect(sql).toMatch(/interval '15 minutes'/i);
    expect(sql).toMatch(/set search_path = ''/i);
    expect(sql).toMatch(/revoke execute on function private\.claim_due_post_platforms\(text, integer\) from public, anon, authenticated/i);
    expect(sql).toMatch(/grant execute on function private\.claim_due_post_platforms\(text, integer\) to service_role/i);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/schema-contract.test.ts`
Expected: FAIL with `ENOENT` on migration file.

- [ ] **Step 3: Write `supabase/config.toml`, `supabase/migrations/20261226000001_phase1_core_schema.sql`, `supabase/seed_verify.sql`, and `src/lib/db/types.ts`**

Ensure the SQL migration includes:
1. `create schema if not exists private;` + `revoke all on schema private from public, anon, authenticated;` + `grant usage on schema private to service_role;`
2. `public.set_updated_at()` trigger function (`set search_path = ''`, sets `new.updated_at = now()`).
3. All 11 tables matching Section 6 of `docs/superpowers/specs/2026-12-26-leadway-design.md` exactly:
   - `public.social_accounts`, `private.social_account_tokens` (revoked from `public, anon, authenticated`, granted to `service_role`), `public.media_files`, `public.scheduled_posts`, `public.post_platforms`, `public.conversations`, `public.messages`, `public.analytics_snapshots` (`metric_value numeric` nullable), `public.publishing_logs`, `public.webhook_events` (RLS enabled with zero `anon`/`authenticated` policies — read via owner-guarded server API route only), `public.user_settings` (`default_timezone text not null default 'Asia/Karachi'`).
4. Explicit B-tree indexes on EVERY foreign key column and `user_id` column, plus partial indexes on `public.post_platforms`:
   - `post_platforms_due_scheduled_idx (scheduled_at) where publishing_status = 'scheduled'`
   - `post_platforms_due_retry_idx (next_retry_at) where publishing_status = 'failed' and attempt_count < max_attempts`
   - `post_platforms_stale_lock_idx (locked_at) where publishing_status = 'processing'`
5. Explicit per-operation RLS policies (`SELECT`, `INSERT`, `UPDATE` with both `USING` and `WITH CHECK`, `DELETE`) on user-owned `public` tables using `TO authenticated` and `(select auth.uid()) = user_id`.
6. `private.claim_due_post_platforms(p_worker_id text, p_limit integer default 5)` using `UPDATE public.post_platforms ... WHERE id IN (SELECT id FROM public.post_platforms WHERE ... ORDER BY coalesce(next_retry_at, scheduled_at) ASC LIMIT p_limit FOR UPDATE SKIP LOCKED) RETURNING *` with `language plpgsql`, `set search_path = ''`, and execute revoked from `public, anon, authenticated` / granted only to `service_role`.
7. `supabase/seed_verify.sql` containing queries to verify zero unindexed FKs, zero `private` table privileges for `anon`/`authenticated`, and dry-run `private.claim_due_post_platforms` check inside a rolled-back transaction.
8. `src/lib/db/types.ts` mirroring every column and enum accurately.

- [ ] **Step 4: Run schema contract test and typecheck**

Run: `npx vitest run tests/schema-contract.test.ts; npm run typecheck`
Expected: PASS (3/3 tests) and zero TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add supabase src/lib/db/types.ts tests/schema-contract.test.ts
git commit -m "feat(phase-1): add 11-table Supabase schema migration, RLS policies, and SKIP LOCKED RPC"
```

---

### Task 4: Supabase Auth Clients, Single-Owner Guard, Proxy Protection & Public Meta Compliance Routes

**Files:**
- Create: `src/lib/supabase/browser.ts`, `src/lib/supabase/server.ts`, `src/lib/supabase/admin.ts`, `src/lib/auth/owner-guard.ts`, `src/lib/meta/data-deletion.ts`, `src/proxy.ts`, `src/app/login/page.tsx`, `src/app/privacy/page.tsx`, `src/app/api/auth/logout/route.ts`, `src/app/api/meta/data-deletion/route.ts`
- Test: `tests/auth-and-meta.test.ts`

**Interfaces:**
- Consumes: `getPublicEnv`, `getServerEnv` (Task 1), `parseMetaSignedRequest` (Task 2), `@supabase/ssr`, `@supabase/supabase-js`.
- Produces:
  - `createBrowserSupabaseClient()`
  - `createServerSupabaseClient()` (async, cookie-wired via `next/headers`)
  - `createAdminSupabaseClient()` (uses `SUPABASE_SERVICE_ROLE_KEY`, `auth: { persistSession: false, autoRefreshToken: false }`)
  - `isAuthorizedOwnerEmail(email: string | null | undefined, ownerEmail: string): boolean`
  - `evaluateOwnerUser(user: { id: string; email?: string | null } | null, ownerEmail: string): { ok: true; user: { id: string; email: string } } | { ok: false; status: 401 | 403; error: string }`
  - `requireOwnerSession(): Promise<{ ok: true; user: { id: string; email: string } } | { ok: false; status: 401 | 403; error: string }>`
  - `handleMetaDataDeletion(signedRequest: string | null, appSecret: string, appUrl: string): { status: number; body: Record<string, unknown> }` (in `src/lib/meta/data-deletion.ts`)
  - `proxy(request: NextRequest)` in `src/proxy.ts` (allows public paths `/login`, `/privacy`, `/api/health`, `/api/meta/data-deletion`, `/api/webhooks/meta`, Next static assets; redirects unauthenticated page requests to `/login`).

- [ ] **Step 1: Write the failing tests in `tests/auth-and-meta.test.ts`**

```ts
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isAuthorizedOwnerEmail, evaluateOwnerUser } from '@/lib/auth/owner-guard';
import { handleMetaDataDeletion } from '@/lib/meta/data-deletion';

describe('single-owner guard', () => {
  it('returns 401 when no user is authenticated', () => {
    expect(evaluateOwnerUser(null, 'owner@example.com')).toEqual({
      ok: false,
      status: 401,
      error: 'Authentication required',
    });
  });

  it('returns 403 when an authenticated Supabase user does not match OWNER_EMAIL', () => {
    expect(
      evaluateOwnerUser({ id: 'u2', email: 'stranger@example.com' }, 'owner@example.com'),
    ).toEqual({
      ok: false,
      status: 403,
      error: 'Forbidden: account is not the Leadway owner',
    });
  });

  it('authorizes matching OWNER_EMAIL case-insensitively', () => {
    expect(isAuthorizedOwnerEmail('Owner@Example.com', 'owner@example.com')).toBe(true);
    expect(
      evaluateOwnerUser({ id: 'u1', email: 'Owner@Example.com' }, 'owner@example.com'),
    ).toEqual({
      ok: true,
      user: { id: 'u1', email: 'Owner@Example.com' },
    });
  });
});

describe('Meta Live Mode data deletion callback', () => {
  it('returns confirmation_code and status URL for a valid signed_request', () => {
    const secret = 'meta-app-secret';
    const payload = Buffer.from(JSON.stringify({ user_id: '98765', algorithm: 'HMAC-SHA256' })).toString('base64url');
    const sig = createHmac('sha256', secret).update(payload).digest('base64url');
    const res = handleMetaDataDeletion(`${sig}.${payload}`, secret, 'https://leadway.vercel.app');

    expect(res.status).toBe(200);
    expect(typeof res.body.confirmation_code).toBe('string');
    expect(String(res.body.url)).toMatch(/^https:\/\/leadway\.vercel\.app\/privacy\?deletion=/);
  });

  it('returns 400 when signed_request is missing or tampered', () => {
    expect(handleMetaDataDeletion(null, 'meta-app-secret', 'https://leadway.vercel.app').status).toBe(400);
    expect(handleMetaDataDeletion('bad.payload', 'meta-app-secret', 'https://leadway.vercel.app').status).toBe(400);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/auth-and-meta.test.ts`
Expected: FAIL with missing modules.

- [ ] **Step 3: Implement Supabase clients, owner guard, `src/proxy.ts`, `/login`, `/privacy`, `/api/auth/logout`, and `/api/meta/data-deletion`**

- `src/lib/supabase/browser.ts`, `server.ts`, `admin.ts`: Follow `@supabase/ssr` `createBrowserClient` / `createServerClient` cookie pattern and `createClient` with `SUPABASE_SERVICE_ROLE_KEY` in `admin.ts`.
- `src/lib/auth/owner-guard.ts`: Export pure `isAuthorizedOwnerEmail`, `evaluateOwnerUser`, and async `requireOwnerSession()` (calls `supabase.auth.getUser()` — never trusts `getSession()` alone — and runs `evaluateOwnerUser`).
- `src/proxy.ts`: Refresh Supabase cookies on requests, allowlist `/login`, `/privacy`, `/api/health`, `/api/meta/data-deletion`, `/api/webhooks/meta`, redirect unauthenticated dashboard navigation to `/login`.
- `src/app/login/page.tsx`: Client form calling `supabase.auth.signInWithPassword`, showing inline errors and redirecting to `/` on success (no public signup link).
- `src/app/privacy/page.tsx`: Clean public Privacy Policy explaining Leadway's personal single-owner usage of Google Drive (`drive.file`), YouTube, Facebook Pages, and Instagram APIs, token encryption, minimal inbox sender metadata, and data deletion instructions (also renders confirmation message if `?deletion=` query param is present).
- `src/lib/meta/data-deletion.ts` & `src/app/api/meta/data-deletion/route.ts`: Keep pure `handleMetaDataDeletion` in `src/lib/meta/data-deletion.ts`; `route.ts` exports ONLY `POST` (supporting `application/x-www-form-urlencoded` and `multipart/form-data` per Meta spec) and logs redacted errors via `console.error`.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/auth-and-meta.test.ts; npm run typecheck`
Expected: PASS (5/5 tests) and zero TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add src/lib/supabase src/lib/auth src/lib/meta src/proxy.ts src/app/login src/app/privacy src/app/api/auth src/app/api/meta tests/auth-and-meta.test.ts
git commit -m "feat(phase-1): add Supabase auth clients, single-owner guard, login, privacy, and Meta deletion callback"
```

---

### Task 5: 10-Module Dashboard Shell, Navigation & Connected Accounts Shell

**Files:**
- Create: `src/lib/navigation.ts`, `src/components/layout/dashboard-shell.tsx`, `src/app/(dashboard)/layout.tsx`, `src/app/(dashboard)/page.tsx`, `src/app/(dashboard)/accounts/page.tsx`, `src/app/(dashboard)/scheduler/page.tsx`, `src/app/(dashboard)/calendar/page.tsx`, `src/app/(dashboard)/inbox/page.tsx`, `src/app/(dashboard)/insights/page.tsx`, `src/app/(dashboard)/media/page.tsx`, `src/app/(dashboard)/history/page.tsx`, `src/app/(dashboard)/logs/page.tsx`
- Test: `tests/navigation.test.ts`

**Interfaces:**
- Consumes: `requireOwnerSession` (Task 4), `createServerSupabaseClient` (Task 4), `SocialAccountRow` (Task 3).
- Produces:
  - `DASHBOARD_NAV_ITEMS: readonly NavItem[]` (all 10 modules in exact spec order)
  - `<DashboardShell ownerEmail={string} timezone={string}>{children}</DashboardShell>`
  - Live SSR routes for all 10 dashboard modules behind `(dashboard)/layout.tsx` owner gate.

- [ ] **Step 1: Write the failing test in `tests/navigation.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { DASHBOARD_NAV_ITEMS } from '@/lib/navigation';

describe('dashboard navigation', () => {
  it('exposes all 10 required Leadway modules with unique hrefs', () => {
    expect(DASHBOARD_NAV_ITEMS).toHaveLength(10);
    const hrefs = DASHBOARD_NAV_ITEMS.map((item) => item.href);
    expect(new Set(hrefs).size).toBe(10);
    expect(hrefs).toEqual([
      '/',
      '/scheduler',
      '/calendar',
      '/inbox',
      '/insights',
      '/media',
      '/accounts',
      '/history',
      '/logs',
      '/settings',
    ]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/navigation.test.ts`
Expected: FAIL with missing `@/lib/navigation`.

- [ ] **Step 3: Implement navigation, `DashboardShell`, `(dashboard)/layout.tsx`, and the 9 non-Settings dashboard pages**

- `src/lib/navigation.ts`: Export `DASHBOARD_NAV_ITEMS` (10 entries: Dashboard, Content Scheduler, Content Calendar, Unified Inbox, Insights & Analytics, Media Library, Connected Accounts, Publishing History, Automation Logs, Settings).
- `src/components/layout/dashboard-shell.tsx`: Clean responsive Tailwind dashboard layout with active link highlighting, collapsible mobile drawer, timezone indicator badge, and Sign Out button calling `POST /api/auth/logout`.
- `src/app/(dashboard)/layout.tsx`: Calls `requireOwnerSession()` (redirects to `/login` on 401, renders forbidden notice on 403), reads `user_settings.default_timezone` (fallback `'Asia/Karachi'`), renders `<DashboardShell>`.
- `src/app/(dashboard)/page.tsx`: Queries real counts from `post_platforms` (scheduled / published / failed), `social_accounts` (connected), and latest 5 `publishing_logs`, plus an alert banner slot for expired accounts or failed jobs.
- `src/app/(dashboard)/accounts/page.tsx`: Queries `public.social_accounts` (no tokens!), renders platform cards for Google Drive (Phase 2), YouTube (Phase 3), Facebook Pages (Phase 4), Instagram Business/Creator (Phase 4), and a clearly labelled "Deferred (Post-v1)" card for X (Twitter).
- Remaining module shells (`scheduler`, `calendar`, `inbox`, `insights`, `media`, `history`, `logs`): Clean, consistent headers + clear empty/phase-readiness states so every sidebar route resolves cleanly with HTTP 200.

- [ ] **Step 4: Run tests and typecheck**

Run: `npx vitest run tests/navigation.test.ts; npm run typecheck`
Expected: PASS and zero TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add src/lib/navigation.ts src/components/layout "src/app/(dashboard)" tests/navigation.test.ts
git commit -m "feat(phase-1): add 10-module dashboard shell, overview, and connected accounts pages"
```

---

### Task 6: Settings Module & System Health Check API

**Files:**
- Create: `src/lib/settings/schema.ts`, `src/lib/health/summary.ts`, `src/app/api/settings/route.ts`, `src/app/api/health/route.ts`, `src/components/settings/settings-form.tsx`, `src/app/(dashboard)/settings/page.tsx`
- Test: `tests/settings-and-health.test.ts`

**Interfaces:**
- Consumes: `requireOwnerSession` (Task 4), `createServerSupabaseClient` / `createAdminSupabaseClient` (Task 4), `signN8nWebhook` / `redactSensitive` (Task 2), `getServerEnv` (Task 1).
- Produces:
  - `isValidIanaTimezone(tz: string): boolean`
  - `userSettingsPatchSchema` (Zod schema for `default_timezone`, `notification_preferences`, `automation_settings`)
  - `formatHealthSummary(checks: { supabase: CheckResult; n8n: CheckResult; mediaProxy: CheckResult }): HealthSummary` (in `src/lib/health/summary.ts`)
  - `GET /api/settings`, `PATCH /api/settings` (owner-only, validates IANA timezone, persists to `public.user_settings`)
  - `GET /api/health` (returns `{ status: 'ok' | 'degraded', checks: { app, supabase, n8n, mediaProxy }, checkedAt }` with all error details passed through `redactSensitive`)

- [ ] **Step 1: Write the failing tests in `tests/settings-and-health.test.ts`**

```ts
import { describe, expect, it } from 'vitest';
import { isValidIanaTimezone, userSettingsPatchSchema } from '@/lib/settings/schema';
import { formatHealthSummary } from '@/lib/health/summary';

describe('settings validation', () => {
  it('accepts valid IANA timezones like Asia/Karachi and UTC and rejects invalid strings', () => {
    expect(isValidIanaTimezone('Asia/Karachi')).toBe(true);
    expect(isValidIanaTimezone('UTC')).toBe(true);
    expect(isValidIanaTimezone('PKT+5')).toBe(false);
    expect(isValidIanaTimezone('Mars/Olympus')).toBe(false);
  });

  it('validates user_settings PATCH payload and rejects invalid timezone', () => {
    const ok = userSettingsPatchSchema.safeParse({
      default_timezone: 'Asia/Karachi',
      notification_preferences: { in_app: true, email: 'owner@example.com', telegram_webhook_url: '' },
      automation_settings: { analytics_interval_hours: 6, max_publish_attempts: 5 },
    });
    expect(ok.success).toBe(true);

    const bad = userSettingsPatchSchema.safeParse({ default_timezone: 'PKT+5' });
    expect(bad.success).toBe(false);
  });
});

describe('health summary formatting', () => {
  it('reports degraded status when n8n is unreachable and redacts sensitive error fields', () => {
    const summary = formatHealthSummary({
      supabase: { ok: true, latencyMs: 12 },
      n8n: { ok: false, error: 'Connection refused', meta: { authorization: 'Bearer leak' } },
      mediaProxy: { ok: true, latencyMs: 18 },
    });
    expect(summary.status).toBe('degraded');
    expect(summary.checks.n8n.ok).toBe(false);
    expect(JSON.stringify(summary)).not.toContain('Bearer leak');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/settings-and-health.test.ts`
Expected: FAIL with missing modules.

- [ ] **Step 3: Implement Settings schema, `/api/settings`, `/api/health`, `SettingsForm`, and `/settings` page**

- `src/lib/settings/schema.ts`: `isValidIanaTimezone` using `Intl.DateTimeFormat(undefined, { timeZone: tz })`; `userSettingsPatchSchema` validating `default_timezone`, `notification_preferences`, and `automation_settings` (`analytics_interval_hours` 1–24, `max_publish_attempts` 1–10).
- `src/app/api/settings/route.ts`: Named `GET` & `PATCH` exports, gated by `requireOwnerSession()`. On `GET`, upserts default row (`default_timezone: 'Asia/Karachi'`) if missing and returns it. On `PATCH`, validates body with `userSettingsPatchSchema`, updates `public.user_settings`, returns updated row.
- `src/lib/health/summary.ts` & `src/app/api/health/route.ts`: Keep pure `formatHealthSummary` in `src/lib/health/summary.ts`; `route.ts` exports ONLY `GET`. Checks Supabase with a lightweight `select` (`head: true`), pings `${N8N_WEBHOOK_BASE_URL}/webhook/leadway-health` with `x-leadway-timestamp` + `x-leadway-signature` (5s `AbortSignal.timeout`), and pings `${MEDIA_PROXY_BASE_URL}/health` (5s timeout). Sanitizes any error payload with `redactSensitive` and logs server errors via `console.error`.
- `src/components/settings/settings-form.tsx` & `src/app/(dashboard)/settings/page.tsx`: Interactive form for Default Timezone (preset list led by `Asia/Karachi` + custom IANA input), Notification Preferences (in-app, email, Telegram webhook), Automation Settings, Google Drive Root Folder status, and a "Test Connections" button displaying live Supabase / n8n / Media Proxy status badges.

- [ ] **Step 4: Run tests and full Next.js production build**

Run: `npx vitest run tests/settings-and-health.test.ts; npm run build`
Expected: PASS (3/3 tests) and `next build` completes with exit code 0.

- [ ] **Step 5: Commit**

```bash
git add src/lib/settings src/lib/health src/app/api/settings src/app/api/health src/components/settings "src/app/(dashboard)/settings" tests/settings-and-health.test.ts
git commit -m "feat(phase-1): implement Settings module and Supabase/VPS health check API"
```

---

### Task 7: Amazon VPS Docker Stack (Caddy + DuckDNS + n8n + `leadway-media-proxy`), Health Workflow & Setup Runbook

**Files:**
- Create: `vps/.env.example`, `vps/Caddyfile`, `vps/docker-compose.yml`, `vps/setup-vps.sh`, `vps/media-proxy/Dockerfile`, `vps/media-proxy/package.json`, `vps/media-proxy/verify.mjs`, `vps/media-proxy/server.mjs`, `n8n/workflows/wf00-health-check.json`, `docs/setup/phase-1-setup.md`
- Test: `tests/media-proxy.test.ts`

**Interfaces:**
- Consumes: `mintMediaProxyToken` (Task 2), `MEDIA_PROXY_SECRET`, `N8N_WEBHOOK_SECRET`, `DUCKDNS_SUBDOMAIN`, `DUCKDNS_TOKEN`.
- Produces:
  - `verifyProxyToken(token, expectedFileId, secret, nowSec)` in `vps/media-proxy/verify.mjs` (byte-compatible with `src/lib/security/hmac.ts`)
  - `createMediaProxyServer({ secret })` in `vps/media-proxy/server.mjs` serving `GET /media/health` (200 JSON) and `GET /media/stream?fileId=<id>&token=<tok>` (returns 401 on missing/invalid/expired/cross-file token; returns 501 JSON `{ ok: false, message: 'Drive streaming activates in Phase 2', fileId }` on valid token).
  - Deployable `vps/docker-compose.yml`, `vps/Caddyfile`, `vps/setup-vps.sh`, `n8n/workflows/wf00-health-check.json`, and `docs/setup/phase-1-setup.md`.

- [ ] **Step 1: Write the failing tests in `tests/media-proxy.test.ts`**

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import { mintMediaProxyToken } from '@/lib/security/hmac';
import { createMediaProxyServer } from '../vps/media-proxy/server.mjs';

const SECRET = 'shared-media-proxy-secret-32-chars!!';
let server: Server;
let baseUrl: string;

beforeAll(async () => {
  server = createMediaProxyServer({ secret: SECRET });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Unexpected address');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve())),
  );
});

describe('leadway-media-proxy sidecar', () => {
  it('returns 200 on /media/health', async () => {
    const res = await fetch(`${baseUrl}/media/health`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.service).toBe('leadway-media-proxy');
  });

  it('rejects unsigned, expired, or cross-file /media/stream requests with 401', async () => {
    const noToken = await fetch(`${baseUrl}/media/stream?fileId=file-A`);
    expect(noToken.status).toBe(401);

    const nowSec = Math.floor(Date.now() / 1000);
    const expired = mintMediaProxyToken({ fileId: 'file-A', purpose: 'preview', exp: nowSec - 10 }, SECRET);
    const expRes = await fetch(`${baseUrl}/media/stream?fileId=file-A&token=${encodeURIComponent(expired)}`);
    expect(expRes.status).toBe(401);

    const tokenForA = mintMediaProxyToken({ fileId: 'file-A', purpose: 'preview', exp: nowSec + 300 }, SECRET);
    const wrongFile = await fetch(`${baseUrl}/media/stream?fileId=file-B&token=${encodeURIComponent(tokenForA)}`);
    expect(wrongFile.status).toBe(401);
  });

  it('accepts valid Vercel-minted HMAC token and returns Phase 2 stub 501', async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const valid = mintMediaProxyToken({ fileId: 'file-A', purpose: 'preview', exp: nowSec + 300 }, SECRET);
    const res = await fetch(`${baseUrl}/media/stream?fileId=file-A&token=${encodeURIComponent(valid)}`);
    expect(res.status).toBe(501);
    const body = await res.json();
    expect(body.fileId).toBe('file-A');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run tests/media-proxy.test.ts`
Expected: FAIL with missing `vps/media-proxy/server.mjs`.

- [ ] **Step 3: Implement `vps/media-proxy/`, `vps/docker-compose.yml`, `vps/Caddyfile`, `vps/setup-vps.sh`, `vps/.env.example`, `n8n/workflows/wf00-health-check.json`, and `docs/setup/phase-1-setup.md`**

- `vps/media-proxy/verify.mjs` & `server.mjs`: Pure ESM Node 24 (`node:http`, `node:crypto`), zero npm dependencies, exporting `createMediaProxyServer` and auto-starting on `PORT` (default `4000`) only when invoked directly (`import.meta.url`).
- `vps/media-proxy/Dockerfile`: `FROM node:24-alpine`, non-root user, `CMD ["node", "server.mjs"]`.
- `vps/docker-compose.yml`:
  - `caddy` (`caddy:2.9-alpine`, ports `80:80` & `443:443`, persistent `caddy_data`/`caddy_config` volumes).
  - `duckdns` (`lscr.io/linuxserver/duckdns:latest`, keeps DuckDNS IP updated).
  - `n8n` (pinned `n8nio/n8n:1.88.0` or latest verified stable at implementation time, `N8N_DEFAULT_BINARY_DATA_MODE=filesystem`, `WEBHOOK_URL=https://${DUCKDNS_SUBDOMAIN}.duckdns.org/`, `GENERIC_TIMEZONE=Asia/Karachi`, `TZ=UTC`, `N8N_WEBHOOK_SECRET`, `TOKEN_ENCRYPTION_KEY`, persistent `n8n_data` volume, `mem_limit: 1024m`).
  - `leadway-media-proxy` (`build: ./media-proxy`, `MEDIA_PROXY_SECRET`, `mem_limit: 128m`).
- `vps/Caddyfile`: Routes `{$DUCKDNS_SUBDOMAIN}.duckdns.org` → `/media/*` to `leadway-media-proxy:4000`, everything else to `n8n:5678`.
- `vps/setup-vps.sh`: Idempotently creates a 2 GB `/swapfile` if absent, sets `vm.swappiness=10`, validates `.env`, and runs `docker compose up -d --build`.
- `n8n/workflows/wf00-health-check.json`: Importable n8n workflow (`n8n-nodes-base.webhook` path `leadway-health` → `n8n-nodes-base.code` verifying `x-leadway-timestamp` + `x-leadway-signature` HMAC-SHA256 against `$env.N8N_WEBHOOK_SECRET` → `n8n-nodes-base.respondToWebhook`).
- `docs/setup/phase-1-setup.md`: Step-by-step guide covering Supabase project creation & migration push + `supabase db advisors` check, creating the single owner user & disabling public signups, setting Vercel env vars & deploying, registering a free DuckDNS subdomain, running `vps/setup-vps.sh` on the Amazon VPS, importing `wf00-health-check.json`, and verifying green badges on `/settings`.

- [ ] **Step 4: Run the complete Phase 1 verification suite**

Run: `npx vitest run; npm run typecheck; npm run build`
Expected: ALL test files pass (0 failures), zero TypeScript errors, and `next build` exits 0.

- [ ] **Step 5: Commit**

```bash
git add vps n8n docs/setup/phase-1-setup.md tests/media-proxy.test.ts
git commit -m "feat(phase-1): add Amazon VPS Docker/Caddy/DuckDNS stack, media proxy sidecar, and health workflow"
```
