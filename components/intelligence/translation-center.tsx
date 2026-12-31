'use client';

import { useEffect, useState } from 'react';
import { useActionState } from 'react';
import { Check, Minus, X } from 'lucide-react';
import type { LocaleConfig } from '@/lib/i18n';
import { t as moduleT, useI18n } from '@/components/locale-provider';
import { AdminDialog } from '@/components/intelligence/admin-dialog';
import { Button, buttonVariants } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  CopySourceButton,
  LocaleTabPanel,
  LocaleTabs
} from '@/components/i18n/locale-tabs';
import {
  computeFieldCounts,
  computeTranslationStatus,
  type TranslationStatus
} from '@/lib/i18n-coverage';
import {
  entitySourceMap,
  translationValueKey,
  type AdminTranslationEntity,
  type AdminTranslationValues
} from '@/lib/i18n-admin-types';
import {
  applyTranslationImportAction,
  previewTranslationImportAction,
  saveTranslationEntityAction,
  type TranslationImportState
} from '@/app/(admin)/admin/translation-actions';

export type CoverageRow = {
  code: string;
  nativeLabel: string;
  isSource: boolean;
  translated: number;
  total: number;
  contentPct: number;
  uiTranslated: number;
  uiTotal: number;
  uiPct: number;
};

function entityKey(entity: AdminTranslationEntity): string {
  return `${entity.entityType}|${entity.entityId}`;
}

function translationMapFor(
  entity: AdminTranslationEntity,
  locale: string,
  values: AdminTranslationValues
): Record<string, unknown> {
  const map: Record<string, unknown> = {};
  for (const field of entity.fields) {
    map[field.field] =
      values[
        translationValueKey(entity.entityType, entity.entityId, field.field, locale)
      ];
  }
  return map;
}

function statusFor(
  entity: AdminTranslationEntity,
  locale: string,
  values: AdminTranslationValues
): TranslationStatus {
  return computeTranslationStatus(
    entitySourceMap(entity),
    translationMapFor(entity, locale, values)
  );
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function sourceText(value: string | string[]): string {
  return Array.isArray(value) ? value.join('\n') : value;
}

function StatusCell({ status }: { status: TranslationStatus }) {
  const { t } = useI18n();
  const map = {
    complete: { icon: Check, className: 'text-green-600', label: t('adminI18n.statusComplete') },
    partial: { icon: Minus, className: 'text-amber-500', label: t('adminI18n.statusPartial') },
    missing: { icon: X, className: 'text-red-400', label: t('adminI18n.statusMissing') }
  } as const;
  const item = map[status];
  const Icon = item.icon;
  return (
    <span className={`inline-flex items-center gap-1 ${item.className}`} title={item.label} aria-label={item.label}>
      <Icon size={13} />
    </span>
  );
}

function EntityEditForm({
  entity,
  locales,
  defaultLocale,
  values,
  onSuccess
}: {
  entity: AdminTranslationEntity;
  locales: LocaleConfig[];
  defaultLocale: string;
  values: AdminTranslationValues;
  onSuccess: () => void;
}) {
  const { t } = useI18n();
  const [state, action, pending] = useActionState(saveTranslationEntityAction, {});
  const transLocales = locales.filter((item) => item.code !== defaultLocale);
  const firstIncomplete =
    transLocales.find((item) => statusFor(entity, item.code, values) !== 'complete') ??
    transLocales[0];
  const [active, setActive] = useState(firstIncomplete?.code ?? defaultLocale);

  useEffect(() => {
    if (state.success) onSuccess();
  }, [state.success, onSuccess]);

  const statuses: Record<string, TranslationStatus> = {};
  for (const loc of transLocales) {
    statuses[loc.code] = statusFor(entity, loc.code, values);
  }

  const copyFields = entity.fields.map((field) => ({
    source: `source-${field.field}`,
    field: field.field
  }));

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="entityType" value={entity.entityType} />
      <input type="hidden" name="entityId" value={entity.entityId} />
      {entity.fields.map((field) => (
        <input
          key={field.field}
          type="hidden"
          name={`source-${field.field}`}
          value={sourceText(field.source)}
          readOnly
        />
      ))}

      {transLocales.length === 0 ? (
        <p className="text-sm text-gray-500">{t('adminTranslations.noTranslationLocales')}</p>
      ) : (
        <LocaleTabs
          locales={locales}
          value={active}
          onChange={setActive}
          statuses={statuses}
          sourceLocale={defaultLocale}
        >
          <LocaleTabPanel code={defaultLocale}>
            <div className="space-y-3">
              {entity.fields.map((field) => (
                <div key={field.field}>
                  <Label>
                    {t(field.labelKey)}{' '}
                    <span className="text-[10px] font-normal text-gray-400">
                      {t('adminI18n.source')}
                    </span>
                  </Label>
                  <p className="mt-1 whitespace-pre-wrap rounded border border-gray-100 bg-gray-50 p-2 text-xs text-gray-700">
                    {sourceText(field.source) || '—'}
                  </p>
                </div>
              ))}
            </div>
          </LocaleTabPanel>
          {transLocales.map((loc) => {
            const dir = loc.direction === 'rtl' ? 'rtl' : 'ltr';
            return (
              <LocaleTabPanel key={loc.code} code={loc.code}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-gray-500">
                    {t('adminI18n.fallbackHint')}
                  </p>
                  <CopySourceButton targetLocale={loc.code} fields={copyFields} />
                </div>
                <div className="space-y-3">
                  {entity.fields.map((field) => {
                    const raw =
                      values[
                        translationValueKey(
                          entity.entityType,
                          entity.entityId,
                          field.field,
                          loc.code
                        )
                      ];
                    const value =
                      field.kind === 'list'
                        ? asStringArray(raw).join('\n')
                        : typeof raw === 'string'
                          ? raw
                          : '';
                    const id = `field-${entity.entityType}-${entity.entityId}-${loc.code}-${field.field}`;
                    const name = `tr.${loc.code}.${field.field}`;
                    return (
                      <div key={field.field}>
                        <Label htmlFor={id}>
                          {t(field.labelKey)} · {loc.nativeLabel}
                        </Label>
                        {field.kind === 'text' ? (
                          <input
                            id={id}
                            name={name}
                            defaultValue={value}
                            maxLength={field.max}
                            placeholder={t('adminI18n.fallbackHint')}
                            lang={loc.code}
                            dir={dir}
                            className="mt-1 w-full rounded-md border border-input bg-transparent px-3 py-1.5 text-sm"
                          />
                        ) : (
                          <textarea
                            id={id}
                            name={name}
                            rows={field.kind === 'html' ? 6 : 4}
                            defaultValue={value}
                            placeholder={t('adminI18n.fallbackHint')}
                            lang={loc.code}
                            dir={dir}
                            className={`mt-1 w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm ${
                              field.kind === 'html' ? 'font-mono text-xs' : ''
                            }`}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </LocaleTabPanel>
            );
          })}
        </LocaleTabs>
      )}

      {state.error && <p className="text-xs text-red-600">{state.error}</p>}

      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? moduleT('shared.savingNow') : t('adminTranslations.save')}
        </Button>
      </div>
    </form>
  );
}

function ImportExportPanel({
  entityType,
  locale
}: {
  entityType: string;
  locale: string;
}) {
  const { t } = useI18n();
  const [previewState, previewAction, previewPending] = useActionState<
    TranslationImportState,
    FormData
  >(previewTranslationImportAction, {});
  const [applyState, applyAction, applyPending] = useActionState<
    TranslationImportState,
    FormData
  >(applyTranslationImportAction, {});
  const [text, setText] = useState('');
  const [previewText, setPreviewText] = useState<string | null>(null);

  useEffect(() => {
    if (previewState.preview) setPreviewText(text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewState.preview]);

  const preview = previewState.preview ?? applyState.preview;
  const previewFresh =
    Boolean(previewState.preview) && previewText !== null && previewText === text;

  function exportHref(format: 'csv' | 'json') {
    const params = new URLSearchParams({ format });
    if (entityType !== 'all') params.set('entityType', entityType);
    if (locale !== 'all') params.set('locale', locale);
    return `/admin/translations/export?${params.toString()}`;
  }

  const replaceCounts = (template: string, data: { inserts: number; updates: number; deletes: number; unchanged: number; errors: number }) =>
    template
      .replace('{inserts}', String(data.inserts))
      .replace('{updates}', String(data.updates))
      .replace('{deletes}', String(data.deletes))
      .replace('{unchanged}', String(data.unchanged))
      .replace('{errors}', String(data.errors));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-gray-700">
          {t('adminTranslations.exportTitle')}
        </span>
        <a
          href={exportHref('csv')}
          download
          className={buttonVariants({ size: 'sm', variant: 'outline' })}
        >
          {t('adminTranslations.exportCsv')}
        </a>
        <a
          href={exportHref('json')}
          download
          className={buttonVariants({ size: 'sm', variant: 'outline' })}
        >
          {t('adminTranslations.exportJson')}
        </a>
      </div>

      <div className="space-y-3 rounded-md border border-gray-200 bg-gray-50 p-3">
        <p className="text-xs font-medium text-gray-700">
          {t('adminTranslations.importTitle')}
        </p>
        <p className="text-xs text-gray-500">{t('adminTranslations.importHint')}</p>
        <input
          type="file"
          accept=".csv,.json,text/csv,application/json"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            const content = await file.text();
            setText(content);
          }}
          className="block w-full text-xs text-gray-600 file:mr-2 file:rounded-md file:border file:border-gray-300 file:bg-white file:px-2 file:py-1 file:text-xs"
        />
        <textarea
          name="text"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setPreviewText(null);
          }}
          rows={5}
          placeholder={t('adminTranslations.importTextPlaceholder')}
          className="w-full rounded-md border border-gray-300 bg-white px-2.5 py-1.5 font-mono text-xs"
        />
        <div className="flex flex-wrap items-center gap-2">
          <form action={previewAction}>
            <input type="hidden" name="text" value={text} readOnly />
            <Button type="submit" size="sm" variant="outline" disabled={previewPending || !text.trim()}>
              {previewPending
                ? t('adminTranslations.importPreviewing')
                : t('adminTranslations.importPreview')}
            </Button>
          </form>
          <form action={applyAction}>
            <input type="hidden" name="text" value={text} readOnly />
            <Button
              type="submit"
              size="sm"
              disabled={applyPending || !previewFresh || Boolean(preview && preview.inserts + preview.updates + preview.deletes === 0)}
            >
              {applyPending
                ? t('adminTranslations.importApplying')
                : t('adminTranslations.importApply')}
            </Button>
          </form>
          {!previewFresh && text.trim() && (
            <span className="text-xs text-gray-400">
              {t('adminTranslations.importPreviewFirst')}
            </span>
          )}
        </div>

        {previewState.error && (
          <p className="text-xs text-red-600">{previewState.error}</p>
        )}
        {applyState.error && (
          <p className="text-xs text-red-600">{applyState.error}</p>
        )}
        {applyState.success && (
          <p className="text-xs text-green-600">{applyState.success}</p>
        )}

        {preview && (
          <div className="space-y-2 rounded-md border border-gray-200 bg-white p-2 text-xs">
            <p className="font-medium text-gray-700">
              {replaceCounts(t('adminTranslations.importPreviewResult'), {
                inserts: preview.inserts,
                updates: preview.updates,
                deletes: preview.deletes,
                unchanged: preview.unchanged,
                errors: preview.errors.length
              })}
            </p>
            {preview.sample.length > 0 && (
              <table className="w-full border-collapse text-[11px]">
                <thead>
                  <tr className="text-left text-gray-500">
                    <th className="py-1 pr-2">{t('adminTranslations.entity')}</th>
                    <th className="py-1 pr-2">{t('adminTranslations.field')}</th>
                    <th className="py-1 pr-2">{t('adminTranslations.language')}</th>
                    <th className="py-1">{t('adminTranslations.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.sample.map((row, index) => (
                    <tr key={`${row.entityType}-${row.entityId}-${row.field}-${row.locale}-${index}`} className="border-t border-gray-100">
                      <td className="py-1 pr-2 font-mono">
                        {row.entityType}:{row.entityId}
                      </td>
                      <td className="py-1 pr-2 font-mono">{row.field}</td>
                      <td className="py-1 pr-2">{row.locale}</td>
                      <td className="py-1">{row.action}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {preview.errors.length > 0 && (
              <div>
                <p className="font-medium text-red-600">
                  {t('adminTranslations.importErrors')}
                </p>
                <ul className="mt-1 list-disc pl-4 text-red-500">
                  {preview.errors.slice(0, 10).map((error, index) => (
                    <li key={`${error.row}-${index}`}>
                      {error.row}: {error.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function TranslationCenter({
  locales,
  defaultLocale,
  entities,
  values,
  coverage
}: {
  locales: LocaleConfig[];
  defaultLocale: string;
  entities: AdminTranslationEntity[];
  values: AdminTranslationValues;
  coverage: CoverageRow[];
}) {
  const { t } = useI18n();
  const transLocales = locales.filter((item) => item.code !== defaultLocale);
  const [typeFilter, setTypeFilter] = useState<'all' | 'setting' | 'plan' | 'email_template'>('all');
  const [localeFilter, setLocaleFilter] = useState<string>('all');
  const [missingOnly, setMissingOnly] = useState(false);

  const rows = entities.filter((entity) => {
    if (typeFilter !== 'all' && entity.entityType !== typeFilter) return false;
    if (localeFilter !== 'all') {
      const status = statusFor(entity, localeFilter, values);
      if (status === 'complete') return false;
    }
    if (missingOnly) {
      const incomplete = transLocales.some(
        (loc) => statusFor(entity, loc.code, values) !== 'complete'
      );
      if (!incomplete) return false;
    }
    return true;
  });

  const typeLabel = (type: string) => {
    if (type === 'setting') return t('adminTranslations.typeSetting');
    if (type === 'plan') return t('adminTranslations.typePlan');
    if (type === 'email_template') return t('adminTranslations.typeEmailTemplate');
    return type;
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="mb-1 text-2xl font-medium">{t('adminTranslations.title')}</h1>
        <p className="text-sm text-gray-600">{t('adminTranslations.subtitle')}</p>
      </div>

      <div className="rounded-lg border border-gray-200 bg-white p-4">
        <h2 className="mb-2 text-sm font-medium text-gray-800">
          {t('adminTranslations.coverageTitle')}
        </h2>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {coverage.map((row) => (
            <div key={row.code} className="rounded-md border border-gray-100 bg-gray-50 p-2 text-xs">
              <div className="mb-1 flex items-center gap-1.5 font-medium text-gray-800">
                <span>{row.nativeLabel}</span>
                <span className="font-mono text-[10px] text-gray-400">{row.code}</span>
                {row.isSource && (
                  <span className="rounded bg-gray-200 px-1 py-0.5 text-[10px] text-gray-600">
                    {t('adminI18n.source')}
                  </span>
                )}
              </div>
              <div className="text-gray-600">
                {t('adminTranslations.coverageContent')}: {row.contentPct}% ({row.translated}/{row.total})
              </div>
              <div className="text-gray-600">
                {t('adminTranslations.coverageUi')}: {row.uiPct}% ({row.uiTranslated}/{row.uiTotal})
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-lg border border-gray-200 bg-white p-4">
        <div className="mb-3 flex flex-wrap items-end gap-3">
          <label className="text-xs">
            <span className="mb-1 block font-medium text-gray-700">
              {t('adminTranslations.entityType')}
            </span>
            <select
              value={typeFilter}
              onChange={(event) =>
                setTypeFilter(event.target.value as 'all' | 'setting' | 'plan' | 'email_template')
              }
              className="h-8 rounded-md border border-gray-300 bg-white px-2 text-xs"
            >
              <option value="all">{t('adminTranslations.allTypes')}</option>
              <option value="setting">{t('adminTranslations.typeSetting')}</option>
              <option value="plan">{t('adminTranslations.typePlan')}</option>
              <option value="email_template">{t('adminTranslations.typeEmailTemplate')}</option>
            </select>
          </label>
          <label className="text-xs">
            <span className="mb-1 block font-medium text-gray-700">
              {t('adminTranslations.language')}
            </span>
            <select
              value={localeFilter}
              onChange={(event) => setLocaleFilter(event.target.value)}
              className="h-8 rounded-md border border-gray-300 bg-white px-2 text-xs"
            >
              <option value="all">{t('adminTranslations.allLocales')}</option>
              {transLocales.map((loc) => (
                <option key={loc.code} value={loc.code}>
                  {loc.nativeLabel || loc.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex h-8 items-center gap-1.5 text-xs text-gray-700">
            <input
              type="checkbox"
              checked={missingOnly}
              onChange={(event) => setMissingOnly(event.target.checked)}
              className="h-3.5 w-3.5 rounded border-gray-300"
            />
            {t('adminTranslations.onlyMissing')}
          </label>
          <span className="ml-auto text-xs text-gray-400">
            {t('adminTranslations.entity')}: {rows.length} / {entities.length}
          </span>
        </div>

        {rows.length === 0 ? (
          <p className="py-6 text-center text-sm text-gray-500">
            {t('adminTranslations.noResults')}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-gray-200 text-left text-gray-600">
                  <th className="py-2 pr-3">{t('adminTranslations.entity')}</th>
                  <th className="py-2 pr-3">{t('adminTranslations.entityType')}</th>
                  {locales.map((loc) => (
                    <th key={loc.code} className="py-2 pr-3 whitespace-nowrap">
                      {loc.nativeLabel || loc.label}
                      {loc.code === defaultLocale && (
                        <span className="ml-1 rounded bg-gray-100 px-1 py-0.5 text-[10px] font-normal text-gray-500">
                          {t('adminI18n.source')}
                        </span>
                      )}
                    </th>
                  ))}
                  <th className="py-2">{t('adminTranslations.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((entity) => (
                  <tr key={entityKey(entity)} className="border-b border-gray-100 align-top">
                    <td className="py-2 pr-3">
                      <div className="font-medium text-gray-800">{entity.label}</div>
                      {entity.secondary && (
                        <div className="mt-0.5 max-w-[280px] truncate text-gray-400">
                          {entity.secondary}
                        </div>
                      )}
                    </td>
                    <td className="py-2 pr-3 text-gray-500">{typeLabel(entity.entityType)}</td>
                    {locales.map((loc) => {
                      if (loc.code === defaultLocale) {
                        return (
                          <td key={loc.code} className="py-2 pr-3">
                            <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-500">
                              {t('adminI18n.source')}
                            </span>
                          </td>
                        );
                      }
                      const status = statusFor(entity, loc.code, values);
                      const counts = computeFieldCounts(
                        entitySourceMap(entity),
                        translationMapFor(entity, loc.code, values)
                      );
                      return (
                        <td key={loc.code} className="py-2 pr-3 whitespace-nowrap">
                          <StatusCell status={status} />
                          {counts.total > 0 && (
                            <span className="ml-1 text-[10px] text-gray-400">
                              {counts.translated}/{counts.total}
                            </span>
                          )}
                        </td>
                      );
                    })}
                    <td className="py-2">
                      <AdminDialog
                        triggerLabel={t('adminTranslations.edit')}
                        title={t('adminTranslations.dialogTitle')}
                        subtitle={`${entity.entityType} · ${entity.entityId}`}
                        icon="pencil"
                        variant="outline"
                      >
                        {(onSuccess) => (
                          <EntityEditForm
                            entity={entity}
                            locales={locales}
                            defaultLocale={defaultLocale}
                            values={values}
                            onSuccess={onSuccess}
                          />
                        )}
                      </AdminDialog>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="rounded-lg border border-gray-200 bg-white p-4">
        <ImportExportPanel entityType={typeFilter} locale={localeFilter} />
      </div>
    </div>
  );
}
