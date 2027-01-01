import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  varchar
} from 'drizzle-orm/pg-core';
import { users } from './schema';
import {
  aiCollectionRuns,
  aiModels,
  aiPriceSources,
  aiSuppliers
} from './intelligence-schema';

// Distributed worker / job control-plane tables (Phase 1).
// Additive only; existing business tables and immutability triggers untouched.

export const collectionJobs = pgTable(
  'collection_jobs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    jobType: varchar('job_type', { length: 64 }).notNull(),
    supplierId: integer('supplier_id')
      .notNull()
      .references(() => aiSuppliers.id, { onDelete: 'restrict' }),
    modelId: integer('model_id').references(() => aiModels.id, {
      onDelete: 'set null'
    }),
    sourceId: integer('source_id').references(() => aiPriceSources.id, {
      onDelete: 'set null'
    }),
    priority: integer('priority').notNull().default(5),
    payload: jsonb('payload')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    status: varchar('status', { length: 24 }).notNull().default('queued'),
    scheduledAt: timestamp('scheduled_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    timeoutMs: integer('timeout_ms').notNull().default(60000),
    idempotencyKey: varchar('idempotency_key', { length: 200 }).notNull(),
    bullJobId: varchar('bull_job_id', { length: 128 }),
    workerId: varchar('worker_id', { length: 120 }),
    collectionRunId: bigint('collection_run_id', { mode: 'number' }).references(
      () => aiCollectionRuns.id,
      { onDelete: 'set null' }
    ),
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null'
    }),
    errorCode: varchar('error_code', { length: 64 }),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    uniqueIndex('collection_jobs_idempotency_key_unique').on(t.idempotencyKey),
    index('collection_jobs_status_scheduled_idx').on(t.status, t.scheduledAt),
    index('collection_jobs_type_status_idx').on(t.jobType, t.status),
    index('collection_jobs_supplier_status_idx').on(t.supplierId, t.status),
    index('collection_jobs_source_status_idx').on(t.sourceId, t.status),
    check(
      'collection_jobs_type_check',
      sql`job_type IN ('provider_page_collection', 'provider_price_collection', 'model_metadata_collection', 'price_change_detection', 'source_snapshot_creation', 'candidate_validation', 'manual_collection', 'scheduled_collection', 'monitoring_check', 'failed_job_recovery')`
    ),
    check(
      'collection_jobs_status_check',
      sql`status IN ('queued', 'active', 'completed', 'failed', 'cancelled', 'dead_letter')`
    ),
    check('collection_jobs_priority_check', sql`priority >= 1 AND priority <= 9`),
    check('collection_jobs_attempts_check', sql`attempt_count >= 0 AND max_attempts > 0`),
    check('collection_jobs_timeout_check', sql`timeout_ms > 0`)
  ]
);

export const collectionJobLogs = pgTable(
  'collection_job_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    jobId: bigint('job_id', { mode: 'number' })
      .notNull()
      .references(() => collectionJobs.id, { onDelete: 'cascade' }),
    attempt: integer('attempt').notNull().default(1),
    stage: varchar('stage', { length: 48 }).notNull(),
    level: varchar('level', { length: 16 }).notNull().default('info'),
    message: text('message'),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    workerId: varchar('worker_id', { length: 120 }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow()
  },
  (t) => [
    index('collection_job_logs_job_created_idx').on(t.jobId, t.createdAt),
    check(
      'collection_job_logs_level_check',
      sql`level IN ('debug', 'info', 'warn', 'error')`
    ),
    check('collection_job_logs_attempt_check', sql`attempt > 0`)
  ]
);

export const workerInstances = pgTable(
  'worker_instances',
  {
    id: serial('id').primaryKey(),
    workerId: varchar('worker_id', { length: 120 }).notNull(),
    hostname: varchar('hostname', { length: 255 }),
    pid: integer('pid'),
    version: varchar('version', { length: 64 }),
    capabilities: jsonb('capabilities')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    concurrency: integer('concurrency').notNull().default(1),
    status: varchar('status', { length: 24 }).notNull().default('active'),
    registeredAt: timestamp('registered_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }),
    stoppedAt: timestamp('stopped_at', { withTimezone: true }),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`)
  },
  (t) => [
    uniqueIndex('worker_instances_worker_id_unique').on(t.workerId),
    index('worker_instances_status_heartbeat_idx').on(t.status, t.lastHeartbeatAt),
    check(
      'worker_instances_status_check',
      sql`status IN ('active', 'draining', 'offline')`
    ),
    check('worker_instances_concurrency_check', sql`concurrency > 0`)
  ]
);

export const workerHeartbeats = pgTable(
  'worker_heartbeats',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    workerId: varchar('worker_id', { length: 120 }).notNull(),
    status: varchar('status', { length: 24 }).notNull(),
    activeJobs: integer('active_jobs').notNull().default(0),
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    metadata: jsonb('metadata')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`)
  },
  (t) => [
    index('worker_heartbeats_worker_heartbeat_idx').on(t.workerId, t.heartbeatAt),
    index('worker_heartbeats_heartbeat_idx').on(t.heartbeatAt),
    check(
      'worker_heartbeats_status_check',
      sql`status IN ('active', 'draining', 'offline')`
    ),
    check('worker_heartbeats_active_jobs_check', sql`active_jobs >= 0`)
  ]
);

export const workerCredentials = pgTable(
  'worker_credentials',
  {
    id: serial('id').primaryKey(),
    name: varchar('name', { length: 120 }).notNull(),
    keyPrefix: varchar('key_prefix', { length: 16 }).notNull(),
    keyHash: varchar('key_hash', { length: 64 }).notNull(),
    scopes: jsonb('scopes')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdByUserId: integer('created_by_user_id').references(() => users.id, {
      onDelete: 'set null'
    }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    rotatedAt: timestamp('rotated_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true })
  },
  (t) => [
    uniqueIndex('worker_credentials_key_hash_unique').on(t.keyHash),
    index('worker_credentials_revoked_idx').on(t.revokedAt)
  ]
);

export type CollectionJob = typeof collectionJobs.$inferSelect;
export type NewCollectionJob = typeof collectionJobs.$inferInsert;
export type CollectionJobLog = typeof collectionJobLogs.$inferSelect;
export type WorkerInstance = typeof workerInstances.$inferSelect;
export type WorkerHeartbeat = typeof workerHeartbeats.$inferSelect;
export type WorkerCredential = typeof workerCredentials.$inferSelect;
