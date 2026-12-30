import { relations, sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar,
  type AnyPgColumn
} from 'drizzle-orm/pg-core';
import { users } from './schema';

// Independent AI API Pricing & Cost Intelligence tables.
// These do not modify or reference existing SaaS tables destructively.

export const aiSuppliers = pgTable(
  'ai_suppliers',
  {
    id: serial('id').primaryKey(),
    slug: varchar('slug', { length: 80 }).notNull(),
    name: varchar('name', { length: 160 }).notNull(),
    website: text('website').notNull(),
    pricingUrl: text('pricing_url').notNull(),
    logoUrl: text('logo_url'),
    documentationUrl: text('documentation_url'),
    providerCategory: varchar('provider_category', { length: 40 }),
    supportedModalities: jsonb('supported_modalities')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    verificationStatus: varchar('verification_status', { length: 24 })
      .notNull()
      .default('draft'),
    lastVerifiedAt: timestamp('last_verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    uniqueIndex('ai_suppliers_slug_unique').on(t.slug),
    uniqueIndex('ai_suppliers_name_lower_unique').on(sql`lower(name)`),
    index('ai_suppliers_verification_idx').on(
      t.verificationStatus,
      t.lastVerifiedAt
    ),
    check(
      'ai_suppliers_verification_status_check',
      sql`verification_status IN ('draft', 'pending_verification', 'verified', 'deprecated')`
    )
  ]
);

export const aiModels = pgTable(
  'ai_models',
  {
    id: serial('id').primaryKey(),
    supplierId: integer('supplier_id')
      .notNull()
      .references(() => aiSuppliers.id, { onDelete: 'restrict' }),
    modelId: varchar('model_id', { length: 160 }).notNull(),
    slug: varchar('slug', { length: 180 }).notNull(),
    modelName: varchar('model_name', { length: 160 }).notNull(),
    modality: varchar('modality', { length: 40 }),
    inputModalities: jsonb('input_modalities')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    outputModalities: jsonb('output_modalities')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    modelStatus: varchar('model_status', { length: 24 })
      .notNull()
      .default('unknown'),
    contextWindow: integer('context_window'),
    sourceUrl: text('source_url'),
    verificationStatus: varchar('verification_status', { length: 24 })
      .notNull()
      .default('draft'),
    lastVerifiedAt: timestamp('last_verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    uniqueIndex('ai_models_slug_unique').on(t.slug),
    uniqueIndex('ai_models_supplier_model_unique').on(t.supplierId, t.modelId),
    index('ai_models_supplier_idx').on(t.supplierId),
    index('ai_models_status_verification_idx').on(
      t.modelStatus,
      t.verificationStatus
    ),
    check('ai_models_context_window_check', sql`context_window IS NULL OR context_window > 0`),
    check(
      'ai_models_verification_status_check',
      sql`verification_status IN ('draft', 'pending_verification', 'verified', 'deprecated')`
    )
  ]
);

export const aiPriceSources = pgTable(
  'ai_price_sources',
  {
    id: serial('id').primaryKey(),
    supplierId: integer('supplier_id')
      .notNull()
      .references(() => aiSuppliers.id, { onDelete: 'restrict' }),
    url: text('url').notNull(),
    urlHash: varchar('url_hash', { length: 64 }).notNull(),
    title: varchar('title', { length: 200 }),
    sourceType: varchar('source_type', { length: 24 })
      .notNull()
      .default('pricing_page'),
    isActive: boolean('is_active').notNull().default(true),
    fetchIntervalSeconds: integer('fetch_interval_seconds')
      .notNull()
      .default(86400),
    lastFetchedAt: timestamp('last_fetched_at', { withTimezone: true }),
    lastContentHash: varchar('last_content_hash', { length: 64 }),
    lastHttpStatus: integer('last_http_status'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    uniqueIndex('ai_price_sources_supplier_url_hash_unique').on(
      t.supplierId,
      t.urlHash
    ),
    index('ai_price_sources_last_fetched_idx').on(
      t.isActive,
      t.lastFetchedAt
    ),
    check('ai_price_sources_fetch_interval_check', sql`fetch_interval_seconds > 0`)
  ]
);

export const aiCollectionRuns = pgTable(
  'ai_collection_runs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    supplierId: integer('supplier_id')
      .notNull()
      .references(() => aiSuppliers.id, { onDelete: 'restrict' }),
    sourceId: integer('source_id').references(() => aiPriceSources.id, {
      onDelete: 'set null'
    }),
    triggerType: varchar('trigger_type', { length: 24 })
      .notNull()
      .default('manual'),
    triggeredByUserId: integer('triggered_by_user_id').references(
      () => users.id,
      { onDelete: 'set null' }
    ),
    status: varchar('status', { length: 24 }).notNull().default('running'),
    contentHash: varchar('content_hash', { length: 64 }),
    contentChanged: boolean('content_changed').notNull().default(false),
    candidatesCreated: integer('candidates_created').notNull().default(0),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    index('ai_collection_runs_supplier_started_idx').on(
      t.supplierId,
      t.startedAt
    ),
    index('ai_collection_runs_status_idx').on(t.status),
    uniqueIndex('ai_collection_runs_active_unique')
      .on(t.supplierId, t.sourceId)
      .where(sql`status = 'running'`),
    check(
      'ai_collection_runs_status_check',
      sql`status IN ('running', 'completed', 'failed', 'skipped')`
    ),
    check(
      'ai_collection_runs_trigger_check',
      sql`trigger_type IN ('manual', 'scheduled', 'api', 'test')`
    )
  ]
);

export const aiPriceSnapshots = pgTable(
  'ai_price_snapshots',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    sourceId: integer('source_id')
      .notNull()
      .references(() => aiPriceSources.id, { onDelete: 'restrict' }),
    collectionRunId: bigint('collection_run_id', { mode: 'number' }).references(
      () => aiCollectionRuns.id,
      { onDelete: 'set null' }
    ),
    contentHash: varchar('content_hash', { length: 64 }).notNull(),
    rawContent: text('raw_content').notNull(),
    contentType: varchar('content_type', { length: 100 }),
    httpStatus: integer('http_status').notNull(),
    byteSize: integer('byte_size').notNull(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    parserName: varchar('parser_name', { length: 80 }),
    parserVersion: varchar('parser_version', { length: 40 }),
    parseStatus: varchar('parse_status', { length: 24 })
      .notNull()
      .default('pending'),
    parseError: text('parse_error'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    uniqueIndex('ai_price_snapshots_run_hash_unique')
      .on(t.collectionRunId, t.contentHash)
      .where(sql`collection_run_id IS NOT NULL`),
    index('ai_price_snapshots_source_fetched_idx').on(
      t.sourceId,
      t.fetchedAt
    ),
    index('ai_price_snapshots_hash_idx').on(t.contentHash),
    check('ai_price_snapshots_byte_size_check', sql`byte_size >= 0`),
    check(
      'ai_price_snapshots_parse_status_check',
      sql`parse_status IN ('pending', 'parsed', 'failed', 'skipped')`
    )
  ]
);

// Immutable append-only price ledger. Current vs historical prices are
// separated by effective_to IS NULL and exposed via SQL views.
export const aiPriceVersions = pgTable(
  'ai_price_versions',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    modelId: integer('model_id')
      .notNull()
      .references(() => aiModels.id, { onDelete: 'restrict' }),
    supplierId: integer('supplier_id')
      .notNull()
      .references(() => aiSuppliers.id, { onDelete: 'restrict' }),
    sourceId: integer('source_id')
      .notNull()
      .references(() => aiPriceSources.id, { onDelete: 'restrict' }),
    snapshotId: bigint('snapshot_id', { mode: 'number' }).references(
      () => aiPriceSnapshots.id,
      { onDelete: 'restrict' }
    ),
    collectionRunId: bigint('collection_run_id', { mode: 'number' }).references(
      () => aiCollectionRuns.id,
      { onDelete: 'set null' }
    ),
    parentVersionId: bigint('parent_version_id', { mode: 'number' }).references(
      (): AnyPgColumn => aiPriceVersions.id,
      { onDelete: 'restrict' }
    ),
    versionNumber: integer('version_number').notNull().default(1),
    rateType: varchar('rate_type', { length: 40 }).notNull(),
    amount: numeric('amount', { precision: 24, scale: 10 }).notNull(),
    currency: varchar('currency', { length: 8 }).notNull().default('USD'),
    billingUnit: varchar('billing_unit', { length: 40 }).notNull(),
    unitQuantity: numeric('unit_quantity', { precision: 24, scale: 10 })
      .notNull()
      .default('1'),
    conditionsDigest: varchar('conditions_digest', { length: 64 })
      .notNull()
      .default(''),
    effectiveFrom: timestamp('effective_from', {
      withTimezone: true
    })
      .notNull()
      .defaultNow(),
    effectiveTo: timestamp('effective_to', { withTimezone: true }),
    verifiedAt: timestamp('verified_at', { withTimezone: true }).notNull(),
    verificationStatus: varchar('verification_status', { length: 24 })
      .notNull()
      .default('unverified'),
    confidence: numeric('confidence', { precision: 5, scale: 4 }),
    sourceUrl: text('source_url').notNull(),
    publicationStatus: varchar('publication_status', { length: 24 })
      .notNull()
      .default('draft'),
    reviewerUserId: integer('reviewer_user_id').references(() => users.id, {
      onDelete: 'set null'
    }),
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null'
    }),
    changeReason: text('change_reason'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    uniqueIndex('ai_price_current_unique')
      .on(t.modelId, t.rateType, t.conditionsDigest)
      .where(
        sql`publication_status = 'published' AND effective_to IS NULL`
      ),
    uniqueIndex('ai_price_version_lineage_unique').on(
      t.modelId,
      t.rateType,
      t.conditionsDigest,
      t.versionNumber
    ),
    index('ai_price_versions_model_rate_effective_idx').on(
      t.modelId,
      t.rateType,
      t.effectiveFrom,
      t.effectiveTo
    ),
    index('ai_price_versions_model_effective_to_idx').on(
      t.modelId,
      t.effectiveTo
    ),
    index('ai_price_versions_rate_type_idx').on(t.rateType),
    index('ai_price_versions_verification_idx').on(
      t.verificationStatus,
      t.publicationStatus
    ),
    index('ai_price_versions_effective_dates_idx').on(
      t.effectiveFrom,
      t.effectiveTo
    ),
    index('ai_price_versions_source_idx').on(t.sourceId),
    index('ai_price_versions_supplier_rate_idx').on(
      t.supplierId,
      t.rateType
    ),
    index('ai_price_versions_parent_idx').on(t.parentVersionId),
    check('ai_price_versions_amount_check', sql`amount >= 0`),
    check('ai_price_versions_unit_quantity_check', sql`unit_quantity > 0`),
    check(
      'ai_price_versions_effective_dates_check',
      sql`effective_to IS NULL OR effective_to > effective_from`
    ),
    check(
      'ai_price_versions_confidence_check',
      sql`confidence IS NULL OR (confidence >= 0 AND confidence <= 1)`
    ),
    check(
      'ai_price_versions_published_verified_check',
      sql`publication_status <> 'published' OR verification_status = 'verified'`
    )
  ]
);

export const aiPriceConditions = pgTable(
  'ai_price_conditions',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    priceId: bigint('price_id', { mode: 'number' })
      .notNull()
      .references(() => aiPriceVersions.id, { onDelete: 'restrict' }),
    conditionKey: varchar('condition_key', { length: 64 }).notNull(),
    conditionValue: jsonb('condition_value').notNull(),
    valueType: varchar('value_type', { length: 16 }).notNull(),
    comparison: varchar('comparison', { length: 16 }).notNull().default('eq'),
    conditionGroup: varchar('condition_group', { length: 32 })
      .notNull()
      .default('default'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    uniqueIndex('ai_price_conditions_unique').on(
      t.priceId,
      t.conditionKey,
      t.conditionGroup,
      t.comparison
    ),
    index('ai_price_conditions_key_value_idx').on(
      t.conditionKey,
      t.conditionValue
    )
  ]
);

export const aiChangeCandidates = pgTable(
  'ai_change_candidates',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    supplierId: integer('supplier_id')
      .notNull()
      .references(() => aiSuppliers.id, { onDelete: 'restrict' }),
    modelId: integer('model_id').references(() => aiModels.id, {
      onDelete: 'set null'
    }),
    sourceId: integer('source_id')
      .notNull()
      .references(() => aiPriceSources.id, { onDelete: 'restrict' }),
    snapshotId: bigint('snapshot_id', { mode: 'number' })
      .notNull()
      .references(() => aiPriceSnapshots.id, { onDelete: 'restrict' }),
    collectionRunId: bigint('collection_run_id', { mode: 'number' })
      .notNull()
      .references(() => aiCollectionRuns.id, { onDelete: 'restrict' }),
    proposedPrice: jsonb('proposed_price').notNull(),
    candidateHash: varchar('candidate_hash', { length: 64 }).notNull(),
    changeType: varchar('change_type', { length: 24 })
      .notNull()
      .default('unknown'),
    status: varchar('status', { length: 24 }).notNull().default('pending'),
    reviewerUserId: integer('reviewer_user_id').references(() => users.id, {
      onDelete: 'set null'
    }),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
    reviewNote: text('review_note'),
    resultingPriceVersionId: bigint('resulting_price_version_id', {
      mode: 'number'
    }).references(() => aiPriceVersions.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    uniqueIndex('ai_change_candidates_run_hash_unique').on(
      t.collectionRunId,
      t.candidateHash
    ),
    index('ai_change_candidates_status_created_idx').on(
      t.status,
      t.createdAt
    ),
    index('ai_change_candidates_supplier_status_idx').on(
      t.supplierId,
      t.status
    ),
    index('ai_change_candidates_model_idx').on(t.modelId),
    uniqueIndex('ai_change_candidates_pending_hash_unique')
      .on(t.sourceId, t.candidateHash)
      .where(sql`status = 'pending'`),
    check(
      'ai_change_candidates_status_check',
      sql`status IN ('pending', 'approved', 'rejected')`
    ),
    check(
      'ai_change_candidates_change_type_check',
      sql`change_type IN ('new', 'price_changed', 'unchanged', 'conditions_changed', 'unknown')`
    )
  ]
);

export const aiReviewLogs = pgTable(
  'ai_review_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    candidateId: bigint('candidate_id', { mode: 'number' })
      .notNull()
      .references(() => aiChangeCandidates.id, { onDelete: 'restrict' }),
    reviewerUserId: integer('reviewer_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    decision: varchar('decision', { length: 16 }).notNull(),
    reason: text('reason'),
    resultingPriceVersionId: bigint('resulting_price_version_id', {
      mode: 'number'
    }).references(() => aiPriceVersions.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    index('ai_review_logs_candidate_idx').on(t.candidateId, t.createdAt),
    index('ai_review_logs_reviewer_idx').on(t.reviewerUserId),
    check('ai_review_logs_decision_check', sql`decision IN ('approved', 'rejected')`)
  ]
);

export const aiSuppliersRelations = relations(aiSuppliers, ({ many }) => ({
  models: many(aiModels),
  sources: many(aiPriceSources),
  collectionRuns: many(aiCollectionRuns),
  priceVersions: many(aiPriceVersions)
}));

export const aiModelsRelations = relations(aiModels, ({ one, many }) => ({
  supplier: one(aiSuppliers, {
    fields: [aiModels.supplierId],
    references: [aiSuppliers.id]
  }),
  priceVersions: many(aiPriceVersions)
}));

export const aiPriceSourcesRelations = relations(
  aiPriceSources,
  ({ one, many }) => ({
    supplier: one(aiSuppliers, {
      fields: [aiPriceSources.supplierId],
      references: [aiSuppliers.id]
    }),
    snapshots: many(aiPriceSnapshots),
    priceVersions: many(aiPriceVersions)
  })
);

export const aiCollectionRunsRelations = relations(
  aiCollectionRuns,
  ({ one, many }) => ({
    supplier: one(aiSuppliers, {
      fields: [aiCollectionRuns.supplierId],
      references: [aiSuppliers.id]
    }),
    snapshots: many(aiPriceSnapshots),
    candidates: many(aiChangeCandidates)
  })
);

export const aiPriceSnapshotsRelations = relations(
  aiPriceSnapshots,
  ({ one, many }) => ({
    source: one(aiPriceSources, {
      fields: [aiPriceSnapshots.sourceId],
      references: [aiPriceSources.id]
    }),
    collectionRun: one(aiCollectionRuns, {
      fields: [aiPriceSnapshots.collectionRunId],
      references: [aiCollectionRuns.id]
    }),
    candidates: many(aiChangeCandidates)
  })
);

export const aiPriceVersionsRelations = relations(
  aiPriceVersions,
  ({ one, many }) => ({
    model: one(aiModels, {
      fields: [aiPriceVersions.modelId],
      references: [aiModels.id]
    }),
    supplier: one(aiSuppliers, {
      fields: [aiPriceVersions.supplierId],
      references: [aiSuppliers.id]
    }),
    source: one(aiPriceSources, {
      fields: [aiPriceVersions.sourceId],
      references: [aiPriceSources.id]
    }),
    snapshot: one(aiPriceSnapshots, {
      fields: [aiPriceVersions.snapshotId],
      references: [aiPriceSnapshots.id]
    }),
    parentVersion: one(aiPriceVersions, {
      fields: [aiPriceVersions.parentVersionId],
      references: [aiPriceVersions.id],
      relationName: 'price_version_lineage'
    }),
    childVersions: many(aiPriceVersions, {
      relationName: 'price_version_lineage'
    }),
    conditions: many(aiPriceConditions)
  })
);

export const aiPriceConditionsRelations = relations(
  aiPriceConditions,
  ({ one }) => ({
    priceVersion: one(aiPriceVersions, {
      fields: [aiPriceConditions.priceId],
      references: [aiPriceVersions.id]
    })
  })
);

export const aiChangeCandidatesRelations = relations(
  aiChangeCandidates,
  ({ one, many }) => ({
    supplier: one(aiSuppliers, {
      fields: [aiChangeCandidates.supplierId],
      references: [aiSuppliers.id]
    }),
    model: one(aiModels, {
      fields: [aiChangeCandidates.modelId],
      references: [aiModels.id]
    }),
    source: one(aiPriceSources, {
      fields: [aiChangeCandidates.sourceId],
      references: [aiPriceSources.id]
    }),
    snapshot: one(aiPriceSnapshots, {
      fields: [aiChangeCandidates.snapshotId],
      references: [aiPriceSnapshots.id]
    }),
    collectionRun: one(aiCollectionRuns, {
      fields: [aiChangeCandidates.collectionRunId],
      references: [aiCollectionRuns.id]
    }),
    resultingPriceVersion: one(aiPriceVersions, {
      fields: [aiChangeCandidates.resultingPriceVersionId],
      references: [aiPriceVersions.id]
    }),
    reviewLogs: many(aiReviewLogs)
  })
);

export const aiReviewLogsRelations = relations(aiReviewLogs, ({ one }) => ({
  candidate: one(aiChangeCandidates, {
    fields: [aiReviewLogs.candidateId],
    references: [aiChangeCandidates.id]
  }),
  reviewer: one(users, {
    fields: [aiReviewLogs.reviewerUserId],
    references: [users.id]
  }),
  resultingPriceVersion: one(aiPriceVersions, {
    fields: [aiReviewLogs.resultingPriceVersionId],
    references: [aiPriceVersions.id]
  })
}));

export type AiSupplier = typeof aiSuppliers.$inferSelect;
export type NewAiSupplier = typeof aiSuppliers.$inferInsert;
export type AiModel = typeof aiModels.$inferSelect;
export type NewAiModel = typeof aiModels.$inferInsert;
export type AiPriceSource = typeof aiPriceSources.$inferSelect;
export type AiCollectionRun = typeof aiCollectionRuns.$inferSelect;
export type AiPriceSnapshot = typeof aiPriceSnapshots.$inferSelect;
export type AiPriceVersion = typeof aiPriceVersions.$inferSelect;
export type NewAiPriceVersion = typeof aiPriceVersions.$inferInsert;
export type AiPriceCondition = typeof aiPriceConditions.$inferSelect;
export type AiChangeCandidate = typeof aiChangeCandidates.$inferSelect;
export type AiReviewLog = typeof aiReviewLogs.$inferSelect;
