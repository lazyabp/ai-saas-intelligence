CREATE TABLE "notification_deliveries" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"event_id" integer NOT NULL,
	"channel" varchar(24) DEFAULT 'email' NOT NULL,
	"user_id" integer,
	"status" varchar(24) DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"provider_id" varchar(128),
	"last_error" text,
	"sent_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "notification_deliveries_channel_check" CHECK ("notification_deliveries"."channel" IN ('email', 'in_app')),
	CONSTRAINT "notification_deliveries_status_check" CHECK ("notification_deliveries"."status" IN ('queued', 'sent', 'failed', 'skipped'))
);
--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_event_id_price_alert_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."price_alert_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notification_deliveries_event_channel_user_unique" ON "notification_deliveries" USING btree ("event_id","channel","user_id");--> statement-breakpoint
CREATE INDEX "notification_deliveries_status_created_idx" ON "notification_deliveries" USING btree ("status","created_at");--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "price_alert_events"
    WHERE "price_version_id" IS NOT NULL AND "monitor_id" IS NOT NULL
    GROUP BY "price_version_id", "monitor_id"
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'price_alert_events has duplicate (price_version_id, monitor_id) rows; resolve duplicates before applying price_alert_events_version_monitor_unique';
  END IF;
END $$;--> statement-breakpoint
CREATE UNIQUE INDEX "price_alert_events_version_monitor_unique" ON "price_alert_events" USING btree ("price_version_id","monitor_id") WHERE "price_alert_events"."price_version_id" IS NOT NULL AND "price_alert_events"."monitor_id" IS NOT NULL;