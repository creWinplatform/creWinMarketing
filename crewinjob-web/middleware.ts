import { NextRequest, NextResponse }                              from 'next/server';
import { verifySessionIdentity, createPlatformSessionToken, createSessionToken, COOKIE_NAME, SESSION_HOURS, SIGNED_IN_MARK } from '@/lib/auth';
import { loginLocation } from '@/lib/platform/login-location';

// /api/track/* : e-posta alıcılarının tarayıcısı/mail istemcisi (açılma piksel'i + tıklama
// yönlendirmesi) ve AWS SNS webhook'u (bounce bildirimi) tarafından oturumsuz çağrılır —
// bunlar auth cookie'si taşıyamaz, /api/track/bounce ayrıca kendi SNS imza doğrulamasını yapar.
// /guide ve /legal/*: herkese açık kullanım rehberi ve satış sözleşmesi (ödeme öncesi okunabilmeli).
const PUBLIC_PATHS = ['/login', '/unsubscribe', '/guide', '/legal', '/api/health', '/api/auth/login', '/api/auth/logout', '/api/track/open', '/api/track/click', '/api/track/bounce', '/api/unsubscribe', '/api/campaigns/run-due', '/api/schedule/publish', '/api/platform/google/callback', '/api/platform/social/callback', '/api/platform/meta/callback'];

function isStaticAsset(pathname: string): boolean {
  if(pathname.startsWith('/api/')) return false;
  return (
    pathname.startsWith('/_next/') ||
    pathname.startsWith('/images/') ||
    pathname === '/favicon.ico' ||
    pathname === '/web.config' ||
    /\.(png|jpg|jpeg|gif|svg|ico|webp|css|js|woff|woff2|ttf)$/.test(pathname)
  );
}

// ?lang=en|tr reaches the root layout as a request header, so the server prints <html lang> in that language
// (the layout cannot read search params). A header sent by the client is never trusted as is.
const LANG_HEADER = 'x-ryzevo-lang';
function requestHeaders(req: NextRequest): Headers {
  const headers = new Headers(req.headers);
  headers.delete(LANG_HEADER);
  const lang = req.nextUrl.searchParams.get('lang');
  if (lang === 'tr' || lang === 'en') headers.set(LANG_HEADER, lang);
  return headers;
}
const pass = (req: NextRequest) => NextResponse.next({ request: { headers: requestHeaders(req) } });

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  if (isStaticAsset(pathname)) return NextResponse.next();
  // Only this exact server-to-server route is cookie-free; it verifies its own HMAC.
  if (/^\/api\/platform\/product-events\/[a-f0-9]{32}$/.test(pathname)) return NextResponse.next();
  if (/^\/api\/platform\/mobile-hooks\/[a-f0-9]{32}$/.test(pathname)) return NextResponse.next();
  if (/^\/api\/platform\/email-feedback\/[a-f0-9]{32}$/.test(pathname)) return NextResponse.next();
  // Managed sales service: provider events and received replies (each request proves itself: SNS signature or HMAC).
  if (pathname === '/api/mail/managed/ses' || pathname === '/api/mail/inbound') return NextResponse.next();
  // Meta's WhatsApp webhook; the route verifies the app-secret signature (X-Hub-Signature-256) itself.
  if (/^\/api\/platform\/whatsapp\/hooks\/[a-f0-9]{32}$/.test(pathname)) return NextResponse.next();
  // Meta's Page/Instagram inbox webhook; the route verifies the app-secret signature (X-Hub-Signature-256) itself.
  if (pathname === '/api/platform/meta/hooks') return NextResponse.next();
  // The Crewin panel's own WhatsApp webhook (STOP replies); the route verifies the app-secret signature itself.
  if (pathname === '/api/messaging/whatsapp/hook') return NextResponse.next();
  // Exact provider-only image route verifies its short-lived per-job HMAC itself.
  if (/^\/api\/platform\/publication-media\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(pathname)) return NextResponse.next();
  // Design studio videos: only the signed read (GET/HEAD) is public; the route checks the HMAC itself. Uploads keep the session.
  if (/^\/api\/platform\/media\/videos\/vid_[a-f0-9]{32}$/.test(pathname) && (req.method === 'GET' || req.method === 'HEAD') && req.nextUrl.searchParams.has('signature')) return NextResponse.next();
  if (pathname === '/api/platform/x/callback') return NextResponse.next();
  // Exact PayTR notification route validates its provider HMAC and bound test order.
  if (pathname === '/api/platform/billing/paytr/notify') return NextResponse.next();
  // The web app manifest is fetched without cookies; it holds only the name, colours and icon paths.
  if(pathname==='/manifest.webmanifest')return pass(req);
  if(['/recover','/register','/account/verify','/api/auth/identity'].includes(pathname))return pass(req);
  // Search engine files (app/robots.ts, app/sitemap.ts): public, without a session.
  if(pathname==='/robots.txt'||pathname==='/sitemap.xml')return pass(req);
  // Shared monthly report: the page reads its token from the URL fragment and the API checks it (hash, expiry, revocation).
  if(pathname==='/report'||pathname==='/api/report')return pass(req);
  // Shared mini analysis of a prospect's site: the same fragment-token pattern as the report.
  if(pathname==='/analiz'||pathname==='/api/analysis')return pass(req);
  // Visitor companies: the consented beacon from a customer's own site and its script (no session; the key decides).
  if(pathname==='/api/visit'||pathname==='/rz-visit.js')return pass(req);
  // The team's booking page and shared proposals: fragment keys and tokens, checked by their APIs.
  if(pathname==='/randevu'||pathname==='/api/booking'||pathname==='/teklif'||pathname==='/api/proposal')return pass(req);
  if (['/welcome','/join','/api/auth/enroll','/api/platform/worker'].includes(pathname) || PUBLIC_PATHS.some(p => pathname === p || pathname.startsWith(p + '/'))) {
    return pass(req);
  }

  const token = req.cookies.get(COOKIE_NAME)?.value;
  const identity = token ? await verifySessionIdentity(token) : null;
  const username = identity?.subject;

  if (!username) {
    // The bare address is the public landing for visitors; signed-in members get their workspace at the same URL.
    // Deep links into the workspace (/?tab=…) still go to sign-in.
    if (pathname === '/' && [...req.nextUrl.searchParams.keys()].every(key => key === 'lang')) {
      const landing = req.nextUrl.clone();
      landing.pathname = '/welcome';
      // Behind IIS/ARR the URL carries the forwarded https scheme, so Next treats the rewrite as external and
      // proxies it over TLS to its own plain-HTTP port (EPROTO, 500). Point it at the panel's own HTTP address.
      if (req.headers.get('x-forwarded-proto')) {
        return NextResponse.rewrite(new URL(`/welcome${landing.search}`, `http://127.0.0.1:${process.env.PORT || '3033'}`), { request: { headers: requestHeaders(req) } });
      }
      return NextResponse.rewrite(landing, { request: { headers: requestHeaders(req) } });
    }
    if (pathname.startsWith('/api/')) {
      return NextResponse.json({ error: 'Yetkisiz — lütfen giriş yapın' }, { status: 401 });
    }
    const loginUrl = loginLocation(req.url, req.headers.get('host'), process.env.PLATFORM_AUTH_ORIGIN);
    // Keep the query (?tab=…) so sign-in returns to the exact screen; the login page accepts only same-origin paths.
    loginUrl.searchParams.set('from', pathname + req.nextUrl.search);
    // Signed in on this browser before (or an ended session cookie): say that the session ended.
    if (token || req.cookies.get(SIGNED_IN_MARK)?.value) loginUrl.searchParams.set('expired', '1');
    return NextResponse.redirect(loginUrl);
  }

  // Platform accounts must never fall through to the unscoped legacy Crewin APIs.
  if (identity?.mode === 'platform' && pathname.startsWith('/api/')
    && pathname !== '/api/workspace' && !pathname.startsWith('/api/platform/')
    && !['/api/campaigns', '/api/data/content-history', '/api/marketing/connections', '/api/marketing/automation'].includes(pathname)
    && !/^\/api\/campaigns\/cmp_[a-zA-Z0-9_]+$/.test(pathname)) {
    return NextResponse.json({ error: 'Bu araç için proje bağlantısı henüz yapılandırılmadı.' }, { status: 403 });
  }

  // Oturum geçerli — sliding window yenile
  const res   = pass(req);
  const fresh = identity?.mode === 'platform' ? await createPlatformSessionToken(identity) : await createSessionToken(username);
  res.cookies.set(COOKIE_NAME, fresh, {
    httpOnly: true,
    // 'lax': OAuth sağlayıcısından dönüşteki (cross-site top-level GET) callback isteğinde cookie gelir;
    // POST/fetch istekleri cross-site'ta yine cookie taşımaz (CSRF koruması korunur).
    sameSite: 'lax',
    path:     '/',
    maxAge:   SESSION_HOURS * 60 * 60,
    secure:   req.nextUrl.protocol === 'https:',
  });
  return res;
}

export const config = {
  // Already-public auth handlers own CSRF/body deadlines. Middleware buffering
  // would otherwise wait for the entire body before those deadlines can start.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|api/auth/(?:login|enroll|identity)/?$).*)'],
};
