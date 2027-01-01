CREATE TABLE "collection_job_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"job_id" bigint NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"stage" varchar(48) NOT NULL,
	"level" varchar(16) DEFAULT 'info' NOT NULL,
	"message" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"worker_id" varchar(120),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_job_logs_level_check" CHECK (level IN ('debug', 'info', 'warn', 'error')),
	CONSTRAINT "collection_job_logs_attempt_check" CHECK (attempt > 0)
);
--> statement-breakpoint
CREATE TABLE "collection_jobs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"job_type" varchar(64) NOT NULL,
	"supplier_id" integer NOT NULL,
	"model_id" integer,
	"source_id" integer,
	"priority" integer DEFAULT 5 NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" varchar(24) DEFAULT 'queued' NOT NULL,
	"scheduled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 3 NOT NULL,
	"timeout_ms" integer DEFAULT 60000 NOT NULL,
	"idempotency_key" varchar(200) NOT NULL,
	"bull_job_id" varchar(128),
	"worker_id" varchar(120),
	"collection_run_id" bigint,
	"created_by_user_id" integer,
	"error_code" varchar(64),
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_jobs_type_check" CHECK (job_type IN ('provider_page_collection', 'provider_price_collection', 'model_metadata_collection', 'price_change_detection', 'source_snapshot_creation', 'candidate_validation', 'manual_collection', 'scheduled_collection', 'monitoring_check', 'failed_job_recovery')),
	CONSTRAINT "collection_jobs_status_check" CHECK (status IN ('queued', 'active', 'completed', 'failed', 'cancelled', 'dead_letter')),
	CONSTRAINT "collection_jobs_priority_check" CHECK (priority >= 1 AND priority <= 9),
	CONSTRAINT "collection_jobs_attempts_check" CHECK (attempt_count >= 0 AND max_attempts > 0),
	CONSTRAINT "collection_jobs_timeout_check" CHECK (timeout_ms > 0)
);
--> statement-breakpoint
CREATE TABLE "worker_credentials" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(120) NOT NULL,
	"key_prefix" varchar(16) NOT NULL,
	"key_hash" varchar(64) NOT NULL,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by_user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"rotated_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"expires_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "worker_heartbeats" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"worker_id" varchar(120) NOT NULL,
	"status" varchar(24) NOT NULL,
	"active_jobs" integer DEFAULT 0 NOT NULL,
	"heartbeat_at" timestamp with time zone DEFAULT now() NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "worker_heartbeats_status_check" CHECK (status IN ('active', 'draining', 'offline')),
	CONSTRAINT "worker_heartbeats_active_jobs_check" CHECK (active_jobs >= 0)
);
--> statement-breakpoint
CREATE TABLE "worker_instances" (
	"id" serial PRIMARY KEY NOT NULL,
	"worker_id" varchar(120) NOT NULL,
	"hostname" varchar(255),
	"pid" integer,
	"version" varchar(64),
	"capabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"concurrency" integer DEFAULT 1 NOT NULL,
	"status" varchar(24) DEFAULT 'active' NOT NULL,
	"registered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_heartbeat_at" timestamp with time zone,
	"stopped_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "worker_instances_status_check" CHECK (status IN ('active', 'draining', 'offline')),
	CONSTRAINT "worker_instances_concurrency_check" CHECK (concurrency > 0)
);
--> statement-breakpoint
ALTER TABLE "collection_job_logs" ADD CONSTRAINT "collection_job_logs_job_id_collection_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."collection_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_jobs" ADD CONSTRAINT "collection_jobs_supplier_id_ai_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."ai_suppliers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_jobs" ADD CONSTRAINT "collection_jobs_model_id_ai_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."ai_models"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_jobs" ADD CONSTRAINT "collection_jobs_source_id_ai_price_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."ai_price_sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_jobs" ADD CONSTRAINT "collection_jobs_collection_run_id_ai_collection_runs_id_fk" FOREIGN KEY ("collection_run_id") REFERENCES "public"."ai_collection_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_jobs" ADD CONSTRAINT "collection_jobs_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "worker_credentials" ADD CONSTRAINT "worker_credentials_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "collection_job_logs_job_created_idx" ON "collection_job_logs" USING btree ("job_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "collection_jobs_idempotency_key_unique" ON "collection_jobs" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX "collection_jobs_status_scheduled_idx" ON "collection_jobs" USING btree ("status","scheduled_at");--> statement-breakpoint
CREATE INDEX "collection_jobs_type_status_idx" ON "collection_jobs" USING btree ("job_type","status");--> statement-breakpoint
CREATE INDEX "collection_jobs_supplier_status_idx" ON "collection_jobs" USING btree ("supplier_id","status");--> statement-breakpoint
CREATE INDEX "collection_jobs_source_status_idx" ON "collection_jobs" USING btree ("source_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "worker_credentials_key_hash_unique" ON "worker_credentials" USING btree ("key_hash");--> statement-breakpoint
CREATE INDEX "worker_credentials_revoked_idx" ON "worker_credentials" USING btree ("revoked_at");--> statement-breakpoint
CREATE INDEX "worker_heartbeats_worker_heartbeat_idx" ON "worker_heartbeats" USING btree ("worker_id","heartbeat_at");--> statement-breakpoint
CREATE INDEX "worker_heartbeats_heartbeat_idx" ON "worker_heartbeats" USING btree ("heartbeat_at");--> statement-breakpoint
CREATE UNIQUE INDEX "worker_instances_worker_id_unique" ON "worker_instances" USING btree ("worker_id");--> statement-breakpoint
CREATE INDEX "worker_instances_status_heartbeat_idx" ON "worker_instances" USING btree ("status","last_heartbeat_at");