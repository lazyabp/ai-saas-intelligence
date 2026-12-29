import type { MetadataRoute } from 'next';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import { aiModels, aiSuppliers } from '@/lib/db/intelligence-schema';
import { PUBLIC_VERIFICATION_STATUSES } from '@/lib/intelligence/validation';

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

  return paths.flatMap((path) => {
    const enUrl = `${baseUrl}${path}`;
    const zhUrl = `${baseUrl}/zh${path === '/' ? '' : path}`;
    return [
      {
        url: enUrl,
        lastModified: new Date(),
        changeFrequency: path.startsWith('/providers/') || path.startsWith('/models/') ? 'weekly' : 'daily',
        priority: path === '/' ? 1 : 0.7,
        alternates: { languages: { en: enUrl, 'zh-CN': zhUrl } }
      },
      {
        url: zhUrl,
        lastModified: new Date(),
        changeFrequency: path.startsWith('/providers/') || path.startsWith('/models/') ? 'weekly' : 'daily',
        priority: path === '/' ? 0.9 : 0.6,
        alternates: { languages: { en: enUrl, 'zh-CN': zhUrl } }
      }
    ];
  });
}
