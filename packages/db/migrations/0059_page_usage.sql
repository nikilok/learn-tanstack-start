CREATE TABLE "page_usage" (
	"subject" text PRIMARY KEY NOT NULL,
	"window_started_at" timestamp with time zone NOT NULL,
	"views" integer NOT NULL,
	"cooldown_until" timestamp with time zone
);
