import { requireAdmin } from '@/lib/auth/middleware';
import { getServerT } from '@/lib/i18n-server';
import { getEnabledLocales } from '@/lib/i18n-registry';
import { getAppSettings } from '@/lib/settings';
import { listPlansForAdmin } from '@/lib/db/queries';
import { listEmailTemplates } from '@/lib/email/service';
import { getUiDictionaryCoverage } from '@/lib/i18n-dictionary';
import { TRANSLATABLE_SETTING_KEYS } from '@/lib/i18n-entities';
import { computeFieldCounts } from '@/lib/i18n-coverage';
import {
  SETTING_MAX_LENGTHS,
  loadAdminTranslationValues
} from '@/lib/i18n-admin';
import {
  entitySourceMap,
  translationValueKey,
  type AdminTranslationEntity
} from '@/lib/i18n-admin-types';
import {
  TranslationCenter,
  type CoverageRow
} from '@/components/intelligence/translation-center';

export const dynamic = 'force-dynamic';

export default async function AdminTranslationsPage() {
  const t = await getServerT();
  await requireAdmin();
  const locales = await getEnabledLocales();
  const defaultLocale = locales.find((item) => item.isDefault)?.code ?? 'en';
  const [appSettings, plans, templates] = await Promise.all([
    getAppSettings(),
    listPlansForAdmin(),
    listEmailTemplates()
  ]);

  const entities: AdminTranslationEntity[] = [];

  for (const key of TRANSLATABLE_SETTING_KEYS) {
    const source = appSettings[key];
    entities.push({
      entityType: 'setting',
      entityId: key,
      label: t(`adminSettings.${key}`),
      secondary: source,
      fields: [
        {
          field: 'value',
          labelKey: `adminSettings.${key}`,
          kind: 'text',
          source,
          max: SETTING_MAX_LENGTHS[key]
        }
      ]
    });
  }

  for (const plan of plans) {
    const features = Array.isArray(plan.features)
      ? plan.features.filter((item): item is string => typeof item === 'string')
      : [];
    entities.push({
      entityType: 'plan',
      entityId: String(plan.id),
      label: plan.name,
      secondary: `#${plan.id}`,
      fields: [
        {
          field: 'name',
          labelKey: 'adminPlans.planName',
          kind: 'text',
          source: plan.name,
          max: 50
        },
        {
          field: 'description',
          labelKey: 'adminPlans.planDescription',
          kind: 'text',
          source: plan.description ?? '',
          max: 500
        },
        {
          field: 'features',
          labelKey: 'adminPlans.planFeatures',
          kind: 'list',
          source: features
        }
      ]
    });
  }

  for (const template of templates) {
    entities.push({
      entityType: 'email_template',
      entityId: String(template.id),
      label: template.code,
      secondary: template.name,
      fields: [
        {
          field: 'subject',
          labelKey: 'adminMail.subject',
          kind: 'text',
          source: template.subjectEn,
          max: 255
        },
        {
          field: 'body',
          labelKey: 'adminMail.body',
          kind: 'html',
          source: template.bodyEn
        }
      ]
    });
  }

  const values = await loadAdminTranslationValues(
    ['setting', 'plan', 'email_template'],
    locales.map((item) => item.code)
  );

  const coverage: CoverageRow[] = locales.map((loc) => {
    const ui = getUiDictionaryCoverage(loc.code);
    let translated = 0;
    let total = 0;
    for (const entity of entities) {
      const source = entitySourceMap(entity);
      if (loc.code === defaultLocale) {
        const counts = computeFieldCounts(source, source);
        translated += counts.translated;
        total += counts.total;
        continue;
      }
      const translation: Record<string, unknown> = {};
      for (const field of entity.fields) {
        translation[field.field] =
          values[
            translationValueKey(
              entity.entityType,
              entity.entityId,
              field.field,
              loc.code
            )
          ];
      }
      const counts = computeFieldCounts(source, translation);
      translated += counts.translated;
      total += counts.total;
    }
    return {
      code: loc.code,
      nativeLabel: loc.nativeLabel || loc.label,
      isSource: loc.code === defaultLocale,
      translated,
      total,
      contentPct: total === 0 ? 100 : Math.round((translated / total) * 100),
      uiTranslated: ui.translated,
      uiTotal: ui.total,
      uiPct: ui.total === 0 ? 0 : Math.round((ui.translated / ui.total) * 100)
    };
  });

  return (
    <TranslationCenter
      locales={locales}
      defaultLocale={defaultLocale}
      entities={entities}
      values={values}
      coverage={coverage}
    />
  );
}
