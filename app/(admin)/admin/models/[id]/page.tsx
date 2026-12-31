import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { requireAdmin } from '@/lib/auth/middleware';
import { getServerT } from '@/lib/i18n-server';
import { getModelById, listSuppliers } from '@/lib/intelligence/queries';
import { parseId } from '@/lib/intelligence/http';
import { StatusBadge } from '@/components/intelligence/status-badge';
import { DeleteActionForm, StatusActionForm } from '@/components/intelligence/admin-forms';
import { ModelDialog } from '@/components/intelligence/model-dialog';

export default async function AdminModelDetailPage({
  params
}: {
  params: Promise<{ id: string }>;
}) {
  const t = await getServerT();
  await requireAdmin();
  const id = parseId((await params).id);
  const [model, allSuppliers] = await Promise.all([
    getModelById(id),
    listSuppliers({ q: '', sort: 'name', order: 'asc', page: 1, pageSize: 50 })
  ]);
  if (!model) {
    return <p className="text-sm text-gray-600">{t('intelligence.empty')}</p>;
  }

  return (
    <section className="space-y-6">
      <Link href="/admin/models" className="text-sm text-gray-600 hover:underline">
        ← {t('intelligence.back')}
      </Link>

      <Card>
        <CardHeader>
          <CardTitle className="text-base flex items-center justify-between gap-2 flex-wrap">
            <span>{model.modelName} <span className="text-xs font-mono text-gray-500">#{model.id}</span></span>
            <StatusBadge status={model.verificationStatus} label={t(`intelligence.${model.verificationStatus}`)} />
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <dl className="grid sm:grid-cols-2 gap-2 text-sm">
            <div><dt className="text-gray-500">{t('intelligence.modelId')}</dt><dd className="font-mono">{model.modelId}</dd></div>
            <div><dt className="text-gray-500">{t('intelligence.slug')}</dt><dd className="font-mono">{model.slug}</dd></div>
            <div><dt className="text-gray-500">{t('intelligence.modality')}</dt><dd>{model.modality ?? '—'}</dd></div>
            <div><dt className="text-gray-500">{t('intelligence.contextWindow')}</dt><dd>{model.contextWindow ?? '—'}</dd></div>
            <div><dt className="text-gray-500">{t('intelligence.sourceUrl')}</dt><dd>{model.sourceUrl ? <a href={model.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-blue-600 hover:underline break-all">{model.sourceUrl}</a> : '—'}</dd></div>
            <div><dt className="text-gray-500">{t('intelligence.lastVerified')}</dt><dd>{model.lastVerifiedAt ? new Date(model.lastVerifiedAt).toISOString() : '—'}</dd></div>
          </dl>
          <div className="flex flex-wrap items-center gap-4 pt-2 border-t border-gray-100">
            <ModelDialog
              model={{
                ...model,
                inputModalities: Array.isArray(model.inputModalities) ? model.inputModalities.map(String) : String(model.inputModalities ?? ''),
                outputModalities: Array.isArray(model.outputModalities) ? model.outputModalities.map(String) : String(model.outputModalities ?? '')
              }}
              suppliers={allSuppliers.rows.map((s) => ({ id: s.id, name: s.name }))}
            />
            <StatusActionForm id={model.id} status={model.verificationStatus} kind="model" />
            <DeleteActionForm id={model.id} kind="model" />
          </div>
        </CardContent>
      </Card>
    </section>
  );
}
