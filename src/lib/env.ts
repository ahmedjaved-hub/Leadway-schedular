import { z } from 'zod';

const urlNoTrailingSlash = z
  .string()
  .url()
  .transform((val) => val.replace(/\/+$/, ''));

const publicEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: urlNoTrailingSlash,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1, 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY is required'),
  NEXT_PUBLIC_APP_URL: urlNoTrailingSlash,
});

const serverEnvSchema = publicEnvSchema.extend({
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1, 'SUPABASE_SERVICE_ROLE_KEY is required'),
  OWNER_EMAIL: z
    .string()
    .email('OWNER_EMAIL must be a valid email address')
    .transform((val) => val.trim().toLowerCase()),
  TOKEN_ENCRYPTION_KEY: z
    .string()
    .regex(
      /^[0-9a-fA-F]{64}$/,
      'TOKEN_ENCRYPTION_KEY must be exactly 64 hex characters (32 bytes)',
    ),
  N8N_WEBHOOK_BASE_URL: urlNoTrailingSlash,
  N8N_WEBHOOK_SECRET: z
    .string()
    .min(24, 'N8N_WEBHOOK_SECRET must be at least 24 characters'),
  MEDIA_PROXY_BASE_URL: urlNoTrailingSlash,
  MEDIA_PROXY_SECRET: z
    .string()
    .min(24, 'MEDIA_PROXY_SECRET must be at least 24 characters'),
  META_APP_ID: z.string().optional().default(''),
  META_APP_SECRET: z.string().optional().default(''),
  META_LOGIN_CONFIG_ID: z.string().optional().default(''),
  META_WEBHOOK_VERIFY_TOKEN: z.string().optional().default(''),
  META_GRAPH_API_VERSION: z
    .string()
    .optional()
    .transform((val) => {
      const trimmed = (val ?? '').trim();
      return trimmed || 'v25.0';
    })
    .pipe(
      z
        .string()
        .regex(/^v\d+\.\d+$/, 'META_GRAPH_API_VERSION must match vX.Y (e.g. v25.0)'),
    ),
  GOOGLE_CLIENT_ID: z.string().optional().default(''),
  GOOGLE_CLIENT_SECRET: z.string().optional().default(''),
});

export type PublicEnv = z.infer<typeof publicEnvSchema>;
export type ServerEnv = z.infer<typeof serverEnvSchema>;

export function parsePublicEnv(raw: Record<string, string | undefined>): PublicEnv {
  return publicEnvSchema.parse({
    NEXT_PUBLIC_SUPABASE_URL: raw.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: raw.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    NEXT_PUBLIC_APP_URL: raw.NEXT_PUBLIC_APP_URL,
  });
}

export function parseServerEnv(raw: Record<string, string | undefined>): ServerEnv {
  return serverEnvSchema.parse(raw);
}

export function getPublicEnv(): PublicEnv {
  return parsePublicEnv({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
  });
}

export function getServerEnv(): ServerEnv {
  return parseServerEnv(process.env);
}

export function getGoogleOAuthEnv(): { clientId: string; clientSecret: string } {
  const env = getServerEnv();
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured');
  }
  return { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET };
}

export function getMetaOAuthEnv(): {
  appId: string;
  appSecret: string;
  loginConfigId: string;
  graphVersion: string;
} {
  const env = getServerEnv();
  if (!env.META_APP_ID || !env.META_APP_SECRET) {
    throw new Error('META_APP_ID and META_APP_SECRET must be configured');
  }
  return {
    appId: env.META_APP_ID,
    appSecret: env.META_APP_SECRET,
    loginConfigId: env.META_LOGIN_CONFIG_ID,
    graphVersion: env.META_GRAPH_API_VERSION,
  };
}

export function getGooglePickerPublicEnv(): {
  clientId: string;
  apiKey: string;
  appId: string;
} {
  return {
    clientId: process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ?? '',
    apiKey: process.env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY ?? '',
    appId: process.env.NEXT_PUBLIC_GOOGLE_APP_ID ?? '',
  };
}
