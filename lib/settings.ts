import 'server-only';
import { getSetting } from '@/lib/db/queries';

export const DEFAULT_SETTINGS = {
  siteName: 'Acme',
  announcement: '',
  signupEnabled: true,
  homeTitle: 'Build faster with Acme SaaS Starter',
  homeKeywords: 'saas, starter, nextjs, drizzle, stripe',
  homeDescription:
    'A production-ready Next.js SaaS starter with Stripe subscriptions, admin panel, and OAuth.'
};

export type AppSettings = typeof DEFAULT_SETTINGS;

export async function getAppSettings(): Promise<AppSettings> {
  const [siteName, announcement, signupEnabled, homeTitle, homeKeywords, homeDescription] =
    await Promise.all([
      getSetting<string>('siteName', DEFAULT_SETTINGS.siteName),
      getSetting<string>('announcement', DEFAULT_SETTINGS.announcement),
      getSetting<boolean>('signupEnabled', DEFAULT_SETTINGS.signupEnabled),
      getSetting<string>('homeTitle', DEFAULT_SETTINGS.homeTitle),
      getSetting<string>('homeKeywords', DEFAULT_SETTINGS.homeKeywords),
      getSetting<string>('homeDescription', DEFAULT_SETTINGS.homeDescription)
    ]);

  return {
    siteName: siteName || DEFAULT_SETTINGS.siteName,
    announcement,
    signupEnabled,
    homeTitle: homeTitle || DEFAULT_SETTINGS.homeTitle,
    homeKeywords,
    homeDescription
  };
}
