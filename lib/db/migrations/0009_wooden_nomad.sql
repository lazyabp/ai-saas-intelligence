CREATE TABLE "locales" (
	"code" varchar(16) PRIMARY KEY NOT NULL,
	"label" varchar(64) NOT NULL,
	"native_label" varchar(64) NOT NULL,
	"direction" varchar(3) DEFAULT 'ltr' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"fallback_code" varchar(16),
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "locale" varchar(16);--> statement-breakpoint
CREATE UNIQUE INDEX "locales_single_default" ON "locales" USING btree ("is_default") WHERE "locales"."is_default" = true;--> statement-breakpoint
INSERT INTO "locales" ("code", "label", "native_label", "direction", "enabled", "is_default", "fallback_code", "sort_order") VALUES
  ('en', 'English', 'English', 'ltr', true, true, NULL, 0),
  ('zh', 'Chinese', '中文', 'ltr', true, false, NULL, 1)
ON CONFLICT ("code") DO NOTHING;