import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { signToken, verifyToken } from '@/lib/auth/session';
import {
  DEFAULT_LOCALE,
  LOCALE_HEADER,
  PATHNAME_HEADER,
  isLocale,
  localizedPath,
  type Locale
} from '@/lib/i18n';

const protectedRoutes = ['/dashboard', '/admin'];

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const segments = pathname.split('/');
  const first = segments[1];
  const locale: Locale =
    isLocale(first) && first !== DEFAULT_LOCALE ? first : DEFAULT_LOCALE;
  const internalPathname =
    locale !== DEFAULT_LOCALE ? '/' + segments.slice(2).join('/') : pathname;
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
      new URL(localizedPath('/sign-in', locale), request.url)
    );
  }

  // 非默认语言带前缀访问：内部重写到实际路由，并透传语言信息给服务端组件
  const rewriteUrl = request.nextUrl.clone();
  rewriteUrl.pathname = normalizedInternalPath;
  let res =
    locale !== DEFAULT_LOCALE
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
          new URL(localizedPath('/sign-in', locale), request.url)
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
