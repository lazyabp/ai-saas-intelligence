ALTER TABLE "plans" ADD COLUMN "name_zh" varchar(50);--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "description_zh" text;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "features_zh" jsonb DEFAULT '[]'::jsonb;--> statement-breakpoint
UPDATE "plans" SET
  "name_zh" = '基础版',
  "description_zh" = '基础订阅套餐',
  "features_zh" = '["无限用量","无限工作区成员","邮件支持","ddos"]'::jsonb
WHERE "name" = 'Base';--> statement-breakpoint
UPDATE "plans" SET
  "name_zh" = '进阶版',
  "description_zh" = '进阶订阅套餐',
  "features_zh" = '["包含基础版全部功能，以及：","抢先体验新功能","7×24 小时支持 + Slack 通道"]'::jsonb
WHERE "name" = 'Plus';--> statement-breakpoint
UPDATE "plans" SET
  "name_zh" = '专业版',
  "description_zh" = '专业订阅套餐',
  "features_zh" = '["包含基础版全部功能，以及：","抢先体验新功能","7×24 小时支持 + Slack 通道"]'::jsonb
WHERE "name" = 'Pro';--> statement-breakpoint
INSERT INTO "settings" ("key", "value") VALUES
  ('siteNameZh', to_jsonb('啊哈'::text)),
  ('homeTitleZh', to_jsonb('啊哈 — AI API 定价与成本情报'::text)),
  ('homeKeywordsZh', to_jsonb('AI API 定价, 模型成本, 大模型对比, 成本计算器'::text)),
  ('homeDescriptionZh', to_jsonb('对比已核实的 AI API 定价、查看费率条件，并估算跨供应商与模型的调用成本。'::text))
ON CONFLICT ("key") DO NOTHING;