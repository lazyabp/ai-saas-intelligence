CREATE UNIQUE INDEX "ai_change_candidates_pending_hash_unique" ON "ai_change_candidates" USING btree ("source_id","candidate_hash") WHERE status = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "ai_collection_runs_active_unique" ON "ai_collection_runs" USING btree ("supplier_id","source_id") WHERE status = 'running';--> statement-breakpoint
ALTER TABLE "ai_change_candidates" ADD CONSTRAINT "ai_change_candidates_status_check" CHECK (status IN ('pending', 'approved', 'rejected'));--> statement-breakpoint
ALTER TABLE "ai_change_candidates" ADD CONSTRAINT "ai_change_candidates_change_type_check" CHECK (change_type IN ('new', 'price_changed', 'unchanged', 'conditions_changed', 'unknown'));--> statement-breakpoint
ALTER TABLE "ai_collection_runs" ADD CONSTRAINT "ai_collection_runs_status_check" CHECK (status IN ('running', 'completed', 'failed', 'skipped'));--> statement-breakpoint
ALTER TABLE "ai_collection_runs" ADD CONSTRAINT "ai_collection_runs_trigger_check" CHECK (trigger_type IN ('manual', 'scheduled', 'api', 'test'));--> statement-breakpoint
ALTER TABLE "ai_price_snapshots" ADD CONSTRAINT "ai_price_snapshots_parse_status_check" CHECK (parse_status IN ('pending', 'parsed', 'failed', 'skipped'));--> statement-breakpoint
ALTER TABLE "ai_review_logs" ADD CONSTRAINT "ai_review_logs_decision_check" CHECK (decision IN ('approved', 'rejected'));