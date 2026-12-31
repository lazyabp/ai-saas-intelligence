'use client';

import { useActionState, useEffect, useState } from 'react';
import { Upload, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { t } from '@/components/locale-provider';
import { VERIFICATION_STATUSES, MODEL_STATUSES, SOURCE_TYPES } from '@/lib/intelligence/validation';
import {
  deleteModelAction,
  deleteSourceAction,
  deleteSupplierAction,
  saveModelAction,
  saveSourceAction,
  saveSupplierAction,
  setModelStatusAction,
  setSupplierStatusAction
} from '@/app/(admin)/admin/intelligence-actions';

type State = { error?: string; success?: string; id?: number };
const inputClass = 'flex h-9 w-full rounded-md border border-gray-200 bg-white px-3 text-sm';
const selectClass = 'h-9 rounded-md border border-gray-200 bg-white px-2 text-sm';

function Message({ state }: { state: State }) {
  return (
    <>
      {state.error && <p className="text-sm text-red-600">{state.error}</p>}
      {state.success && <p className="text-sm text-green-600">{state.success}</p>}
    </>
  );
}

function StatusOptions() {
  return (
    <>
      {VERIFICATION_STATUSES.map((s) => (
        <option key={s} value={s}>
          {t(`intelligence.${s}`)}
        </option>
      ))}
    </>
  );
}

export function SupplierForm({
  supplier,
  onSuccess
}: {
  supplier?: {
    id: number;
    name: string;
    slug: string;
    website: string;
    pricingUrl: string;
    logoUrl?: string | null;
    documentationUrl: string | null;
    providerCategory: string | null;
    supportedModalities: string[] | string;
    verificationStatus: string;
    lastVerifiedAt: string | Date | null;
  };
  onSuccess?: () => void;
}) {
  const [state, action, pending] = useActionState<State, FormData>(saveSupplierAction, {});
  const [slug, setSlug] = useState(supplier?.slug ?? '');
  const [logoUrl, setLogoUrl] = useState(supplier?.logoUrl ?? '');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  useEffect(() => {
    if (state.success) onSuccess?.();
  }, [state.success, onSuccess]);

  async function handleLogoFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setUploadError(null);
    try {
      const body = new FormData();
      body.append('file', file);
      if (slug.trim()) body.append('slug', slug.trim());
      const res = await fetch('/api/intelligence/admin/providers/logo', { method: 'POST', body });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message ?? 'Upload failed.');
      setLogoUrl(json.data.url);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
      event.target.value = '';
    }
  }
  return (
    <form action={action} className="space-y-3">
      {supplier && <input type="hidden" name="id" value={supplier.id} />}
      <div className="grid sm:grid-cols-2 gap-3">
        <div>
          <Label htmlFor="supplier-name">{t('intelligence.name')}</Label>
          <Input id="supplier-name" name="name" defaultValue={supplier?.name ?? ''} required className="h-9" />
        </div>
        <div>
          <Label htmlFor="supplier-slug">{t('intelligence.slug')}</Label>
          <Input id="supplier-slug" name="slug" value={slug} onChange={(e) => setSlug(e.target.value)} required className="h-9" />
        </div>
        <div>
          <Label htmlFor="supplier-website">{t('intelligence.website')}</Label>
          <Input id="supplier-website" name="website" type="url" defaultValue={supplier?.website ?? ''} required className="h-9" />
        </div>
        <div>
          <Label htmlFor="supplier-pricing">{t('intelligence.pricingUrl')}</Label>
          <Input id="supplier-pricing" name="pricingUrl" type="url" defaultValue={supplier?.pricingUrl ?? ''} required className="h-9" />
        </div>
        <div>
          <Label htmlFor="supplier-docs">{t('intelligence.documentationUrl')}</Label>
          <Input id="supplier-docs" name="documentationUrl" type="url" defaultValue={supplier?.documentationUrl ?? ''} className="h-9" />
        </div>
        <div>
          <Label htmlFor="supplier-category">{t('intelligence.category')}</Label>
          <Input id="supplier-category" name="providerCategory" defaultValue={supplier?.providerCategory ?? ''} className="h-9" />
        </div>
        <div>
          <Label htmlFor="supplier-status">{t('intelligence.status')}</Label>
          <select id="supplier-status" name="verificationStatus" defaultValue={supplier?.verificationStatus ?? 'draft'} className={selectClass}>
            <StatusOptions />
          </select>
        </div>
        <div>
          <Label htmlFor="supplier-verified">{t('intelligence.lastVerified')}</Label>
          <Input id="supplier-verified" name="lastVerifiedAt" defaultValue={supplier?.lastVerifiedAt ? new Date(supplier.lastVerifiedAt).toISOString().slice(0, 16) : ''} placeholder="YYYY-MM-DDTHH:mm" className="h-9" />
        </div>
      </div>
      <div className="rounded-md border border-gray-200 bg-gray-50 p-3 space-y-2">
        <Label htmlFor="supplier-logo-url">{t('intelligence.logoUrl')}</Label>
        <div className="flex items-center gap-3">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-md border border-gray-200 bg-white">
            {logoUrl ? (
              <img src={logoUrl} alt={t('intelligence.logoPreview')} className="h-full w-full object-contain p-1" />
            ) : (
              <span className="text-xs text-gray-400">—</span>
            )}
          </div>
          <div className="flex-1 space-y-2">
            <Input
              id="supplier-logo-url"
              name="logoUrl"
              value={logoUrl}
              onChange={(e) => setLogoUrl(e.target.value)}
              placeholder="https://example.com/logo.png"
              className="h-9"
            />
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-gray-200 bg-white px-2.5 text-xs font-medium hover:bg-gray-100">
                <Upload size={13} />
                {uploading ? t('intelligence.logoUploading') : t('intelligence.logoUpload')}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  className="hidden"
                  disabled={uploading}
                  onChange={handleLogoFile}
                />
              </label>
              {logoUrl && (
                <button
                  type="button"
                  onClick={() => setLogoUrl('')}
                  className="inline-flex h-8 items-center gap-1 rounded-md border border-gray-200 bg-white px-2.5 text-xs text-gray-600 hover:bg-gray-100"
                >
                  <X size={13} />
                  {t('intelligence.logoRemove')}
                </button>
              )}
            </div>
          </div>
        </div>
        <p className="text-xs text-gray-500">{t('intelligence.logoHint')}</p>
        {uploadError && <p className="text-xs text-red-600">{uploadError}</p>}
      </div>
      <div>
        <Label htmlFor="supplier-modalities">{t('intelligence.modalities')}</Label>
        <textarea id="supplier-modalities" name="supportedModalities" rows={2} defaultValue={Array.isArray(supplier?.supportedModalities) ? supplier.supportedModalities.join('\n') : String(supplier?.supportedModalities ?? '')} className={inputClass} />
      </div>
      <p className="text-xs text-gray-500">{t('intelligence.verifiedHint')}</p>
      <Message state={state} />
      <Button type="submit" size="sm" disabled={pending}>
        {supplier ? t('intelligence.save') : t('intelligence.create')}
      </Button>
    </form>
  );
}

export function ModelForm({
  model,
  suppliers,
  onSuccess
}: {
  model?: {
    id: number;
    supplierId: number;
    modelId: string;
    slug: string;
    modelName: string;
    modality: string | null;
    inputModalities: string[] | string;
    outputModalities: string[] | string;
    modelStatus: string;
    contextWindow: number | null;
    sourceUrl: string | null;
    verificationStatus: string;
    lastVerifiedAt: string | Date | null;
  };
  suppliers: { id: number; name: string }[];
  onSuccess?: () => void;
}) {
  const [state, action, pending] = useActionState<State, FormData>(saveModelAction, {});
  useEffect(() => {
    if (state.success) onSuccess?.();
  }, [state.success, onSuccess]);
  return (
    <form action={action} className="space-y-3">
      {model && <input type="hidden" name="id" value={model.id} />}
      <div className="grid sm:grid-cols-2 gap-3">
        <div>
          <Label htmlFor="model-supplier">{t('intelligence.supplier')}</Label>
          <select id="model-supplier" name="supplierId" defaultValue={String(model?.supplierId ?? '')} required className={selectClass}>
            <option value="">—</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="model-id">{t('intelligence.modelId')}</Label>
          <Input id="model-id" name="modelId" defaultValue={model?.modelId ?? ''} required className="h-9" />
        </div>
        <div>
          <Label htmlFor="model-name">{t('intelligence.modelName')}</Label>
          <Input id="model-name" name="modelName" defaultValue={model?.modelName ?? ''} required className="h-9" />
        </div>
        <div>
          <Label htmlFor="model-slug">{t('intelligence.slug')}</Label>
          <Input id="model-slug" name="slug" defaultValue={model?.slug ?? ''} required className="h-9" />
        </div>
        <div>
          <Label htmlFor="model-modality">{t('intelligence.modality')}</Label>
          <Input id="model-modality" name="modality" defaultValue={model?.modality ?? ''} className="h-9" />
        </div>
        <div>
          <Label htmlFor="model-context">{t('intelligence.contextWindow')}</Label>
          <Input id="model-context" name="contextWindow" type="number" min="1" defaultValue={model?.contextWindow ?? ''} className="h-9" />
        </div>
        <div>
          <Label htmlFor="model-status">{t('intelligence.modelStatus')}</Label>
          <select id="model-status" name="modelStatus" defaultValue={model?.modelStatus ?? 'unknown'} className={selectClass}>
            {MODEL_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div>
          <Label htmlFor="model-verification">{t('intelligence.status')}</Label>
          <select id="model-verification" name="verificationStatus" defaultValue={model?.verificationStatus ?? 'draft'} className={selectClass}>
            <StatusOptions />
          </select>
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="model-source">{t('intelligence.sourceUrl')}</Label>
          <Input id="model-source" name="sourceUrl" type="url" defaultValue={model?.sourceUrl ?? ''} className="h-9" />
        </div>
        <div>
          <Label htmlFor="model-verified-at">{t('intelligence.lastVerified')}</Label>
          <Input id="model-verified-at" name="lastVerifiedAt" defaultValue={model?.lastVerifiedAt ? new Date(model.lastVerifiedAt).toISOString().slice(0, 16) : ''} placeholder="YYYY-MM-DDTHH:mm" className="h-9" />
        </div>
      </div>
      <div className="grid sm:grid-cols-2 gap-3">
        <div>
          <Label htmlFor="model-inputs">{t('intelligence.inputModalities')}</Label>
          <textarea id="model-inputs" name="inputModalities" rows={2} defaultValue={Array.isArray(model?.inputModalities) ? model.inputModalities.join('\n') : String(model?.inputModalities ?? '')} className={inputClass} />
        </div>
        <div>
          <Label htmlFor="model-outputs">{t('intelligence.outputModalities')}</Label>
          <textarea id="model-outputs" name="outputModalities" rows={2} defaultValue={Array.isArray(model?.outputModalities) ? model.outputModalities.join('\n') : String(model?.outputModalities ?? '')} className={inputClass} />
        </div>
      </div>
      <p className="text-xs text-gray-500">{t('intelligence.verifiedHint')}</p>
      <Message state={state} />
      <Button type="submit" size="sm" disabled={pending}>
        {model ? t('intelligence.save') : t('intelligence.create')}
      </Button>
    </form>
  );
}

export function SourceForm({
  source,
  suppliers,
  onSuccess
}: {
  source?: {
    id: number;
    supplierId: number;
    url: string;
    title: string | null;
    sourceType: string;
    isActive: boolean;
    fetchIntervalSeconds: number;
  };
  suppliers: { id: number; name: string }[];
  onSuccess?: () => void;
}) {
  const [state, action, pending] = useActionState<State, FormData>(saveSourceAction, {});
  useEffect(() => {
    if (state.success) onSuccess?.();
  }, [state.success, onSuccess]);
  return (
    <form action={action} className="space-y-3">
      {source && <input type="hidden" name="id" value={source.id} />}
      <div className="grid sm:grid-cols-2 gap-3">
        <div>
          <Label htmlFor="source-supplier">{t('intelligence.supplier')}</Label>
          <select id="source-supplier" name="supplierId" defaultValue={String(source?.supplierId ?? '')} required className={selectClass}>
            <option value="">—</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor="source-type">{t('intelligence.sourceType')}</Label>
          <select id="source-type" name="sourceType" defaultValue={source?.sourceType ?? 'pricing_page'} className={selectClass}>
            {SOURCE_TYPES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="source-url">{t('intelligence.sourceUrl')}</Label>
          <Input id="source-url" name="url" type="url" defaultValue={source?.url ?? ''} required className="h-9" />
        </div>
        <div>
          <Label htmlFor="source-title">{t('intelligence.sourceTitle')}</Label>
          <Input id="source-title" name="title" defaultValue={source?.title ?? ''} className="h-9" />
        </div>
        <div>
          <Label htmlFor="source-active">{t('intelligence.isActive')}</Label>
          <select id="source-active" name="isActive" defaultValue={source ? String(source.isActive) : 'true'} className={selectClass}>
            <option value="true">true</option>
            <option value="false">false</option>
          </select>
        </div>
        <div>
          <Label htmlFor="source-interval">{t('intelligence.fetchInterval')}</Label>
          <Input id="source-interval" name="fetchIntervalSeconds" type="number" min="1" defaultValue={source?.fetchIntervalSeconds ?? 86400} className="h-9" />
        </div>
      </div>
      <Message state={state} />
      <Button type="submit" size="sm" disabled={pending}>
        {source ? t('intelligence.save') : t('intelligence.create')}
      </Button>
    </form>
  );
}

export function StatusActionForm({
  id,
  status,
  kind
}: {
  id: number;
  status: string;
  kind: 'supplier' | 'model';
}) {
  const action = kind === 'supplier' ? setSupplierStatusAction : setModelStatusAction;
  const [state, formAction, pending] = useActionState<State, FormData>(action, {});
  return (
    <form action={formAction} className="flex items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <select name="verificationStatus" defaultValue={status} className={selectClass} aria-label={t('intelligence.status')}>
        <StatusOptions />
      </select>
      <Button type="submit" size="sm" variant="outline" disabled={pending}>
        {t('intelligence.save')}
      </Button>
      {state.error && <span className="text-xs text-red-600">{state.error}</span>}
    </form>
  );
}

export function DeleteActionForm({
  id,
  kind
}: {
  id: number;
  kind: 'supplier' | 'model' | 'source';
}) {
  const action =
    kind === 'supplier' ? deleteSupplierAction : kind === 'model' ? deleteModelAction : deleteSourceAction;
  const [state, formAction, pending] = useActionState<State, FormData>(action, {});
  return (
    <div className="flex items-center gap-2">
      <form action={formAction}>
        <input type="hidden" name="id" value={id} />
        <Button type="submit" size="sm" variant="outline" disabled={pending}>
          {t('intelligence.delete')}
        </Button>
      </form>
      {state.error && <span className="text-xs text-red-600">{state.error}</span>}
    </div>
  );
}
