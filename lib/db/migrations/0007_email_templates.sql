CREATE TABLE "email_logs" (
	"id" serial PRIMARY KEY NOT NULL,
	"template_code" varchar(64) NOT NULL,
	"locale" varchar(10) DEFAULT 'en' NOT NULL,
	"to_email" varchar(255) NOT NULL,
	"subject" varchar(255) NOT NULL,
	"status" varchar(20) NOT NULL,
	"provider_id" varchar(100),
	"error" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "email_templates" (
	"id" serial PRIMARY KEY NOT NULL,
	"code" varchar(64) NOT NULL,
	"name" varchar(160) NOT NULL,
	"description" text,
	"subject_en" varchar(255) NOT NULL,
	"body_en" text NOT NULL,
	"subject_zh" varchar(255) NOT NULL,
	"body_zh" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "email_templates_code_unique" UNIQUE("code")
);
