import 'server-only';
import { db } from '@/lib/db/drizzle';
import { settings } from '@/lib/db/schema';

export const DEFAULT_SETTINGS = {
  siteName: 'API Intelligence',
  siteNameZh: 'API Intelligence',
  announcement: '',
  announcementZh: '',
  signupEnabled: true,
  homeTitle: 'AI API Pricing & Cost Intelligence',
  homeTitleZh: 'AI API 定价与成本情报',
  homeKeywords: 'ai api pricing, model costs, llm comparison, cost calculator',
  homeKeywordsZh: 'AI API 定价, 模型成本, 大模型对比, 成本计算器',
  homeDescription:
    'Compare verified AI API pricing, inspect rate conditions, and estimate costs across providers and models.',
  homeDescriptionZh:
    '对比已核实的 AI API 定价、查看费率条件，并估算跨供应商与模型的调用成本。'
};

export type AppSettings = typeof DEFAULT_SETTINGS;

export async function getAppSettings(): Promise<AppSettings> {
  // Single query and no module-level cache: admin settings changes take effect
  // immediately on the next request, including in long-running production processes.
  const rows = await db.select().from(settings);
  const values = new Map(rows.map((row) => [row.key, row.value]));
  const text = (key: keyof AppSettings, fallback: string) => {
    const value = values.get(key);
    return typeof value === 'string' && value.trim() ? value : fallback;
  };
  const signupEnabled = values.get('signupEnabled');
  const announcement = values.get('announcement');
  const announcementZh = values.get('announcementZh');

  return {
    siteName: text('siteName', DEFAULT_SETTINGS.siteName),
    siteNameZh: text('siteNameZh', DEFAULT_SETTINGS.siteNameZh),
    announcement: typeof announcement === 'string' ? announcement : '',
    announcementZh: typeof announcementZh === 'string' ? announcementZh : '',
    signupEnabled:
      typeof signupEnabled === 'boolean'
        ? signupEnabled
        : signupEnabled !== 'false',
    homeTitle: text('homeTitle', DEFAULT_SETTINGS.homeTitle),
    homeTitleZh: text('homeTitleZh', DEFAULT_SETTINGS.homeTitleZh),
    homeKeywords: text('homeKeywords', DEFAULT_SETTINGS.homeKeywords),
    homeKeywordsZh: text('homeKeywordsZh', DEFAULT_SETTINGS.homeKeywordsZh),
    homeDescription: text('homeDescription', DEFAULT_SETTINGS.homeDescription),
    homeDescriptionZh: text(
      'homeDescriptionZh',
      DEFAULT_SETTINGS.homeDescriptionZh
    )
  };
}
