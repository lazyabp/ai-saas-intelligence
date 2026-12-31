import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { signToken, verifyToken } from '@/lib/auth/session';
import {
  DEFAULT_LOCALE,
  LOCALE_HEADER,
  PATHNAME_HEADER,
  localizedPath,
  type Locale
} from '@/lib/i18n';
import { getLocaleConfigs } from '@/lib/i18n-registry';

const protectedRoutes = ['/dashboard', '/admin'];

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const segments = pathname.split('/');
  const first = segments[1];

  // 语言清单来自 locales 表（带缓存，不可用时回退内置 en/zh）
  const configs = await getLocaleConfigs();
  const enabled = configs.filter((item) => item.enabled);
  const defaultLocale =
    enabled.find((item) => item.isDefault)?.code ?? DEFAULT_LOCALE;
  const isPrefixedLocale =
    typeof first === 'string' &&
    first !== defaultLocale &&
    enabled.some((item) => item.code === first);

  const locale: Locale = isPrefixedLocale ? first : defaultLocale;
  const internalPathname = isPrefixedLocale
    ? '/' + segments.slice(2).join('/')
    : pathname;
  const normalizedInternalPath = internalPathname || '/';

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(LOCALE_HEADER, locale);
  requestHeaders.set(PATHNAME_HEADER, pathname);

  const sessionCookie = request.cookies.get('session');
  const isProtectedRoute = protectedRoutes.some((route) =>
    normalizedInternalPath.startsWith(route)
  );

  if (isProtectedRoute && !sessionCookie) {
    return NextResponse.redirect(
      new URL(localizedPath('/sign-in', locale, defaultLocale), request.url)
    );
  }

  // 非默认语言带前缀访问：内部重写到实际路由，并透传语言信息给服务端组件
  const rewriteUrl = request.nextUrl.clone();
  rewriteUrl.pathname = normalizedInternalPath;
  let res = isPrefixedLocale
    ? NextResponse.rewrite(rewriteUrl, {
        request: { headers: requestHeaders }
      })
    : NextResponse.next({ request: { headers: requestHeaders } });

  if (sessionCookie && request.method === 'GET') {
    try {
      const parsed = await verifyToken(sessionCookie.value);
      const expiresInOneDay = new Date(Date.now() + 24 * 60 * 60 * 1000);

      res.cookies.set({
        name: 'session',
        value: await signToken({
          ...parsed,
          expires: expiresInOneDay.toISOString()
        }),
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        expires: expiresInOneDay
      });
    } catch (error) {
      console.error('Error updating session:', error);
      res.cookies.delete('session');
      if (isProtectedRoute) {
        return NextResponse.redirect(
          new URL(localizedPath('/sign-in', locale, defaultLocale), request.url)
        );
      }
    }
  }

  return res;
}

export const config = {
  matcher: ['/((?!api|_next/static|_next/image|favicon.ico).*)'],
  runtime: 'nodejs'
};
