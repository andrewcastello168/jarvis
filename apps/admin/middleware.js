import { rewrite } from '@vercel/functions/middleware';

// Preserve /auth so the browser sends the API's Path=/auth refresh cookie.
export const config = { matcher: ['/auth/:path*', '/admin/:path*', '/health'] };

export default function middleware(request) {
  const url = new URL(request.url);
  const auth = /^\/auth\/(login|refresh|logout)$/.test(url.pathname);
  if (!auth && !url.pathname.startsWith('/admin/') && url.pathname !== '/health') {
    return new Response(null, { status: 404 });
  }
  const origin = request.headers.get('origin');
  if ((auth && request.method !== 'POST') || (origin && origin !== url.origin) || (auth && !origin)) {
    return new Response(null, { status: 403 });
  }

  const api = process.env.JARVIS_ADMIN_API_ORIGIN;
  if (!api || !URL.canParse(api) || !api.startsWith('https://') || new URL(api).origin !== api || api === url.origin) {
    return new Response('Check JARVIS_ADMIN_API_ORIGIN.', { status: 503 });
  }
  const headers = new Headers();
  for (const name of ['accept', 'authorization', 'content-type', 'origin']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (auth) {
    const refresh = request.headers.get('cookie')?.split(';').map(pair => pair.trim())
      .find(pair => pair.startsWith('jarvis_refresh='));
    if (refresh) headers.set('cookie', refresh);
  }
  return rewrite(api + url.pathname + url.search, { request: { headers } });
}
