CREATE TABLE "translations" (
	"id" serial PRIMARY KEY NOT NULL,
	"entity_type" varchar(64) NOT NULL,
	"entity_id" varchar(128) NOT NULL,
	"field" varchar(64) NOT NULL,
	"locale" varchar(16) NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"updated_by" integer
);
--> statement-breakpoint
ALTER TABLE "translations" ADD CONSTRAINT "translations_locale_locales_code_fk" FOREIGN KEY ("locale") REFERENCES "public"."locales"("code") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "translations" ADD CONSTRAINT "translations_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "translations_unique" ON "translations" USING btree ("entity_type","entity_id","field","locale");--> statement-breakpoint
CREATE INDEX "translations_lookup_idx" ON "translations" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "translations_locale_idx" ON "translations" USING btree ("entity_type","locale");--> statement-breakpoint
-- Backfill existing zh translations into translations table (non-empty values only).
INSERT INTO "translations" ("entity_type","entity_id","field","locale","value","updated_at")
SELECT 'setting',
       CASE "key"
         WHEN 'siteNameZh' THEN 'siteName'
         WHEN 'announcementZh' THEN 'announcement'
         WHEN 'homeTitleZh' THEN 'homeTitle'
         WHEN 'homeKeywordsZh' THEN 'homeKeywords'
         WHEN 'homeDescriptionZh' THEN 'homeDescription'
       END,
       'value', 'zh', "value", now()
FROM "settings"
WHERE "key" IN ('siteNameZh','announcementZh','homeTitleZh','homeKeywordsZh','homeDescriptionZh')
  AND jsonb_typeof("value") = 'string'
  AND btrim("value" #>> '{}') <> ''
ON CONFLICT ("entity_type","entity_id","field","locale") DO NOTHING;--> statement-breakpoint
INSERT INTO "translations" ("entity_type","entity_id","field","locale","value","updated_at")
SELECT 'plan', "id"::text, 'name', 'zh', to_jsonb("name_zh"), now()
FROM "plans"
WHERE "name_zh" IS NOT NULL AND btrim("name_zh") <> ''
ON CONFLICT ("entity_type","entity_id","field","locale") DO NOTHING;--> statement-breakpoint
INSERT INTO "translations" ("entity_type","entity_id","field","locale","value","updated_at")
SELECT 'plan', "id"::text, 'description', 'zh', to_jsonb("description_zh"), now()
FROM "plans"
WHERE "description_zh" IS NOT NULL AND btrim("description_zh") <> ''
ON CONFLICT ("entity_type","entity_id","field","locale") DO NOTHING;--> statement-breakpoint
INSERT INTO "translations" ("entity_type","entity_id","field","locale","value","updated_at")
SELECT 'plan', "id"::text, 'features', 'zh', "features_zh", now()
FROM "plans"
WHERE "features_zh" IS NOT NULL
  AND jsonb_typeof("features_zh") = 'array'
  AND jsonb_array_length("features_zh") > 0
ON CONFLICT ("entity_type","entity_id","field","locale") DO NOTHING;--> statement-breakpoint
INSERT INTO "translations" ("entity_type","entity_id","field","locale","value","updated_at")
SELECT 'email_template', "id"::text, 'subject', 'zh', to_jsonb("subject_zh"), now()
FROM "email_templates"
WHERE "subject_zh" IS NOT NULL AND btrim("subject_zh") <> ''
ON CONFLICT ("entity_type","entity_id","field","locale") DO NOTHING;--> statement-breakpoint
INSERT INTO "translations" ("entity_type","entity_id","field","locale","value","updated_at")
SELECT 'email_template', "id"::text, 'body', 'zh', to_jsonb("body_zh"), now()
FROM "email_templates"
WHERE "body_zh" IS NOT NULL AND btrim("body_zh") <> ''
ON CONFLICT ("entity_type","entity_id","field","locale") DO NOTHING;