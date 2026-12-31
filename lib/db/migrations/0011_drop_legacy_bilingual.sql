ALTER TABLE "email_templates" DROP COLUMN "subject_zh";--> statement-breakpoint
ALTER TABLE "email_templates" DROP COLUMN "body_zh";--> statement-breakpoint
ALTER TABLE "plans" DROP COLUMN "name_zh";--> statement-breakpoint
ALTER TABLE "plans" DROP COLUMN "description_zh";--> statement-breakpoint
ALTER TABLE "plans" DROP COLUMN "features_zh";--> statement-breakpoint
DELETE FROM "settings"
WHERE "key" IN ('siteNameZh','announcementZh','homeTitleZh','homeKeywordsZh','homeDescriptionZh');