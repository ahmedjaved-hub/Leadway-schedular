import Link from 'next/link';
import { isValidDeletionCode } from '@/lib/meta/data-deletion';

export default async function PrivacyPage({
  searchParams,
}: {
  searchParams: Promise<{ deletion?: string }>;
}) {
  const params = await searchParams;
  const deletionCode = isValidDeletionCode(params.deletion) ? params.deletion : null;

  return (
    <main className="mx-auto max-w-3xl px-6 py-12 text-slate-800">
      <div className="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <h1 className="text-2xl font-bold text-slate-900">Leadway Privacy Policy</h1>
        <p className="mt-2 text-sm text-slate-500">Last updated: December 26, 2026</p>

        {deletionCode && (
          <div className="mt-6 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900">
            <strong>Data deletion request reference:</strong>{' '}
            <code className="font-mono">{deletionCode}</code>. If you submitted a verified Meta
            data-deletion callback for this private Leadway instance, any connected Meta tokens and
            cached metadata associated with your account are queued for removal.
          </div>
        )}

        <section className="mt-6 space-y-4 text-sm leading-6">
          <h2 className="text-base font-semibold text-slate-900">1. Purpose &amp; Ownership</h2>
          <p>
            Leadway is a private, single-owner, self-hosted social media management platform used
            exclusively by its owner to publish, schedule, and review analytics and supported
            comments/messages for their own Google Drive, YouTube, Facebook Pages, and Instagram
            accounts. Leadway does not offer public user accounts or sell, rent, or share data with
            third parties.
          </p>

          <h2 className="text-base font-semibold text-slate-900">2. Data Accessed via Official APIs</h2>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              <strong>Google Drive (`drive.file`):</strong> Accesses only folders and files created
              by Leadway or explicitly imported by the owner via Google Picker.
            </li>
            <li>
              <strong>YouTube Data &amp; Analytics APIs:</strong> Channel metadata, video uploads,
              video comments/replies, and channel/video performance metrics.
            </li>
            <li>
              <strong>Meta Graph API (Facebook Pages &amp; Instagram):</strong> Managed Page and
              linked Instagram Business/Creator account info, scheduled post publishing, supported
              comments/messages, and account/post insights.
            </li>
          </ul>

          <h2 className="text-base font-semibold text-slate-900">3. Security &amp; Retention</h2>
          <p>
            OAuth access and refresh tokens are encrypted with AES-256-GCM using keys stored outside
            the database and isolated in a non-public schema inaccessible to browser clients. Minimal
            sender metadata is retained only as required to display conversation history.
          </p>

          <h2 className="text-base font-semibold text-slate-900">4. Disconnecting &amp; Data Deletion</h2>
          <p>
            Accounts may be disconnected at any time from the Connected Accounts dashboard or via
            Google/Meta app permissions settings, which removes stored OAuth tokens and revokes
            future access. Automated Meta data-deletion callbacks are handled at{' '}
            <code className="font-mono">/api/meta/data-deletion</code>.
          </p>
        </section>

        <div className="mt-8 border-t border-slate-100 pt-4 text-sm">
          <Link href="/login" className="font-medium text-slate-900 underline">
            Return to Leadway
          </Link>
        </div>
      </div>
    </main>
  );
}
