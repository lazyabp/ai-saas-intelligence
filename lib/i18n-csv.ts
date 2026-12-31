// CSV / JSON 导入导出解析（纯函数，供后台 action、导出路由与检查脚本共用）
// 规范列：entity_type, entity_id, field, locale, value

export type TranslationRecord = {
  entity_type: string;
  entity_id: string;
  field: string;
  locale: string;
  value: unknown;
};

const REQUIRED_COLUMNS = [
  'entity_type',
  'entity_id',
  'field',
  'locale',
  'value'
] as const;

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cell);
      cell = '';
      rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((item) => !(item.length === 1 && item[0].trim() === ''));
}

export function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function toCsv(rows: string[][]): string {
  return rows.map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
}

export function csvValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  return JSON.stringify(value);
}

export function translationRecordToCsvRow(record: TranslationRecord): string[] {
  return [
    record.entity_type,
    record.entity_id,
    record.field,
    record.locale,
    csvValue(record.value)
  ];
}

export function toTranslationCsv(records: TranslationRecord[]): string {
  const header = ['entity_type', 'entity_id', 'field', 'locale', 'value'];
  return toCsv([header, ...records.map(translationRecordToCsvRow)]);
}

function normalizeRecord(input: Record<string, unknown>): TranslationRecord | null {
  const entity_type = String(input.entity_type ?? input.entityType ?? '').trim();
  const entity_id = String(input.entity_id ?? input.entityId ?? '').trim();
  const field = String(input.field ?? '').trim();
  const locale = String(input.locale ?? '').trim();
  if (!entity_type || !entity_id || !field || !locale) return null;
  return {
    entity_type,
    entity_id,
    field,
    locale,
    value: input.value ?? ''
  };
}

export function parseTranslationImport(text: string): {
  rows: TranslationRecord[];
  errors: string[];
} {
  const errors: string[] = [];
  const trimmed = text.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return { rows: [], errors: ['Empty import payload.'] };

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      return {
        rows: [],
        errors: [`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`]
      };
    }
    const list = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === 'object' &&
          Array.isArray((parsed as { rows?: unknown }).rows)
        ? ((parsed as { rows: unknown[] }).rows)
        : null;
    if (!list) {
      return {
        rows: [],
        errors: ['JSON must be an array of {entity_type, entity_id, field, locale, value}.']
      };
    }
    const rows: TranslationRecord[] = [];
    list.forEach((item, index) => {
      if (!item || typeof item !== 'object') {
        errors.push(`Row ${index + 1}: must be an object.`);
        return;
      }
      const record = normalizeRecord(item as Record<string, unknown>);
      if (!record) {
        errors.push(`Row ${index + 1}: missing entity_type/entity_id/field/locale.`);
        return;
      }
      rows.push(record);
    });
    return { rows, errors };
  }

  const table = parseCsv(trimmed);
  if (table.length === 0) return { rows: [], errors: ['Empty import payload.'] };
  const header = table[0].map((cell) => cell.trim().toLowerCase());
  const columnIndex = new Map<string, number>();
  header.forEach((cell, index) => {
    if (!columnIndex.has(cell)) columnIndex.set(cell, index);
  });
  const missing = REQUIRED_COLUMNS.filter((column) => !columnIndex.has(column));
  if (missing.length > 0) {
    return {
      rows: [],
      errors: [`CSV header missing columns: ${missing.join(', ')}`]
    };
  }
  const rows: TranslationRecord[] = [];
  for (let r = 1; r < table.length; r += 1) {
    const cells = table[r];
    if (cells.every((cell) => cell.trim() === '')) continue;
    const get = (column: string) => cells[columnIndex.get(column) as number] ?? '';
    const record = normalizeRecord({
      entity_type: get('entity_type'),
      entity_id: get('entity_id'),
      field: get('field'),
      locale: get('locale'),
      value: get('value')
    });
    if (!record) {
      errors.push(`Row ${r + 1}: missing entity_type/entity_id/field/locale.`);
      continue;
    }
    rows.push(record);
  }
  return { rows, errors };
}
