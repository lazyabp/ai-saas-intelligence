import './globals.css';
import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import { getPublicUser, getTeamForUser } from '@/lib/db/queries';
import { getLocalizedSettings } from '@/lib/settings';
import { SWRConfig } from 'swr';
import { LocaleProvider } from '@/components/locale-provider';
import { ThemeProvider } from '@/components/theme-provider';
import { getServerLocale, getServerLocaleContext, getServerPathname } from '@/lib/i18n-server';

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

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getServerLocale();
  const s = await getLocalizedSettings(locale);
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  // The title template applies to every child page's `title`, so siteName
  // appears across the entire site. Only the homepage uses homeTitle directly.
  return {
    title: {
      default: s.homeTitle,
      template: `%s | ${s.siteName}`
    },
    applicationName: s.siteName,
    description: s.homeDescription,
    keywords: s.homeKeywords,
    metadataBase: new URL(baseUrl),
    openGraph: {
      siteName: s.siteName,
      title: s.homeTitle,
      description: s.homeDescription,
      type: 'website',
      url: baseUrl
    },
    twitter: {
      card: 'summary_large_image',
      title: s.homeTitle,
      description: s.homeDescription
    }
  };
}

export default async function RootLayout({
  children
}: {
  children: React.ReactNode;
}) {
  const { locale, locales, defaultLocale, direction, messages } =
    await getServerLocaleContext();
  const localizedSettings = await getLocalizedSettings(locale);
  const announcement = localizedSettings.announcement;
  const initialPathname = await getServerPathname();

  return (
    <html
      lang={locale}
      dir={direction}
      suppressHydrationWarning
      className={`${manrope.className} ${manrope.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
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
              [`/api/site-settings?locale=${locale}`]: localizedSettings
            }
          }}
        >
          <LocaleProvider
            initialLocale={locale}
            initialPathname={initialPathname}
            locales={locales}
            defaultLocale={defaultLocale}
            messages={messages}
          >
            <ThemeProvider>{children}</ThemeProvider>
          </LocaleProvider>
        </SWRConfig>
      </body>
    </html>
  );
}
