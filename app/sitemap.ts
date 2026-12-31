import type { MetadataRoute } from 'next';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import { aiModels, aiSuppliers } from '@/lib/db/intelligence-schema';
import { PUBLIC_VERIFICATION_STATUSES } from '@/lib/intelligence/validation';
import { hreflangFor, localizedPath } from '@/lib/i18n';
import { getEnabledLocales } from '@/lib/i18n-registry';

export const dynamic = 'force-dynamic';

const STATIC_PATHS = [
  '/',
  '/providers',
  '/models',
  '/compare',
  '/calculator',
  '/changes',
  '/methodology',
  '/about'
];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = (process.env.BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
  const statuses = [...PUBLIC_VERIFICATION_STATUSES];
  const locales = await getEnabledLocales();
  const defaultLocale =
    locales.find((item) => item.isDefault)?.code ?? locales[0]?.code ?? 'en';

  const [suppliers, models] = await Promise.all([
    db
      .select({ slug: aiSuppliers.slug, updatedAt: aiSuppliers.updatedAt })
      .from(aiSuppliers)
      .where(inArray(aiSuppliers.verificationStatus, statuses)),
    db
      .select({ slug: aiModels.slug, updatedAt: aiModels.updatedAt })
      .from(aiModels)
      .innerJoin(aiSuppliers, eq(aiSuppliers.id, aiModels.supplierId))
      .where(
        and(
          inArray(aiModels.verificationStatus, statuses),
          inArray(aiSuppliers.verificationStatus, statuses)
        )
      )
  ]);

  const paths = [
    ...STATIC_PATHS,
    ...suppliers.map((s) => `/providers/${s.slug}`),
    ...models.map((m) => `/models/${m.slug}`)
  ];

  const urlFor = (path: string, code: string) => {
    const localized = localizedPath(path, code, defaultLocale);
    return localized === '/' ? baseUrl : `${baseUrl}${localized}`;
  };

  return paths.flatMap((path) => {
    const urls = locales.map((locale) => ({
      code: locale.code,
      url: urlFor(path, locale.code)
    }));
    const defaultUrl =
      urls.find((item) => item.code === defaultLocale)?.url ??
      (path === '/' ? baseUrl : `${baseUrl}${path}`);
    const languages: Record<string, string> = {};
    for (const item of urls) {
      languages[hreflangFor(item.code)] = item.url;
    }
    languages['x-default'] = defaultUrl;

    return urls.map((item) => {
      const isDefault = item.code === defaultLocale;
      return {
        url: item.url,
        lastModified: new Date(),
        changeFrequency:
          path.startsWith('/providers/') || path.startsWith('/models/')
            ? ('weekly' as const)
            : ('daily' as const),
        priority: isDefault
          ? path === '/'
            ? 1
            : 0.7
          : path === '/'
            ? 0.9
            : 0.6,
        alternates: { languages }
      };
    });
  });
}
