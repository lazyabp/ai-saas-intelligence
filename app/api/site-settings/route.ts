import { resolveLocale } from '@/lib/i18n-registry';
import { getLocalizedSettings } from '@/lib/settings';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const locale = await resolveLocale(url.searchParams.get('locale'));
  const settings = await getLocalizedSettings(locale);
  return Response.json(settings);
}
