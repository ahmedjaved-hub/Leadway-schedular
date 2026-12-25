import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('WF10 Google Drive Manager workflow contract', () => {
  it('defines UUID webhookId, filesystem-safe getBinaryDataBuffer HMAC check, and mint_stream_url support', () => {
    const wf = JSON.parse(
      readFileSync(join(process.cwd(), 'n8n/workflows/wf10-google-drive-manager.json'), 'utf8'),
    ) as {
      nodes: Array<{ type: string; webhookId?: string; parameters?: { jsCode?: string; path?: string } }>;
    };

    const webhook = wf.nodes.find((n) => n.type === 'n8n-nodes-base.webhook');
    expect(webhook?.parameters?.path).toBe('leadway-drive');
    expect(webhook?.webhookId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    const codeNodes = wf.nodes
      .filter((n) => n.type === 'n8n-nodes-base.code')
      .map((n) => n.parameters?.jsCode ?? '')
      .join('\n');
    expect(codeNodes).toContain('getBinaryDataBuffer');
    expect(codeNodes).not.toContain('item.binary.data.data');
    expect(codeNodes).toContain('mint_stream_url');
    expect(codeNodes).toContain('MEDIA_PROXY_SECRET');
  });
});
