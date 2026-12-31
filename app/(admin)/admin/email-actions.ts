'use server';

import { z } from 'zod';
import { validatedActionWithAdmin, type ActionState } from '@/lib/auth/middleware';
import { isEnabledLocale } from '@/lib/i18n-registry';
import {
  appUrl,
  sendTemplateEmail,
  updateEmailTemplate
} from '@/lib/email/service';

const updateTemplateSchema = z.object({
  id: z.coerce.number().int().positive(),
  name: z.string().min(1).max(160),
  description: z.string().max(500).optional().default(''),
  subjectEn: z.string().min(1).max(255),
  bodyEn: z.string().min(1),
  subjectZh: z.string().min(1).max(255),
  bodyZh: z.string().min(1),
  enabled: z.preprocess(
    (value) => value === 'on' || value === 'true' || value === true,
    z.boolean()
  )
});

export const updateEmailTemplateAction: (
  prevState: ActionState,
  formData: FormData
) => Promise<ActionState> = validatedActionWithAdmin(
  updateTemplateSchema,
  async (data) => {
    const row = await updateEmailTemplate(data.id, {
      name: data.name,
      description: data.description || null,
      subjectEn: data.subjectEn,
      bodyEn: data.bodyEn,
      subjectZh: data.subjectZh,
      bodyZh: data.bodyZh,
      enabled: data.enabled
    });
    if (!row) return { error: 'Template not found.' };
    return { success: 'Template saved.' };
  }
);

const testEmailSchema = z.object({
  code: z.string().min(1).max(64),
  locale: z.string().trim().min(2).max(16),
  to: z.string().email()
});

export const sendTestEmailAction: (
  prevState: ActionState,
  formData: FormData
) => Promise<ActionState> = validatedActionWithAdmin(
  testEmailSchema,
  async (data) => {
    if (!(await isEnabledLocale(data.locale))) {
      return { error: 'Unsupported locale.' };
    }
    const result = await sendTemplateEmail({
      code: data.code,
      locale: data.locale,
      to: data.to,
      allowDuplicate: true,
      variables: {
        userName: 'Test User',
        userEmail: data.to,
        inviterName: 'Admin',
        teamName: 'Demo Team',
        planName: 'Plus',
        role: 'member',
        inviteUrl: appUrl('/sign-up')
      }
    });
    if (!result.ok) {
      return { error: result.error ?? 'Email delivery failed.' };
    }
    return { success: `Test email sent (${result.providerId ?? result.status}).` };
  }
);
