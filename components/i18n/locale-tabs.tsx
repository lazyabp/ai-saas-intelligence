'use client';

import { createContext, useContext, useId, useState } from 'react';
import { Check, Copy, Minus, X } from 'lucide-react';
import type { LocaleConfig } from '@/lib/i18n';
import type { TranslationStatus } from '@/lib/i18n-coverage';
import { useI18n } from '@/components/locale-provider';

const LocaleTabsContext = createContext<{
  baseId: string;
  active: string;
} | null>(null);

function StatusIcon({ status }: { status: TranslationStatus }) {
  const { t } = useI18n();
  if (status === 'complete') {
    return (
      <span title={t('adminI18n.statusComplete')} aria-label={t('adminI18n.statusComplete')}>
        <Check size={12} className="text-green-600" />
      </span>
    );
  }
  if (status === 'partial') {
    return (
      <span title={t('adminI18n.statusPartial')} aria-label={t('adminI18n.statusPartial')}>
        <Minus size={12} className="text-amber-500" />
      </span>
    );
  }
  return (
    <span title={t('adminI18n.statusMissing')} aria-label={t('adminI18n.statusMissing')}>
      <X size={12} className="text-red-400" />
    </span>
  );
}

/**
 * 语言页签：由启用语言列表驱动，所有面板同时渲染（非激活面板用 hidden 隐藏），
 * 保证一个表单一次提交所有语言的内容。
 */
export function LocaleTabs({
  locales,
  value,
  onChange,
  statuses,
  sourceLocale,
  children
}: {
  locales: LocaleConfig[];
  value: string;
  onChange: (code: string) => void;
  statuses?: Partial<Record<string, TranslationStatus>>;
  sourceLocale: string;
  children: React.ReactNode;
}) {
  const baseId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const { t } = useI18n();
  return (
    <div>
      <div
        role="tablist"
        aria-label={t('adminI18n.tabsLabel')}
        className="mb-4 flex flex-wrap items-center gap-1 border-b border-gray-200"
      >
        {locales.map((loc) => {
          const active = loc.code === value;
          const status = statuses?.[loc.code];
          return (
            <button
              key={loc.code}
              type="button"
              role="tab"
              id={`${baseId}-tab-${loc.code}`}
              aria-selected={active}
              aria-controls={`${baseId}-panel-${loc.code}`}
              onClick={() => onChange(loc.code)}
              className={`-mb-px flex items-center gap-1.5 rounded-t-md border-b-2 px-3 py-2 text-xs font-medium transition-colors ${
                active
                  ? 'border-gray-900 text-gray-900'
                  : 'border-transparent text-gray-500 hover:text-gray-900'
              }`}
            >
              <span>{loc.nativeLabel || loc.label}</span>
              {loc.code === sourceLocale ? (
                <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-normal text-gray-500">
                  {t('adminI18n.source')}
                </span>
              ) : status ? (
                <StatusIcon status={status} />
              ) : null}
            </button>
          );
        })}
      </div>
      <LocaleTabsContext.Provider value={{ baseId, active: value }}>
        {children}
      </LocaleTabsContext.Provider>
    </div>
  );
}

export function LocaleTabPanel({
  code,
  children
}: {
  code: string;
  children: React.ReactNode;
}) {
  const ctx = useContext(LocaleTabsContext);
  if (!ctx) return <>{children}</>;
  const active = ctx.active === code;
  return (
    <div
      role="tabpanel"
      id={`${ctx.baseId}-panel-${code}`}
      aria-labelledby={`${ctx.baseId}-tab-${code}`}
      hidden={!active}
      className="space-y-4"
    >
      {children}
    </div>
  );
}

/**
 * 从源语言（默认语言）复制字段值到当前语言面板：
 * 源字段名 = source；目标字段名 = `tr.<targetLocale>.<field>`。
 */
export function CopySourceButton({
  targetLocale,
  fields
}: {
  targetLocale: string;
  fields: Array<{ source: string; field: string }>;
}) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  function handleCopy(event: React.MouseEvent<HTMLButtonElement>) {
    const form = event.currentTarget.closest('form');
    if (!form) return;
    for (const item of fields) {
      const sourceEl = form.elements.namedItem(item.source);
      const targetEl = form.elements.namedItem(`tr.${targetLocale}.${item.field}`);
      if (
        (sourceEl instanceof HTMLInputElement ||
          sourceEl instanceof HTMLTextAreaElement) &&
        (targetEl instanceof HTMLInputElement ||
          targetEl instanceof HTMLTextAreaElement)
      ) {
        targetEl.value = sourceEl.value;
        targetEl.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex items-center gap-1 rounded-md border border-gray-200 bg-white px-2 py-1 text-xs text-gray-700 hover:bg-gray-50"
    >
      <Copy size={12} />
      {copied ? t('adminI18n.copied') : t('adminI18n.copyFromSource')}
    </button>
  );
}
