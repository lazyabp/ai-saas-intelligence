ALTER TABLE "users" ALTER COLUMN "password_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "teams" ADD COLUMN IF NOT EXISTS "plan_id" integer;--> statement-breakpoint
-- 历史数据回填：优先用不可变的 Stripe Product ID，其次用套餐名兜底。
-- 加 IS NULL 条件保证重复执行结果不变。
UPDATE "teams" SET "plan_id" = "p"."id" FROM "plans" "p" WHERE "teams"."plan_id" IS NULL AND "teams"."stripe_product_id" = "p"."stripe_product_id";--> statement-breakpoint
UPDATE "teams" SET "plan_id" = "p"."id" FROM "plans" "p" WHERE "teams"."plan_id" IS NULL AND "teams"."plan_name" = "p"."name";--> statement-breakpoint
-- 本地开发环境可能已手工加过 OAuth 字段，用 IF NOT EXISTS 兼容。
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "oauth_provider" varchar(20);--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "oauth_id" varchar(255);--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'teams_plan_id_plans_id_fk' AND connamespace = 'public'::regnamespace
  ) THEN
    ALTER TABLE "teams" ADD CONSTRAINT "teams_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE no action ON UPDATE no action;
  END IF;
END $$;
