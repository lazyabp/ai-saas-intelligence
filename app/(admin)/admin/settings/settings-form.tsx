'use client';

import { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { saveSettings } from '../actions';
import { t } from '@/components/locale-provider';

type ActionState = { error?: string; success?: string };

export function SettingsForm({
  siteName,
  siteNameZh,
  announcement,
  announcementZh,
  signupEnabled,
  homeTitle,
  homeTitleZh,
  homeKeywords,
  homeKeywordsZh,
  homeDescription,
  homeDescriptionZh
}: {
  siteName: string;
  siteNameZh: string;
  announcement: string;
  announcementZh: string;
  signupEnabled: boolean;
  homeTitle: string;
  homeTitleZh: string;
  homeKeywords: string;
  homeKeywordsZh: string;
  homeDescription: string;
  homeDescriptionZh: string;
}) {
  const [state, action, isPending] = useActionState<ActionState, FormData>(
    saveSettings,
    {}
  );

  return (
    <form action={action} className="space-y-5">
      <div className="grid sm:grid-cols-2 gap-4">
        <div>
          <Label htmlFor="siteName">{t('adminSettings.siteName')} (EN)</Label>
          <Input
            id="siteName"
            name="siteName"
            defaultValue={siteName}
            maxLength={60}
            required
          />
        </div>
        <div>
          <Label htmlFor="siteNameZh">
            {t('adminSettings.siteName')} ({t('adminSettings.chinese')})
          </Label>
          <Input
            id="siteNameZh"
            name="siteNameZh"
            defaultValue={siteNameZh}
            maxLength={60}
            placeholder={t('adminSettings.zhFallbackHint')}
          />
        </div>
      </div>

      <div className="grid sm:grid-cols-2 gap-4">
        <div>
          <Label htmlFor="announcement">{t('adminSettings.announcement')} (EN)</Label>
          <Input
            id="announcement"
            name="announcement"
            defaultValue={announcement}
            maxLength={280}
            placeholder={t('adminSettings.announcementPlaceholder')}
          />
        </div>
        <div>
          <Label htmlFor="announcementZh">
            {t('adminSettings.announcement')} ({t('adminSettings.chinese')})
          </Label>
          <Input
            id="announcementZh"
            name="announcementZh"
            defaultValue={announcementZh}
            maxLength={280}
            placeholder={t('adminSettings.zhFallbackHint')}
          />
        </div>
      </div>

      <div>
        <Label htmlFor="signupEnabled">{t('adminSettings.signupEnabled')}</Label>
        <select
          id="signupEnabled"
          name="signupEnabled"
          defaultValue={signupEnabled ? 'true' : 'false'}
          className="flex h-10 w-full max-w-xs rounded-md border border-input bg-transparent px-3 text-sm"
        >
          <option value="true">{t('adminSettings.enabled')}</option>
          <option value="false">{t('adminSettings.disabled')}</option>
        </select>
      </div>

      <hr className="border-gray-100" />

      <div>
        <h3 className="text-sm font-medium text-gray-800 mb-1">
          {t('adminSettings.homepageSeo')}
        </h3>
        <p className="text-xs text-gray-500 mb-4">
          {t('adminSettings.homepageSeoHint')} {t('adminSettings.zhFallbackHint')}
        </p>

        <div className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="homeTitle">{t('adminSettings.homeTitle')} (EN)</Label>
              <Input
                id="homeTitle"
                name="homeTitle"
                defaultValue={homeTitle}
                maxLength={120}
                required
                placeholder={t('adminSettings.homeTitlePlaceholder')}
              />
            </div>
            <div>
              <Label htmlFor="homeTitleZh">
                {t('adminSettings.homeTitle')} ({t('adminSettings.chinese')})
              </Label>
              <Input
                id="homeTitleZh"
                name="homeTitleZh"
                defaultValue={homeTitleZh}
                maxLength={120}
                placeholder={t('adminSettings.zhFallbackHint')}
              />
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="homeKeywords">{t('adminSettings.homeKeywords')} (EN)</Label>
              <Input
                id="homeKeywords"
                name="homeKeywords"
                defaultValue={homeKeywords}
                maxLength={280}
                placeholder={t('adminSettings.homeKeywordsPlaceholder')}
              />
            </div>
            <div>
              <Label htmlFor="homeKeywordsZh">
                {t('adminSettings.homeKeywords')} ({t('adminSettings.chinese')})
              </Label>
              <Input
                id="homeKeywordsZh"
                name="homeKeywordsZh"
                defaultValue={homeKeywordsZh}
                maxLength={280}
                placeholder={t('adminSettings.zhFallbackHint')}
              />
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <Label htmlFor="homeDescription">
                {t('adminSettings.homeDescription')} (EN)
              </Label>
              <textarea
                id="homeDescription"
                name="homeDescription"
                rows={3}
                defaultValue={homeDescription}
                maxLength={280}
                placeholder={t('adminSettings.homeDescriptionPlaceholder')}
                className="flex w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm"
              />
            </div>
            <div>
              <Label htmlFor="homeDescriptionZh">
                {t('adminSettings.homeDescription')} ({t('adminSettings.chinese')})
              </Label>
              <textarea
                id="homeDescriptionZh"
                name="homeDescriptionZh"
                rows={3}
                defaultValue={homeDescriptionZh}
                maxLength={280}
                placeholder={t('adminSettings.zhFallbackHint')}
                className="flex w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm"
              />
            </div>
          </div>
        </div>
      </div>

      {state?.error && <p className="text-sm text-red-500">{state.error}</p>}
      {state?.success && (
        <p className="text-sm text-green-600">{state.success}</p>
      )}

      <Button type="submit" disabled={isPending}>
        {isPending ? t('shared.savingNow') : t('adminSettings.save')}
      </Button>
    </form>
  );
}
