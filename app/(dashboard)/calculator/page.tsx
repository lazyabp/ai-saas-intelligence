import type { Metadata } from 'next';
import { getServerLocale, getServerT } from '@/lib/i18n-server';
import { localizedPath } from '@/lib/i18n';
import { buildLocalizedAlternates } from '@/lib/i18n-seo';
import { listModels } from '@/lib/intelligence/queries';
import { modelQuerySchema } from '@/lib/intelligence/validation';
import { getCurrentPlanContext, getUsageSummary } from '@/lib/billing/server';
import { CalculatorForm } from '@/components/pricing/calculator-form';
import { CountPill, Note, PageTitle } from '@/components/ui-workbench/primitives';
import { Calculator } from 'lucide-react';
import Link from 'next/link';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getServerT();
  const baseUrl = process.env.BASE_URL ?? 'http://localhost:3000';
  return {
    title: t('pricingIntel.calculatorTitle'),
    description: t('pricingIntel.calculatorSubtitle'),
    metadataBase: new URL(baseUrl),
    alternates: await buildLocalizedAlternates('/calculator')
  };
}

export default async function CalculatorPage({ searchParams }: { searchParams: Promise<{ model?: string }> }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const { model: defaultModelSlug } = await searchParams;
  const modelsPage = await listModels(modelQuerySchema.parse({ pageSize: 50 }), {
    publicOnly: true
  });
  const models = modelsPage.rows.map((m) => ({
    slug: m.slug,
    label: `${m.supplierName} / ${m.modelName} (${m.modelId})`,
    verifiedAt: m.lastVerifiedAt ? new Date(m.lastVerifiedAt).toISOString() : null
  }));
  const plan = await getCurrentPlanContext();
  const usage = plan.teamId
    ? await getUsageSummary(plan.teamId)
    : { savedCalculations: 0 };

  return (
    <>
      <Note text={t('workbench.estimateNote')} linkHref="/methodology" linkLabel={t('workbench.viewMethodology')} locale={locale} />
      <PageTitle
        eyebrow={t('workbench.calculator')}
        title={t('pricingIntel.calculatorTitle')}
        description={t('pricingIntel.calculatorSubtitle')}
        action={<CountPill icon={Calculator}>{models.length}</CountPill>}
      />
      {models.length === 0 ? (
        <div className="panel"><div className="empty-state"><Calculator size={22} /><strong>{t('pricingIntel.noModels')}</strong></div></div>
      ) : (
        <CalculatorForm
          models={models}
          defaultModelSlug={defaultModelSlug}
          authenticated={plan.userId !== null}
          saveLimit={plan.entitlements.savedCalculations}
          savedCount={usage.savedCalculations}
          canForecast={plan.entitlements.forecast}
          planName={plan.entitlements.name}
        />
      )}
      <div className="trust-strip">
        <div className="trust-icon"><Calculator size={20} /></div>
        <div><b>{t('workbench.costTrend')}</b><p>{t('workbench.estimateNote')}</p></div>
        <Link href={localizedPath('/methodology', locale)}>{t('workbench.viewMethodology')} →</Link>
      </div>
    </>
  );
}
