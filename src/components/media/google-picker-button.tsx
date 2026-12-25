'use client';

import { useState } from 'react';
import { FolderInput } from 'lucide-react';

export interface GooglePickerConfig {
  clientId: string;
  apiKey: string;
  appId: string;
}

declare global {
  interface Window {
    gapi?: {
      load: (name: string, cb: () => void) => void;
    };
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (resp: { access_token?: string; error?: string }) => void;
            error_callback?: (err: { type?: string; message?: string }) => void;
          }) => { requestAccessToken: (opts?: { prompt?: string }) => void };
        };
      };
      picker?: {
        View: new (viewId: string) => unknown;
        ViewId: { DOCS: string };
        Feature: { MULTISELECT_ENABLED: string };
        Action: { PICKED: string };
        Response: { ACTION: string; DOCUMENTS: string };
        Document: { ID: string };
        PickerBuilder: new () => {
          enableFeature: (f: string) => unknown;
          addView: (v: unknown) => unknown;
          setAppId: (id: string) => unknown;
          setDeveloperKey: (key: string) => unknown;
          setOAuthToken: (tok: string) => unknown;
          setCallback: (cb: (data: Record<string, unknown>) => void) => unknown;
          build: () => { setVisible: (visible: boolean) => void };
        };
      };
    };
  }
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) {
      resolve();
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(script);
  });
}

export function GooglePickerButton({
  config,
  onImported,
  onError,
}: {
  config: GooglePickerConfig;
  onImported: () => void;
  onError: (msg: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const configured = Boolean(config.clientId && config.apiKey && config.appId);

  async function handleOpenPicker() {
    if (!configured) {
      onError(
        'Google Picker is not configured yet. Set NEXT_PUBLIC_GOOGLE_CLIENT_ID, NEXT_PUBLIC_GOOGLE_PICKER_API_KEY, and NEXT_PUBLIC_GOOGLE_APP_ID.',
      );
      return;
    }

    setBusy(true);
    try {
      await Promise.all([
        loadScript('https://apis.google.com/js/api.js'),
        loadScript('https://accounts.google.com/gsi/client'),
      ]);

      await new Promise<void>((resolve, reject) => {
        if (!window.gapi) return reject(new Error('Google API loader unavailable'));
        window.gapi.load('picker', () => resolve());
      });

      const initTokenClient = window.google?.accounts?.oauth2?.initTokenClient;
      const pickerNs = window.google?.picker;
      if (!initTokenClient || !pickerNs) {
        throw new Error('Google Picker SDK failed to initialize');
      }

      const tokenClient = initTokenClient({
        client_id: config.clientId,
        scope: 'https://www.googleapis.com/auth/drive.file',
        error_callback: (err) => {
          setBusy(false);
          onError(err.message || err.type || 'Google Picker popup was closed or blocked');
        },
        callback: (resp) => {
          if (resp.error || !resp.access_token) {
            setBusy(false);
            onError(resp.error || 'Google Picker authorization cancelled');
            return;
          }

          const view = new pickerNs.View(pickerNs.ViewId.DOCS);
          const builder = new pickerNs.PickerBuilder();
          builder.enableFeature(pickerNs.Feature.MULTISELECT_ENABLED);
          builder.addView(view);
          builder.setAppId(config.appId);
          builder.setDeveloperKey(config.apiKey);
          builder.setOAuthToken(resp.access_token);
          builder.setCallback(async (data) => {
            if (data[pickerNs.Response.ACTION] !== pickerNs.Action.PICKED) {
              setBusy(false);
              return;
            }
            const docs = (data[pickerNs.Response.DOCUMENTS] as Array<Record<string, string>>) ?? [];
            const fileIds = docs.map((d) => d[pickerNs.Document.ID]).filter(Boolean);
            try {
              const res = await fetch('/api/media/import', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ fileIds }),
              });
              const body = (await res.json()) as { error?: string };
              if (!res.ok) {
                onError(body.error ?? 'Failed to import selected Drive files');
              } else {
                onImported();
              }
            } catch (err) {
              onError(err instanceof Error ? err.message : 'Import failed');
            } finally {
              setBusy(false);
            }
          });
          builder.build().setVisible(true);
        },
      });

      tokenClient.requestAccessToken({ prompt: '' });
    } catch (err) {
      setBusy(false);
      onError(err instanceof Error ? err.message : 'Unable to open Google Picker');
    }
  }

  return (
    <button
      type="button"
      onClick={handleOpenPicker}
      disabled={busy}
      title={configured ? 'Import existing files from Google Drive' : 'Configure Picker env vars first'}
      className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
    >
      <FolderInput className="h-3.5 w-3.5" />
      {busy ? 'Opening Picker...' : 'Import from Drive'}
    </button>
  );
}
