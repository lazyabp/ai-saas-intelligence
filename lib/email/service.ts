import 'server-only';
import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '@/lib/db/drizzle';
import {
  emailLogs,
  emailTemplates,
  teamMembers,
  translations as translationsTable,
  users,
  type EmailTemplate,
  type NewTranslation
} from '@/lib/db/schema';
import type { Locale } from '@/lib/i18n';
import { getTranslator } from '@/lib/i18n-dictionary';
import { getFallbackChain, resolveLocale } from '@/lib/i18n-registry';
import {
  loadTranslationRows,
  loadTranslations,
  translateEntityValue,
  writeTranslationValue
} from '@/lib/i18n-translations';
import { getAppSettings } from '@/lib/settings';
import { isResendConfigured, sendResendEmail } from './resend';
import {
  EMAIL_TEMPLATE_BY_CODE,
  EMAIL_TEMPLATE_DEFAULTS,
  renderTemplateText,
  wrapEmailHtml
} from './templates';
import { EMAIL_TEMPLATE_TRANSLATIONS } from './template-translations';

export function appUrl(path: string): string {
  const base = (process.env.BASE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

export async function defaultVariables(): Promise<Record<string, string>> {
  const { siteName } = await getAppSettings();
  return {
    appName: siteName,
    dashboardUrl: appUrl('/dashboard'),
    loginUrl: appUrl('/sign-in'),
    signInUrl: appUrl('/sign-in'),
    pricingUrl: appUrl('/pricing'),
    homeUrl: appUrl('/')
  };
}

/** Idempotently create default email templates and their translation rows. */
export async function seedEmailTemplates(): Promise<void> {
  for (const item of EMAIL_TEMPLATE_DEFAULTS) {
    await db
      .insert(emailTemplates)
      .values({
        code: item.code,
        name: item.name,
        description: item.description,
        subjectEn: item.subjectEn,
        bodyEn: item.bodyEn,
        enabled: true
      })
      .onConflictDoNothing({ target: emailTemplates.code });
  }

  const codes = EMAIL_TEMPLATE_DEFAULTS.map((item) => item.code);
  const rows = await db
    .select({ id: emailTemplates.id, code: emailTemplates.code })
    .from(emailTemplates)
    .where(inArray(emailTemplates.code, codes));

  const values: NewTranslation[] = [];
  for (const row of rows) {
    const byLocale = EMAIL_TEMPLATE_TRANSLATIONS[row.code];
    if (!byLocale) continue;
    for (const [locale, fields] of Object.entries(byLocale)) {
      if (fields.subject) {
        values.push({
          entityType: 'email_template',
          entityId: String(row.id),
          field: 'subject',
          locale,
          value: fields.subject
        });
      }
      if (fields.body) {
        values.push({
          entityType: 'email_template',
          entityId: String(row.id),
          field: 'body',
          locale,
          value: fields.body
        });
      }
    }
  }
  if (values.length > 0) {
    await db
      .insert(translationsTable)
      .values(values)
      .onConflictDoNothing({
        target: [
          translationsTable.entityType,
          translationsTable.entityId,
          translationsTable.field,
          translationsTable.locale
        ]
      });
  }
}

export async function listEmailTemplates(): Promise<EmailTemplate[]> {
  await seedEmailTemplates();
  return db.select().from(emailTemplates).orderBy(emailTemplates.id);
}

export type EmailTemplateWithTranslations = EmailTemplate & {
  subjectZh: string;
  bodyZh: string;
};

/** Admin view: English source columns plus raw zh translations from the translations table. */
export async function listEmailTemplatesWithTranslations(): Promise<
  EmailTemplateWithTranslations[]
> {
  const templates = await listEmailTemplates();
  if (templates.length === 0) return [];
  const map = await loadTranslations({
    entityType: 'email_template',
    entityIds: templates.map((template) => template.id),
    fields: ['subject', 'body'],
    locales: ['zh']
  });
  const text = (id: number, field: string): string => {
    const value = map.get(`${id}.${field}`);
    return typeof value === 'string' ? value : '';
  };
  return templates.map((template) => ({
    ...template,
    subjectZh: text(template.id, 'subject'),
    bodyZh: text(template.id, 'body')
  }));
}

export type EmailTemplateAdminRow = EmailTemplate & {
  /** Raw (non-fallback) translations per locale: subject/body. */
  translations: Record<string, { subject: string; body: string }>;
};

/** Admin editor view: English source columns plus every locale's raw subject/body. */
export async function listEmailTemplatesForAdmin(
  locales: string[]
): Promise<EmailTemplateAdminRow[]> {
  const templates = await listEmailTemplates();
  const translations: Record<number, Record<string, { subject: string; body: string }>> = {};
  await Promise.all(templates.map(async (template) => {
    translations[template.id] = {};
    for (const locale of locales) {
      translations[template.id][locale] = { subject: '', body: '' };
    }
  }));
  if (templates.length > 0 && locales.length > 0) {
    const rows = await loadTranslationRows({
      entityType: 'email_template',
      entityIds: templates.map((template) => template.id),
      fields: ['subject', 'body'],
      locales
    });
    for (const row of rows) {
      const id = Number(row.entityId);
      const bucket = translations[id]?.[row.locale];
      if (!bucket) continue;
      if (row.field === 'subject' && typeof row.value === 'string') {
        bucket.subject = row.value;
      } else if (row.field === 'body' && typeof row.value === 'string') {
        bucket.body = row.value;
      }
    }
  }
  return templates.map((template) => ({
    ...template,
    translations: translations[template.id] ?? {}
  }));
}

export async function getEmailTemplate(code: string): Promise<EmailTemplate | null> {
  const [row] = await db
    .select()
    .from(emailTemplates)
    .where(eq(emailTemplates.code, code))
    .limit(1);
  return row ?? null;
}

export async function updateEmailTemplate(
  id: number,
  data: {
    name: string;
    description?: string | null;
    subjectEn: string;
    bodyEn: string;
    enabled: boolean;
    /** Raw per-locale subject/body; empty values delete the translation row. */
    translations?: Record<string, { subject?: string; body?: string }>;
    updatedBy?: number | null;
  }
): Promise<EmailTemplate | null> {
  const row = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(emailTemplates)
      .set({
        name: data.name,
        description: data.description ?? null,
        subjectEn: data.subjectEn,
        bodyEn: data.bodyEn,
        enabled: data.enabled,
        updatedAt: new Date()
      })
      .where(eq(emailTemplates.id, id))
      .returning();
    if (!updated) return null;
    for (const [locale, fields] of Object.entries(data.translations ?? {})) {
      if (fields.subject !== undefined) {
        await writeTranslationValue({
          entityType: 'email_template',
          entityId: id,
          field: 'subject',
          locale,
          value: fields.subject,
          updatedBy: data.updatedBy ?? null,
          executor: tx
        });
      }
      if (fields.body !== undefined) {
        await writeTranslationValue({
          entityType: 'email_template',
          entityId: id,
          field: 'body',
          locale,
          value: fields.body,
          updatedBy: data.updatedBy ?? null,
          executor: tx
        });
      }
    }
    return updated;
  });
  return row ?? null;
}

async function writeEmailLog(entry: {
  templateCode: string;
  locale: Locale;
  toEmail: string;
  subject: string;
  status: 'sent' | 'failed' | 'skipped';
  providerId?: string | null;
  error?: string | null;
}) {
  try {
    await db.insert(emailLogs).values(entry);
  } catch (err) {
    console.error('[email] Failed to write email log:', err);
  }
}

export type SendTemplateInput = {
  code: string;
  to: string;
  locale?: Locale;
  variables?: Record<string, unknown>;
  /** Bypass short-window duplicate suppression (used by admin test sends). */
  allowDuplicate?: boolean;
};

export type SendTemplateResult = {
  ok: boolean;
  status: 'sent' | 'failed' | 'skipped';
  providerId?: string;
  error?: string;
};

/** Never throws — callers must not have their core flow broken by email delivery. */
export async function sendTemplateEmail(input: SendTemplateInput): Promise<SendTemplateResult> {
  const locale: Locale = await resolveLocale(input.locale);
  const variables = { ...(await defaultVariables()), ...input.variables };
  const template = await getEmailTemplate(input.code).catch((err) => {
    console.error('[email] Failed to load template:', err);
    return null;
  });
  const builtin = EMAIL_TEMPLATE_BY_CODE.get(input.code);
  const builtinLocalized = (
    await getFallbackChain(locale)
  )
    .map((code) => EMAIL_TEMPLATE_TRANSLATIONS[input.code]?.[code])
    .find((item): item is { subject?: string; body?: string } => Boolean(item));

  let subjectSource: string | undefined;
  let bodySource: string | undefined;
  if (template) {
    const templateTranslations = await loadTranslations({
      entityType: 'email_template',
      entityIds: [template.id],
      fields: ['subject', 'body'],
      locale
    }).catch((err) => {
      console.error('[email] Failed to load template translations:', err);
      return new Map<string, unknown>();
    });
    subjectSource = translateEntityValue(
      templateTranslations,
      'email_template',
      template.id,
      'subject',
      template.subjectEn
    ) as string;
    bodySource = translateEntityValue(
      templateTranslations,
      'email_template',
      template.id,
      'body',
      template.bodyEn
    ) as string;
  } else {
    subjectSource = builtinLocalized?.subject ?? builtin?.subjectEn;
    bodySource = builtinLocalized?.body ?? builtin?.bodyEn;
  }

  if (!subjectSource || !bodySource) {
    const error = `Unknown email template: ${input.code}`;
    console.error('[email]', error);
    await writeEmailLog({
      templateCode: input.code,
      locale,
      toEmail: input.to,
      subject: '',
      status: 'failed',
      error
    });
    return { ok: false, status: 'failed', error };
  }

  const subject = renderTemplateText(subjectSource, variables);

  // Webhook retries and checkout success callbacks can both trigger the same
  // subscription notification. Suppress identical successful sends within 60s.
  if (!input.allowDuplicate) {
    const recent = await db
      .select({ id: emailLogs.id })
      .from(emailLogs)
      .where(
        and(
          eq(emailLogs.templateCode, input.code),
          eq(emailLogs.toEmail, input.to),
          eq(emailLogs.subject, subject),
          eq(emailLogs.status, 'sent'),
          gt(emailLogs.createdAt, new Date(Date.now() - 60_000))
        )
      )
      .limit(1)
      .catch((err) => {
        console.error('[email] Duplicate check failed:', err);
        return [];
      });
    if (recent.length > 0) {
      return { ok: true, status: 'skipped', error: 'Duplicate suppressed' };
    }
  }

  if (template && !template.enabled) {
    await writeEmailLog({
      templateCode: input.code,
      locale,
      toEmail: input.to,
      subject,
      status: 'skipped',
      error: 'Template disabled'
    });
    return { ok: false, status: 'skipped', error: 'Template disabled' };
  }
  if (!isResendConfigured()) {
    const error = 'Resend is not configured (RESEND_API_KEY / RESEND_FROM_EMAIL missing)';
    console.error('[email]', error);
    await writeEmailLog({
      templateCode: input.code,
      locale,
      toEmail: input.to,
      subject,
      status: 'failed',
      error
    });
    return { ok: false, status: 'failed', error };
  }

  const t = await getTranslator(locale);
  const html = wrapEmailHtml(
    renderTemplateText(bodySource, variables),
    String(variables.appName ?? 'API Intelligence'),
    locale,
    t('shared.emailFooter', 'This is an automated message. Please do not reply.')
  );
  try {
    const { id } = await sendResendEmail({ to: input.to, subject, html });
    await writeEmailLog({
      templateCode: input.code,
      locale,
      toEmail: input.to,
      subject,
      status: 'sent',
      providerId: id
    });
    return { ok: true, status: 'sent', providerId: id };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[email] Failed to send "${input.code}" to ${input.to}:`, err);
    await writeEmailLog({
      templateCode: input.code,
      locale,
      toEmail: input.to,
      subject,
      status: 'failed',
      error: message.slice(0, 1000)
    });
    return { ok: false, status: 'failed', error: message };
  }
}

export async function notifyUser(
  userId: number,
  code: string,
  variables?: Record<string, unknown>,
  locale?: Locale,
  options?: { allowDuplicate?: boolean }
): Promise<SendTemplateResult> {
  try {
    const [user] = await db
      .select({
        email: users.email,
        name: users.name,
        deletedAt: users.deletedAt,
        locale: users.locale
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!user || user.deletedAt) {
      return { ok: false, status: 'skipped', error: 'User not found or deleted' };
    }
    // 优先级：显式传入 → 用户偏好 users.locale → 默认语言
    const resolved = await resolveLocale(locale ?? user.locale);
    return await sendTemplateEmail({
      code,
      to: user.email,
      locale: resolved,
      allowDuplicate: options?.allowDuplicate,
      variables: {
        userName: user.name || user.email.split('@')[0],
        userEmail: user.email,
        ...variables
      }
    });
  } catch (err) {
    console.error(`[email] notifyUser(${userId}, ${code}) failed:`, err);
    return { ok: false, status: 'failed', error: err instanceof Error ? err.message : String(err) };
  }
}

/** Notify every owner of a team (used for billing / subscription events). */
export async function notifyTeamOwners(
  teamId: number,
  code: string,
  variables?: Record<string, unknown>,
  locale?: Locale
): Promise<void> {
  try {
    const rows = await db
      .select({ userId: users.id })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(
        and(
          eq(teamMembers.teamId, teamId),
          eq(teamMembers.role, 'owner'),
          isNull(users.deletedAt)
        )
      );
    await Promise.all(rows.map((r) => notifyUser(r.userId, code, variables, locale)));
  } catch (err) {
    console.error(`[email] notifyTeamOwners(${teamId}, ${code}) failed:`, err);
  }
}

export async function listEmailLogs(page = 1, pageSize = 20, status?: string) {
  const offset = (page - 1) * pageSize;
  const where =
    status && ['sent', 'failed', 'skipped'].includes(status)
      ? eq(emailLogs.status, status)
      : undefined;
  const rows = await db
    .select()
    .from(emailLogs)
    .where(where)
    .orderBy(desc(emailLogs.id))
    .limit(pageSize)
    .offset(offset);
  const [total] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(emailLogs)
    .where(where);
  return {
    rows,
    total: total?.count ?? 0,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil((total?.count ?? 0) / pageSize))
  };
}
