'use client';

import { useActionState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { saveSettings } from '../actions';
import { t } from '@/lib/i18n';

type ActionState = { error?: string; success?: string };

export function SettingsForm({
  siteName,
  announcement,
  signupEnabled,
  homeTitle,
  homeKeywords,
  homeDescription
}: {
  siteName: string;
  announcement: string;
  signupEnabled: boolean;
  homeTitle: string;
  homeKeywords: string;
  homeDescription: string;
}) {
  const [state, action, isPending] = useActionState<ActionState, FormData>(
    saveSettings,
    {}
  );

  return (
    <form action={action} className="space-y-5">
      <div>
        <Label htmlFor="siteName">{t('adminSettings.siteName')}</Label>
        <Input
          id="siteName"
          name="siteName"
          defaultValue={siteName}
          maxLength={60}
          required
        />
      </div>

      <div>
        <Label htmlFor="announcement">{t('adminSettings.announcement')}</Label>
        <Input
          id="announcement"
          name="announcement"
          defaultValue={announcement}
          maxLength={280}
          placeholder={t('adminSettings.announcementPlaceholder')}
        />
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
          {t('adminSettings.homepageSeoHint')}
        </p>

        <div className="space-y-4">
          <div>
            <Label htmlFor="homeTitle">{t('adminSettings.homeTitle')}</Label>
            <Input
              id="homeTitle"
              name="homeTitle"
              defaultValue={homeTitle}
              maxLength={120}
              required
              placeholder={t('adminSettings.homeTitlePlaceholder')}
            />
            <p className="text-xs text-gray-500 mt-1">
              {t('adminSettings.homeTitleHint')}
            </p>
          </div>

          <div>
            <Label htmlFor="homeKeywords">{t('adminSettings.homeKeywords')}</Label>
            <Input
              id="homeKeywords"
              name="homeKeywords"
              defaultValue={homeKeywords}
              maxLength={280}
              placeholder={t('adminSettings.homeKeywordsPlaceholder')}
            />
            <p className="text-xs text-gray-500 mt-1">
              {t('adminSettings.homeKeywordsHint')}
            </p>
          </div>

          <div>
            <Label htmlFor="homeDescription">{t('adminSettings.homeDescription')}</Label>
            <textarea
              id="homeDescription"
              name="homeDescription"
              rows={3}
              defaultValue={homeDescription}
              maxLength={280}
              placeholder={t('adminSettings.homeDescriptionPlaceholder')}
              className="flex w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm"
            />
            <p className="text-xs text-gray-500 mt-1">
              {t('adminSettings.homeDescriptionHint')}
            </p>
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
