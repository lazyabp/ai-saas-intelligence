'use client';

import { useI18n } from '@/components/locale-provider';

const inputClass = 'number-input';

const NUMERIC_FIELDS = [
  { name: 'monthlyRequests', key: 'monthlyRequests', defaultValue: '10000' },
  { name: 'inputTokens', key: 'inputTokens', defaultValue: '1000' },
  { name: 'outputTokens', key: 'outputTokens', defaultValue: '500' },
  { name: 'cachedInputTokens', key: 'cachedInputTokens', defaultValue: '' },
  { name: 'cacheWriteTokens', key: 'cacheWriteTokens', defaultValue: '' },
  { name: 'cacheHitRatio', key: 'cacheHitRatio', defaultValue: '' },
  { name: 'imageOutput', key: 'imageOutput', defaultValue: '' },
  { name: 'audioInput', key: 'audioInput', defaultValue: '' },
  { name: 'audioOutput', key: 'audioOutput', defaultValue: '' },
  { name: 'audioMinute', key: 'audioMinute', defaultValue: '' },
  { name: 'characters', key: 'characters', defaultValue: '' },
  { name: 'gpuSecond', key: 'gpuSecond', defaultValue: '' },
  { name: 'request', key: 'request', defaultValue: '1' }
] as const;

export function WorkloadFields({
  defaultConditions = '{}'
}: {
  defaultConditions?: string;
}) {
  const { t } = useI18n();
  return (
    <div className="space-y-3">
      <div className="pricing-fields">
        {NUMERIC_FIELDS.map((field) => (
          <label key={field.name} className="pricing-field-label">
            <span>{t(`pricingIntel.${field.key}`)}</span>
            <input
              id={`wl-${field.name}`}
              name={field.name}
              defaultValue={field.defaultValue}
              className={inputClass}
              inputMode="decimal"
            />
          </label>
        ))}
      </div>
      <label className="pricing-field-label">
        <span>{t('pricingIntel.requestConditions')}</span>
        <textarea
          id="wl-conditions"
          name="conditionsJson"
          rows={2}
          defaultValue={defaultConditions}
          className="pricing-textarea"
        />
      </label>
    </div>
  );
}

export function buildWorkloadFromForm(form: FormData) {
  const get = (key: string): string | undefined => {
    const v = form.get(key);
    if (typeof v !== 'string' || v.trim() === '') return undefined;
    return v.trim();
  };
  const conditionsText = get('conditionsJson') ?? '{}';
  const conditions = JSON.parse(conditionsText) as Record<string, unknown>;
  return {
    monthlyRequests: get('monthlyRequests') ?? '1',
    inputTokens: get('inputTokens') ?? '0',
    outputTokens: get('outputTokens') ?? '0',
    cachedInputTokens: get('cachedInputTokens'),
    cacheWriteTokens: get('cacheWriteTokens'),
    cacheHitRatio: get('cacheHitRatio'),
    imageOutput: get('imageOutput'),
    audioInput: get('audioInput'),
    audioOutput: get('audioOutput'),
    audioMinute: get('audioMinute'),
    characters: get('characters'),
    gpuSecond: get('gpuSecond'),
    request: get('request') ?? '1',
    conditions
  };
}
