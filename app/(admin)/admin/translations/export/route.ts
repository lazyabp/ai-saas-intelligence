import { NextResponse } from 'next/server';
import { getUser } from '@/lib/db/queries';
import { getEnabledLocales } from '@/lib/i18n-registry';
import { loadTranslationRows } from '@/lib/i18n-translations';
import { TRANSLATABLE, type TranslatableEntityType } from '@/lib/i18n-entities';
import { toTranslationCsv, type TranslationRecord } from '@/lib/i18n-csv';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const admin = await getUser();
  if (!admin || admin.platformRole !== 'admin') {
    return NextResponse.json({ error: 'FORBIDDEN' }, { status: 403 });
  }

  const url = new URL(request.url);
  const format = url.searchParams.get('format') === 'json' ? 'json' : 'csv';
  const entityTypeParam = url.searchParams.get('entityType');
  const localeParam = url.searchParams.get('locale');

  const enabled = await getEnabledLocales();
  const enabledCodes = enabled.map((item) => item.code);
  const localeFilter =
    localeParam && enabledCodes.includes(localeParam) ? localeParam : null;
  const entityTypes: TranslatableEntityType[] =
    entityTypeParam && entityTypeParam in TRANSLATABLE
      ? [entityTypeParam as TranslatableEntityType]
      : (Object.keys(TRANSLATABLE) as TranslatableEntityType[]);

  const records: TranslationRecord[] = [];
  for (const entityType of entityTypes) {
    const rows = await loadTranslationRows({
      entityType,
      locales: localeFilter ? [localeFilter] : enabledCodes
    });
    rows.sort(
      (a, b) =>
        a.entityId.localeCompare(b.entityId) ||
        a.field.localeCompare(b.field) ||
        a.locale.localeCompare(b.locale)
    );
    for (const row of rows) {
      records.push({
        entity_type: entityType,
        entity_id: row.entityId,
        field: row.field,
        locale: row.locale,
        value: row.value
      });
    }
  }

  const stamp = new Date().toISOString().slice(0, 10);
  const headers = new Headers();
  headers.set('cache-control', 'no-store');

  if (format === 'json') {
    headers.set('content-type', 'application/json; charset=utf-8');
    headers.set(
      'content-disposition',
      `attachment; filename="translations-${stamp}.json"`
    );
    return new NextResponse(JSON.stringify(records, null, 2), {
      status: 200,
      headers
    });
  }

  headers.set('content-type', 'text/csv; charset=utf-8');
  headers.set(
    'content-disposition',
    `attachment; filename="translations-${stamp}.csv"`
  );
  return new NextResponse(toTranslationCsv(records), {
    status: 200,
    headers
  });
}
