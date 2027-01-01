'use client';

import { useActionState, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Check, KeyRound, Save, Upload, Wallet, Bell, MessageSquare } from 'lucide-react';
import { useI18n } from '@/components/locale-provider';
import {
  createApiKeyAction,
  createBudgetAction,
  createMonitorAction,
  importMonitorsAction,
  importScenariosAction,
  saveCalculationAction,
  submitFeedbackAction
} from '@/app/(dashboard)/dashboard/features-actions';

type ActionState = {
  error?: string;
  success?: string;
  token?: string;
  keyName?: string;
};

type ServerAction = (prev: ActionState, formData: FormData) => Promise<ActionState>;

const initialState: ActionState = {};

function StatusLine({ state }: { state: ActionState }) {
  if (state.error) return <p className="text-sm text-red-500">{state.error}</p>;
  if (state.success) return <p className="text-sm text-green-600">{state.success}</p>;
  return null;
}

export function SaveScenarioForm({
  modelSlug,
  workload,
  authenticated,
  blockedReason
}: {
  modelSlug: string;
  workload: Record<string, unknown>;
  authenticated: boolean;
  blockedReason?: string;
}) {
  const { t, localizedHref } = useI18n();
  const [state, formAction, pending] = useActionState(saveCalculationAction, initialState);

  if (!authenticated) {
    return (
      <Link href={localizedHref('/sign-in')} className="btn-secondary">
        {t('features.loginToSave')} <ArrowRight size={14} />
      </Link>
    );
  }

  if (blockedReason) {
    return (
      <div className="save-scenario">
        <p className="text-sm" style={{ color: 'var(--muted-text)' }}>{blockedReason}</p>
        <Link href={localizedHref('/pricing')} className="text-link">
          {t('features.upgradePlan')} <ArrowRight size={13} />
        </Link>
      </div>
    );
  }

  return (
    <form action={formAction} className="save-scenario">
      <input type="hidden" name="modelSlug" value={modelSlug} />
      <input type="hidden" name="workload" value={JSON.stringify(workload)} />
      <input
        type="text"
        name="name"
        required
        maxLength={120}
        placeholder={t('features.scenarioName')}
        aria-label={t('features.scenarioName')}
        className="number-input"
      />
      <button type="submit" className="btn-secondary" disabled={pending}>
        <Save size={14} />
        {pending ? t('shared.loading') : t('features.saveScenario')}
      </button>
      <StatusLine state={state} />
      {state.success && (
        <Link href={localizedHref('/dashboard/scenarios')} className="text-link">
          {t('features.viewScenarios')} <ArrowRight size={13} />
        </Link>
      )}
    </form>
  );
}

export function CsvImportForm({
  kind
}: {
  kind: 'scenarios' | 'monitors';
}) {
  const { t } = useI18n();
  const action: ServerAction = kind === 'scenarios' ? importScenariosAction : importMonitorsAction;
  const [state, formAction, pending] = useActionState(action, initialState);
  const placeholder =
    kind === 'scenarios'
      ? 'name,model_slug,monthly_requests,input_tokens,output_tokens,cached_input_tokens,cache_write_tokens,cache_hit_ratio,request,conditions'
      : 'model_slug,rate_type';
  return (
    <form action={formAction} className="space-y-3">
      <textarea
        name="csv"
        rows={3}
        required
        placeholder={placeholder}
        aria-label={t('features.csvImport')}
        className="w-full rounded-md border border-gray-300 dark:border-zinc-700 bg-transparent p-2 font-mono text-xs"
      />
      <button type="submit" className="btn-secondary" disabled={pending}>
        <Upload size={14} />
        {pending ? t('shared.loading') : t('features.csvImport')}
      </button>
      <StatusLine state={state} />
    </form>
  );
}

export function MonitorCreateForm({
  models,
  allowed
}: {
  models: { slug: string; label: string }[];
  allowed: boolean;
}) {
  const { t } = useI18n();
  const [state, formAction, pending] = useActionState(createMonitorAction, initialState);
  if (!allowed) return null;
  return (
    <form action={formAction} className="flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1 text-sm">
        <span>{t('features.model')}</span>
        <select name="modelSlug" required className="h-9 rounded-md border border-gray-300 dark:border-zinc-700 bg-transparent px-2 text-sm">
          <option value="">{t('pricingIntel.selectModel')}</option>
          {models.map((m) => (
            <option key={m.slug} value={m.slug}>{m.label}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span>{t('features.rateType')}</span>
        <select name="rateType" className="h-9 rounded-md border border-gray-300 dark:border-zinc-700 bg-transparent px-2 text-sm">
          <option value="">{t('shared.all')}</option>
          {['input_tokens', 'output_tokens', 'cached_input_tokens', 'request', 'other'].map((r) => (
            <option key={r} value={r}>{r}</option>
          ))}
        </select>
      </label>
      <button type="submit" className="btn-secondary" disabled={pending}>
        <Bell size={14} />
        {pending ? t('shared.loading') : t('features.createMonitor')}
      </button>
      <StatusLine state={state} />
    </form>
  );
}

export function BudgetCreateForm({
  models,
  allowed
}: {
  models: { slug: string; label: string }[];
  allowed: boolean;
}) {
  const { t } = useI18n();
  const [state, formAction, pending] = useActionState(createBudgetAction, initialState);
  if (!allowed) return null;
  return (
    <form action={formAction} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <label className="flex flex-col gap-1 text-sm">
        <span>{t('features.budgetName')}</span>
        <input name="name" required maxLength={120} className="h-9 rounded-md border border-gray-300 dark:border-zinc-700 bg-transparent px-2 text-sm" />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span>{t('features.monthlyLimit')}</span>
        <input name="monthlyLimit" required inputMode="decimal" placeholder="500" className="h-9 rounded-md border border-gray-300 dark:border-zinc-700 bg-transparent px-2 text-sm" />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span>{t('features.currency')}</span>
        <input name="currency" defaultValue="USD" maxLength={3} className="h-9 rounded-md border border-gray-300 dark:border-zinc-700 bg-transparent px-2 text-sm" />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span>{t('features.modelOptional')}</span>
        <select name="modelSlug" className="h-9 rounded-md border border-gray-300 dark:border-zinc-700 bg-transparent px-2 text-sm">
          <option value="">—</option>
          {models.map((m) => (
            <option key={m.slug} value={m.slug}>{m.label}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm sm:col-span-2">
        <span>{t('features.notes')}</span>
        <input name="notes" maxLength={1000} className="h-9 rounded-md border border-gray-300 dark:border-zinc-700 bg-transparent px-2 text-sm" />
      </label>
      <div className="sm:col-span-2 lg:col-span-3 flex flex-wrap items-center gap-3">
        <button type="submit" className="btn-secondary" disabled={pending}>
          <Wallet size={14} />
          {pending ? t('shared.loading') : t('features.createBudget')}
        </button>
        <StatusLine state={state} />
      </div>
    </form>
  );
}

export function ApiKeyManager({ allowed }: { allowed: boolean }) {
  const { t } = useI18n();
  const [state, formAction, pending] = useActionState(createApiKeyAction, initialState);
  const [copied, setCopied] = useState(false);
  if (!allowed) return null;

  async function copyToken() {
    if (!state.token) return;
    try {
      await navigator.clipboard.writeText(state.token);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="space-y-3">
      <form action={formAction} className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span>{t('features.apiKeyName')}</span>
          <input name="name" maxLength={100} placeholder="Production" className="h-9 rounded-md border border-gray-300 dark:border-zinc-700 bg-transparent px-2 text-sm" />
        </label>
        <button type="submit" className="btn-secondary" disabled={pending}>
          <KeyRound size={14} />
          {pending ? t('shared.loading') : t('features.createApiKey')}
        </button>
        <StatusLine state={state} />
      </form>
      {state.token && (
        <div className="rounded-md border border-green-300 bg-green-50 dark:bg-green-950/30 p-3 text-sm">
          <p className="font-medium">{t('features.apiKeyOnce')}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <code className="break-all rounded bg-white/70 dark:bg-zinc-900 px-2 py-1 text-xs">{state.token}</code>
            <button type="button" className="btn-secondary" onClick={copyToken}>
              {copied ? <Check size={14} /> : null}
              {copied ? t('features.copied') : t('features.copy')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function FeedbackForm() {
  const { t } = useI18n();
  const [state, formAction, pending] = useActionState(submitFeedbackAction, initialState);
  return (
    <form action={formAction} className="space-y-3">
      <label className="flex flex-col gap-1 text-sm">
        <span>{t('features.feedbackSubject')}</span>
        <input name="subject" required maxLength={200} className="h-9 rounded-md border border-gray-300 dark:border-zinc-700 bg-transparent px-2 text-sm" />
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span>{t('features.feedbackMessage')}</span>
        <textarea name="message" required rows={4} className="rounded-md border border-gray-300 dark:border-zinc-700 bg-transparent p-2 text-sm" />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" className="btn-secondary" disabled={pending}>
          <MessageSquare size={14} />
          {pending ? t('shared.loading') : t('features.submitFeedback')}
        </button>
        <StatusLine state={state} />
      </div>
    </form>
  );
}
