CREATE TABLE "ai_change_candidates" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"supplier_id" integer NOT NULL,
	"model_id" integer,
	"source_id" integer NOT NULL,
	"snapshot_id" bigint NOT NULL,
	"collection_run_id" bigint NOT NULL,
	"proposed_price" jsonb NOT NULL,
	"candidate_hash" varchar(64) NOT NULL,
	"change_type" varchar(24) DEFAULT 'unknown' NOT NULL,
	"status" varchar(24) DEFAULT 'pending' NOT NULL,
	"reviewer_user_id" integer,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"resulting_price_version_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_collection_runs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"supplier_id" integer NOT NULL,
	"source_id" integer,
	"trigger_type" varchar(24) DEFAULT 'manual' NOT NULL,
	"triggered_by_user_id" integer,
	"status" varchar(24) DEFAULT 'running' NOT NULL,
	"content_hash" varchar(64),
	"content_changed" boolean DEFAULT false NOT NULL,
	"candidates_created" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_models" (
	"id" serial PRIMARY KEY NOT NULL,
	"supplier_id" integer NOT NULL,
	"model_id" varchar(160) NOT NULL,
	"slug" varchar(180) NOT NULL,
	"model_name" varchar(160) NOT NULL,
	"modality" varchar(40),
	"input_modalities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"output_modalities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"model_status" varchar(24) DEFAULT 'unknown' NOT NULL,
	"context_window" integer,
	"source_url" text,
	"verification_status" varchar(24) DEFAULT 'unverified' NOT NULL,
	"last_verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_models_context_window_check" CHECK (context_window IS NULL OR context_window > 0)
);
--> statement-breakpoint
CREATE TABLE "ai_price_conditions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"price_id" bigint NOT NULL,
	"condition_key" varchar(64) NOT NULL,
	"condition_value" jsonb NOT NULL,
	"value_type" varchar(16) NOT NULL,
	"comparison" varchar(16) DEFAULT 'eq' NOT NULL,
	"condition_group" varchar(32) DEFAULT 'default' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_price_snapshots" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"source_id" integer NOT NULL,
	"collection_run_id" bigint,
	"content_hash" varchar(64) NOT NULL,
	"raw_content" text NOT NULL,
	"content_type" varchar(100),
	"http_status" integer NOT NULL,
	"byte_size" integer NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"parser_name" varchar(80),
	"parser_version" varchar(40),
	"parse_status" varchar(24) DEFAULT 'pending' NOT NULL,
	"parse_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_price_snapshots_byte_size_check" CHECK (byte_size >= 0)
);
--> statement-breakpoint
CREATE TABLE "ai_price_sources" (
	"id" serial PRIMARY KEY NOT NULL,
	"supplier_id" integer NOT NULL,
	"url" text NOT NULL,
	"url_hash" varchar(64) NOT NULL,
	"title" varchar(200),
	"source_type" varchar(24) DEFAULT 'pricing_page' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"fetch_interval_seconds" integer DEFAULT 86400 NOT NULL,
	"last_fetched_at" timestamp with time zone,
	"last_content_hash" varchar(64),
	"last_http_status" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_price_sources_fetch_interval_check" CHECK (fetch_interval_seconds > 0)
);
--> statement-breakpoint
CREATE TABLE "ai_price_versions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"model_id" integer NOT NULL,
	"supplier_id" integer NOT NULL,
	"source_id" integer NOT NULL,
	"snapshot_id" bigint,
	"collection_run_id" bigint,
	"parent_version_id" bigint,
	"version_number" integer DEFAULT 1 NOT NULL,
	"rate_type" varchar(40) NOT NULL,
	"amount" numeric(24, 10) NOT NULL,
	"currency" varchar(8) DEFAULT 'USD' NOT NULL,
	"billing_unit" varchar(40) NOT NULL,
	"unit_quantity" numeric(24, 10) DEFAULT '1' NOT NULL,
	"conditions_digest" varchar(64) DEFAULT '' NOT NULL,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"effective_to" timestamp with time zone,
	"verified_at" timestamp with time zone NOT NULL,
	"verification_status" varchar(24) DEFAULT 'unverified' NOT NULL,
	"confidence" numeric(5, 4),
	"source_url" text NOT NULL,
	"publication_status" varchar(24) DEFAULT 'draft' NOT NULL,
	"reviewer_user_id" integer,
	"created_by_user_id" integer,
	"change_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_price_versions_amount_check" CHECK (amount >= 0),
	CONSTRAINT "ai_price_versions_unit_quantity_check" CHECK (unit_quantity > 0),
	CONSTRAINT "ai_price_versions_effective_dates_check" CHECK (effective_to IS NULL OR effective_to > effective_from),
	CONSTRAINT "ai_price_versions_confidence_check" CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
	CONSTRAINT "ai_price_versions_published_verified_check" CHECK (publication_status <> 'published' OR verification_status = 'verified')
);
--> statement-breakpoint
CREATE TABLE "ai_review_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"candidate_id" bigint NOT NULL,
	"reviewer_user_id" integer NOT NULL,
	"decision" varchar(16) NOT NULL,
	"reason" text,
	"resulting_price_version_id" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ai_suppliers" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" varchar(80) NOT NULL,
	"name" varchar(160) NOT NULL,
	"website" text NOT NULL,
	"pricing_url" text NOT NULL,
	"documentation_url" text,
	"provider_category" varchar(40),
	"supported_modalities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"verification_status" varchar(24) DEFAULT 'unverified' NOT NULL,
	"last_verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ai_change_candidates" ADD CONSTRAINT "ai_change_candidates_supplier_id_ai_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."ai_suppliers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_change_candidates" ADD CONSTRAINT "ai_change_candidates_model_id_ai_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."ai_models"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_change_candidates" ADD CONSTRAINT "ai_change_candidates_source_id_ai_price_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."ai_price_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_change_candidates" ADD CONSTRAINT "ai_change_candidates_snapshot_id_ai_price_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."ai_price_snapshots"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_change_candidates" ADD CONSTRAINT "ai_change_candidates_collection_run_id_ai_collection_runs_id_fk" FOREIGN KEY ("collection_run_id") REFERENCES "public"."ai_collection_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_change_candidates" ADD CONSTRAINT "ai_change_candidates_reviewer_user_id_users_id_fk" FOREIGN KEY ("reviewer_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_change_candidates" ADD CONSTRAINT "ai_change_candidates_resulting_price_version_id_ai_price_versions_id_fk" FOREIGN KEY ("resulting_price_version_id") REFERENCES "public"."ai_price_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_collection_runs" ADD CONSTRAINT "ai_collection_runs_supplier_id_ai_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."ai_suppliers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_collection_runs" ADD CONSTRAINT "ai_collection_runs_source_id_ai_price_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."ai_price_sources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_collection_runs" ADD CONSTRAINT "ai_collection_runs_triggered_by_user_id_users_id_fk" FOREIGN KEY ("triggered_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_models" ADD CONSTRAINT "ai_models_supplier_id_ai_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."ai_suppliers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_price_conditions" ADD CONSTRAINT "ai_price_conditions_price_id_ai_price_versions_id_fk" FOREIGN KEY ("price_id") REFERENCES "public"."ai_price_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_price_snapshots" ADD CONSTRAINT "ai_price_snapshots_source_id_ai_price_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."ai_price_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_price_snapshots" ADD CONSTRAINT "ai_price_snapshots_collection_run_id_ai_collection_runs_id_fk" FOREIGN KEY ("collection_run_id") REFERENCES "public"."ai_collection_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_price_sources" ADD CONSTRAINT "ai_price_sources_supplier_id_ai_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."ai_suppliers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_price_versions" ADD CONSTRAINT "ai_price_versions_model_id_ai_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."ai_models"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_price_versions" ADD CONSTRAINT "ai_price_versions_supplier_id_ai_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."ai_suppliers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_price_versions" ADD CONSTRAINT "ai_price_versions_source_id_ai_price_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."ai_price_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_price_versions" ADD CONSTRAINT "ai_price_versions_snapshot_id_ai_price_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."ai_price_snapshots"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_price_versions" ADD CONSTRAINT "ai_price_versions_collection_run_id_ai_collection_runs_id_fk" FOREIGN KEY ("collection_run_id") REFERENCES "public"."ai_collection_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_price_versions" ADD CONSTRAINT "ai_price_versions_parent_version_id_ai_price_versions_id_fk" FOREIGN KEY ("parent_version_id") REFERENCES "public"."ai_price_versions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_price_versions" ADD CONSTRAINT "ai_price_versions_reviewer_user_id_users_id_fk" FOREIGN KEY ("reviewer_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_price_versions" ADD CONSTRAINT "ai_price_versions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_review_logs" ADD CONSTRAINT "ai_review_logs_candidate_id_ai_change_candidates_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."ai_change_candidates"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_review_logs" ADD CONSTRAINT "ai_review_logs_reviewer_user_id_users_id_fk" FOREIGN KEY ("reviewer_user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_review_logs" ADD CONSTRAINT "ai_review_logs_resulting_price_version_id_ai_price_versions_id_fk" FOREIGN KEY ("resulting_price_version_id") REFERENCES "public"."ai_price_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_change_candidates_run_hash_unique" ON "ai_change_candidates" USING btree ("collection_run_id","candidate_hash");--> statement-breakpoint
CREATE INDEX "ai_change_candidates_status_created_idx" ON "ai_change_candidates" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "ai_change_candidates_supplier_status_idx" ON "ai_change_candidates" USING btree ("supplier_id","status");--> statement-breakpoint
CREATE INDEX "ai_change_candidates_model_idx" ON "ai_change_candidates" USING btree ("model_id");--> statement-breakpoint
CREATE INDEX "ai_collection_runs_supplier_started_idx" ON "ai_collection_runs" USING btree ("supplier_id","started_at");--> statement-breakpoint
CREATE INDEX "ai_collection_runs_status_idx" ON "ai_collection_runs" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_models_slug_unique" ON "ai_models" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_models_supplier_model_unique" ON "ai_models" USING btree ("supplier_id","model_id");--> statement-breakpoint
CREATE INDEX "ai_models_supplier_idx" ON "ai_models" USING btree ("supplier_id");--> statement-breakpoint
CREATE INDEX "ai_models_status_verification_idx" ON "ai_models" USING btree ("model_status","verification_status");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_price_conditions_unique" ON "ai_price_conditions" USING btree ("price_id","condition_key","condition_group","comparison");--> statement-breakpoint
CREATE INDEX "ai_price_conditions_key_value_idx" ON "ai_price_conditions" USING btree ("condition_key","condition_value");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_price_snapshots_run_hash_unique" ON "ai_price_snapshots" USING btree ("collection_run_id","content_hash") WHERE collection_run_id IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ai_price_snapshots_source_fetched_idx" ON "ai_price_snapshots" USING btree ("source_id","fetched_at");--> statement-breakpoint
CREATE INDEX "ai_price_snapshots_hash_idx" ON "ai_price_snapshots" USING btree ("content_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_price_sources_supplier_url_hash_unique" ON "ai_price_sources" USING btree ("supplier_id","url_hash");--> statement-breakpoint
CREATE INDEX "ai_price_sources_last_fetched_idx" ON "ai_price_sources" USING btree ("is_active","last_fetched_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_price_current_unique" ON "ai_price_versions" USING btree ("model_id","rate_type","conditions_digest") WHERE publication_status = 'published' AND effective_to IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_price_version_lineage_unique" ON "ai_price_versions" USING btree ("model_id","rate_type","conditions_digest","version_number");--> statement-breakpoint
CREATE INDEX "ai_price_versions_model_rate_effective_idx" ON "ai_price_versions" USING btree ("model_id","rate_type","effective_from","effective_to");--> statement-breakpoint
CREATE INDEX "ai_price_versions_model_effective_to_idx" ON "ai_price_versions" USING btree ("model_id","effective_to");--> statement-breakpoint
CREATE INDEX "ai_price_versions_rate_type_idx" ON "ai_price_versions" USING btree ("rate_type");--> statement-breakpoint
CREATE INDEX "ai_price_versions_verification_idx" ON "ai_price_versions" USING btree ("verification_status","publication_status");--> statement-breakpoint
CREATE INDEX "ai_price_versions_effective_dates_idx" ON "ai_price_versions" USING btree ("effective_from","effective_to");--> statement-breakpoint
CREATE INDEX "ai_price_versions_source_idx" ON "ai_price_versions" USING btree ("source_id");--> statement-breakpoint
CREATE INDEX "ai_price_versions_supplier_rate_idx" ON "ai_price_versions" USING btree ("supplier_id","rate_type");--> statement-breakpoint
CREATE INDEX "ai_price_versions_parent_idx" ON "ai_price_versions" USING btree ("parent_version_id");--> statement-breakpoint
CREATE INDEX "ai_review_logs_candidate_idx" ON "ai_review_logs" USING btree ("candidate_id","created_at");--> statement-breakpoint
CREATE INDEX "ai_review_logs_reviewer_idx" ON "ai_review_logs" USING btree ("reviewer_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_suppliers_slug_unique" ON "ai_suppliers" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "ai_suppliers_name_lower_unique" ON "ai_suppliers" USING btree (lower(name));--> statement-breakpoint
CREATE INDEX "ai_suppliers_verification_idx" ON "ai_suppliers" USING btree ("verification_status","last_verified_at");--> statement-breakpoint
-- Read-only projections over the immutable ledger: current vs historical prices.
CREATE OR REPLACE VIEW "ai_current_prices" AS
SELECT * FROM "ai_price_versions"
WHERE publication_status = 'published' AND effective_to IS NULL;--> statement-breakpoint
CREATE OR REPLACE VIEW "ai_price_history" AS
SELECT * FROM "ai_price_versions"
WHERE publication_status = 'published' AND effective_to IS NOT NULL;--> statement-breakpoint
-- Immutability guards. The only permitted UPDATE on ai_price_versions is
-- closing effective_to on an open published version when publishing its successor.
CREATE OR REPLACE FUNCTION "ai_price_versions_immutable"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ai_price_versions is append-only: DELETE is forbidden';
  END IF;
  IF OLD.publication_status <> 'published' OR OLD.effective_to IS NOT NULL THEN
    RAISE EXCEPTION 'ai_price_versions is immutable: only an open published version may be closed';
  END IF;
  IF NEW.effective_to IS NULL OR NEW.effective_to <= OLD.effective_from THEN
    RAISE EXCEPTION 'ai_price_versions: effective_to must be after effective_from';
  END IF;
  IF (to_jsonb(NEW) - 'effective_to') IS DISTINCT FROM (to_jsonb(OLD) - 'effective_to') THEN
    RAISE EXCEPTION 'ai_price_versions is immutable: only effective_to may be updated';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER IF EXISTS "ai_price_versions_immutable_trigger" ON "ai_price_versions";--> statement-breakpoint
CREATE TRIGGER "ai_price_versions_immutable_trigger"
BEFORE UPDATE OR DELETE ON "ai_price_versions"
FOR EACH ROW EXECUTE FUNCTION "ai_price_versions_immutable"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ai_price_conditions_immutable"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'ai_price_conditions is immutable: % is forbidden', TG_OP;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER IF EXISTS "ai_price_conditions_immutable_trigger" ON "ai_price_conditions";--> statement-breakpoint
CREATE TRIGGER "ai_price_conditions_immutable_trigger"
BEFORE UPDATE OR DELETE ON "ai_price_conditions"
FOR EACH ROW EXECUTE FUNCTION "ai_price_conditions_immutable"();--> statement-breakpoint
CREATE OR REPLACE FUNCTION "ai_price_snapshot_immutable"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ai_price_snapshots is immutable: DELETE is forbidden';
  END IF;
  IF (to_jsonb(NEW) - 'parse_status' - 'parse_error') IS DISTINCT FROM (to_jsonb(OLD) - 'parse_status' - 'parse_error') THEN
    RAISE EXCEPTION 'ai_price_snapshots is immutable: only parse_status and parse_error may be updated';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
DROP TRIGGER IF EXISTS "ai_price_snapshot_immutable_trigger" ON "ai_price_snapshots";--> statement-breakpoint
CREATE TRIGGER "ai_price_snapshot_immutable_trigger"
BEFORE UPDATE OR DELETE ON "ai_price_snapshots"
FOR EACH ROW EXECUTE FUNCTION "ai_price_snapshot_immutable"();