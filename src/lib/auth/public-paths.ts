const PUBLIC_EXACT_PATHS = new Set([
  '/login',
  '/privacy',
  '/api/health',
  '/api/meta/data-deletion',
  '/api/webhooks/meta',
]);

export function isPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT_PATHS.has(pathname)) return true;
  if (pathname.startsWith('/_next/') || pathname.startsWith('/favicon')) {
    return true;
  }
  return false;
}
