import type { Locale } from '@/lib/i18n';

export type EmailTemplateDefault = {
  code: string;
  name: string;
  description: string;
  variables: string[];
  subjectEn: string;
  bodyEn: string;
};

// 英文源文案（默认模板）。其它语言由 lib/email/template-translations.ts 在 seed 时写入 translations 表。
export const EMAIL_TEMPLATE_DEFAULTS: EmailTemplateDefault[] = [
  {
    code: 'welcome',
    name: 'Welcome / 注册欢迎',
    description: 'Sent when a new user creates an account.',
    variables: ['appName', 'userName', 'userEmail', 'dashboardUrl', 'pricingUrl'],
    subjectEn: 'Welcome to {{appName}}',
    bodyEn:
      '<p>Hi {{userName}},</p><p>Your {{appName}} account ({{userEmail}}) is ready. Explore verified AI API pricing, compare models, and estimate costs from one place.</p><p><a href="{{dashboardUrl}}">Go to dashboard</a> · <a href="{{pricingUrl}}">View plans</a></p>'
  },
  {
    code: 'team_invitation',
    name: 'Team invitation / 团队邀请',
    description: 'Sent to an invited teammate with a sign-up link.',
    variables: ['appName', 'inviterName', 'teamName', 'role', 'inviteUrl', 'signInUrl'],
    subjectEn: '{{inviterName}} invited you to {{teamName}} on {{appName}}',
    bodyEn:
      '<p>Hi there,</p><p><strong>{{inviterName}}</strong> invited you to join <strong>{{teamName}}</strong> as <strong>{{role}}</strong> on {{appName}}.</p><p><a href="{{inviteUrl}}">Accept invitation and create your account</a></p><p>Already have an account? <a href="{{signInUrl}}">Sign in</a> using the invited email address.</p>'
  },
  {
    code: 'password_changed',
    name: 'Password changed / 密码修改',
    description: 'Security notice sent after a password update.',
    variables: ['appName', 'userName', 'dashboardUrl', 'loginUrl'],
    subjectEn: 'Your {{appName}} password was changed',
    bodyEn:
      '<p>Hi {{userName}},</p><p>The password for your {{appName}} account was changed successfully. If this was not you, please reset your password immediately and contact support.</p><p><a href="{{loginUrl}}">Sign in</a> · <a href="{{dashboardUrl}}">Account settings</a></p>'
  },
  {
    code: 'account_updated',
    name: 'Account updated / 资料变更',
    description: 'Sent when account name or email is changed.',
    variables: ['appName', 'userName', 'userEmail', 'dashboardUrl'],
    subjectEn: 'Your {{appName}} account details were updated',
    bodyEn:
      '<p>Hi {{userName}},</p><p>Your account details were updated to <strong>{{userEmail}}</strong>. If you did not make this change, please contact support right away.</p><p><a href="{{dashboardUrl}}">Review account settings</a></p>'
  },
  {
    code: 'account_deleted',
    name: 'Account deleted / 账号注销',
    description: 'Confirmation sent after an account is deleted.',
    variables: ['appName', 'userName'],
    subjectEn: 'Your {{appName}} account has been deleted',
    bodyEn:
      '<p>Hi {{userName}},</p><p>Your {{appName}} account has been deleted and you have been signed out. We are sorry to see you go.</p>'
  },
  {
    code: 'team_member_removed',
    name: 'Team member removed / 成员移除',
    description: 'Sent to a member who was removed from a team.',
    variables: ['appName', 'userName', 'teamName', 'dashboardUrl'],
    subjectEn: 'You were removed from {{teamName}} on {{appName}}',
    bodyEn:
      '<p>Hi {{userName}},</p><p>Your access to <strong>{{teamName}}</strong> on {{appName}} has been removed by a team owner. You can create or join another team from your dashboard.</p><p><a href="{{dashboardUrl}}">Open dashboard</a></p>'
  },
  {
    code: 'subscription_activated',
    name: 'Subscription activated / 订阅激活',
    description: 'Sent when checkout completes and a subscription becomes active or trialing.',
    variables: ['appName', 'userName', 'teamName', 'planName', 'dashboardUrl', 'pricingUrl'],
    subjectEn: 'Your {{appName}} subscription is active: {{planName}}',
    bodyEn:
      '<p>Hi {{userName}},</p><p>Thanks for subscribing! <strong>{{teamName}}</strong> is now on the <strong>{{planName}}</strong> plan on {{appName}}.</p><p><a href="{{dashboardUrl}}">Manage your subscription</a> · <a href="{{pricingUrl}}">Compare plans</a></p>'
  },
  {
    code: 'subscription_canceled',
    name: 'Subscription canceled / 订阅取消',
    description: 'Sent when a subscription is canceled or expires.',
    variables: ['appName', 'userName', 'teamName', 'planName', 'pricingUrl'],
    subjectEn: 'Your {{appName}} subscription was canceled',
    bodyEn:
      '<p>Hi {{userName}},</p><p>The <strong>{{planName}}</strong> subscription for <strong>{{teamName}}</strong> has been canceled and is no longer active.</p><p><a href="{{pricingUrl}}">View available plans</a></p>'
  },
  {
    code: 'subscription_past_due',
    name: 'Payment issue / 付款异常',
    description: 'Sent when a subscription enters past_due or unpaid state.',
    variables: ['appName', 'userName', 'teamName', 'dashboardUrl'],
    subjectEn: 'Action required: payment issue for {{teamName}}',
    bodyEn:
      '<p>Hi {{userName}},</p><p>We could not renew the subscription for <strong>{{teamName}}</strong>. Please update your billing details to avoid service interruption.</p><p><a href="{{dashboardUrl}}">Manage billing</a></p>'
  },
  {
    code: 'price_alert',
    name: 'Price alert / 价格变动提醒',
    description: 'Sent to the watcher when a monitored model price changes.',
    variables: ['appName', 'userName', 'modelName', 'providerName', 'modelSlug', 'rateType', 'oldAmount', 'newAmount', 'currency', 'unit', 'sourceUrl', 'effectiveFrom', 'alertsUrl'],
    subjectEn: 'Price alert: {{modelName}} ({{rateType}}) changed on {{appName}}',
    bodyEn:
      '<p>Hi {{userName}},</p><p>A price you are monitoring has changed:</p><ul><li><strong>{{modelName}}</strong> ({{providerName}}, {{modelSlug}})</li><li>Rate: <strong>{{rateType}}</strong></li><li>Previous: {{oldAmount}}</li><li>New: <strong>{{newAmount}} / {{unit}}</strong></li><li>Effective from: {{effectiveFrom}}</li></ul><p><a href="{{sourceUrl}}">Official source</a> · <a href="{{alertsUrl}}">View all alerts</a></p>'
  }
];

export const EMAIL_TEMPLATE_BY_CODE = new Map(
  EMAIL_TEMPLATE_DEFAULTS.map((item) => [item.code, item])
);

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderTemplateText(
  source: string,
  variables: Record<string, unknown>
): string {
  return source.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key: string) =>
    escapeHtml(variables[key] ?? '')
  );
}

export function wrapEmailHtml(
  contentHtml: string,
  appName: string,
  locale: Locale,
  footerOverride?: string
): string {
  const footer =
    footerOverride ?? 'This is an automated message. Please do not reply.';
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:24px;background:#f6f8fb;font-family:Arial,'Microsoft YaHei',sans-serif;color:#172435;line-height:1.65"><div style="max-width:600px;margin:0 auto;background:#fff;border:1px solid #e7ebf1;border-radius:8px;overflow:hidden"><div style="padding:18px 28px;border-bottom:1px solid #e7ebf1;font-size:17px;font-weight:700;color:#426cf5">${escapeHtml(appName)}</div><div style="padding:24px 28px;font-size:15px">${contentHtml}</div><div style="padding:14px 28px;border-top:1px solid #e7ebf1;font-size:12px;color:#778497">${escapeHtml(footer)}</div></div></body></html>`;
}
