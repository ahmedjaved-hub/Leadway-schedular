import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Leadway — Social Media Management & Automation',
  description: 'Personal self-hosted social media management platform powered by n8n, Supabase, and Google Drive.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
