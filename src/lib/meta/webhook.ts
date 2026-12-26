import { createHash, timingSafeEqual } from 'node:crypto';

export type MetaWebhookPlatform = 'facebook' | 'instagram';

export interface MetaWebhookChallengeParams {
  mode: string | null | undefined;
  verifyToken: string | null | undefined;
  challenge: string | null | undefined;
  expectedVerifyToken: string | null | undefined;
}

export type MetaWebhookChallengeResult =
  | { ok: true; challenge: string }
  | { ok: false; status: 403 | 503; error: string };

export interface NormalizedMetaWebhookEvent {
  platform: MetaWebhookPlatform;
  eventType: string;
  externalEventId: string;
  payloadSummary: Record<string, unknown>;
  rawEvent: Record<string, unknown>;
}

const MAX_TEXT_PREVIEW_LEN = 160;

export function verifyMetaWebhookChallenge(
  params: MetaWebhookChallengeParams,
): MetaWebhookChallengeResult {
  const expected = params.expectedVerifyToken;
  if (!expected || !expected.trim()) {
    return { ok: false, status: 503, error: 'Meta webhook verify token is not configured' };
  }

  if (
    params.mode !== 'subscribe' ||
    !params.verifyToken ||
    !params.challenge ||
    !params.challenge.trim()
  ) {
    return { ok: false, status: 403, error: 'Invalid Meta webhook verification challenge' };
  }

  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(params.verifyToken, 'utf8');
  if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
    return { ok: false, status: 403, error: 'Invalid Meta webhook verify token' };
  }

  return { ok: true, challenge: params.challenge };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNonEmptyId(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
}

function asOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function sha256Short(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex').slice(0, 24);
}

function resolvePlatform(objectType: unknown): MetaWebhookPlatform | null {
  if (objectType === 'page') return 'facebook';
  if (objectType === 'instagram') return 'instagram';
  return null;
}

export function extractMetaWebhookEvents(payload: unknown): NormalizedMetaWebhookEvent[] {
  if (!isRecord(payload)) return [];

  const platform = resolvePlatform(payload.object);
  if (!platform || !Array.isArray(payload.entry)) return [];

  const events: NormalizedMetaWebhookEvent[] = [];

  for (const rawEntry of payload.entry) {
    if (!isRecord(rawEntry)) continue;
    const entryId = asNonEmptyId(rawEntry.id) ?? 'unknown';
    const entryTime = typeof rawEntry.time === 'number' ? rawEntry.time : null;

    if (Array.isArray(rawEntry.changes)) {
      for (const rawChange of rawEntry.changes) {
        if (!isRecord(rawChange)) continue;
        const field = asNonEmptyId(rawChange.field) ?? 'unknown';
        const value = isRecord(rawChange.value) ? rawChange.value : {};

        const valueCommentId = asNonEmptyId(value.comment_id);
        const valueId = asNonEmptyId(value.id);
        const item = asOptionalString(value.item);
        const verb = asOptionalString(value.verb);
        const baseId = valueCommentId ?? valueId;
        const changeHash = sha256Short(JSON.stringify(rawChange));
        const isMutationOrNonComment = Boolean(
          (verb && verb !== 'add') || (item && item !== 'comment'),
        );

        let externalEventId: string;
        if (!baseId) {
          externalEventId = `${entryId}:${field}:${changeHash}`;
        } else if (isMutationOrNonComment) {
          externalEventId = `${baseId}:${item || field}:${verb || 'event'}:${changeHash}`;
        } else {
          externalEventId = baseId;
        }

        const rawText = asOptionalString(value.message) ?? asOptionalString(value.text);
        const textPreview = rawText ? rawText.slice(0, MAX_TEXT_PREVIEW_LEN) : null;
        const mediaId =
          asNonEmptyId(value.media_id) ??
          (isRecord(value.media) ? asNonEmptyId(value.media.id) : null);

        events.push({
          platform,
          eventType: `change:${field}`,
          externalEventId,
          payloadSummary: {
            entry_id: entryId,
            field,
            item,
            verb,
            comment_id: valueCommentId ?? (field === 'comments' ? valueId : null),
            post_id: asNonEmptyId(value.post_id),
            media_id: mediaId,
            text_preview: textPreview,
          },
          rawEvent: {
            entryId,
            time: entryTime,
            kind: 'change',
            field,
            value,
          },
        });
      }
    }

    if (Array.isArray(rawEntry.messaging)) {
      for (const rawMsg of rawEntry.messaging) {
        if (!isRecord(rawMsg)) continue;
        const message = isRecord(rawMsg.message) ? rawMsg.message : null;
        const mid = message ? asNonEmptyId(message.mid) : null;
        const externalEventId = mid ?? `${entryId}:msg:${sha256Short(JSON.stringify(rawMsg))}`;
        const hasText = Boolean(message && asOptionalString(message.text));
        const timestamp = typeof rawMsg.timestamp === 'number' ? rawMsg.timestamp : null;

        events.push({
          platform,
          eventType: 'messaging',
          externalEventId,
          payloadSummary: {
            entry_id: entryId,
            mid,
            has_text: hasText,
            timestamp,
          },
          rawEvent: {
            entryId,
            time: entryTime,
            kind: 'messaging',
            messaging: rawMsg,
          },
        });
      }
    }
  }

  return events;
}
