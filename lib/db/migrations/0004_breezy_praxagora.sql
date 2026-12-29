ALTER TABLE "ai_models" ALTER COLUMN "verification_status" SET DEFAULT 'draft';--> statement-breakpoint
ALTER TABLE "ai_suppliers" ALTER COLUMN "verification_status" SET DEFAULT 'draft';--> statement-breakpoint
ALTER TABLE "ai_models" ADD CONSTRAINT "ai_models_verification_status_check" CHECK (verification_status IN ('draft', 'pending_verification', 'verified', 'deprecated'));--> statement-breakpoint
ALTER TABLE "ai_suppliers" ADD CONSTRAINT "ai_suppliers_verification_status_check" CHECK (verification_status IN ('draft', 'pending_verification', 'verified', 'deprecated'));