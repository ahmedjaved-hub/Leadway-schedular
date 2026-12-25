import { z } from 'zod';

export function isValidIanaTimezone(tz: string): boolean {
  if (!tz || typeof tz !== 'string') return false;
  const trimmed = tz.trim();
  // Reject non-IANA offset-like strings (e.g. PKT+5)
  if (!/^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+)*$/.test(trimmed)) return false;
  if (/[+-]\d/.test(trimmed) && !trimmed.startsWith('Etc/')) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

const optionalEmail = z
  .string()
  .trim()
  .refine((val) => val === '' || z.string().email().safeParse(val).success, {
    message: 'Must be a valid email address or empty',
  });

const optionalHttpsUrl = z
  .string()
  .trim()
  .refine((val) => val === '' || /^https:\/\/.+/i.test(val), {
    message: 'Webhook URL must start with https:// or be empty',
  });

export const notificationPreferencesSchema = z.object({
  in_app: z.boolean(),
  email: optionalEmail,
  telegram_webhook_url: optionalHttpsUrl,
});

export const automationSettingsSchema = z.object({
  analytics_interval_hours: z.number().int().min(1).max(24),
  max_publish_attempts: z.number().int().min(1).max(10),
});

export const userSettingsPatchSchema = z.object({
  default_timezone: z
    .string()
    .trim()
    .refine(isValidIanaTimezone, { message: 'Must be a valid IANA timezone (e.g. Asia/Karachi)' })
    .optional(),
  notification_preferences: notificationPreferencesSchema.optional(),
  automation_settings: automationSettingsSchema.optional(),
});

export type UserSettingsPatch = z.infer<typeof userSettingsPatchSchema>;
