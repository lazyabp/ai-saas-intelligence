'use client';

import { useActionState, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AdminDialog } from '@/components/intelligence/admin-dialog';
import { useI18n } from '@/components/locale-provider';
import { saveLocaleAction } from '@/app/(admin)/admin/language-actions';

export type LanguageFormValues = {
  code: string;
  label: string;
  nativeLabel: string;
  direction: string;
  enabled: boolean;
  isDefault: boolean;
  fallbackCode: string | null;
  sortOrder: number;
};

function LanguageForm({
  locale,
  allCodes,
  onSuccess
}: {
  locale?: LanguageFormValues;
  allCodes: string[];
  onSuccess?: () => void;
}) {
  const { t } = useI18n();
  const [state, action, pending] = useActionState(saveLocaleAction, {});
  const [isDefault, setIsDefault] = useState(locale?.isDefault ?? false);
  const [enabled, setEnabled] = useState(locale?.enabled ?? true);

  useEffect(() => {
    if (state.success) onSuccess?.();
  }, [state.success, onSuccess]);

  const fallbackOptions = allCodes.filter((code) => code !== locale?.code);

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="mode" value={locale ? 'edit' : 'create'} />
      {locale ? (
        <input type="hidden" name="code" value={locale.code} />
      ) : (
        <div>
          <Label htmlFor="locale-code">{t('adminLanguages.code')}</Label>
          <Input
            id="locale-code"
            name="code"
            required
            maxLength={16}
            placeholder="ja"
            className="h-9"
          />
          <p className="mt-1 text-xs text-gray-500">{t('adminLanguages.codeHint')}</p>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <Label htmlFor={`locale-label-${locale?.code ?? 'new'}`}>
            {t('adminLanguages.label')}
          </Label>
          <Input
            id={`locale-label-${locale?.code ?? 'new'}`}
            name="label"
            required
            maxLength={64}
            defaultValue={locale?.label ?? ''}
            className="h-9"
          />
        </div>
        <div>
          <Label htmlFor={`locale-native-${locale?.code ?? 'new'}`}>
            {t('adminLanguages.nativeLabel')}
          </Label>
          <Input
            id={`locale-native-${locale?.code ?? 'new'}`}
            name="nativeLabel"
            required
            maxLength={64}
            defaultValue={locale?.nativeLabel ?? ''}
            className="h-9"
          />
        </div>
        <div>
          <Label htmlFor={`locale-direction-${locale?.code ?? 'new'}`}>
            {t('adminLanguages.direction')}
          </Label>
          <select
            id={`locale-direction-${locale?.code ?? 'new'}`}
            name="direction"
            defaultValue={locale?.direction ?? 'ltr'}
            className="flex h-9 w-full rounded-md border border-gray-200 bg-white px-2 text-sm"
          >
            <option value="ltr">{t('adminLanguages.ltr')}</option>
            <option value="rtl">{t('adminLanguages.rtl')}</option>
          </select>
        </div>
        <div>
          <Label htmlFor={`locale-fallback-${locale?.code ?? 'new'}`}>
            {t('adminLanguages.fallback')}
          </Label>
          <select
            id={`locale-fallback-${locale?.code ?? 'new'}`}
            name="fallbackCode"
            defaultValue={locale?.fallbackCode ?? ''}
            className="flex h-9 w-full rounded-md border border-gray-200 bg-white px-2 text-sm"
          >
            <option value="">{t('adminLanguages.noFallback')}</option>
            {fallbackOptions.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        </div>
        <div>
          <Label htmlFor={`locale-sort-${locale?.code ?? 'new'}`}>
            {t('adminLanguages.sortOrder')}
          </Label>
          <Input
            id={`locale-sort-${locale?.code ?? 'new'}`}
            name="sortOrder"
            type="number"
            defaultValue={locale?.sortOrder ?? allCodes.length}
            className="h-9"
          />
        </div>
        <div className="flex flex-col justify-center gap-2 pt-4 sm:pt-5">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              name="enabled"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
              className="h-4 w-4 rounded border-gray-300"
            />
            {t('adminLanguages.enabled')}
          </label>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              name="isDefault"
              checked={isDefault}
              onChange={(event) => {
                setIsDefault(event.target.checked);
                if (event.target.checked) setEnabled(true);
              }}
              className="mt-0.5 h-4 w-4 rounded border-gray-300"
            />
            <span>
              <span className="block">{t('adminLanguages.defaultBadge')}</span>
              <span className="block text-xs text-gray-500">
                {t('adminLanguages.defaultHint')}
              </span>
            </span>
          </label>
        </div>
      </div>

      {state.error && <p className="text-xs text-red-600">{state.error}</p>}

      <div className="flex justify-end">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? t('shared.savingNow') : t('adminLanguages.save')}
        </Button>
      </div>
    </form>
  );
}

export function AddLanguageDialog({ allCodes }: { allCodes: string[] }) {
  const { t } = useI18n();
  return (
    <AdminDialog
      triggerLabel={t('adminLanguages.addLanguage')}
      title={t('adminLanguages.addLanguage')}
      icon="plus"
    >
      {(onSuccess) => <LanguageForm allCodes={allCodes} onSuccess={onSuccess} />}
    </AdminDialog>
  );
}

export function LanguageRowActions({
  locale,
  allCodes
}: {
  locale: LanguageFormValues;
  allCodes: string[];
}) {
  const { t } = useI18n();
  return (
    <AdminDialog
      triggerLabel={t('adminLanguages.editLanguage')}
      title={t('adminLanguages.editLanguage')}
      subtitle={locale.code}
      icon="pencil"
      variant="outline"
    >
      {(onSuccess) => (
        <LanguageForm locale={locale} allCodes={allCodes} onSuccess={onSuccess} />
      )}
    </AdminDialog>
  );
}
