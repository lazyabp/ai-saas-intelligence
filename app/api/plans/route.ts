import { getActivePlans } from '@/lib/db/queries';
import { localizePlans } from '@/lib/i18n-plan';
import { resolveLocale } from '@/lib/i18n-registry';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const locale = await resolveLocale(url.searchParams.get('locale'));
  const plans = await getActivePlans();
  const localized = await localizePlans(plans, locale);
  const baseNames = new Map(plans.map((plan) => [plan.id, plan.name]));
  return Response.json({
    plans: localized.map((plan) => ({
      ...plan,
      baseName: baseNames.get(plan.id) ?? plan.name
    }))
  });
}
