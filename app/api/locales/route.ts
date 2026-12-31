import { getEnabledLocales } from '@/lib/i18n-registry';

export const dynamic = 'force-dynamic';

export async function GET() {
  const enabled = await getEnabledLocales();
  const defaultLocale =
    enabled.find((item) => item.isDefault)?.code ?? enabled[0]?.code ?? 'en';
  return Response.json({
    defaultLocale,
    locales: enabled.map((item) => ({
      code: item.code,
      label: item.label,
      nativeLabel: item.nativeLabel,
      direction: item.direction,
      isDefault: item.code === defaultLocale
    }))
  });
}
