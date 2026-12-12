import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { PIN_COOKIE, pinToken } from '@/lib/pinAuth';

const PUBLIC_PATHS = ['/unlock', '/api/auth', '/manifest.webmanifest', '/icon.svg', '/favicon.ico'];
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Hosts this app answers to. IP literals, localhost and *.local cover local/LAN use.
 * Anything else (e.g. a Tailscale `*.ts.net` name) must be listed in ALLOWED_HOSTS.
 * Rejecting unknown host names blocks DNS-rebinding, where a hostile site points its own
 * domain at 127.0.0.1 and could then read /api/backup as "same origin".
 */
function hostAllowed(hostHeader: string | null): boolean {
  if (!hostHeader) return false;
  const host = hostHeader
    .toLowerCase()
    .replace(/:\d+$/, '')
    .replace(/^\[(.*)\]$/, '$1');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true; // IPv4
  if (host.includes(':')) return true; // IPv6 literal
  return extraHosts().includes(host);
}

function extraHosts(): string[] {
  return (process.env.ALLOWED_HOSTS ?? '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Block cross-site writes (CSRF). Route handlers parse JSON regardless of Content-Type, so a
 * page on any website could otherwise POST to this app — even without LAN_PIN, even on localhost.
 * Browsers always send Origin on non-GET fetches/forms; non-browser clients (curl, tests) don't
 * carry the user's session and are allowed.
 */
function crossSiteWrite(request: NextRequest): boolean {
  if (SAFE_METHODS.has(request.method)) return false;
  const origin = request.headers.get('origin');
  if (origin) {
    if (origin === 'null') return true;
    try {
      const o = new URL(origin);
      if (o.host === request.headers.get('host')) return false;
      // A reverse proxy (e.g. `tailscale serve`) may rewrite Host to localhost:3000.
      if (o.host === request.headers.get('x-forwarded-host')) return false;
      if (extraHosts().includes(o.hostname.toLowerCase())) return false;
      return true;
    } catch {
      return true;
    }
  }
  const site = request.headers.get('sec-fetch-site');
  return site === 'cross-site' || site === 'same-site';
}

export async function proxy(request: NextRequest) {
  if (!hostAllowed(request.headers.get('host'))) {
    return new NextResponse('Unknown host. Add it to ALLOWED_HOSTS if this is intentional.', { status: 421 });
  }
  if (crossSiteWrite(request)) {
    return NextResponse.json({ error: '拒绝来自其他网站的请求' }, { status: 403 });
  }

  const pin = process.env.LAN_PIN?.trim();
  if (!pin) return NextResponse.next();

  const { pathname } = request.nextUrl;
  if (
    pathname.startsWith('/_next/') ||
    PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))
  ) {
    return NextResponse.next();
  }

  const cookie = request.cookies.get(PIN_COOKIE)?.value;
  const expected = await pinToken(pin);
  if (cookie === expected) return NextResponse.next();

  if (pathname.startsWith('/api/')) {
    return NextResponse.json({ error: '需要输入访问口令' }, { status: 401 });
  }
  const url = request.nextUrl.clone();
  url.pathname = '/unlock';
  url.search = '';
  url.searchParams.set('next', `${pathname}${request.nextUrl.search}`);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image).*)'],
};
