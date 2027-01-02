import {
  pgTable,
  serial,
  bigserial,
  varchar,
  text,
  timestamp,
  integer,
  numeric,
  jsonb,
  boolean,
  uniqueIndex,
  index,
  check,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { relations } from 'drizzle-orm';

export const locales = pgTable(
  'locales',
  {
    code: varchar('code', { length: 16 }).primaryKey(),
    label: varchar('label', { length: 64 }).notNull(),
    nativeLabel: varchar('native_label', { length: 64 }).notNull(),
    direction: varchar('direction', { length: 3 }).notNull().default('ltr'),
    enabled: boolean('enabled').notNull().default(true),
    isDefault: boolean('is_default').notNull().default(false),
    fallbackCode: varchar('fallback_code', { length: 16 }),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('locales_single_default').on(table.isDefault).where(sql`${table.isDefault} = true`),
  ]
);

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 100 }),
  email: varchar('email', { length: 255 }).notNull().unique(),
  // OAuth 用户没有密码；邮箱密码用户此字段 NOT NULL
  passwordHash: text('password_hash'),
  // OAuth 登录关联（'google' / 'github' / null = 邮箱密码注册）
  oauthProvider: varchar('oauth_provider', { length: 20 }),
  oauthId: varchar('oauth_id', { length: 255 }),
  role: varchar('role', { length: 20 }).notNull().default('member'),
  platformRole: varchar('platform_role', { length: 20 }).notNull().default('user'),
  // 用户语言偏好（locales.code），空则按请求上下文/默认语言
  locale: varchar('locale', { length: 16 }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
  deletedAt: timestamp('deleted_at'),
});

export const teams = pgTable('teams', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 100 }).notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
  stripeCustomerId: text('stripe_customer_id').unique(),
  stripeSubscriptionId: text('stripe_subscription_id').unique(),
  stripeProductId: text('stripe_product_id'),
  planId: integer('plan_id').references(() => plans.id),
  planName: varchar('plan_name', { length: 50 }),
  subscriptionStatus: varchar('subscription_status', { length: 20 }),
});

export const teamMembers = pgTable('team_members', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .notNull()
    .references(() => users.id),
  teamId: integer('team_id')
    .notNull()
    .references(() => teams.id),
  role: varchar('role', { length: 50 }).notNull(),
  joinedAt: timestamp('joined_at').notNull().defaultNow(),
});

export const activityLogs = pgTable('activity_logs', {
  id: serial('id').primaryKey(),
  teamId: integer('team_id')
    .notNull()
    .references(() => teams.id),
  userId: integer('user_id').references(() => users.id),
  action: text('action').notNull(),
  timestamp: timestamp('timestamp').notNull().defaultNow(),
  ipAddress: varchar('ip_address', { length: 45 }),
});

export const invitations = pgTable('invitations', {
  id: serial('id').primaryKey(),
  teamId: integer('team_id')
    .notNull()
    .references(() => teams.id),
  email: varchar('email', { length: 255 }).notNull(),
  role: varchar('role', { length: 50 }).notNull(),
  invitedBy: integer('invited_by')
    .notNull()
    .references(() => users.id),
  invitedAt: timestamp('invited_at').notNull().defaultNow(),
  status: varchar('status', { length: 20 }).notNull().default('pending'),
});

export const plans = pgTable('plans', {
  id: serial('id').primaryKey(),
  name: varchar('name', { length: 50 }).notNull(),
  description: text('description'),
  stripeProductId: text('stripe_product_id').unique(),
  stripePriceId: text('stripe_price_id').unique(),
  amountCents: integer('amount_cents').notNull(),
  currency: varchar('currency', { length: 3 }).notNull().default('usd'),
  interval: varchar('interval', { length: 10 }).notNull().default('month'),
  trialDays: integer('trial_days').notNull().default(7),
  features: jsonb('features')
    .notNull()
    .default(sql`'[]'::jsonb`),
  sortOrder: integer('sort_order').notNull().default(0),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const settings = pgTable('settings', {
  key: varchar('key', { length: 64 }).primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

// 动态内容翻译（多态 EAV）：任意新增语言零 DDL。
// 英文源文案保留在实体原表列中作为兜底，其它语言存放于此表。
export const translations = pgTable(
  'translations',
  {
    id: serial('id').primaryKey(),
    entityType: varchar('entity_type', { length: 64 }).notNull(),
    entityId: varchar('entity_id', { length: 128 }).notNull(),
    field: varchar('field', { length: 64 }).notNull(),
    locale: varchar('locale', { length: 16 })
      .notNull()
      .references(() => locales.code, { onDelete: 'cascade' }),
    value: jsonb('value').notNull(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    updatedBy: integer('updated_by').references(() => users.id),
  },
  (table) => [
    uniqueIndex('translations_unique').on(
      table.entityType,
      table.entityId,
      table.field,
      table.locale
    ),
    index('translations_lookup_idx').on(table.entityType, table.entityId),
    index('translations_locale_idx').on(table.entityType, table.locale),
  ]
);

export const emailTemplates = pgTable('email_templates', {
  id: serial('id').primaryKey(),
  code: varchar('code', { length: 64 }).notNull().unique(),
  name: varchar('name', { length: 160 }).notNull(),
  description: text('description'),
  subjectEn: varchar('subject_en', { length: 255 }).notNull(),
  bodyEn: text('body_en').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const emailLogs = pgTable('email_logs', {
  id: serial('id').primaryKey(),
  templateCode: varchar('template_code', { length: 64 }).notNull(),
  locale: varchar('locale', { length: 10 }).notNull().default('en'),
  toEmail: varchar('to_email', { length: 255 }).notNull(),
  subject: varchar('subject', { length: 255 }).notNull(),
  status: varchar('status', { length: 20 }).notNull(),
  providerId: varchar('provider_id', { length: 100 }),
  error: text('error'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
});

export const plansRelations = relations(plans, ({ many }) => ({
  teams: many(teams),
}));

export const teamsRelations = relations(teams, ({ one, many }) => ({
  plan: one(plans, {
    fields: [teams.planId],
    references: [plans.id],
  }),
  teamMembers: many(teamMembers),
  activityLogs: many(activityLogs),
  invitations: many(invitations),
}));

export const usersRelations = relations(users, ({ many }) => ({
  teamMembers: many(teamMembers),
  invitationsSent: many(invitations),
}));

export const invitationsRelations = relations(invitations, ({ one }) => ({
  team: one(teams, {
    fields: [invitations.teamId],
    references: [teams.id],
  }),
  invitedBy: one(users, {
    fields: [invitations.invitedBy],
    references: [users.id],
  }),
}));

export const teamMembersRelations = relations(teamMembers, ({ one }) => ({
  user: one(users, {
    fields: [teamMembers.userId],
    references: [users.id],
  }),
  team: one(teams, {
    fields: [teamMembers.teamId],
    references: [teams.id],
  }),
}));

export const activityLogsRelations = relations(activityLogs, ({ one }) => ({
  team: one(teams, {
    fields: [activityLogs.teamId],
    references: [teams.id],
  }),
  user: one(users, {
    fields: [activityLogs.userId],
    references: [users.id],
  }),
}));

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
// Allowlisted fields safe to serialize to browser clients (never passwordHash / oauthId / oauthProvider / deletedAt).
export type PublicUser = Pick<
  User,
  'id' | 'name' | 'email' | 'role' | 'platformRole' | 'createdAt' | 'updatedAt'
>;
export type Team = typeof teams.$inferSelect;
export type NewTeam = typeof teams.$inferInsert;
export type TeamMember = typeof teamMembers.$inferSelect;
export type NewTeamMember = typeof teamMembers.$inferInsert;
export type ActivityLog = typeof activityLogs.$inferSelect;
export type NewActivityLog = typeof activityLogs.$inferInsert;
export type Invitation = typeof invitations.$inferSelect;
export type NewInvitation = typeof invitations.$inferInsert;
export type Plan = typeof plans.$inferSelect;
export type NewPlan = typeof plans.$inferInsert;
export type Setting = typeof settings.$inferSelect;
export type Translation = typeof translations.$inferSelect;
export type NewTranslation = typeof translations.$inferInsert;
export type EmailTemplate = typeof emailTemplates.$inferSelect;
export type NewEmailTemplate = typeof emailTemplates.$inferInsert;
export type EmailLog = typeof emailLogs.$inferSelect;
export type TeamDataWithMembers = Team & {
  teamMembers: (TeamMember & {
    user: Pick<User, 'id' | 'name' | 'email'>;
  })[];
};

export enum ActivityType {
  SIGN_UP = 'SIGN_UP',
  SIGN_IN = 'SIGN_IN',
  SIGN_OUT = 'SIGN_OUT',
  UPDATE_PASSWORD = 'UPDATE_PASSWORD',
  DELETE_ACCOUNT = 'DELETE_ACCOUNT',
  UPDATE_ACCOUNT = 'UPDATE_ACCOUNT',
  CREATE_TEAM = 'CREATE_TEAM',
  REMOVE_TEAM_MEMBER = 'REMOVE_TEAM_MEMBER',
  INVITE_TEAM_MEMBER = 'INVITE_TEAM_MEMBER',
  ACCEPT_INVITATION = 'ACCEPT_INVITATION',
  SAVE_CALCULATION = 'SAVE_CALCULATION',
  CREATE_MONITOR = 'CREATE_MONITOR',
  CREATE_BUDGET = 'CREATE_BUDGET',
  EXPORT_CSV = 'EXPORT_CSV',
  CREATE_API_KEY = 'CREATE_API_KEY',
  REVOKE_API_KEY = 'REVOKE_API_KEY',
  SUBMIT_FEEDBACK = 'SUBMIT_FEEDBACK',
}

// ---------- Phase 6: plan-gated user features ----------

export const savedCalculations = pgTable(
  'saved_calculations',
  {
    id: serial('id').primaryKey(),
    teamId: integer('team_id')
      .notNull()
      .references(() => teams.id),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    name: varchar('name', { length: 120 }).notNull(),
    modelSlug: varchar('model_slug', { length: 180 }).notNull(),
    workload: jsonb('workload').notNull().default(sql`'{}'::jsonb`),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [index('saved_calculations_team_idx').on(table.teamId)]
);

export const priceMonitors = pgTable(
  'price_monitors',
  {
    id: serial('id').primaryKey(),
    teamId: integer('team_id')
      .notNull()
      .references(() => teams.id),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    modelSlug: varchar('model_slug', { length: 180 }).notNull(),
    rateType: varchar('rate_type', { length: 60 }),
    active: boolean('active').notNull().default(true),
    emailEnabled: boolean('email_enabled').notNull().default(true),
    lastAlertedAt: timestamp('last_alerted_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('price_monitors_team_idx').on(table.teamId)]
);

export const priceAlertEvents = pgTable(
  'price_alert_events',
  {
    id: serial('id').primaryKey(),
    teamId: integer('team_id')
      .notNull()
      .references(() => teams.id),
    userId: integer('user_id').references(() => users.id),
    monitorId: integer('monitor_id').references(() => priceMonitors.id),
    priceVersionId: integer('price_version_id'),
    modelSlug: varchar('model_slug', { length: 180 }).notNull(),
    rateType: varchar('rate_type', { length: 60 }),
    summary: text('summary').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    index('price_alert_events_team_idx').on(table.teamId),
    uniqueIndex('price_alert_events_version_monitor_unique')
      .on(table.priceVersionId, table.monitorId)
      .where(sql`${table.priceVersionId} IS NOT NULL AND ${table.monitorId} IS NOT NULL`),
  ]
);

// Durable delivery queue/state per alert event + channel + recipient. The
// control plane composes and sends emails (workers never hold email secrets).
export const notificationDeliveries = pgTable(
  'notification_deliveries',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    eventId: integer('event_id')
      .notNull()
      .references(() => priceAlertEvents.id, { onDelete: 'cascade' }),
    channel: varchar('channel', { length: 24 }).notNull().default('email'),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    status: varchar('status', { length: 24 }).notNull().default('queued'),
    attempts: integer('attempts').notNull().default(0),
    providerId: varchar('provider_id', { length: 128 }),
    lastError: text('last_error'),
    sentAt: timestamp('sent_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('notification_deliveries_event_channel_user_unique').on(
      table.eventId,
      table.channel,
      table.userId
    ),
    index('notification_deliveries_status_created_idx').on(table.status, table.createdAt),
    check(
      'notification_deliveries_channel_check',
      sql`${table.channel} IN ('email', 'in_app')`
    ),
    check(
      'notification_deliveries_status_check',
      sql`${table.status} IN ('queued', 'sent', 'failed', 'skipped')`
    ),
  ]
);

export const costBudgets = pgTable(
  'cost_budgets',
  {
    id: serial('id').primaryKey(),
    teamId: integer('team_id')
      .notNull()
      .references(() => teams.id),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    name: varchar('name', { length: 120 }).notNull(),
    currency: varchar('currency', { length: 3 }).notNull().default('USD'),
    monthlyLimit: numeric('monthly_limit', { precision: 18, scale: 6 }).notNull(),
    notes: text('notes'),
    modelSlug: varchar('model_slug', { length: 180 }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [index('cost_budgets_team_idx').on(table.teamId)]
);

export const apiKeys = pgTable(
  'api_keys',
  {
    id: serial('id').primaryKey(),
    teamId: integer('team_id')
      .notNull()
      .references(() => teams.id),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    name: varchar('name', { length: 100 }).notNull(),
    keyPrefix: varchar('key_prefix', { length: 16 }).notNull(),
    keyHash: varchar('key_hash', { length: 64 }).notNull().unique(),
    lastUsedAt: timestamp('last_used_at'),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('api_keys_team_idx').on(table.teamId)]
);

export const apiUsage = pgTable(
  'api_usage',
  {
    id: serial('id').primaryKey(),
    teamId: integer('team_id')
      .notNull()
      .references(() => teams.id),
    period: varchar('period', { length: 7 }).notNull(),
    requestCount: integer('request_count').notNull().default(0),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [uniqueIndex('api_usage_team_period_idx').on(table.teamId, table.period)]
);

export const csvExportLogs = pgTable(
  'csv_export_logs',
  {
    id: serial('id').primaryKey(),
    teamId: integer('team_id')
      .notNull()
      .references(() => teams.id),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    kind: varchar('kind', { length: 30 }).notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('csv_export_logs_team_idx').on(table.teamId)]
);

export const dataFeedback = pgTable(
  'data_feedback',
  {
    id: serial('id').primaryKey(),
    teamId: integer('team_id')
      .notNull()
      .references(() => teams.id),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id),
    subject: varchar('subject', { length: 200 }).notNull(),
    message: text('message').notNull(),
    priority: varchar('priority', { length: 16 }).notNull().default('normal'),
    status: varchar('status', { length: 16 }).notNull().default('open'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [index('data_feedback_team_idx').on(table.teamId)]
);
