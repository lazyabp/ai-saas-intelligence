import './globals.css';
import type { Viewport } from 'next';
import localFont from 'next/font/local';
import { getPublicUser, getTeamForUser } from '@/lib/db/queries';
import { getAppSettings, DEFAULT_SETTINGS } from '@/lib/settings';
import { SWRConfig } from 'swr';
import type { AppSettings } from '@/lib/settings';
import { LocaleProvider } from '@/components/locale-provider';
import { ThemeProvider } from '@/components/theme-provider';
import { getServerLocale, getServerPathname } from '@/lib/i18n-server';

const themeInitScript = `(function(){try{var p=location.pathname;var admin=p==='/admin'||p.indexOf('/admin/')===0;var t=localStorage.getItem('theme');var d=!admin&&(t==='dark'||(t!=='light'&&window.matchMedia('(prefers-color-scheme: dark)').matches));document.documentElement.classList.toggle('dark',d);document.documentElement.style.colorScheme=d?'dark':'light';}catch(e){}})();`;

export const viewport: Viewport = {
  maximumScale: 1
};

const manrope = localFont({
  src: './fonts/manrope-latin-wght-normal.woff2',
  weight: '200 800',
  display: 'swap',
  variable: '--font-manrope'
});

// 模块级缓存：generateMetadata 会被 Next.js 在 SSR 开始时调用，
// 之后 layout 再读 settings 时复用同一个 Promise，避免两次独立 DB 查询
// 导致的流式 SSR 时序问题（metadata chunk 晚于 body chunk 到达）
let _settingsPromise: Promise<AppSettings> | null = null;
function getCachedSettings() {
  if (!_settingsPromise) _settingsPromise = getAppSettings();
  return _settingsPromise;
}

// 同步的 metadata 预取（给 Next.js 在 SSR 首屏之前就拉好数据）
// Next.js App Router 会在 layout 渲染前 await 所有 generateMetadata
// 这样 settings Promise 保证在 body 输出前就 resolve 了
export async function generateMetadata() {
  const s = await getCachedSettings();
  return {};
}

export default async function RootLayout({
  children
}: {
  children: React.ReactNode;
}) {
  // 复用 generateMetadata 已经创建的同一个 Promise（模块级缓存）
  // 保证 title/meta 在首屏 <head> chunk 里就输出
  const settings = await getCachedSettings();
  const { announcement } = settings;
  const locale = await getServerLocale();
  const initialPathname = await getServerPathname();

  const keywords = settings.homeKeywords
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean)
    .join(', ');

  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';

  return (
    <html
      lang={locale}
      suppressHydrationWarning
      className={`${manrope.className} ${manrope.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
        <title>{settings.homeTitle}</title>
        <meta name="description" content={settings.homeDescription} />
        {keywords && <meta name="keywords" content={keywords} />}
        <meta property="og:title" content={settings.homeTitle} />
        <meta property="og:description" content={settings.homeDescription} />
        <meta property="og:site_name" content={settings.siteName} />
        <meta property="og:type" content="website" />
        <meta property="og:url" content={baseUrl} />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={settings.homeTitle} />
        <meta name="twitter:description" content={settings.homeDescription} />
      </head>
      <body className="min-h-[100dvh] bg-gray-50">
        {announcement && (
          <div className="bg-orange-500 text-white text-sm text-center px-4 py-2">
            {announcement}
          </div>
        )}
        <SWRConfig
          value={{
            fallback: {
              '/api/user': getPublicUser(),
              '/api/team': getTeamForUser(),
              '/api/site-settings': getAppSettings()
            }
          }}
        >
          <LocaleProvider
            initialLocale={locale}
            initialPathname={initialPathname}
          >
            <ThemeProvider>{children}</ThemeProvider>
          </LocaleProvider>
        </SWRConfig>
      </body>
    </html>
  );
}
