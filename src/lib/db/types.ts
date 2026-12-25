export type Platform = 'youtube' | 'facebook' | 'instagram' | 'x';
export type AccountPlatform = Platform | 'google_drive';
export type ConnectionStatus = 'connected' | 'expiring' | 'expired' | 'revoked' | 'error';
export type MediaType = 'text' | 'image' | 'video' | 'carousel' | 'reel';
export type MediaSource = 'uploaded' | 'picker';
export type PublishingStatus =
  | 'draft'
  | 'scheduled'
  | 'processing'
  | 'published'
  | 'failed'
  | 'cancelled';
export type ConversationType = 'dm' | 'comment';
export type MessageDirection = 'inbound' | 'outbound';
export type WebhookProcessingStatus = 'received' | 'processing' | 'processed' | 'ignored' | 'failed';

export interface SocialAccountRow {
  id: string;
  user_id: string;
  platform: AccountPlatform;
  account_name: string;
  platform_account_id: string;
  username: string | null;
  token_expiry: string | null;
  permissions: unknown[];
  capabilities: Record<string, unknown>;
  connection_status: ConnectionStatus;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface MediaFileRow {
  id: string;
  user_id: string;
  file_name: string;
  mime_type: string;
  file_size: number;
  google_drive_file_id: string;
  drive_folder_id: string | null;
  source: MediaSource;
  thumbnail_url: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface ScheduledPostRow {
  id: string;
  user_id: string;
  content_name: string;
  media_type: MediaType;
  default_media_file_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface PostPlatformRow {
  id: string;
  user_id: string;
  post_id: string;
  social_account_id: string;
  platform: Platform;
  media_file_id: string | null;
  caption: string | null;
  title: string | null;
  description: string | null;
  platform_options: Record<string, unknown>;
  scheduled_at: string | null;
  publishing_status: PublishingStatus;
  idempotency_key: string;
  attempt_count: number;
  max_attempts: number;
  next_retry_at: string | null;
  locked_at: string | null;
  locked_by: string | null;
  published_post_id: string | null;
  published_url: string | null;
  error_message: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ConversationRow {
  id: string;
  user_id: string;
  platform: Platform;
  social_account_id: string;
  platform_conversation_id: string;
  sender_id: string | null;
  sender_name: string | null;
  conversation_type: ConversationType;
  associated_post_id: string | null;
  associated_post_url: string | null;
  last_message_at: string | null;
  read_status: boolean;
  is_answered: boolean;
  can_reply: boolean;
  limitation_note: string | null;
  created_at: string;
  updated_at: string;
}

export interface MessageRow {
  id: string;
  user_id: string;
  conversation_id: string;
  platform_message_id: string;
  sender_id: string | null;
  sender_name: string | null;
  message_text: string | null;
  attachment_metadata: Record<string, unknown>;
  direction: MessageDirection;
  message_timestamp: string;
  created_at: string;
}

export interface AnalyticsSnapshotRow {
  id: string;
  user_id: string;
  social_account_id: string;
  post_platform_id: string | null;
  metric_name: string;
  metric_value: number | null;
  collected_at: string;
  date_range: string;
}

export interface PublishingLogRow {
  id: string;
  user_id: string;
  post_platform_id: string | null;
  workflow_name: string | null;
  action: string;
  status: string;
  response: Record<string, unknown> | null;
  error_message: string | null;
  created_at: string;
}

export interface WebhookEventRow {
  id: string;
  platform: Platform;
  event_type: string;
  external_event_id: string;
  payload_summary: Record<string, unknown>;
  processing_status: WebhookProcessingStatus;
  error_message: string | null;
  received_at: string;
  processed_at: string | null;
}

export interface NotificationPreferences {
  in_app: boolean;
  email: string;
  telegram_webhook_url: string;
}

export interface AutomationSettings {
  analytics_interval_hours: number;
  max_publish_attempts: number;
}

export interface UserSettingsRow {
  user_id: string;
  default_timezone: string;
  notification_preferences: NotificationPreferences;
  google_drive_root_folder_id: string | null;
  automation_settings: AutomationSettings;
  created_at: string;
  updated_at: string;
}
