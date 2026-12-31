// 翻译覆盖度与完成状态计算（客户端/服务端/检查脚本共用，纯函数）

export type TranslationStatus = 'complete' | 'partial' | 'missing';

export function isTranslationValueFilled(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) {
    return value.some((item) => typeof item === 'string' && item.trim() !== '');
  }
  return false;
}

/** 只有源文案非空的字段才算"需要翻译"的字段。 */
export function computeFieldCounts(
  source: Record<string, unknown>,
  translation: Record<string, unknown>
): { translated: number; total: number } {
  const required = Object.keys(source).filter((key) =>
    isTranslationValueFilled(source[key])
  );
  const translated = required.filter((key) =>
    isTranslationValueFilled(translation[key])
  ).length;
  return { translated, total: required.length };
}

export function computeTranslationStatus(
  source: Record<string, unknown>,
  translation: Record<string, unknown>
): TranslationStatus {
  const { translated, total } = computeFieldCounts(source, translation);
  if (total === 0 || translated === total) return 'complete';
  if (translated === 0) return 'missing';
  return 'partial';
}
